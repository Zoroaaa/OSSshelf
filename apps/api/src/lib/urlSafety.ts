/**
 * urlSafety.ts — 外链 SSRF 安全校验
 *
 * 统一用于 Webhook 目标地址与离线下载源地址，强制 http/https 协议，
 * 并拦截 localhost、IPv4 私有/保留段以及 IPv6 回环/ULA/Link-local/IPv4-mapped 地址。
 */

function isPrivateIpv4(parts: number[]): boolean {
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a >= 224) return true; // 组播与保留地址
  return false;
}

export function isPrivateOrUnsafeUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return true;
    }

    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!hostname) return true;

    if (
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal')
    ) {
      return true;
    }

    // IPv4 字面量
    const ipv4Parts = hostname.split('.').map(Number);
    if (ipv4Parts.length === 4 && !ipv4Parts.some(Number.isNaN)) {
      return isPrivateIpv4(ipv4Parts);
    }

    // IPv6 保留地址与 IPv4-mapped (::ffff:a.b.c.d)
    if (hostname.includes(':')) {
      if (hostname === '::' || hostname === '::1') return true;
      const normalized = hostname.split('%')[0] ?? hostname;
      if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // fc00::/7 ULA
      if (/^fe[89ab][0-9a-f]:/i.test(normalized) || /^fe[89ab][0-9a-f]$/i.test(normalized)) return true; // fe80::/10
      const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(normalized);
      if (v4Mapped?.[1]) {
        return isPrivateIpv4(v4Mapped[1].split('.').map(Number));
      }
      // 十六进制压缩 IPv4-mapped（URL 解析器常将 ::ffff:127.0.0.1 规范化为 ::ffff:7f00:1）
      const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(normalized);
      if (hexMapped && hexMapped[1] && hexMapped[2]) {
        const hi = parseInt(hexMapped[1], 16);
        const lo = parseInt(hexMapped[2], 16);
        return isPrivateIpv4([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
      }
    }

    return false;
  } catch {
    return true;
  }
}

export function isSafeExternalUrl(rawUrl: string): boolean {
  return !isPrivateOrUnsafeUrl(rawUrl);
}
