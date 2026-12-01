import { describe, expect, it } from 'vitest';
import { contentRangeHeader, parseRangeHeader } from './httpRange';

const MB = 1024 * 1024;

describe('parseRangeHeader', () => {
  it('无 Range 头时按完整响应处理', () => {
    expect(parseRangeHeader(null, 100)).toBeNull();
    expect(parseRangeHeader(undefined, 100)).toBeNull();
    expect(parseRangeHeader('', 100)).toBeNull();
  });

  it('解析闭区间并把自己越界的 end 收敛到文件末尾', () => {
    expect(parseRangeHeader('bytes=0-499', 1000)).toEqual({ start: 0, end: 499 });
    expect(parseRangeHeader('bytes=500-999999', 1000)).toEqual({ start: 500, end: 999 });
  });

  it('解析开放区间为到文件末尾', () => {
    expect(parseRangeHeader('bytes=900-', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRangeHeader('bytes=0-', 5)).toEqual({ start: 0, end: 4 });
  });

  it('解析后缀区间', () => {
    expect(parseRangeHeader('bytes=-500', 1000)).toEqual({ start: 500, end: 999 });
    expect(parseRangeHeader('bytes=-2000', 1000)).toEqual({ start: 0, end: 999 });
  });

  it('起点越界、起止倒置、空文件返回 invalid（应回 416）', () => {
    expect(parseRangeHeader('bytes=1000-', 1000)).toBe('invalid');
    expect(parseRangeHeader('bytes=600-500', 1000)).toBe('invalid');
    expect(parseRangeHeader('bytes=-0', 1000)).toBe('invalid');
    expect(parseRangeHeader('bytes=0-0', 0)).toBe('invalid');
  });

  it('非 bytes 单位与多段 Range 不参与分段', () => {
    expect(parseRangeHeader('items=0-10', 100)).toBeNull();
    expect(parseRangeHeader('bytes=0-10,20-30', 100)).toBeNull();
    expect(parseRangeHeader('bytes=abc-def', 100)).toBeNull();
  });

  it('按真实长度生成 Content-Range', () => {
    expect(contentRangeHeader({ start: 0, end: 1023 }, 4 * MB)).toBe(`bytes 0-1023/${4 * MB}`);
  });
});
