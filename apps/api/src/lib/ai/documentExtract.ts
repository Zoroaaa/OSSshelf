/**
 * documentExtract.ts
 * PDF / DOCX / PPTX / XLSX 正文抽取（Workers 内、无外部依赖）。
 *
 * 取舍：
 * - 不引入 pdfjs/ffmpeg 等重依赖；PDF 默认只做「文本层 best-effort」抽取，
 *   扫描件仍需 OCR，复杂 CID 字体 PDF 可能抽不全，失败时返回空并让调用方降级。
 *   调用方可通过 convertPdf 注入更完整的转换器（Workers AI toMarkdown），
 *   转换失败或返回空时自动回退本地抽取。
 * - Office 走 ZIP + XML：正文文本 + 按文档顺序插入图片占位符；
 *   调用方提供 describeImage 时，把图片描述替换到原位置，避免图片与下方解释错位。
 * - 抽取器版本写入 files.extract_version，模型/解析器升级后可重跑。
 */

export const DOCUMENT_EXTRACT_VERSION = 'doc-extract-v2';
/** PDF 改走 toMarkdown 后，v2 的本地文本层结果（多为空/乱码）需要重跑，Office 不受影响 */
const PDF_EXTRACT_VERSION = 'doc-extract-v3-pdf';

export interface DocumentExtractResult {
  text: string;
  version: string;
}

export interface DocumentImage {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface DocumentExtractOptions {
  /** 对文档内图片生成描述；不传时只保留 [图片] 占位 */
  describeImage?: (image: DocumentImage) => Promise<string | null | undefined>;
  /** 单次抽取最多解析的图片数量，默认 10，控制视觉调用成本 */
  maxImages?: number;
  /** PDF 专用转换器（如 Workers AI toMarkdown）；返回空或抛错时回退本地文本层抽取 */
  convertPdf?: (bytes: Uint8Array) => Promise<string | null | undefined>;
}

const DEFAULT_MAX_IMAGES = 10;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_MARKER_PREFIX = '@@OSSHELF_IMAGE:';
const IMAGE_MARKER_PATTERN = /@@OSSHELF_IMAGE:([^@]+)@@/g;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
};

const OFFICE_MIME: Record<string, 'docx' | 'pptx' | 'xlsx'> = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
};

export function isDocumentFile(mimeType: string | null | undefined, fileName: string): boolean {
  return detectKind(mimeType ?? '', fileName) !== null;
}

function extractVersionFor(kind: 'pdf' | 'docx' | 'pptx' | 'xlsx'): string {
  return kind === 'pdf' ? PDF_EXTRACT_VERSION : DOCUMENT_EXTRACT_VERSION;
}

/**
 * 已落库的 document_text 是否由当前抽取器产出。
 * PDF 与 Office 版本分开，避免升级 PDF 抽取时连带重跑所有 Office 文档（会重复调用视觉模型）。
 */
export function isDocumentTextFresh(file: {
  mimeType: string | null;
  name: string;
  documentText: string | null;
  extractVersion: string | null;
}): boolean {
  if (!file.documentText) return false;
  const kind = detectKind(file.mimeType ?? '', file.name);
  return kind !== null && file.extractVersion === extractVersionFor(kind);
}

function detectKind(mimeType: string, fileName: string): 'pdf' | 'docx' | 'pptx' | 'xlsx' | null {
  if (mimeType === 'application/pdf' || /\.pdf$/i.test(fileName)) return 'pdf';
  const byMime = OFFICE_MIME[mimeType];
  if (byMime) return byMime;
  const ext = fileName.split('.').pop()?.toLowerCase();
  if (ext === 'docx') return 'docx';
  if (ext === 'pptx') return 'pptx';
  if (ext === 'xlsx') return 'xlsx';
  return null;
}

async function inflate(data: Uint8Array, format: 'deflate' | 'deflate-raw'): Promise<Uint8Array | null> {
  try {
    const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream(format));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

// ── ZIP / Office ───────────────────────────────────────────────────────────

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

function readZipEntries(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let offset = bytes.length - 22; offset >= 0 && offset > bytes.length - 65_557; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) return [];

  const count = view.getUint16(eocd + 10, true);
  let pointer = view.getUint32(eocd + 16, true);
  const entries: ZipEntry[] = [];

  for (let index = 0; index < count; index++) {
    if (pointer + 46 > bytes.length || view.getUint32(pointer, true) !== 0x02014b50) break;
    const method = view.getUint16(pointer + 10, true);
    const compressedSize = view.getUint32(pointer + 20, true);
    const nameLength = view.getUint16(pointer + 28, true);
    const extraLength = view.getUint16(pointer + 30, true);
    const commentLength = view.getUint16(pointer + 32, true);
    const localOffset = view.getUint32(pointer + 42, true);
    const nameBytes = bytes.subarray(pointer + 46, pointer + 46 + nameLength);
    const name = new TextDecoder('utf-8').decode(nameBytes);
    entries.push({ name, method, compressedSize, localOffset });
    pointer += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function readZipEntry(bytes: Uint8Array, entry: ZipEntry): Promise<Uint8Array | null> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = entry.localOffset;
  if (offset + 30 > bytes.length || view.getUint32(offset, true) !== 0x04034b50) return null;
  const nameLength = view.getUint16(offset + 26, true);
  const extraLength = view.getUint16(offset + 28, true);
  const dataStart = offset + 30 + nameLength + extraLength;
  const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) return compressed;
  if (entry.method === 8) return inflate(compressed, 'deflate-raw');
  return null;
}

function resolveZipPath(baseDir: string, target: string): string {
  const segments = `${baseDir}/${target}`.split('/');
  const out: string[] = [];
  for (const segment of segments) {
    if (!segment || segment === '.') continue;
    if (segment === '..') out.pop();
    else out.push(segment);
  }
  return out.join('/');
}

function readRelationships(xml: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of xml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    const tag = match[0];
    const id = /Id="([^"]+)"/.exec(tag)?.[1];
    const target = /Target="([^"]+)"/.exec(tag)?.[1];
    if (!id || !target || /^https?:/i.test(target)) continue;
    map.set(id, decodeXmlEntities(target));
  }
  return map;
}

function imageMarker(path: string): string {
  return `\n${IMAGE_MARKER_PREFIX}${path}@@\n`;
}

/**
 * 把图片引用替换成占位符，保持它在 XML 中的原始位置。
 * 只处理可直接解析的 OOXML 关系 ID，不猜测图片顺序。
 */
function injectImageMarkers(
  xml: string,
  kind: 'docx' | 'pptx',
  relationships: Map<string, string>,
  baseDir: string
): string {
  const markerFor = (relationshipId: string | undefined): string => {
    if (!relationshipId) return '';
    const target = relationships.get(relationshipId);
    return target ? imageMarker(resolveZipPath(baseDir, target)) : '';
  };

  if (kind === 'docx') {
    return xml
      .replace(/<w:drawing\b[\s\S]*?<\/w:drawing>/gi, (block) =>
        markerFor(/r:embed="([^"]+)"/.exec(block)?.[1] ?? /r:id="([^"]+)"/.exec(block)?.[1])
      )
      .replace(/<w:pict\b[\s\S]*?<\/w:pict>/gi, (block) =>
        markerFor(/r:id="([^"]+)"/.exec(block)?.[1] ?? /r:embed="([^"]+)"/.exec(block)?.[1])
      );
  }

  return xml.replace(/<p:pic\b[\s\S]*?<\/p:pic>/gi, (block) =>
    markerFor(/r:embed="([^"]+)"/.exec(block)?.[1])
  );
}

function imageMimeFromName(name: string): string | null {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return IMAGE_MIME_BY_EXT[ext] ?? null;
}

async function resolveImageMarkers(
  bytes: Uint8Array,
  text: string,
  maxChars: number,
  options: DocumentExtractOptions
): Promise<string> {
  if (!text.includes(IMAGE_MARKER_PREFIX)) return text.slice(0, maxChars);

  const entries = readZipEntries(bytes);
  const entryByName = new Map(entries.map((entry) => [entry.name, entry]));
  const maxImages = Math.max(0, options.maxImages ?? DEFAULT_MAX_IMAGES);
  const describeImage = options.describeImage;
  let output = '';
  let cursor = 0;
  let imageCount = 0;

  IMAGE_MARKER_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(IMAGE_MARKER_PATTERN)) {
    const markerIndex = match.index ?? cursor;
    const before = text.slice(cursor, markerIndex);
    if (output.length + before.length >= maxChars) {
      output += before.slice(0, maxChars - output.length);
      return output;
    }
    output += before;

    let description = '';
    const path = match[1];
    if (describeImage && imageCount < maxImages) {
      const entry = entryByName.get(path);
      const mimeType = imageMimeFromName(path);
      if (entry && mimeType) {
        const data = await readZipEntry(bytes, entry);
        if (data && data.byteLength <= MAX_IMAGE_BYTES) {
          imageCount++;
          try {
            description = ((await describeImage({ name: path, mimeType, bytes: data })) ?? '').trim();
          } catch {
            description = '';
          }
        }
      }
    }

    output += description ? `\n[图片内容：${description}]\n` : '\n[图片]\n';
    cursor = (match.index ?? 0) + match[0].length;
    if (output.length >= maxChars) return output.slice(0, maxChars);
  }

  output += text.slice(cursor);
  return output.slice(0, maxChars);
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function xmlToText(xml: string): string {
  return decodeXmlEntities(
    xml
      .replace(/<w:tab\/>/g, '\t')
      .replace(/<w:br\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<\/a:p>/g, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+\n/g, '\n')
      .replace(/[ \t]{2,}/g, ' ')
  ).trim();
}

async function extractOffice(
  bytes: Uint8Array,
  kind: 'docx' | 'pptx' | 'xlsx',
  maxChars: number
): Promise<string> {
  const entries = readZipEntries(bytes);
  if (entries.length === 0) return '';

  const wanted = entries.filter((entry) => {
    if (kind === 'docx') return /^word\/(document|header\d*|footer\d*)\.xml$/i.test(entry.name);
    if (kind === 'pptx') return /^ppt\/slides\/slide\d+\.xml$/i.test(entry.name);
    return /^xl\/(sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/i.test(entry.name);
  });

  const parts: string[] = [];
  let used = 0;
  for (const entry of wanted) {
    if (used >= maxChars) break;
    const data = await readZipEntry(bytes, entry);
    if (!data) continue;

    const xml = new TextDecoder('utf-8').decode(data);
    let text: string;
    if (kind === 'docx' || kind === 'pptx') {
      const slash = entry.name.lastIndexOf('/');
      const baseDir = entry.name.slice(0, slash);
      const baseName = entry.name.slice(slash + 1);
      const relsEntry = entries.find((item) => item.name === `${baseDir}/_rels/${baseName}.rels`);
      let relationships = new Map<string, string>();
      if (relsEntry) {
        const relsData = await readZipEntry(bytes, relsEntry);
        if (relsData) {
          relationships = readRelationships(new TextDecoder('utf-8').decode(relsData));
        }
      }
      text = xmlToText(injectImageMarkers(xml, kind, relationships, baseDir));
    } else {
      text = xmlToText(xml);
    }

    if (!text) continue;
    parts.push(text);
    used += text.length;
  }

  // XLSX 图片在 drawing XML 中按锚点定位，暂无法可靠还原到单元格顺序，统一附在末尾
  if (kind === 'xlsx') {
    const media = entries.filter((entry) => /^xl\/media\/[^/]+\.(png|jpe?g|gif|webp|bmp)$/i.test(entry.name));
    if (media.length > 0) {
      parts.push(`\n[工作表内图片]\n${media.map((entry) => imageMarker(entry.name)).join('')}`);
    }
  }

  return parts.join('\n').slice(0, maxChars);
}

// ── PDF ────────────────────────────────────────────────────────────────────

function decodePdfLiteral(value: string): string {
  return value
    .replace(/\\([nrtbf()\\])/g, (_, ch: string) => {
      if (ch === 'n') return '\n';
      if (ch === 'r') return '\r';
      if (ch === 't') return '\t';
      if (ch === 'b') return '\b';
      if (ch === 'f') return '\f';
      return ch;
    })
    .replace(/\\([0-7]{1,3})/g, (_, oct: string) => String.fromCharCode(Number.parseInt(oct, 8)));
}

function extractTextOperators(content: string): string {
  const parts: string[] = [];
  const literal = /\((?:\\.|[^\\()])*\)/g;

  for (const match of content.matchAll(/(\[[\s\S]*?\]\s*TJ)|(\((?:\\.|[^\\()])*\)\s*Tj)/g)) {
    const chunk = match[0];
    const literals = chunk.match(literal);
    if (!literals) continue;
    const text = literals.map((item) => decodePdfLiteral(item.slice(1, -1))).join('');
    if (text) parts.push(text);
  }
  return parts.join(' ').replace(/\s{2,}/g, ' ').trim();
}

async function extractPdf(bytes: Uint8Array, maxChars: number): Promise<string> {
  // Latin-1 映射用于定位 stream/endstream 与文本操作符；PDF 语法关键字都是 ASCII
  let binary = '';
  const chunkSize = 32_768;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }

  const outputs: string[] = [];
  let used = 0;
  let cursor = 0;
  let streams = 0;

  while (cursor < binary.length && used < maxChars && streams < 300) {
    const streamStart = binary.indexOf('stream', cursor);
    if (streamStart < 0) break;
    const contentStart = streamStart + 6;
    const end = binary.indexOf('endstream', contentStart);
    if (end < 0) break;
    streams++;

    let raw = binary.slice(contentStart, end).replace(/^\r?\n/, '').replace(/\r?\n$/, '');
    let text = extractTextOperators(raw);

    if (!text) {
      const data = Uint8Array.from(raw, (ch) => ch.charCodeAt(0) & 0xff);
      const inflated = (await inflate(data, 'deflate')) ?? (await inflate(data, 'deflate-raw'));
      if (inflated) {
        raw = new TextDecoder('latin1').decode(inflated);
        text = extractTextOperators(raw);
      }
    }

    if (text) {
      outputs.push(text);
      used += text.length;
    }
    cursor = end + 9;
  }

  return outputs.join('\n').slice(0, maxChars);
}

// ── 入口 ───────────────────────────────────────────────────────────────────

export async function extractDocumentText(
  buffer: ArrayBuffer,
  mimeType: string,
  fileName: string,
  maxChars: number,
  options: DocumentExtractOptions = {}
): Promise<DocumentExtractResult | null> {
  const kind = detectKind(mimeType, fileName);
  if (!kind) return null;

  const bytes = new Uint8Array(buffer);
  let text = '';
  try {
    if (kind === 'pdf') {
      let converted: string | null | undefined = null;
      if (options.convertPdf) {
        try {
          converted = await options.convertPdf(bytes);
        } catch {
          converted = null;
        }
      }
      text = converted?.trim() || (await extractPdf(bytes, maxChars));
    } else {
      text = await extractOffice(bytes, kind, maxChars);
    }
    text = await resolveImageMarkers(bytes, text, maxChars, options);
  } catch {
    return null;
  }

  text = text.replaceAll('\u0000', '').trim();
  if (!text) return null;
  return { text: text.slice(0, maxChars), version: extractVersionFor(kind) };
}
