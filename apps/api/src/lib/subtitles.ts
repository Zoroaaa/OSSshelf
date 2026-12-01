/**
 * subtitles.ts
 * 字幕侧车文件的格式归一：SRT 在浏览器 <track> 里不可直接使用，需要转成 WebVTT。
 */

/** 把 SRT 文本转成 WebVTT；已经是 VTT 的内容原样返回。 */
export function toWebVtt(content: string, fileName: string): string {
  const isSrt = /\.srt$/i.test(fileName);
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!isSrt) return normalized;
  return (
    'WEBVTT\n\n' +
    normalized.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')
  );
}
