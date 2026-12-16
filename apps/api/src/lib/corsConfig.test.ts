/**
 * corsConfig.test.ts — 跨域白名单配置解析、KV 覆盖与缓存失效
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../types/env';
import {
  CORS_ORIGINS_KV_KEY,
  DEFAULT_LOCAL_ORIGINS,
  getCorsConfig,
  invalidateCorsConfigCache,
  isOriginAllowed,
  normalizeCorsOrigin,
  parseCorsOriginList,
  resetCorsConfig,
  saveCorsConfig,
} from './corsConfig';

function createKv(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const kv = {
    store,
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => void store.set(key, value),
    delete: async (key: string) => void store.delete(key),
  };
  return { kv: kv as unknown as KVNamespace, store };
}

function createEnv(kv: KVNamespace, corsOrigins?: string): Env {
  return { KV: kv, CORS_ORIGINS: corsOrigins } as unknown as Env;
}

beforeEach(() => {
  invalidateCorsConfigCache();
});

describe('parseCorsOriginList', () => {
  it('按逗号拆分、去空去重并 trim', () => {
    expect(parseCorsOriginList(' https://a.com , ,https://a.com,https://b.com ')).toEqual([
      'https://a.com',
      'https://b.com',
    ]);
    expect(parseCorsOriginList('')).toEqual([]);
    expect(parseCorsOriginList(undefined)).toEqual([]);
  });
});

describe('normalizeCorsOrigin', () => {
  it('接受合法 Origin 并规范化（去尾斜杠、默认端口、大小写）', () => {
    expect(normalizeCorsOrigin('https://app.example.com')).toBe('https://app.example.com');
    expect(normalizeCorsOrigin('https://app.example.com/')).toBe('https://app.example.com');
    expect(normalizeCorsOrigin('https://App.Example.com:443')).toBe('https://app.example.com');
    expect(normalizeCorsOrigin('http://localhost:5174')).toBe('http://localhost:5174');
  });

  it('拒绝带路径/查询/hash/凭证/通配符/非 http(s) 的值', () => {
    expect(normalizeCorsOrigin('https://app.example.com/path')).toBeNull();
    expect(normalizeCorsOrigin('https://app.example.com?x=1')).toBeNull();
    expect(normalizeCorsOrigin('https://app.example.com#hash')).toBeNull();
    expect(normalizeCorsOrigin('https://user:pass@app.example.com')).toBeNull();
    expect(normalizeCorsOrigin('*')).toBeNull();
    expect(normalizeCorsOrigin('ftp://app.example.com')).toBeNull();
    expect(normalizeCorsOrigin('not-a-url')).toBeNull();
  });
});

describe('getCorsConfig', () => {
  it('KV 无配置时回退环境变量，并把本地开发来源单独列出', async () => {
    const { kv } = createKv();
    const config = await getCorsConfig(createEnv(kv, 'https://env.example.com,https://env2.example.com'));
    expect(config).toEqual({
      origins: ['https://env.example.com', 'https://env2.example.com'],
      source: 'env',
      envOrigins: ['https://env.example.com', 'https://env2.example.com'],
      defaultOrigins: [...DEFAULT_LOCAL_ORIGINS],
    });
  });

  it('KV 覆盖环境变量，fresh 强制穿透缓存，保存/重置后立即失效缓存', async () => {
    const { kv, store } = createKv();
    const env = createEnv(kv, 'https://env.example.com');

    expect((await getCorsConfig(env)).origins).toEqual(['https://env.example.com']);

    // 外部写入 KV 后，普通读取命中 30s 缓存；fresh 读取拿到新值
    store.set(CORS_ORIGINS_KV_KEY, JSON.stringify(['https://kv.example.com']));
    expect((await getCorsConfig(env)).origins).toEqual(['https://env.example.com']);
    expect((await getCorsConfig(env, { fresh: true })).origins).toEqual(['https://kv.example.com']);

    await saveCorsConfig(kv, ['https://saved.example.com']);
    const saved = await getCorsConfig(env);
    expect(saved.origins).toEqual(['https://saved.example.com']);
    expect(saved.source).toBe('kv');

    await resetCorsConfig(kv);
    const reset = await getCorsConfig(env);
    expect(reset.origins).toEqual(['https://env.example.com']);
    expect(reset.source).toBe('env');
  });

  it('KV 内容损坏时回退环境变量而不是锁死跨域', async () => {
    const { kv } = createKv({ [CORS_ORIGINS_KV_KEY]: '{bad json' });
    const config = await getCorsConfig(createEnv(kv, 'https://env.example.com'));
    expect(config.origins).toEqual(['https://env.example.com']);
    expect(config.source).toBe('env');
  });
});

describe('isOriginAllowed', () => {
  it('本地默认来源始终放行，其余仅精确匹配配置来源', () => {
    const config = { origins: ['https://app.example.com'] };
    expect(isOriginAllowed('http://localhost:3000', config)).toBe(true);
    expect(isOriginAllowed('https://app.example.com', config)).toBe(true);
    expect(isOriginAllowed('https://evil.example.com', config)).toBe(false);
    expect(isOriginAllowed('https://app.example.com.evil.com', config)).toBe(false);
  });
});
