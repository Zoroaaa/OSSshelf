/**
 * corsConfig.ts — 跨域来源白名单配置（后台 KV 覆盖 + 环境变量兜底）
 *
 * - 管理后台保存后写 KV `admin:cors_origins` 并优先生效；KV 不存在时读取 `CORS_ORIGINS` 环境变量。
 * - 本地开发来源始终放行，不占后台配置项；所有来源均按 Origin 精确匹配，不做通配符。
 * - 中间件读取走 isolate 内存短缓存（10s），后台保存/重置时主动失效；管理端查询强制穿透缓存。
 */
import { logger } from '@osshelf/shared';
import type { Env } from '../types/env';

export const CORS_ORIGINS_KV_KEY = 'admin:cors_origins';

/** 本地开发默认放行来源（与历史行为保持一致，后台不可移除） */
export const DEFAULT_LOCAL_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173',
];

const CACHE_TTL_MS = 10_000;

interface CorsCacheEntry {
  kv: KVNamespace;
  /** null 表示 KV 中无覆盖配置（回退环境变量） */
  origins: string[] | null;
  expiresAt: number;
}

let cache: CorsCacheEntry | null = null;

export interface CorsConfigSnapshot {
  /** 当前生效的自定义白名单（KV 覆盖值或环境变量值） */
  origins: string[];
  /** 配置来源：kv = 管理后台保存，env = 环境变量 CORS_ORIGINS */
  source: 'kv' | 'env';
  envOrigins: string[];
  /** 始终放行的本地开发来源，只读展示 */
  defaultOrigins: string[];
}

/** 拆分逗号分隔的来源列表，去空去重 */
export function parseCorsOriginList(raw: string | undefined | null): string[] {
  if (!raw) return [];
  const list = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return [...new Set(list)];
}

/**
 * 规范化并校验单个来源：仅接受 http(s)://host[:port]（允许末尾单个 `/`，自动去掉）。
 * 拒绝路径、查询串、hash、凭证信息与通配符，避免配置了永远匹配不到浏览器 Origin 的字符串。
 */
export function normalizeCorsOrigin(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    if (url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function isOriginAllowed(origin: string, config: Pick<CorsConfigSnapshot, 'origins'>): boolean {
  if (DEFAULT_LOCAL_ORIGINS.includes(origin)) return true;
  return config.origins.includes(origin);
}

async function readKvOverride(env: Env, fresh: boolean): Promise<string[] | null> {
  const kv = env.KV;
  if (!kv) return null;

  const now = Date.now();
  if (!fresh && cache && cache.kv === kv && now < cache.expiresAt) {
    return cache.origins;
  }

  let origins: string[] | null = null;
  try {
    const raw = await kv.get(CORS_ORIGINS_KV_KEY);
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
        origins = parsed as string[];
      } else {
        // 非法结构按未配置处理，回退环境变量，避免脏 KV 把整站跨域锁死
        logger.warn('CORS', '后台跨域配置格式无效，回退环境变量 CORS_ORIGINS', { key: CORS_ORIGINS_KV_KEY });
        origins = null;
      }
    }
  } catch (error) {
    logger.warn('CORS', '读取后台跨域配置失败，回退环境变量 CORS_ORIGINS', {}, error);
    origins = null;
  }

  cache = { kv, origins, expiresAt: now + CACHE_TTL_MS };
  return origins;
}

export async function getCorsConfig(env: Env, options: { fresh?: boolean } = {}): Promise<CorsConfigSnapshot> {
  const envOrigins = parseCorsOriginList(env.CORS_ORIGINS);
  const kvOrigins = await readKvOverride(env, Boolean(options.fresh));
  return {
    origins: kvOrigins ?? envOrigins,
    source: kvOrigins === null ? 'env' : 'kv',
    envOrigins,
    defaultOrigins: [...DEFAULT_LOCAL_ORIGINS],
  };
}

export async function saveCorsConfig(kv: KVNamespace, origins: string[]): Promise<void> {
  await kv.put(CORS_ORIGINS_KV_KEY, JSON.stringify(origins));
  cache = null;
}

export async function resetCorsConfig(kv: KVNamespace): Promise<void> {
  await kv.delete(CORS_ORIGINS_KV_KEY);
  cache = null;
}

/** 供测试或外部配置变更时主动失效 */
export function invalidateCorsConfigCache(): void {
  cache = null;
}
