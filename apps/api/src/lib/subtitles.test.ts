/**
 * subtitles.test.ts
 * SRT → WebVTT 归一化的纯函数测试。
 */
import { describe, expect, it } from 'vitest';
import { toWebVtt } from './subtitles';

describe('toWebVtt', () => {
  it('SRT 时间戳逗号转点并补 WEBVTT 头', () => {
    const srt = '1\r\n00:00:01,000 --> 00:00:02,500\r\n你好\r\n';
    const vtt = toWebVtt(srt, 'movie.srt');
    expect(vtt.startsWith('WEBVTT\n\n')).toBe(true);
    expect(vtt).toContain('00:00:01.000 --> 00:00:02.500');
    expect(vtt).toContain('你好');
    expect(vtt).not.toContain('\r');
  });

  it('VTT 原样返回（仅去 BOM）', () => {
    const vtt = '\uFEFFWEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi\n';
    expect(toWebVtt(vtt, 'movie.vtt')).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi\n');
  });

  it('扩展名大小写不敏感', () => {
    expect(toWebVtt('00:00:01,000 --> 00:00:02,000', 'A.SRT')).toContain('00:00:01.000');
  });
});
