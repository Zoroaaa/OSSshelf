/**
 * harness.ts — 路由集成测试夹具
 *
 * 复用 d1Shim 的真实迁移内存库，补一个带 list() 的内存 KV（权限缓存失效会用到），
 * 并提供会话注入、用户/文件插入、带 ExecutionContext 的请求封装。
 * 仅供 src/routes/*.integration.test.ts 使用，不进入生产构建。
 */
import { createD1Shim, createMigratedSqlite } from './d1Shim';
import { signJWT } from '../lib/crypto';
import type { Env } from '../types/env';

export const TEST_SECRET = 'integration-test-secret';
export const NOW = '2026-12-01T00:00:00.000Z';

interface MemoryKV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number }): Promise<{ keys: Array<{ name: string }>; list_complete: boolean }>;
  store: Map<string, string>;
}

function createMemoryKV(): MemoryKV {
  const store = new Map<string, string>();
  return {
    store,
    get: async (key) => store.get(key) ?? null,
    put: async (key, value) => void store.set(key, value),
    delete: async (key) => void store.delete(key),
    list: async ({ prefix = '', limit = 1000 } = {}) => ({
      keys: [...store.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit).map((name) => ({ name })),
      list_complete: true,
    }),
  };
}

export interface SeedUserOptions {
  role?: string;
  name?: string | null;
  passwordHash?: string;
}

export interface SeedFileOptions {
  parentId?: string | null;
  isFolder?: boolean;
  size?: number;
  deletedAt?: string | null;
  mimeType?: string | null;
}

export interface TestContext {
  sqlite: ReturnType<typeof createMigratedSqlite>;
  env: Env;
  kv: MemoryKV;
  ctx: ExecutionContext;
  /** 等待 handler 通过 waitUntil 投递的后台任务（通知/审计等） */
  settle: () => Promise<void>;
  run: (sql: string, ...params: unknown[]) => void;
  addUser: (id: string, options?: SeedUserOptions) => string;
  addFile: (id: string, userId: string, options?: SeedFileOptions) => string;
  tokenFor: (userId: string, role?: string, email?: string) => Promise<string>;
}

export function createTestContext(): TestContext {
  const sqlite = createMigratedSqlite();
  const kv = createMemoryKV();
  const env = {
    DB: createD1Shim(sqlite),
    KV: kv,
    JWT_SECRET: TEST_SECRET,
    ENVIRONMENT: 'test',
  } as unknown as Env;

  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (p: Promise<unknown>) => void pending.push(p),
    passThroughOnException: () => {},
  } as unknown as ExecutionContext;

  const run = (sql: string, ...params: unknown[]) => void sqlite.prepare(sql).run(...params);

  const addUser = (id: string, options: SeedUserOptions = {}) => {
    run(
      `INSERT INTO users (id, email, password_hash, name, role, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      `${id}@test.dev`,
      options.passwordHash ?? 'pbkdf2:1:00:00',
      options.name ?? null,
      options.role ?? 'user',
      NOW,
      NOW
    );
    return id;
  };

  const addFile = (id: string, userId: string, options: SeedFileOptions = {}) => {
    run(
      `INSERT INTO files (id, user_id, parent_id, name, path, size, r2_key, mime_type, is_folder, deleted_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      userId,
      options.parentId ?? null,
      `${id}.txt`,
      `/${id}.txt`,
      options.size ?? 0,
      `key-${id}`,
      options.mimeType ?? 'text/plain',
      options.isFolder ? 1 : 0,
      options.deletedAt ?? null,
      NOW,
      NOW
    );
    return id;
  };

  const tokenFor = async (userId: string, role = 'user', email?: string) => {
    const token = await signJWT({ userId, email: email ?? `${userId}@test.dev`, role }, TEST_SECRET);
    await kv.put(`session:${token}`, JSON.stringify({ userId }));
    return token;
  };

  const settle = async () => {
    while (pending.length > 0) {
      const batch = pending.splice(0, pending.length);
      await Promise.allSettled(batch);
    }
  };

  return { sqlite, env, kv, ctx, settle, run, addUser, addFile, tokenFor };
}

interface ApiBody {
  success: boolean;
  data?: unknown;
  error?: { code?: string; name?: string; message?: string; details?: unknown };
  pagination?: { page: number; limit: number; total: number; totalPages: number };
}

export interface ApiResult {
  status: number;
  body: ApiBody;
}

export async function apiCall(
  app: { request: (input: string, init?: RequestInit, env?: Env, ctx?: ExecutionContext) => Response | Promise<Response> },
  context: Pick<TestContext, 'env' | 'ctx'>,
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {}
): Promise<ApiResult> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  const res = await app.request(
    path,
    {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    },
    context.env,
    context.ctx
  );

  return { status: res.status, body: (await res.json()) as ApiBody };
}
