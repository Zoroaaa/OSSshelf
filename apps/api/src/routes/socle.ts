/**
 * socle.ts — Socle 客户端管理后台接口
 *
 * 约束：
 * - 仅管理员可访问：先经 authMiddleware，再要求 admin 角色；
 * - 声明式组件包安装 / 更新 / 卸载写审计日志；
 * - 响应统一 { success, data }，供远程管理组件通过同源 Bearer 调用。
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { Env, Variables } from '../types/env';
import { authMiddleware, requireAdmin } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { createAuditLog, getClientIp, getUserAgent } from '../lib/audit';
import {
  buildSocleOverview,
  getSocleManagerInfo,
  installSoclePackage,
  syncSocleDeclarativePackages,
  uninstallSoclePackage,
  updateSoclePackage,
} from '../lib/ai/socleManager';

const app = new Hono<{ Bindings: Env; Variables: Variables }>();
app.use('/*', authMiddleware);
app.use('/*', requireAdmin());

const packageBodySchema = z.object({
  name: z.string().min(1).max(214),
  version: z.string().min(1).max(64).optional(),
});

async function parseBody<T>(c: Context<{ Bindings: Env; Variables: Variables }>, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new AppError('VALIDATION_ERROR', { message: '请求体必须是合法 JSON' });
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', { message: parsed.error.issues[0]?.message ?? '参数校验失败' });
  }
  return parsed.data;
}

app.get('/manager', async (c) => {
  return c.json({ success: true, data: await getSocleManagerInfo(c.env) });
});

app.get('/overview', async (c) => {
  return c.json({ success: true, data: await buildSocleOverview(c.env) });
});

app.post('/sync', async (c) => {
  const result = await syncSocleDeclarativePackages(c.env);
  if (result.sync.updated > 0) {
    await createAuditLog({
      env: c.env,
      userId: c.get('userId') ?? null,
      action: 'socle.package_sync',
      resourceType: 'socle_package',
      resourceId: 'declarative',
      details: {
        updated: result.sync.items
          .filter(item => item.status === 'updated')
          .map(item => `${item.name}@${item.toVersion ?? ''}`),
        failed: result.sync.failed,
        skipped: result.sync.skipped,
      },
      ipAddress: getClientIp(c),
      userAgent: getUserAgent(c),
    });
  }
  return c.json({ success: true, data: result });
});

app.post('/packages/install', async (c) => {
  const body = await parseBody(c, packageBodySchema);
  const overview = await installSoclePackage(c.env, body);
  await createAuditLog({
    env: c.env,
    userId: c.get('userId') ?? null,
    action: 'socle.package_install',
    resourceType: 'socle_package',
    resourceId: body.name,
    details: { version: body.version ?? 'latest' },
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });
  return c.json({ success: true, data: overview });
});

app.post('/packages/update', async (c) => {
  const body = await parseBody(c, packageBodySchema);
  const overview = await updateSoclePackage(c.env, body);
  await createAuditLog({
    env: c.env,
    userId: c.get('userId') ?? null,
    action: 'socle.package_update',
    resourceType: 'socle_package',
    resourceId: body.name,
    details: { version: body.version ?? 'latest' },
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });
  return c.json({ success: true, data: overview });
});

app.delete('/packages', async (c) => {
  const name = (c.req.query('name') ?? '').trim();
  if (!name || name.length > 214) {
    throw new AppError('VALIDATION_ERROR', { message: '缺少或无效的 name 参数' });
  }
  const overview = await uninstallSoclePackage(c.env, name);
  await createAuditLog({
    env: c.env,
    userId: c.get('userId') ?? null,
    action: 'socle.package_uninstall',
    resourceType: 'socle_package',
    resourceId: name,
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });
  return c.json({ success: true, data: overview });
});

export default app;
