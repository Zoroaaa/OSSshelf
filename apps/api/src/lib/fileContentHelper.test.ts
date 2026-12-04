import { describe, expect, it } from 'vitest';
import { decodeTextContent } from './fileContentHelper';

function bufferOf(bytes: number[]): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

describe('decodeTextContent', () => {
  it('解码 UTF-8 中文', () => {
    const bytes = new TextEncoder().encode('项目总结报告');
    expect(decodeTextContent(bytes.buffer)).toBe('项目总结报告');
  });

  it('UTF-8 失败时回退 GBK（中文 Windows txt）', () => {
    // 中=D6D0 文=CE C4
    expect(decodeTextContent(bufferOf([0xd6, 0xd0, 0xce, 0xc4]))).toBe('中文');
  });

  it('按 BOM 解码 UTF-16LE / UTF-16BE', () => {
    // 中=2D4E 文=8765
    expect(decodeTextContent(bufferOf([0xff, 0xfe, 0x2d, 0x4e, 0x87, 0x65]))).toBe('中文');
    expect(decodeTextContent(bufferOf([0xfe, 0xff, 0x4e, 0x2d, 0x65, 0x87]))).toBe('中文');
  });

  it('空内容返回 null', () => {
    expect(decodeTextContent(new ArrayBuffer(0))).toBeNull();
    expect(decodeTextContent(new TextEncoder().encode('   ').buffer)).toBeNull();
  });
});
