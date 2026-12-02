/**
 * documentExtract.ts
 * PDF / DOCX / PPTX / XLSX 正文抽取（Workers 内、无外部依赖）。
 *
 * 取舍：
 * - 不引入 pdfjs/ffmpeg 等重依赖；PDF 只做「文本层 best-effort」抽取，
 *   扫描件仍需 OCR，复杂 CID 字体 PDF 可能抽不全，失败时返回空并让调用方降级。
 * - Office 走 ZIP + XML：只取正文文本，不保留样式/表格结构。
 * - 抽取器版本写入 files.extract_version，模型/解析器升级后可重跑。
 */

export const DOCUMENT_EXTRACT_VERSION = 'doc-extract-v1';

export interface DocumentExtractResult {
  text: string;
  version: string;
}

const OFFICE_MIME: Record<string, 'docx' | 'pptx' | 'xlsx'> = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
};

export function isDocumentFile(mimeType: string | null | undefined, fileName: string): boolean {
  return detectKind(mimeType ?? '', fileName) !== null;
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
    const text = xmlToText(new TextDecoder('utf-8').decode(data));
    if (!text) continue;
    parts.push(text);
    used += text.length;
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
  maxChars: number
): Promise<DocumentExtractResult | null> {
  const kind = detectKind(mimeType, fileName);
  if (!kind) return null;

  const bytes = new Uint8Array(buffer);
  let text = '';
  try {
    if (kind === 'pdf') text = await extractPdf(bytes, maxChars);
    else text = await extractOffice(bytes, kind, maxChars);
  } catch {
    return null;
  }

  text = text.replaceAll('\u0000', '').trim();
  if (!text) return null;
  return { text: text.slice(0, maxChars), version: DOCUMENT_EXTRACT_VERSION };
}
