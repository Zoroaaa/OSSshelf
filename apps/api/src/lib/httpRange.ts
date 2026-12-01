/**
 * httpRange.ts — HTTP Range 请求头解析
 *
 * 只支持单段 `bytes=` 范围（视频/音频拖动所需的场景）。
 * 多段范围、非法格式返回 null（按普通请求返回完整内容），
 * 语法合法但越界返回 'invalid'（调用方应返回 416）。
 */

export interface ByteRange {
  start: number;
  end: number;
}

export type ParsedRange = ByteRange | 'invalid' | null;

export function parseRangeHeader(header: string | null | undefined, size: number): ParsedRange {
  if (!header) return null;
  const value = header.trim();
  if (!value.startsWith('bytes=')) return null;

  const spec = value.slice('bytes='.length);
  // 多段 Range 需要 multipart 响应，这里明确不支持，按完整响应处理
  if (spec.includes(',')) return null;

  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return null;

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;
  if (size <= 0) return 'invalid';

  let start: number;
  let end: number;

  if (!rawStart) {
    // bytes=-N：最后 N 字节
    const suffixLength = Number(rawEnd);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return 'invalid';
    start = Math.max(size - suffixLength, 0);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end)) return 'invalid';
    if (start > end || start >= size) return 'invalid';
    end = Math.min(end, size - 1);
  }

  return { start, end };
}

export function contentRangeHeader(range: ByteRange, size: number): string {
  return `bytes ${range.start}-${range.end}/${size}`;
}
