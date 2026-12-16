/**
 * admin.ts
 * 管理员路由
 *
 * 功能:
 * - 用户管理（列表、查询、禁用、删除）
 * - 注册配置管理
 * - 邀请码管理
 * - 系统统计与审计日志
 *
 * 所有接口需要管理员权限
 */

import { Hono } from 'hono';
import { eq, and, isNull, desc, sql, gte, lte, lt, inArray } from 'drizzle-orm';
import {
  getDb,
  users,
  files,
  storageBuckets,
  auditLogs,
  aiChatSessions,
  aiChatMessages,
  aiUsageEvents,
  aiMemories,
} from '../db';
import { authMiddleware, denyApiKeyAuth } from '../middleware/auth';
import { logger } from '@osshelf/shared';
import { AppError, throwAppError } from '../middleware/error';
import type { Env, Variables } from '../types/env';
import { z } from 'zod';
import { hashPassword } from '../lib/crypto';
import { createAuditLog, getClientIp, getUserAgent } from '../lib/audit';
import { purgeUser } from '../lib/accountDeletion';
import { getRegConfig, type RegConfig } from '../lib/utils';
import { getCorsConfig, saveCorsConfig, resetCorsConfig, normalizeCorsOrigin } from '../lib/corsConfig';
import { sendNotification } from '../lib/notificationUtils';

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

app.use('*', authMiddleware);
app.use('*', denyApiKeyAuth());

app.use('*', async (c, next) => {
  const userId = c.get('userId');
  if (!userId) {
    throwAppError('UNAUTHORIZED');
  }
  const db = getDb(c.env.DB);
  const user = await db.select().from(users).where(eq(users.id, userId!)).get();
  if (!user || user.role !== 'admin') {
    throwAppError('ADMIN_REQUIRED');
  }
  c.set('user', { id: user.id, email: user.email, role: user.role });
  await next();
});

const patchUserSchema = z
  .object({
    name: z.string().max(100).optional(),
    role: z.enum(['admin', 'user']).optional(),
    storageQuota: z.number().int().min(0).nullable().optional(),
    newPassword: z.string().min(6).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: '至少提供一个更新字段' });

const registrationSchema = z.object({
  open: z.boolean().optional(),
  requireInviteCode: z.boolean().optional(),
});

const INVITE_PREFIX = 'admin:invite:';
const REG_CONFIG_KEY = 'admin:registration_config';

app.get('/users', async (c) => {
  const db = getDb(c.env.DB);

  // 原实现按用户逐个查 files / storageBuckets（N+1）：1000 用户时单请求 2000+ 次 D1 查询。
  // 改为两条聚合查询后内存拼接，查询次数与用户规模无关。
  const [allUsers, fileStats, bucketStats] = await Promise.all([
    db.select().from(users).all(),
    db
      .select({
        userId: files.userId,
        storageUsed: sql<number>`COALESCE(SUM(CASE WHEN ${files.isFolder} = 0 THEN ${files.size} ELSE 0 END), 0)`,
        fileCount: sql<number>`COALESCE(SUM(CASE WHEN ${files.isFolder} = 0 THEN 1 ELSE 0 END), 0)`,
      })
      .from(files)
      .where(isNull(files.deletedAt))
      .groupBy(files.userId)
      .all(),
    db
      .select({ userId: storageBuckets.userId, bucketCount: sql<number>`COUNT(*)` })
      .from(storageBuckets)
      .where(eq(storageBuckets.isActive, true))
      .groupBy(storageBuckets.userId)
      .all(),
  ]);

  const fileStatsMap = new Map(fileStats.map((s) => [s.userId, s]));
  const bucketStatsMap = new Map(bucketStats.map((s) => [s.userId, s.bucketCount]));

  const enriched = allUsers.map((u) => {
    const stats = fileStatsMap.get(u.id);
    return {
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      storageQuota: u.storageQuota,
      storageUsed: stats?.storageUsed ?? 0,
      fileCount: stats?.fileCount ?? 0,
      bucketCount: bucketStatsMap.get(u.id) ?? 0,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
    };
  });

  return c.json({ success: true, data: enriched });
});

// ── GET /api/admin/users/:id ──────────────────────────────────────────────

app.get('/users/:id', async (c) => {
  const id = c.req.param('id');
  const db = getDb(c.env.DB);
  const user = await db.select().from(users).where(eq(users.id, id)).get();
  if (!user) throwAppError('USER_NOT_FOUND');
  const { passwordHash: _pw, totpSecret: _totp, ...safe } = user;
  void _pw; // intentionally extracted to exclude from response
  void _totp;
  return c.json({ success: true, data: safe });
});

// ── PATCH /api/admin/users/:id ────────────────────────────────────────────

app.patch('/users/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json();
  const result = patchUserSchema.safeParse(body);
  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const db = getDb(c.env.DB);
  const user = await db.select().from(users).where(eq(users.id, id)).get();
  if (!user) throwAppError('USER_NOT_FOUND');

  const now = new Date().toISOString();
  const updateData: Record<string, unknown> = { updatedAt: now };

  const { name, role, storageQuota, newPassword } = result.data;
  if (name !== undefined) updateData.name = name;
  if (role !== undefined) updateData.role = role;
  if (storageQuota !== undefined) updateData.storageQuota = storageQuota;
  if (newPassword) updateData.passwordHash = await hashPassword(newPassword);

  await db.update(users).set(updateData).where(eq(users.id, id));

  await createAuditLog({
    env: c.env,
    userId: c.get('userId'),
    action: 'user.update',
    resourceType: 'user',
    resourceId: id,
    details: { name: name !== undefined, role, storageQuota, passwordReset: !!newPassword },
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });

  return c.json({ success: true, data: { message: '用户已更新' } });
});

// ── DELETE /api/admin/users/:id ───────────────────────────────────────────

app.delete('/users/:id', async (c) => {
  const adminId = c.get('userId')!;
  const id = c.req.param('id');

  if (id === adminId) {
    throwAppError('VALIDATION_ERROR', '不能删除自己的账户');
  }

  const db = getDb(c.env.DB);
  const user = await db.select().from(users).where(eq(users.id, id)).get();
  if (!user) throwAppError('USER_NOT_FOUND');

  // CASCADE 只覆盖声明了 ON DELETE 的列；其余引用由 purgeUser 逐项清理。
  await purgeUser(c.env, id);

  await createAuditLog({
    env: c.env,
    userId: c.get('userId'),
    action: 'user.delete',
    resourceType: 'user',
    resourceId: id,
    details: { targetEmail: user.email, targetName: user.name },
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });

  return c.json({ success: true, data: { message: '用户已删除' } });
});

// ── GET /api/admin/registration ───────────────────────────────────────────

app.get('/registration', async (c) => {
  const config = await getRegConfig(c.env.KV);

  // List active invite codes
  const list = await c.env.KV.list({ prefix: INVITE_PREFIX });
  const codes = await Promise.all(
    list.keys.map(async ({ name }) => {
      const raw = await c.env.KV.get(name);
      const code = name.replace(INVITE_PREFIX, '');
      try {
        const meta = raw ? JSON.parse(raw) : {};
        return { code, ...meta };
      } catch {
        return { code, usedBy: null, createdAt: null };
      }
    })
  );

  return c.json({ success: true, data: { ...config, inviteCodes: codes } });
});

// ── PUT /api/admin/registration ───────────────────────────────────────────

app.put('/registration', async (c) => {
  const body = await c.req.json();
  const result = registrationSchema.safeParse(body);
  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const current = await getRegConfig(c.env.KV);
  const updated: RegConfig = { ...current, ...result.data };
  await c.env.KV.put(REG_CONFIG_KEY, JSON.stringify(updated));

  await createAuditLog({
    env: c.env,
    userId: c.get('userId'),
    action: 'admin.config_change',
    resourceType: 'registration',
    details: { before: current, after: updated },
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });

  const adminId = c.get('userId')!;

  if (current.open !== updated.open) {
    sendNotification(c, {
      userId: adminId,
      type: updated.open ? 'registration_opened' : 'registration_closed',
      title: updated.open ? '注册已开放' : '注册已关闭',
      body: updated.open ? '系统已开放新用户注册' : '系统已关闭新用户注册',
      data: { changedBy: adminId },
    });
  }

  if (current.requireInviteCode !== updated.requireInviteCode) {
    sendNotification(c, {
      userId: adminId,
      type: updated.requireInviteCode ? 'invite_registration_opened' : 'invite_registration_closed',
      title: updated.requireInviteCode ? '邀请码注册已开放' : '邀请码注册已关闭',
      body: updated.requireInviteCode ? '系统已开放邀请码注册' : '系统已关闭邀请码注册',
      data: { changedBy: adminId },
    });
  }

  return c.json({ success: true, data: updated });
});

// ── POST /api/admin/registration/codes ────────────────────────────────────

app.post('/registration/codes', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const count = Math.max(1, Math.min(50, Number(body.count) || 1));

  const codes: string[] = [];
  const now = new Date().toISOString();

  for (let i = 0; i < count; i++) {
    const code = generateInviteCode();
    await c.env.KV.put(`${INVITE_PREFIX}${code}`, JSON.stringify({ usedBy: null, createdAt: now }), {
      expirationTtl: 60 * 60 * 24 * 30,
    });
    codes.push(code);
  }

  await createAuditLog({
    env: c.env,
    userId: c.get('userId')!,
    action: 'admin.invite_code_create',
    resourceType: 'system',
    details: { count },
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });

  sendNotification(c, {
    userId: c.get('userId')!,
    type: 'invite_code_created',
    title: '邀请码已生成',
    body: `已生成 ${count} 个邀请码`,
    data: { count, codes },
  });

  return c.json({ success: true, data: { codes, createdAt: now } });
});

// ── DELETE /api/admin/registration/codes/:code ────────────────────────────

app.delete('/registration/codes/:code', async (c) => {
  const code = c.req.param('code');
  await c.env.KV.delete(`${INVITE_PREFIX}${code}`);

  await createAuditLog({
    env: c.env,
    userId: c.get('userId'),
    action: 'admin.invite_code_revoke',
    resourceType: 'invite_code',
    details: { code },
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });

  return c.json({ success: true, data: { message: '邀请码已撤销' } });
});

// ── CORS 配置 ─────────────────────────────────────────────────────────────

const corsConfigSchema = z.object({
  origins: z.array(z.string()).max(100, '最多配置 100 个跨域来源'),
});

app.get('/cors', async (c) => {
  const config = await getCorsConfig(c.env, { fresh: true });
  return c.json({ success: true, data: config });
});

app.put('/cors', async (c) => {
  const body = await c.req.json();
  const result = corsConfigSchema.safeParse(body);
  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const normalized: string[] = [];
  const invalid: string[] = [];
  for (const raw of result.data.origins) {
    const origin = normalizeCorsOrigin(raw);
    if (!origin) {
      invalid.push(raw);
      continue;
    }
    if (!normalized.includes(origin)) normalized.push(origin);
  }
  if (invalid.length > 0) {
    throwAppError(
      'VALIDATION_ERROR',
      `无效的跨域来源：${invalid.join('、')}。请填写 http(s)://host[:port]，不要包含路径、查询串或通配符`
    );
  }

  const before = await getCorsConfig(c.env, { fresh: true });
  await saveCorsConfig(c.env.KV, normalized);

  await createAuditLog({
    env: c.env,
    userId: c.get('userId'),
    action: 'admin.config_change',
    resourceType: 'cors',
    details: { before: before.origins, after: normalized },
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });

  return c.json({ success: true, data: await getCorsConfig(c.env, { fresh: true }) });
});

app.delete('/cors', async (c) => {
  const before = await getCorsConfig(c.env, { fresh: true });
  await resetCorsConfig(c.env.KV);

  await createAuditLog({
    env: c.env,
    userId: c.get('userId'),
    action: 'admin.config_change',
    resourceType: 'cors',
    details: { before: before.origins, after: 'env' },
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });

  return c.json({ success: true, data: await getCorsConfig(c.env, { fresh: true }) });
});

// ── GET /api/admin/stats ──────────────────────────────────────────────────

app.get('/stats', async (c) => {
  const db = getDb(c.env.DB);

  const allUsers = await db.select().from(users).all();
  const allFiles = await db.select().from(files).where(isNull(files.deletedAt)).all();
  const allBuckets = await db.select().from(storageBuckets).all();

  const totalStorage = allFiles.filter((f) => !f.isFolder).reduce((sum, f) => sum + f.size, 0);
  const totalQuota = allUsers.reduce((sum, u) => sum + (u.storageQuota ?? 0), 0);

  const providerBreakdown: Record<string, { bucketCount: number; storageUsed: number }> = {};

  const bucketFileStats = new Map<string, { storageUsed: number }>();
  for (const f of allFiles.filter((f) => !f.isFolder)) {
    const bucketId = f.bucketId || '__no_bucket__';
    const stats = bucketFileStats.get(bucketId) || { storageUsed: 0 };
    stats.storageUsed += f.size;
    bucketFileStats.set(bucketId, stats);
  }

  for (const b of allBuckets) {
    if (!providerBreakdown[b.provider]) {
      providerBreakdown[b.provider] = { bucketCount: 0, storageUsed: 0 };
    }
    providerBreakdown[b.provider].bucketCount++;
    const fileStat = bucketFileStats.get(b.id);
    providerBreakdown[b.provider].storageUsed += fileStat?.storageUsed ?? 0;
  }

  return c.json({
    success: true,
    data: {
      userCount: allUsers.length,
      adminCount: allUsers.filter((u) => u.role === 'admin').length,
      fileCount: allFiles.filter((f) => !f.isFolder).length,
      folderCount: allFiles.filter((f) => f.isFolder).length,
      bucketCount: allBuckets.length,
      totalStorageUsed: totalStorage,
      totalStorageQuota: totalQuota,
      providerBreakdown,
    },
  });
});

// ── GET /api/admin/audit-logs ─────────────────────────────────────────────

app.get('/audit-logs', async (c) => {
  const page = Math.max(1, parseInt(c.req.query('page') || '1'));
  const limit = Math.min(100, Math.max(1, parseInt(c.req.query('limit') || '20')));
  const userId = c.req.query('userId');
  const action = c.req.query('action');
  const startDate = c.req.query('startDate');
  const endDate = c.req.query('endDate');
  const resourceType = c.req.query('resourceType');

  const db = getDb(c.env.DB);

  const conditions: Array<ReturnType<typeof eq> | ReturnType<typeof gte> | ReturnType<typeof lt>> = [];
  if (userId) conditions.push(eq(auditLogs.userId, userId));
  if (action) conditions.push(eq(auditLogs.action, action));
  if (resourceType) conditions.push(eq(auditLogs.resourceType, resourceType));
  if (startDate) conditions.push(gte(auditLogs.createdAt, startDate));
  if (endDate) conditions.push(lte(auditLogs.createdAt, endDate));

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [items, countResult] = await Promise.all([
    db
      .select()
      .from(auditLogs)
      .where(whereClause)
      .orderBy(desc(auditLogs.createdAt))
      .limit(limit)
      .offset((page - 1) * limit)
      .all(),
    db
      .select({ count: sql<number>`count(*)` })
      .from(auditLogs)
      .where(whereClause)
      .get(),
  ]);

  const total = countResult?.count ?? 0;

  const enrichedItems = await Promise.all(
    items.map(async (log) => {
      let userEmail = null;
      if (log.userId) {
        const user = await db.select({ email: users.email }).from(users).where(eq(users.id, log.userId)).get();
        userEmail = user?.email ?? null;
      }
      return {
        ...log,
        userEmail,
      };
    })
  );

  return c.json({
    success: true,
    data: {
      items: enrichedItems,
      total,
      page,
      limit,
    },
  });
});

// ── Helper ────────────────────────────────────────────────────────────────

function generateInviteCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I ambiguity
  const segment = () => Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  return `${segment()}-${segment()}-${segment()}`;
}

// ── Email Configuration ───────────────────────────────────────────────────

const emailConfigSchema = z.object({
  apiKey: z.string().min(1, 'API Key不能为空'),
  fromAddress: z.string().email('发件人地址格式不正确'),
  fromName: z.string().min(1, '发件人名称不能为空'),
});

const emailTestSchema = z.object({
  to: z.string().email('收件人地址格式不正确').optional(),
});

const emailBroadcastSchema = z.object({
  subject: z.string().min(1, '邮件主题不能为空'),
  body: z.string().min(1, '邮件内容不能为空'),
  userFilter: z
    .object({
      role: z.enum(['admin', 'user']).optional(),
      active: z.boolean().optional(),
    })
    .optional(),
});

app.get('/email/config', async (c) => {
  const configStr = await c.env.KV.get('config:resend');
  if (!configStr) {
    return c.json({ success: true, data: null });
  }

  const config = JSON.parse(configStr) as { apiKey: string; fromAddress: string; fromName: string };
  const maskedApiKey = `${config.apiKey.substring(0, 8)}...${config.apiKey.substring(config.apiKey.length - 4)}`;

  return c.json({
    success: true,
    data: {
      apiKey: maskedApiKey,
      fromAddress: config.fromAddress,
      fromName: config.fromName,
      configured: true,
    },
  });
});

app.put('/email/config', async (c) => {
  const body = await c.req.json();
  const result = emailConfigSchema.safeParse(body);

  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { apiKey, fromAddress, fromName } = result.data;

  await c.env.KV.put('config:resend', JSON.stringify({ apiKey, fromAddress, fromName }));

  await createAuditLog({
    env: c.env,
    userId: c.get('userId')!,
    action: 'admin.email_config_update',
    resourceType: 'system',
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });

  return c.json({ success: true, data: { message: '邮件配置已保存' } });
});

app.post('/email/test', async (c) => {
  const body = await c.req.json();
  const result = emailTestSchema.safeParse(body);

  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const userId = c.get('userId')!;
  const db = getDb(c.env.DB);
  const user = await db.select().from(users).where(eq(users.id, userId)).get();

  if (!user) {
    throwAppError('USER_NOT_FOUND');
  }

  const to = result.data.to || user.email;

  const configStr = await c.env.KV.get('config:resend');
  if (!configStr) {
    throwAppError('EMAIL_NOT_CONFIGURED', '邮件服务未配置');
  }

  const config = JSON.parse(configStr) as { apiKey: string; fromAddress: string; fromName: string };

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: `${config.fromName} <${config.fromAddress}>`,
        to,
        subject: 'OSSShelf 测试邮件',
        html: `
          <div style="padding: 20px; font-family: sans-serif;">
            <h2>测试邮件</h2>
            <p>这是一封来自 OSSShelf 的测试邮件。</p>
            <p>如果您收到此邮件，说明邮件服务配置成功！</p>
          </div>
        `,
      }),
    });

    if (!res.ok) {
      const error = await res.text();
      logger.error('ADMIN', 'Resend API错误', { status: res.status, error });
      throwAppError('EMAIL_SEND_FAILED', `邮件发送失败: ${res.status}`);
    }

    await createAuditLog({
      env: c.env,
      userId,
      action: 'admin.email_test',
      resourceType: 'system',
      details: { to },
      ipAddress: getClientIp(c),
      userAgent: getUserAgent(c),
    });

    return c.json({ success: true, data: { message: `测试邮件已发送到 ${to}` } });
  } catch (error) {
    if (error instanceof AppError) throw error;
    logger.error('ADMIN', '邮件测试失败', {}, error);
    throwAppError('EMAIL_SEND_FAILED', '邮件发送失败');
  }
});

app.post('/email/broadcast', async (c) => {
  const body = await c.req.json();
  const result = emailBroadcastSchema.safeParse(body);

  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { subject, body: emailBody, userFilter } = result.data;

  const configStr = await c.env.KV.get('config:resend');
  if (!configStr) {
    throwAppError('EMAIL_NOT_CONFIGURED', '邮件服务未配置');
  }

  const config = JSON.parse(configStr) as { apiKey: string; fromAddress: string; fromName: string };
  const db = getDb(c.env.DB);

  const conditions = [];
  if (userFilter?.role) {
    conditions.push(eq(users.role, userFilter.role));
  }
  if (userFilter?.active !== undefined) {
    conditions.push(eq(users.emailVerified, true));
  }

  const allUsers =
    conditions.length > 0
      ? await db
          .select()
          .from(users)
          .where(and(...conditions))
          .all()
      : await db.select().from(users).all();

  const batchSize = 100;
  const batches = [];
  for (let i = 0; i < allUsers.length; i += batchSize) {
    batches.push(allUsers.slice(i, i + batchSize));
  }

  let successCount = 0;
  let failCount = 0;

  for (const batch of batches) {
    const promises = batch.map(async (user) => {
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: `${config.fromName} <${config.fromAddress}>`,
            to: user.email,
            subject,
            html: `
              <div style="padding: 20px; font-family: sans-serif;">
                <p>您好，${user.name || user.email}！</p>
                <div style="margin: 20px 0;">${emailBody}</div>
              </div>
            `,
          }),
        });

        if (res.ok) {
          successCount++;
        } else {
          failCount++;
        }
      } catch {
        failCount++;
      }
    });

    await Promise.all(promises);

    if (batches.indexOf(batch) < batches.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  await createAuditLog({
    env: c.env,
    userId: c.get('userId')!,
    action: 'admin.email_broadcast',
    resourceType: 'system',
    details: { subject, total: allUsers.length, successCount, failCount },
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });

  return c.json({
    success: true,
    data: {
      message: `群发完成：成功 ${successCount} 封，失败 ${failCount} 封`,
      total: allUsers.length,
      successCount,
      failCount,
    },
  });
});

// ══════════════════════════════════════════════════════════════
// AI Agent 可观测性 API
// ══════════════════════════════════════════════════════════════

// ── GET /api/admin/ai/traces ─────────────────────────────────────
// 获取 AI Agent 执行日志列表

app.get('/ai/traces', async (c) => {
  const page = Math.max(1, parseInt(c.req.query('page') || '1'));
  const limit = Math.min(50, Math.max(1, parseInt(c.req.query('limit') || '20')));
  // status filter available for future use
  const userId = c.req.query('userId');
  const sessionId = c.req.query('sessionId');

  const db = getDb(c.env.DB);

  const conditions: Array<ReturnType<typeof eq> | ReturnType<typeof gte> | ReturnType<typeof lt>> = [];
  if (userId) conditions.push(eq(aiChatSessions.userId, userId));
  if (sessionId) conditions.push(eq(aiChatSessions.id, sessionId));

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [sessions, countResult] = await Promise.all([
    db
      .select()
      .from(aiChatSessions)
      .where(whereClause)
      .orderBy(desc(aiChatSessions.createdAt))
      .limit(limit)
      .offset((page - 1) * limit)
      .all(),
    db
      .select({ count: sql<number>`count(*)` })
      .from(aiChatSessions)
      .where(whereClause)
      .get(),
  ]);

  const total = countResult?.count ?? 0;

  // Token 以 ai_usage_events 为准（Agent 写入），ai_chat_messages 不再承担记账职责
  const sessionIds = sessions.map((session) => session.id);
  const usageRows =
    sessionIds.length === 0
      ? []
      : await db
          .select({
            sessionId: aiUsageEvents.sessionId,
            input: sql<number>`coalesce(sum(${aiUsageEvents.inputTokens}), 0)`,
            output: sql<number>`coalesce(sum(${aiUsageEvents.outputTokens}), 0)`,
          })
          .from(aiUsageEvents)
          .where(
            sql`${aiUsageEvents.sessionId} IN (${sql.join(
              sessionIds.map((id) => sql`${id}`),
              sql`, `
            )})`
          )
          .groupBy(aiUsageEvents.sessionId)
          .all();

  const usageMap = new Map(usageRows.map((row) => [row.sessionId, row]));

  const items = await Promise.all(
    sessions.map(async (session) => {
      const messages = await db.select().from(aiChatMessages).where(eq(aiChatMessages.sessionId, session.id)).all();

      const toolCalls = messages.flatMap((m) => (m.toolCalls ? JSON.parse(m.toolCalls as string) : []));
      const assistantMessages = messages.filter((m) => m.role === 'assistant');

      const usage = usageMap.get(session.id);
      const tokenUsage = { input: usage?.input ?? 0, output: usage?.output ?? 0 };
      let hasPlan = false;
      let reasoningLength = 0;

      for (const msg of assistantMessages) {
        if (msg.content && msg.content.includes('"type":"plan"')) hasPlan = true;
        if (msg.reasoning) reasoningLength += String(msg.reasoning).length;
      }

      const durationMs = session.updatedAt
        ? new Date(session.updatedAt).getTime() - new Date(session.createdAt).getTime()
        : 0;

      const user = session.userId
        ? await db.select({ name: users.name }).from(users).where(eq(users.id, session.userId)).get()
        : null;

      return {
        id: session.id,
        traceId: `trace_${session.id}`,
        userId: session.userId,
        userName: user?.name,
        sessionId: session.id,
        query: session.title || messages.find((m) => m.role === 'user')?.content?.slice(0, 100) || '',
        modelId: session.modelId || 'unknown',
        status: 'completed',
        toolCallCount: toolCalls.length,
        tokenUsage,
        durationMs,
        createdAt: session.createdAt,
        hasPlan,
        reasoningLength,
      };
    })
  );

  return c.json({
    success: true,
    data: { items, total, page, limit },
  });
});

// ── GET /api/admin/ai/traces/:traceId ────────────────────────────
// 获取 AI 执行详情

app.get('/ai/traces/:traceId', async (c) => {
  const traceId = c.req.param('traceId');
  const sessionId = traceId.replace('trace_', '');

  const db = getDb(c.env.DB);

  const session = await db.select().from(aiChatSessions).where(eq(aiChatSessions.id, sessionId)).get();
  if (!session) {
    throwAppError('NOT_FOUND', '执行记录不存在');
  }

  const messages = await db
    .select()
    .from(aiChatMessages)
    .where(eq(aiChatMessages.sessionId, sessionId))
    .orderBy(aiChatMessages.createdAt)
    .all();

  const toolCalls = messages.flatMap((m) => {
    if (!m.toolCalls) return [];
    try {
      const parsed = JSON.parse(m.toolCalls as string);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  const assistantMsgs = messages.filter((m) => m.role === 'assistant');

  const usageRow = await db
    .select({
      input: sql<number>`coalesce(sum(${aiUsageEvents.inputTokens}), 0)`,
      output: sql<number>`coalesce(sum(${aiUsageEvents.outputTokens}), 0)`,
    })
    .from(aiUsageEvents)
    .where(eq(aiUsageEvents.sessionId, sessionId))
    .get();

  const tokenUsage = { input: usageRow?.input ?? 0, output: usageRow?.output ?? 0 };
  const plan = null;
  let reasoning = '';
  let memoryRecalled: string[] = [];

  for (const msg of assistantMsgs) {
    if (msg.reasoning) reasoning += String(msg.reasoning);
  }

  const memories = await db.select().from(aiMemories).where(eq(aiMemories.sessionId, sessionId)).limit(5).all();
  memoryRecalled = memories.map((m) => m.summary);

  const durationMs = session.updatedAt
    ? new Date(session.updatedAt).getTime() - new Date(session.createdAt).getTime()
    : 0;

  const user = session.userId
    ? await db.select({ name: users.name }).from(users).where(eq(users.id, session.userId)).get()
    : null;

  return c.json({
    success: true,
    data: {
      id: session.id,
      traceId,
      userId: session.userId,
      userName: user?.name,
      sessionId: session.id,
      query: session.title || '',
      modelId: session.modelId || 'unknown',
      status: 'completed',
      toolCallCount: toolCalls.length,
      tokenUsage,
      durationMs,
      createdAt: session.createdAt,
      hasPlan: !!plan,
      toolCalls: toolCalls.map((tc: Record<string, unknown>) => ({
        name: (tc.toolName || tc.name || 'unknown') as string,
        args: tc.args || {},
        result: tc.result || null,
        durationMs: tc.durationMs || 0,
        status: tc.error ? 'error' : 'success',
        timestamp: tc.timestamp || new Date().toISOString(),
      })),
      plan,
      reasoning: reasoning || undefined,
      memoryRecalled,
    },
  });
});

// ══════════════════════════════════════════════════════════════
// 存储审计 API - S3/R2 与数据库文件一致性检查
// ══════════════════════════════════════════════════════════════

import { performStorageAudit, getLastAuditReport } from '../lib/storageAuditService';

app.get('/storage-audit', async (c) => {
  const cachedReport = await getLastAuditReport(c.env.KV);
  if (cachedReport) {
    const cacheAge = Date.now() - new Date(cachedReport.executedAt).getTime();
    const cacheAgeMinutes = Math.floor(cacheAge / 60000);

    if (cacheAgeMinutes < 30) {
      return c.json({
        success: true,
        data: {
          ...cachedReport,
          cacheInfo: { cached: true, ageMinutes: cacheAgeMinutes },
        },
      });
    }
  }

  try {
    const report = await performStorageAudit({ DB: c.env.DB, KV: c.env.KV, JWT_SECRET: c.env.JWT_SECRET });

    await createAuditLog({
      env: c.env,
      userId: c.get('userId')!,
      action: 'admin.storage_audit',
      resourceType: 'system',
      details: {
        auditId: report.auditId,
        consistencyRate: report.overallConsistencyRate,
        orphanCount: report.totalOrphanFiles,
        missingCount: report.totalMissingFiles,
        durationMs: report.durationMs,
      },
      ipAddress: getClientIp(c),
      userAgent: getUserAgent(c),
    });

    return c.json({ success: true, data: report });
  } catch (error) {
    logger.error('STORAGE_AUDIT', '存储审计执行失败', {}, error);
    throwAppError('STORAGE_AUDIT_FAILED', `存储审计执行失败: ${(error as Error).message}`);
  }
});

// ══════════════════════════════════════════════════════════════
// 存储计数对账（只报告差异，不做任何修改）
// 用于核对 users.storage_used / storage_buckets 统计与 files 实际数据
// ══════════════════════════════════════════════════════════════

app.get('/storage-reconcile', async (c) => {
  const LIMIT = 200;

  const userRows = await c.env.DB.prepare(
    `SELECT u.id AS userId,
            u.email AS email,
            u.storage_used AS recorded,
            COALESCE(SUM(CASE WHEN f.deleted_at IS NULL AND f.is_folder = 0 THEN f.size ELSE 0 END), 0) AS expected
     FROM users u
     LEFT JOIN files f ON f.user_id = u.id
     GROUP BY u.id
     HAVING u.storage_used != COALESCE(SUM(CASE WHEN f.deleted_at IS NULL AND f.is_folder = 0 THEN f.size ELSE 0 END), 0)
     ORDER BY ABS(u.storage_used - COALESCE(SUM(CASE WHEN f.deleted_at IS NULL AND f.is_folder = 0 THEN f.size ELSE 0 END), 0)) DESC
     LIMIT ?`
  )
    .bind(LIMIT)
    .all<{ userId: string; email: string | null; recorded: number; expected: number }>();

  const bucketRows = await c.env.DB.prepare(
    `SELECT b.id AS bucketId,
            b.name AS name,
            b.storage_used AS recordedSize,
            b.file_count AS recordedFiles,
            COALESCE(SUM(CASE WHEN f.deleted_at IS NULL AND f.is_folder = 0 THEN f.size ELSE 0 END), 0) AS expectedSize,
            COALESCE(SUM(CASE WHEN f.deleted_at IS NULL AND f.is_folder = 0 THEN 1 ELSE 0 END), 0) AS expectedFiles
     FROM storage_buckets b
     LEFT JOIN files f ON f.bucket_id = b.id
     GROUP BY b.id
     HAVING b.storage_used != COALESCE(SUM(CASE WHEN f.deleted_at IS NULL AND f.is_folder = 0 THEN f.size ELSE 0 END), 0)
         OR b.file_count != COALESCE(SUM(CASE WHEN f.deleted_at IS NULL AND f.is_folder = 0 THEN 1 ELSE 0 END), 0)
     ORDER BY ABS(b.storage_used - COALESCE(SUM(CASE WHEN f.deleted_at IS NULL AND f.is_folder = 0 THEN f.size ELSE 0 END), 0)) DESC
     LIMIT ?`
  )
    .bind(LIMIT)
    .all<{
      bucketId: string;
      name: string | null;
      recordedSize: number;
      recordedFiles: number;
      expectedSize: number;
      expectedFiles: number;
    }>();

  const totals = await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM users) AS usersChecked,
            (SELECT COUNT(*) FROM storage_buckets) AS bucketsChecked`
  ).first<{ usersChecked: number; bucketsChecked: number }>();

  return c.json({
    success: true,
    data: {
      generatedAt: new Date().toISOString(),
      mode: 'report-only',
      summary: {
        usersChecked: totals?.usersChecked ?? 0,
        usersWithDiff: userRows.results.length,
        usersTruncated: userRows.results.length >= LIMIT,
        bucketsChecked: totals?.bucketsChecked ?? 0,
        bucketsWithDiff: bucketRows.results.length,
        bucketsTruncated: bucketRows.results.length >= LIMIT,
      },
      users: userRows.results,
      buckets: bucketRows.results,
    },
  });
});

app.post('/storage-audit/force', async (c) => {
  try {
    const report = await performStorageAudit({ DB: c.env.DB, KV: c.env.KV, JWT_SECRET: c.env.JWT_SECRET });

    await createAuditLog({
      env: c.env,
      userId: c.get('userId')!,
      action: 'admin.storage_audit_force',
      resourceType: 'system',
      details: {
        auditId: report.auditId,
        consistencyRate: report.overallConsistencyRate,
        durationMs: report.durationMs,
      },
      ipAddress: getClientIp(c),
      userAgent: getUserAgent(c),
    });

    return c.json({ success: true, data: report });
  } catch (error) {
    logger.error('STORAGE_AUDIT', '强制存储审计执行失败', {}, error);
    throwAppError('STORAGE_AUDIT_FAILED', `存储审计执行失败: ${(error as Error).message}`);
  }
});

// ══════════════════════════════════════════════════════════════
// 存储审计 - 孤儿文件清理 & 丢失文件路径穿透
// ══════════════════════════════════════════════════════════════

import { makeBucketConfigAsync, s3Delete, type S3BucketConfig } from '../lib/s3client';
import { getEncryptionKey } from '../lib/crypto';

app.post('/storage-audit/cleanup-orphans', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    bucketId?: string;
    keys?: string[];
    mode?: 'all' | 'selected';
  };

  if (!body.bucketId) {
    throwAppError('INVALID_REQUEST', '缺少 bucketId');
  }

  const db = getDb(c.env.DB);
  const bucket = await db.select().from(storageBuckets).where(eq(storageBuckets.id, body.bucketId)).get();
  if (!bucket) {
    throwAppError('NOT_FOUND', '存储桶不存在');
  }

  const encKey = getEncryptionKey(c.env);
  let config: S3BucketConfig;
  try {
    config = await makeBucketConfigAsync(bucket, encKey, db);
  } catch (error) {
    throwAppError('BUCKET_CONFIG_ERROR', `无法解析存储桶配置: ${(error as Error).message}`);
  }

  let keysToDelete: string[] = [];

  if (body.mode === 'selected' && body.keys && body.keys.length > 0) {
    keysToDelete = body.keys;
  } else {
    const report = await performStorageAudit({ DB: c.env.DB, KV: c.env.KV, JWT_SECRET: c.env.JWT_SECRET });
    const bucketResult = report.buckets.find((b) => b.bucketId === body.bucketId);
    if (!bucketResult || !bucketResult.connected) {
      throwAppError('STORAGE_AUDIT_NEEDED', '请先执行审计获取孤儿文件列表');
    }
    keysToDelete = bucketResult.orphanFiles.map((f) => f.r2Key);
  }

  if (keysToDelete.length === 0) {
    return c.json({ success: true, data: { deletedCount: 0, failedKeys: [], totalSizeBytes: 0 } });
  }

  const deletedKeys: string[] = [];
  const failedKeys: Array<{ key: string; error: string }> = [];
  const totalDeletedBytes = 0;

  for (const key of keysToDelete) {
    try {
      await s3Delete(config, key);
      deletedKeys.push(key);
    } catch (error) {
      failedKeys.push({ key, error: (error as Error).message });
    }
  }

  logger.info('STORAGE_AUDIT', '孤儿文件清理完成', {
    bucketId: body.bucketId,
    requested: keysToDelete.length,
    deleted: deletedKeys.length,
    failed: failedKeys.length,
  });

  await createAuditLog({
    env: c.env,
    userId: c.get('userId')!,
    action: 'admin.storage_cleanup_orphans',
    resourceType: 'storage_bucket',
    details: {
      bucketId: body.bucketId,
      bucketName: bucket.bucketName,
      requestedCount: keysToDelete.length,
      deletedCount: deletedKeys.length,
      failedCount: failedKeys.length,
      mode: body.mode || 'selected',
    },
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });

  return c.json({
    success: true,
    data: {
      deletedCount: deletedKeys.length,
      deletedKeys,
      failedKeys,
      totalSizeBytes: totalDeletedBytes,
    },
  });
});

app.get('/storage-audit/missing-files/:bucketId', async (c) => {
  const bucketId = c.req.param('bucketId');
  const db = getDb(c.env.DB);

  const bucket = await db.select().from(storageBuckets).where(eq(storageBuckets.id, bucketId)).get();
  if (!bucket) {
    throwAppError('NOT_FOUND', '存储桶不存在');
  }

  // 以最近一次审计报告的比对结果为准，只返回真正缺失的记录。
  // 旧实现没有做对象比对，把桶内所有文件都当成「丢失」，数字会非常吓人且完全失真。
  const report = await getLastAuditReport(c.env.KV);
  if (!report) {
    throwAppError('STORAGE_AUDIT_REQUIRED', '请先执行一次存储审计');
  }
  const bucketResult = report.buckets.find((b) => b.bucketId === bucketId);
  if (!bucketResult) {
    throwAppError('NOT_FOUND', '该存储桶不在最近一次审计结果中');
  }

  const missingFileIds = [
    ...new Set(bucketResult.missingFiles.map((m) => m.dbFileId).filter((v): v is string => Boolean(v))),
  ];

  const BATCH_SIZE = 90;
  const dbFiles: Array<{
    id: string;
    name: string;
    r2Key: string;
    size: number;
    parentId: string | null;
    path: string | null;
    mimeType: string | null;
    createdAt: string;
  }> = [];

  for (let i = 0; i < missingFileIds.length; i += BATCH_SIZE) {
    const batch = missingFileIds.slice(i, i + BATCH_SIZE);
    const rows = await db
      .select({
        id: files.id,
        name: files.name,
        r2Key: files.r2Key,
        size: files.size,
        parentId: files.parentId,
        path: files.path,
        mimeType: files.mimeType,
        createdAt: files.createdAt,
      })
      .from(files)
      .where(
        and(inArray(files.id, batch), eq(files.bucketId, bucketId), isNull(files.deletedAt), eq(files.isFolder, false))
      )
      .all();
    dbFiles.push(...rows);
  }

  const missingFiles = dbFiles.map((f) => ({
    fileId: f.id,
    name: f.name,
    r2Key: f.r2Key,
    size: f.size,
    parentId: f.parentId,
    path: f.path,
    mimeType: f.mimeType,
    createdAt: f.createdAt,
    folderPath: null as string | null,
  }));

  function buildFolderPath(
    currentParentId: string | null,
    parentMap: Map<string, { name: string; path: string; parentId: string | null }>
  ): string | null {
    if (!currentParentId) return null;
    const parent = parentMap.get(currentParentId);
    if (!parent) return null;
    const parentPath = buildFolderPath(parent.parentId, parentMap);
    return parentPath ? `${parentPath}/${parent.name}` : parent.name;
  }

  if (missingFiles.length > 0) {
    const parentIds = [...new Set(missingFiles.map((f) => f.parentId).filter((v): v is string => Boolean(v)))];
    if (parentIds.length > 0) {
      const parentMap = new Map<string, { name: string; path: string; parentId: string | null }>();
      for (let i = 0; i < parentIds.length; i += BATCH_SIZE) {
        const batch = parentIds.slice(i, i + BATCH_SIZE);
        const parents = await db
          .select({ id: files.id, name: files.name, path: files.path, parentId: files.parentId })
          .from(files)
          .where(inArray(files.id, batch))
          .all();
        for (const p of parents) {
          parentMap.set(p.id, { name: p.name, path: p.path, parentId: p.parentId });
        }
      }

      for (const mf of missingFiles) {
        mf.folderPath = buildFolderPath(mf.parentId, parentMap);
      }
    }
  }

  return c.json({
    success: true,
    data: {
      bucketId,
      bucketName: bucket.bucketName,
      provider: bucket.provider,
      missingCount: missingFiles.length,
      files: missingFiles,
    },
  });
});

export default app;
