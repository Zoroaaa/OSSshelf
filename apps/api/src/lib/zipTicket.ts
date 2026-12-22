/**
 * zipTicket.ts — 批量 ZIP 下载的短时签名票据
 *
 * 浏览器原生下载（<a download> / 导航）无法携带 Authorization 头，
 * 而 Blob 下载会把整包缓冲进页面内存且受 axios 超时限制（几百 MB 必然失败）。
 * 票据放进 URL，不落库（避免 KV 最终一致性窗口）：
 *   - HMAC-SHA256 签名，密钥派生时加用途前缀，避免与 JWT 签名混用；
 *   - 绑定 userId 与所选条目 ID，过期时间 2 分钟；
 *   - 下载端只信签名内容，并按 userId 重新校验读权限。
 */

const TICKET_TTL_SECONDS = 120;

export interface ZipTicketPayload {
  userId: string;
  /** 原始勾选的条目 ID（文件夹在下载端递归展开） */
  fileIds: string[];
  /** 期望的 ZIP 名称（不含 .zip） */
  zipName: string;
  /** 过期时间（Unix 秒） */
  expiresAt: number;
}

function base64urlEncode(data: Uint8Array): string {
  return btoa(String.fromCharCode(...data))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64urlDecode(str: string): Uint8Array<ArrayBuffer> {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const buffer = new ArrayBuffer(raw.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes;
}

function importKey(secret: string): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  return crypto.subtle.importKey('raw', encoder.encode(`zip-ticket:${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}

export async function signZipTicket(
  payload: Omit<ZipTicketPayload, 'expiresAt'>,
  secret: string
): Promise<string> {
  const full: ZipTicketPayload = {
    ...payload,
    expiresAt: Math.floor(Date.now() / 1000) + TICKET_TTL_SECONDS,
  };
  const encoder = new TextEncoder();
  const body = base64urlEncode(encoder.encode(JSON.stringify(full)));
  const key = await importKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(body));
  return `${body}.${base64urlEncode(new Uint8Array(sig))}`;
}

/** 校验签名与过期时间；无效返回 null，不抛错 */
export async function verifyZipTicket(token: string, secret: string): Promise<ZipTicketPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;

  try {
    const encoder = new TextEncoder();
    const key = await importKey(secret);
    const valid = await crypto.subtle.verify('HMAC', key, base64urlDecode(parts[1]), encoder.encode(parts[0]));
    if (!valid) return null;

    const payload = JSON.parse(new TextDecoder().decode(base64urlDecode(parts[0]))) as Partial<ZipTicketPayload>;
    if (
      typeof payload.userId !== 'string' ||
      !Array.isArray(payload.fileIds) ||
      !payload.fileIds.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 64) ||
      payload.fileIds.length === 0 ||
      payload.fileIds.length > 100 ||
      typeof payload.zipName !== 'string' ||
      payload.zipName.length > 100 ||
      typeof payload.expiresAt !== 'number' ||
      payload.expiresAt < Math.floor(Date.now() / 1000)
    ) {
      return null;
    }

    return payload as ZipTicketPayload;
  } catch {
    return null;
  }
}
