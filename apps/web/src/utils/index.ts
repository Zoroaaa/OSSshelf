/**
 * index.ts
 * 工具函数集合
 *
 * 功能:
 * - 类名合并（cn）
 * - 字节格式化
 * - 日期格式化
 * - 错误消息提取
 */

import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatBytes(bytes: number, decimals = 2): string {
  if (bytes === 0) return '0 Bytes';

  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];

  const i = Math.floor(Math.log(bytes) / Math.log(k));

  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
}

export function formatDate(date: string | Date | undefined | null): string {
  if (!date) return '—';
  let d: Date;
  if (typeof date === 'string') {
    // 处理不带时区信息的时间字符串
    // SQLite CURRENT_TIMESTAMP 返回 UTC 时间但不带 Z 后缀
    // 例如: "2024-01-01 12:00:00" 应该被解析为 UTC 时间
    let normalized = date;
    if (!date.endsWith('Z') && !date.includes('+') && !date.includes('GMT')) {
      // ISO 格式但无 Z 后缀，或 SQLite 格式，假设为 UTC 时间
      normalized = date.replace(' ', 'T') + 'Z';
    }
    d = new Date(normalized);
  } else {
    d = date;
  }
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * HTTP 状态码 → 中文动作建议。
 * 仅在响应没有后端错误体时兜底，避免把 axios/网关英文直接展示给用户。
 */
const STATUS_MESSAGES: Record<number, string> = {
  400: '请求参数有误，请检查后重试',
  401: '登录已过期，请重新登录',
  403: '没有权限执行此操作',
  404: '目标不存在或已被删除',
  408: '请求超时，请稍后重试',
  409: '名称或状态冲突，请修改后重试',
  413: '文件过大，请压缩或分片后重试',
  429: '操作过于频繁，请稍后重试',
  500: '服务器开小差了，请稍后重试',
  502: '服务暂时不可用，请稍后重试',
  503: '服务暂时不可用，请稍后重试',
  504: '服务响应超时，请稍后重试',
};

export function getErrorMessage(error: unknown, fallback = '操作失败'): string {
  const err = error as any;
  const backendMessage = err?.response?.data?.error?.message || err?.response?.data?.message;
  if (backendMessage) return backendMessage;

  const status = err?.response?.status as number | undefined;
  if (status) {
    const message = STATUS_MESSAGES[status];
    if (message) return message;
    if (status >= 500) return STATUS_MESSAGES[500] ?? '服务器开小差了，请稍后重试';
  }

  // 超时与断网没有 response，只能按 axios 错误码判定
  const code = err?.code as string | undefined;
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT') return '网络较慢，请求超时，请稍后重试';
  if (code === 'ERR_NETWORK' || code === 'ERR_CONNECTION_REFUSED') return '网络连接失败，请检查网络后重试';

  return err?.message || fallback;
}

/**
 * 复制文本到剪贴板。
 * 非安全上下文（http）或权限被拒时 navigator.clipboard 会直接抛错，
 * 此时回退到 textarea + execCommand，保证复制动作有确定结果，避免静默失败。
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 继续走回退方案
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/**
 * 以固定并发上限执行异步任务。
 * 用于上传等多文件场景，避免一次性并发全部请求导致内存与带宽打满。
 */
export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;

  const workers = Math.min(Math.max(1, limit), items.length);
  let cursor = 0;

  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (;;) {
        const index = cursor++;
        if (index >= items.length) return;
        await task(items[index] as T, index);
      }
    })
  );
}

export function decodeFileName(name: string): string {
  if (!name) return name;
  try {
    const decoded = decodeURIComponent(name);
    if (decoded !== name && !decoded.includes('%')) {
      return decoded;
    }
    return name;
  } catch {
    return name;
  }
}
