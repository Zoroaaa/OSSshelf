/**
 * renameRules.test.ts
 * 规则重命名的纯函数测试：序号、正则、日期与非法名称校验。
 */
import { describe, expect, it } from 'vitest';
import {
  splitName,
  formatDateByPattern,
  buildSequenceName,
  applyRegex,
  isValidRegex,
  validateNames,
} from './renameRules';

describe('splitName', () => {
  it('拆分主名与扩展名', () => {
    expect(splitName('photo.JPG')).toEqual({ base: 'photo', ext: '.JPG' });
    expect(splitName('archive.tar.gz')).toEqual({ base: 'archive.tar', ext: '.gz' });
    expect(splitName('README')).toEqual({ base: 'README', ext: '' });
    expect(splitName('.env')).toEqual({ base: '.env', ext: '' });
  });
});

describe('buildSequenceName', () => {
  it('按起始值与位数补零', () => {
    expect(buildSequenceName('IMG_', '.jpg', 0, 1, 3)).toBe('IMG_001.jpg');
    expect(buildSequenceName('', '', 4, 10, 2)).toBe('14');
  });
});

describe('applyRegex', () => {
  it('全局替换捕获组', () => {
    expect(applyRegex('IMG_1234', '^IMG_(\\d+)', '照片_$1')).toBe('照片_1234');
  });

  it('非法正则返回原文而不是抛错', () => {
    expect(applyRegex('abc', '[', 'x')).toBe('abc');
  });

  it('isValidRegex 能识别非法表达式', () => {
    expect(isValidRegex('^a+$')).toBe(true);
    expect(isValidRegex('[')).toBe(false);
    expect(isValidRegex('')).toBe(true);
  });
});

describe('formatDateByPattern', () => {
  it('替换日期时间占位符', () => {
    const date = new Date(2026, 0, 2, 3, 4, 5);
    expect(formatDateByPattern(date, 'YYYY-MM-DD HH:mm:ss')).toBe('2026-01-02 03:04:05');
  });
});

describe('validateNames', () => {
  it('拒绝空名、超长与路径分隔符', () => {
    expect(validateNames(['ok.txt'])).toBe('');
    expect(validateNames(['  '])).toBe('存在空文件名');
    expect(validateNames(['a'.repeat(256)])).toBe('存在超过 255 个字符的文件名');
    expect(validateNames(['a/b.txt'])).toBe('文件名不能包含 / 或 \\');
  });
});
