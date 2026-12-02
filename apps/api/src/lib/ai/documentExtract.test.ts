import { describe, expect, it } from 'vitest';
import { extractDocumentText, isDocumentFile } from './documentExtract';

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

  it('抽取未压缩 PDF 文本层', async () => {
    const pdf = '%PDF-1.4\n1 0 obj\n<<>>\nstream\nBT (Hello PDF) Tj ET\nendstream\nendobj\n%%EOF';
    const buffer = new TextEncoder().encode(pdf).buffer;
    const result = await extractDocumentText(buffer, 'application/pdf', 'demo.pdf', 10_000);
    expect(result?.text).toContain('Hello PDF');
  });

  it('不支持的类型返回 null', async () => {
    expect(await extractDocumentText(new ArrayBuffer(10), 'text/plain', 'a.txt', 10_000)).toBeNull();
  });
});
