/**
 * auth.ts
 * 认证中间件
 *
 * 功能:
 * - JWT令牌验证
 * - API Key 验证
 * - 用户身份注入
 *
 * 认证优先级:
 * 1. Authorization: Bearer <jwt>
 * 2. Authorization: ApiKey osk_live_xxxx
 * 3. X-API-Key: osk_live_xxxx header
 */

import type { MiddlewareHandler } from 'hono';
import { eq, and } from 'drizzle-orm';
import { verifyJWT } from '../lib/crypto';
import { getDb, apiKeys, users } from '../db';
import { logger } from '@osshelf/shared';
import type { Env, Variables, AppContext } from '../types/env';
import { AppError, throwAppError } from './error';

type AppEnv = { Bindings: Env; Variables: Variables };

export const authMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const authHeader = c.req.header('Authorization') || '';
  const xApiKey = c.req.header('X-API-Key');

  if (authHeader.startsWith('Bearer ')) {
    return await handleJwtAuth(c, next, authHeader.slice(7));
  }

  if (authHeader.startsWith('ApiKey ')) {
    return await handleApiKeyAuth(c, next, authHeader.slice(7));
  }

  if (xApiKey) {
    return await handleApiKeyAuth(c, next, xApiKey);
  }

  throwAppError('UNAUTHORIZED', '未提供认证令牌');
};

async function handleJwtAuth(c: AppContext, next: () => Promise<void>, token: string) {
  try {
    const decoded = await verifyJWT(token, c.env.JWT_SECRET);

    const session = await c.env.KV.get(`session:${token}`);
    if (!session) {
      throwAppError('SESSION_EXPIRED', '会话已过期，请重新登录');
    }

    const db = getDb(c.env.DB);
    const user = await db.select().from(users).where(eq(users.id, decoded.userId)).get();

    if (!user) {
      throwAppError('USER_NOT_FOUND', '用户不存在');
    }

    if (user.passwordChangedAt && decoded.iat) {
      const passwordChangedAt = new Date(user.passwordChangedAt).getTime() / 1000;
      if (passwordChangedAt > decoded.iat) {
        await c.env.KV.delete(`session:${token}`);
        throwAppError('TOKEN_EXPIRED', '密码已更改，请重新登录');
      }
    }

    c.set('userId', decoded.userId);
    c.set('user', { id: decoded.userId, email: decoded.email, role: decoded.role });
    c.set('authType', 'jwt');

    await next();
  } catch (error) {
    // 业务错误（会话过期/用户不存在等）必须原样抛出，不能被这里的兜底改写成 TOKEN_INVALID
    if (error instanceof AppError) throw error;
    throwAppError('TOKEN_INVALID', '令牌无效或已过期');
  }
}

async function handleApiKeyAuth(c: AppContext, next: () => Promise<void>, apiKey: string) {
  if (!apiKey.startsWith('osk_live_')) {
    throwAppError('TOKEN_INVALID', '无效的 API Key 格式');
  }

  try {
    const keyHash = await sha256(apiKey);
    const db = getDb(c.env.DB);

    const keyRecord = await db
      .select({
        id: apiKeys.id,
        userId: apiKeys.userId,
        scopes: apiKeys.scopes,
        expiresAt: apiKeys.expiresAt,
        isActive: apiKeys.isActive,
      })
      .from(apiKeys)
      .where(and(eq(apiKeys.keyHash, keyHash), eq(apiKeys.isActive, true)))
      .get();

    if (!keyRecord) {
      throwAppError('TOKEN_INVALID', 'API Key 无效或已被撤销');
    }

    if (keyRecord.expiresAt) {
      const expiresAt = new Date(keyRecord.expiresAt);
      if (expiresAt < new Date()) {
        throwAppError('TOKEN_EXPIRED', 'API Key 已过期');
      }
    }

    const user = await db.select().from(users).where(eq(users.id, keyRecord.userId)).get();
    if (!user) {
      throwAppError('USER_NOT_FOUND', '用户不存在');
    }

    const now = new Date().toISOString();
    await db.update(apiKeys).set({ lastUsedAt: now }).where(eq(apiKeys.id, keyRecord.id));

    c.set('userId', keyRecord.userId);
    c.set('user', { id: user.id, email: user.email, role: user.role });
    c.set('authType', 'apiKey');
    c.set('apiKeyId', keyRecord.id);
    c.set('apiKeyScopes', JSON.parse(keyRecord.scopes));

    await next();
  } catch (error) {
    if (error instanceof AppError) throw error;
    logger.error('AUTH', 'API Key验证失败', {}, error);
    throwAppError('TOKEN_INVALID', 'API Key 验证失败');
  }
}
/**
 * API Key 可用的权限作用域。
 * 注意：JWT 登录用户不受这些 scope 限制（scope 只约束 API Key）。
 */
export type ApiKeyScope =
  | 'files:read'
  | 'files:write'
  | 'shares:read'
  | 'shares:write'
  | 'buckets:read'
  | 'api_keys:read';

/**
 * 按 HTTP 方法对 API Key 做 scope 校验：
 * - 读请求（GET/HEAD/OPTIONS）需要 readScope
 * - 写请求需要 writeScope
 * - 持有 writeScope 的 Key 也允许读
 *
 * JWT 身份直接放行，保持原有登录态行为不变。
 */
export function requireApiKeyScope(readScope: ApiKeyScope, writeScope: ApiKeyScope): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.get('authType') !== 'apiKey') {
      await next();
      return;
    }

    const scopes = (c.get('apiKeyScopes') as string[] | undefined) ?? [];
    const method = c.req.method.toUpperCase();
    const isRead = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
    const required = isRead ? readScope : writeScope;

    if (!scopes.includes(required) && !scopes.includes(writeScope)) {
      throwAppError('FORBIDDEN', `API Key 缺少所需权限: ${required}`);
    }

    await next();
  };
}

/**
 * 拒绝 API Key 身份访问（仅允许登录令牌）。
 * 用于 API Key 自助管理、权限/团队等尚未定义 scope 的敏感接口，
 * 防止低权限 Key 通过这些接口提权。
 */
export function denyApiKeyAuth(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.get('authType') === 'apiKey') {
      throwAppError('FORBIDDEN', '该接口不支持 API Key 认证，请使用登录令牌');
    }
    await next();
  };
}

/**
 * 管理员校验（以数据库中的角色为准，避免 JWT 内角色过期）。
 * 用于系统级配置、全局快照等仅管理员可操作的接口。
 */
export function requireAdmin(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const userId = c.get('userId');
    if (!userId) {
      throwAppError('UNAUTHORIZED', '未认证');
    }

    const db = getDb(c.env.DB);
    const user = await db.select().from(users).where(eq(users.id, userId)).get();

    if (!user || user.role !== 'admin') {
      throwAppError('ADMIN_REQUIRED');
    }

    c.set('user', { id: user.id, email: user.email, role: user.role });
    await next();
  };
}

async function sha256(input: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(input);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}
