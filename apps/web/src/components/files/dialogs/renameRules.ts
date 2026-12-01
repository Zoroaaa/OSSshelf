/**
 * renameRules.ts
 * 规则重命名的纯函数，供 BatchRenameRulesDialog 与单元测试共用。
 */

export interface RenameRuleTarget {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export function splitName(name: string) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { base: name, ext: '' };
  return { base: name.slice(0, dot), ext: name.slice(dot) };
}

export function formatDateByPattern(date: Date, pattern: string) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return pattern
    .replace(/YYYY/g, String(date.getFullYear()))
    .replace(/MM/g, pad(date.getMonth() + 1))
    .replace(/DD/g, pad(date.getDate()))
    .replace(/HH/g, pad(date.getHours()))
    .replace(/mm/g, pad(date.getMinutes()))
    .replace(/ss/g, pad(date.getSeconds()));
}

export function buildSequenceName(base: string, ext: string, index: number, start: number, digits: number) {
  const seq = String(start + index).padStart(Math.max(1, digits), '0');
  return `${base}${seq}${ext}`;
}

export function applyRegex(base: string, pattern: string, replacement: string) {
  if (!pattern) return base;
  try {
    return base.replace(new RegExp(pattern, 'g'), replacement);
  } catch {
    return base;
  }
}

export function isValidRegex(pattern: string) {
  if (!pattern) return true;
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

/** 规则生成的新文件名统一在这里校验，避免前端循环里各写一份。 */
export function validateNames(names: string[]): string {
  for (const name of names) {
    if (!name.trim()) return '存在空文件名';
    if (name.length > 255) return '存在超过 255 个字符的文件名';
    if (/[/\\]/.test(name)) return '文件名不能包含 / 或 \\';
  }
  return '';
}
