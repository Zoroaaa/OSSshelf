import { describe, expect, it } from 'vitest';
import { extractDocumentText, isDocumentFile, isDocumentTextFresh } from './documentExtract';

/** 构造一个只含 stored（未压缩）条目的最小 ZIP，用于 DOCX 抽取测试 */
function makeZip(fileName: string, content: string): ArrayBuffer {
  const nameBytes = new TextEncoder().encode(fileName);
  const dataBytes = new TextEncoder().encode(content);
  const local = new Uint8Array(30 + nameBytes.length + dataBytes.length);
  const localView = new DataView(local.buffer);
  localView.setUint32(0, 0x04034b50, true);
  localView.setUint16(4, 20, true);
  localView.setUint16(8, 0, true); // method: stored
  localView.setUint32(18, dataBytes.length, true);
  localView.setUint32(22, dataBytes.length, true);
  localView.setUint16(26, nameBytes.length, true);
  local.set(nameBytes, 30);
  local.set(dataBytes, 30 + nameBytes.length);

  const central = new Uint8Array(46 + nameBytes.length);
  const centralView = new DataView(central.buffer);
  centralView.setUint32(0, 0x02014b50, true);
  centralView.setUint16(4, 20, true);
  centralView.setUint16(6, 20, true);
  centralView.setUint16(10, 0, true);
  centralView.setUint32(20, dataBytes.length, true);
  centralView.setUint32(24, dataBytes.length, true);
  centralView.setUint16(28, nameBytes.length, true);
  centralView.setUint32(42, 0, true);
  central.set(nameBytes, 46);

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, 1, true);
  eocdView.setUint16(10, 1, true);
  eocdView.setUint32(12, central.length, true);
  eocdView.setUint32(16, local.length, true);

  const out = new Uint8Array(local.length + central.length + eocd.length);
  out.set(local, 0);
  out.set(central, local.length);
  out.set(eocd, local.length + central.length);
  return out.buffer;
}

interface ZipInput {
  name: string;
  content: string | Uint8Array;
}

/** 多条目 stored ZIP，用于验证 OOXML 图片关系与顺序 */
function makeZipArchive(inputs: ZipInput[]): ArrayBuffer {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const input of inputs) {
    const nameBytes = encoder.encode(input.name);
    const dataBytes = typeof input.content === 'string' ? encoder.encode(input.content) : input.content;

    const local = new Uint8Array(30 + nameBytes.length + dataBytes.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(8, 0, true);
    localView.setUint32(18, dataBytes.length, true);
    localView.setUint32(22, dataBytes.length, true);
    localView.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(dataBytes, 30 + nameBytes.length);

    const central = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(10, 0, true);
    centralView.setUint32(20, dataBytes.length, true);
    centralView.setUint32(24, dataBytes.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }

  const centralOffset = offset;
  const centralSize = centrals.reduce((sum, item) => sum + item.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, inputs.length, true);
  eocdView.setUint16(10, inputs.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, centralOffset, true);

  const total = centralOffset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const local of locals) {
    out.set(local, cursor);
    cursor += local.length;
  }
  for (const central of centrals) {
    out.set(central, cursor);
    cursor += central.length;
  }
  out.set(eocd, cursor);
  return out.buffer;
}

describe('isDocumentFile', () => {
  it('识别 PDF 与 Office 扩展名', () => {
    expect(isDocumentFile('application/pdf', 'a.pdf')).toBe(true);
    expect(isDocumentFile('application/octet-stream', 'a.docx')).toBe(true);
    expect(isDocumentFile('text/plain', 'a.txt')).toBe(false);
  });
});

describe('extractDocumentText', () => {
  it('抽取 DOCX 正文', async () => {
    const xml = '<w:document><w:body><w:p><w:r><w:t>第一段</w:t></w:r></w:p><w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:body></w:document>';
    const buffer = makeZip('word/document.xml', xml);
    const result = await extractDocumentText(buffer, 'application/octet-stream', 'demo.docx', 10_000);
    expect(result?.text).toContain('第一段');
    expect(result?.text).toContain('第二段');
  });

  it('DOCX 图片描述按 XML 原位置插入', async () => {
    const xml = [
      '<w:document><w:body>',
      '<w:p><w:r><w:t>图片说明：</w:t></w:r></w:p>',
      '<w:p><w:r><w:drawing><a:blip r:embed="rId1"/></w:drawing></w:r></w:p>',
      '<w:p><w:r><w:t>这是图片下方的解释文字</w:t></w:r></w:p>',
      '</w:body></w:document>',
    ].join('');
    const buffer = makeZipArchive([
      { name: 'word/document.xml', content: xml },
      {
        name: 'word/_rels/document.xml.rels',
        content: '<Relationships><Relationship Id="rId1" Target="media/image1.png"/></Relationships>',
      },
      { name: 'word/media/image1.png', content: new Uint8Array([137, 80, 78, 71]) },
    ]);

    const result = await extractDocumentText(buffer, 'application/octet-stream', 'demo.docx', 10_000, {
      describeImage: async () => '一张架构图',
    });

    const text = result?.text ?? '';
    expect(text.indexOf('图片说明')).toBeLessThan(text.indexOf('[图片内容：一张架构图]'));
    expect(text.indexOf('[图片内容：一张架构图]')).toBeLessThan(text.indexOf('这是图片下方的解释文字'));
  });

  it('抽取未压缩 PDF 文本层', async () => {
    const pdf = '%PDF-1.4\n1 0 obj\n<<>>\nstream\nBT (Hello PDF) Tj ET\nendstream\nendobj\n%%EOF';
    const buffer = new TextEncoder().encode(pdf).buffer;
    const result = await extractDocumentText(buffer, 'application/pdf', 'demo.pdf', 10_000);
    expect(result?.text).toContain('Hello PDF');
  });

  it('PDF 优先使用 convertPdf 结果', async () => {
    const buffer = new TextEncoder().encode('%PDF-1.4\n%%EOF').buffer;
    const result = await extractDocumentText(buffer, 'application/pdf', 'demo.pdf', 10_000, {
      convertPdf: async () => 'toMarkdown 正文',
    });
    expect(result?.text).toBe('toMarkdown 正文');
    expect(result?.version).toBe('doc-extract-v3-pdf');
  });

  it('convertPdf 返回空时回退本地文本层', async () => {
    const pdf = '%PDF-1.4\n1 0 obj\n<<>>\nstream\nBT (Hello PDF) Tj ET\nendstream\nendobj\n%%EOF';
    const buffer = new TextEncoder().encode(pdf).buffer;
    const result = await extractDocumentText(buffer, 'application/pdf', 'demo.pdf', 10_000, {
      convertPdf: async () => null,
    });
    expect(result?.text).toContain('Hello PDF');
  });

  it('不支持的类型返回 null', async () => {
    expect(await extractDocumentText(new ArrayBuffer(10), 'text/plain', 'a.txt', 10_000)).toBeNull();
  });
});

describe('isDocumentTextFresh', () => {
  const base = { mimeType: 'application/pdf', name: 'a.pdf', documentText: '正文', extractVersion: 'doc-extract-v2' };

  it('PDF 旧版抽取结果视为过期', () => {
    expect(isDocumentTextFresh(base)).toBe(false);
    expect(isDocumentTextFresh({ ...base, extractVersion: 'doc-extract-v3-pdf' })).toBe(true);
  });

  it('Office 仍按 doc-extract-v2 判定', () => {
    expect(isDocumentTextFresh({ ...base, mimeType: 'application/octet-stream', name: 'a.docx' })).toBe(true);
  });

  it('无正文或非文档返回 false', () => {
    expect(isDocumentTextFresh({ ...base, documentText: null, extractVersion: 'doc-extract-v3-pdf' })).toBe(false);
    expect(isDocumentTextFresh({ ...base, mimeType: 'text/plain', name: 'a.txt' })).toBe(false);
  });
});
