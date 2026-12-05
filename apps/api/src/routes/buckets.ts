/**
 * buckets.ts
 * 存储桶管理路由
 *
 * 功能:
 * - 多厂商存储桶配置（R2、S3、OSS、COS、OBS、B2、MinIO等）
 * - 存储桶增删改查
 * - 存储桶测试与切换
 * - 凭证AES-GCM加密存储
 */

import { Hono } from 'hono';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { getDb, storageBuckets, files, storageDeletionQueue } from '../db';
import { authMiddleware, requireApiKeyScope } from '../middleware/auth';
import { throwAppError } from '../middleware/error';
import type { Env, Variables } from '../types/env';
import { z } from 'zod';
import { getEncryptionKey } from '../lib/crypto';
import { sendNotification } from '../lib/notificationUtils';

const app = new Hono<{ Bindings: Env; Variables: Variables }>();
app.use('*', authMiddleware);
app.use('*', requireApiKeyScope('buckets:read', 'files:write'));

// ── Provider metadata (for frontend display) ──────────────────────────────
export const PROVIDERS = {
  r2: { name: 'Cloudflare R2', defaultEndpoint: 'https://<accountId>.r2.cloudflarestorage.com', pathStyle: false },
  s3: { name: 'Amazon S3', defaultEndpoint: '', pathStyle: false },
  oss: { name: 'Aliyun OSS', defaultEndpoint: 'https://oss-cn-hangzhou.aliyuncs.com', pathStyle: false },
  cos: { name: 'Tencent COS', defaultEndpoint: 'https://cos.ap-guangzhou.myqcloud.com', pathStyle: false },
  obs: { name: 'Huawei OBS', defaultEndpoint: 'https://obs.cn-north-4.myhuaweicloud.com', pathStyle: false },
  b2: { name: 'Backblaze B2', defaultEndpoint: 'https://s3.us-west-004.backblazeb2.com', pathStyle: true },
  minio: { name: 'MinIO', defaultEndpoint: 'http://localhost:9000', pathStyle: true },
  custom: { name: '自定义 S3 兼容', defaultEndpoint: '', pathStyle: false },
  telegram: { name: 'Telegram', defaultEndpoint: '', pathStyle: false },
} as const;

// Import credential helpers and S3 test from shared lib
import { encryptSecret, testS3Connection, makeBucketConfigAsync } from '../lib/s3client';

// ── Schemas ────────────────────────────────────────────────────────────────
const createBucketSchema = z.object({
  name: z.string().min(1, '名称不能为空').max(100),
  provider: z.enum(['r2', 's3', 'oss', 'cos', 'obs', 'b2', 'minio', 'custom', 'telegram']),
  bucketName: z.string().min(1, '存储桶名称不能为空').max(255),
  endpoint: z.string().url('Endpoint 必须是有效的 URL').optional().or(z.literal('')),
  region: z.string().max(64).optional(),
  accessKeyId: z.string().min(1, 'Access Key ID / Bot Token 不能为空'),
  secretAccessKey: z.string().optional().default('telegram-no-secret'),
  pathStyle: z.boolean().optional().default(false),
  isDefault: z.boolean().optional().default(false),
  notes: z.string().max(500).optional(),
  storageQuota: z.number().int().positive().nullable().optional(), // bytes, null = unlimited
});

const updateBucketSchema = createBucketSchema.partial();

// ── Helper: strip credentials from response ───────────────────────────────
function sanitize(bucket: typeof storageBuckets.$inferSelect) {
  const { accessKeyId, ...safe } = bucket;
  // Telegram Bot Token 以 "<id>:ABC..." 格式呈现，只显示前8字符
  const displayAkId =
    bucket.provider === 'telegram'
      ? accessKeyId.slice(0, 8) + '••••••••'
      : accessKeyId.slice(0, 4) + '••••••••' + accessKeyId.slice(-4);
  return {
    ...safe,
    accessKeyId: displayAkId,
    secretAccessKeyMasked: bucket.provider === 'telegram' ? '(telegram)' : '••••••••••••••••',
  };
}

// ── Helper: 统计存储桶实际使用情况（用于停用/删除护栏）────────────────────
interface BucketUsage {
  /** 显式指向该桶的文件数（含回收站，物理对象仍在桶内） */
  explicitFiles: number;
  /** bucketId 为空、沿祖先链最近命中该桶的文件数 */
  inheritedFiles: number;
  /** bucketId 为空且祖先链无桶、会回落到默认/任意活跃桶的文件数 */
  unresolvedFiles: number;
  /** 待补偿删除的队列项（删除配置后将永久无法重试） */
  pendingDeletions: number;
}

async function inspectBucketUsage(
  db: ReturnType<typeof getDb>,
  userId: string,
  bucketId: string
): Promise<BucketUsage> {
  const explicit = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(files)
    .where(and(eq(files.userId, userId), eq(files.bucketId, bucketId)))
    .get();

  const pending = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(storageDeletionQueue)
    .where(
      and(
        eq(storageDeletionQueue.userId, userId),
        eq(storageDeletionQueue.bucketId, bucketId),
        isNull(storageDeletionQueue.resolvedAt)
      )
    )
    .get();

  // 递归解析：从每个 bucket_id 为空的活跃文件出发，向上找到最近的桶，或确认无桶
  const resolved = await db.run(sql`
    WITH RECURSIVE resolve(file_id, bucket_id, parent_id, depth) AS (
      SELECT id, bucket_id, parent_id, 0
      FROM files
      WHERE user_id = ${userId} AND deleted_at IS NULL AND is_folder = 0 AND bucket_id IS NULL
      UNION ALL
      SELECT r.file_id, f.bucket_id, f.parent_id, r.depth + 1
      FROM resolve r
      JOIN files f ON f.id = r.parent_id
      WHERE r.bucket_id IS NULL AND f.user_id = ${userId} AND f.deleted_at IS NULL AND r.depth < 64
    )
    SELECT
      (SELECT COUNT(DISTINCT file_id) FROM resolve WHERE bucket_id = ${bucketId}) AS inherited,
      (
        SELECT COUNT(*) FROM (SELECT DISTINCT file_id FROM resolve) x
        WHERE NOT EXISTS (
          SELECT 1 FROM resolve r WHERE r.file_id = x.file_id AND r.bucket_id IS NOT NULL
        )
      ) AS unresolved
  `);

  const row = (resolved.results as Array<{ inherited: number; unresolved: number }>)[0];

  return {
    explicitFiles: Number(explicit?.count ?? 0),
    inheritedFiles: Number(row?.inherited ?? 0),
    unresolvedFiles: Number(row?.unresolved ?? 0),
    pendingDeletions: Number(pending?.count ?? 0),
  };
}

// ── GET /api/buckets — list all buckets ────────────────────────────────────
app.get('/', async (c) => {
  const userId = c.get('userId')!;
  const db = getDb(c.env.DB);

  const buckets = await db.select().from(storageBuckets).where(eq(storageBuckets.userId, userId)).all();

  const aggregatedStats = await db
    .select({
      bucketId: files.bucketId,
      storageUsed: sql<number>`COALESCE(SUM(${files.size}), 0)`,
      fileCount: sql<number>`COUNT(*)`,
    })
    .from(files)
    .where(and(eq(files.userId, userId), eq(files.isFolder, false), isNull(files.deletedAt)))
    .groupBy(files.bucketId)
    .all();

  const bucketStats = new Map<string, { storageUsed: number; fileCount: number }>();
  for (const row of aggregatedStats) {
    const key = row.bucketId || '__no_bucket__';
    bucketStats.set(key, {
      storageUsed: Number(row.storageUsed ?? 0),
      fileCount: Number(row.fileCount ?? 0),
    });
  }

  const sorted = [...buckets].sort((a, b) => {
    if (a.isDefault && !b.isDefault) return -1;
    if (!a.isDefault && b.isDefault) return 1;
    return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
  });

  const result = sorted.map((b) => {
    const actualStats = bucketStats.get(b.id) || { storageUsed: 0, fileCount: 0 };
    const sanitized = sanitize(b);
    return {
      ...sanitized,
      storageUsed: actualStats.storageUsed,
      fileCount: actualStats.fileCount,
    };
  });

  return c.json({ success: true, data: result });
});

// ── GET /api/buckets/providers — static provider metadata ─────────────────
app.get('/providers', (c) => {
  return c.json({ success: true, data: PROVIDERS });
});

// ── POST /api/buckets — create a new bucket config ────────────────────────
app.post('/', async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const result = createBucketSchema.safeParse(body);

  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const data = result.data;
  const db = getDb(c.env.DB);
  const now = new Date().toISOString();
  const encKey = getEncryptionKey(c.env);

  if (data.isDefault) {
    await db
      .update(storageBuckets)
      .set({ isDefault: false, updatedAt: now })
      .where(and(eq(storageBuckets.userId, userId), eq(storageBuckets.isDefault, true)));
  }

  const existing = await db.select().from(storageBuckets).where(eq(storageBuckets.userId, userId)).all();
  const shouldBeDefault = data.isDefault || existing.length === 0;

  const id = crypto.randomUUID();
  const encryptedAccessKeyId = await encryptSecret(data.accessKeyId, encKey);
  const encryptedSecretAccessKey = await encryptSecret(data.secretAccessKey, encKey);

  const newBucket = {
    id,
    userId,
    name: data.name,
    provider: data.provider,
    bucketName: data.bucketName,
    endpoint: data.endpoint || null,
    region: data.region || null,
    accessKeyId: encryptedAccessKeyId,
    secretAccessKey: encryptedSecretAccessKey,
    pathStyle: data.pathStyle ?? false,
    isDefault: shouldBeDefault,
    isActive: true,
    storageUsed: 0,
    fileCount: 0,
    storageQuota: data.storageQuota ?? null,
    notes: data.notes || null,
    createdAt: now,
    updatedAt: now,
  };

  await db.insert(storageBuckets).values(newBucket);

  sendNotification(c, {
    userId,
    type: 'bucket_created',
    title: '存储桶创建成功',
    body: `存储桶「${data.name}」（${PROVIDERS[data.provider as keyof typeof PROVIDERS]?.name || data.provider}）已创建`,
    data: {
      bucketId: id,
      bucketName: data.name,
      provider: data.provider,
    },
  });

  return c.json(
    {
      success: true,
      data: sanitize(newBucket as typeof storageBuckets.$inferSelect),
    },
    201
  );
});

// ── GET /api/buckets/:id — get single bucket ──────────────────────────────
app.get('/:id', async (c) => {
  const userId = c.get('userId')!;
  const id = c.req.param('id');
  const db = getDb(c.env.DB);

  const bucket = await db
    .select()
    .from(storageBuckets)
    .where(and(eq(storageBuckets.id, id), eq(storageBuckets.userId, userId)))
    .get();

  if (!bucket) {
    throwAppError('BUCKET_NOT_FOUND');
  }

  return c.json({ success: true, data: sanitize(bucket) });
});

// ── PUT /api/buckets/:id — update bucket config ───────────────────────────
app.put('/:id', async (c) => {
  const userId = c.get('userId')!;
  const id = c.req.param('id');
  const body = await c.req.json();
  const result = updateBucketSchema.safeParse(body);

  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const db = getDb(c.env.DB);
  const bucket = await db
    .select()
    .from(storageBuckets)
    .where(and(eq(storageBuckets.id, id), eq(storageBuckets.userId, userId)))
    .get();

  if (!bucket) {
    throwAppError('BUCKET_NOT_FOUND');
  }

  const data = result.data;
  const now = new Date().toISOString();
  const encKey = getEncryptionKey(c.env);

  if (data.isDefault && !bucket.isDefault) {
    await db
      .update(storageBuckets)
      .set({ isDefault: false, updatedAt: now })
      .where(and(eq(storageBuckets.userId, userId), eq(storageBuckets.isDefault, true)));
  }

  const updateData: Record<string, unknown> = { updatedAt: now };
  if (data.name !== undefined) updateData.name = data.name;
  if (data.provider !== undefined) updateData.provider = data.provider;
  if (data.bucketName !== undefined) updateData.bucketName = data.bucketName;
  if (data.endpoint !== undefined) updateData.endpoint = data.endpoint || null;
  if (data.region !== undefined) updateData.region = data.region || null;
  if (data.accessKeyId !== undefined) updateData.accessKeyId = await encryptSecret(data.accessKeyId, encKey);
  if (data.secretAccessKey !== undefined)
    updateData.secretAccessKey = await encryptSecret(data.secretAccessKey, encKey);
  if (data.pathStyle !== undefined) updateData.pathStyle = data.pathStyle;
  if (data.isDefault !== undefined) updateData.isDefault = data.isDefault;
  if (data.notes !== undefined) updateData.notes = data.notes || null;
  if (data.storageQuota !== undefined) updateData.storageQuota = data.storageQuota ?? null;

  await db.update(storageBuckets).set(updateData).where(eq(storageBuckets.id, id));

  const updated = await db.select().from(storageBuckets).where(eq(storageBuckets.id, id)).get();

  sendNotification(c, {
    userId,
    type: 'bucket_updated',
    title: '存储桶已更新',
    body: `存储桶「${updated?.name || bucket.name}」配置已更新`,
    data: {
      bucketId: id,
      bucketName: updated?.name || bucket.name,
    },
  });

  return c.json({ success: true, data: updated ? sanitize(updated) : null });
});

// ── POST /api/buckets/:id/set-default — set as default ────────────────────
app.post('/:id/set-default', async (c) => {
  const userId = c.get('userId')!;
  const id = c.req.param('id');
  const db = getDb(c.env.DB);
  const now = new Date().toISOString();

  const bucket = await db
    .select()
    .from(storageBuckets)
    .where(and(eq(storageBuckets.id, id), eq(storageBuckets.userId, userId)))
    .get();

  if (!bucket) {
    throwAppError('BUCKET_NOT_FOUND');
  }

  // Unset all defaults, then set this one
  await db.update(storageBuckets).set({ isDefault: false, updatedAt: now }).where(eq(storageBuckets.userId, userId));

  await db.update(storageBuckets).set({ isDefault: true, updatedAt: now }).where(eq(storageBuckets.id, id));

  return c.json({ success: true, data: { message: '已设为默认存储桶' } });
});

// ── POST /api/buckets/:id/toggle — enable/disable ─────────────────────────
app.post('/:id/toggle', async (c) => {
  const userId = c.get('userId')!;
  const id = c.req.param('id');
  const db = getDb(c.env.DB);

  const bucket = await db
    .select()
    .from(storageBuckets)
    .where(and(eq(storageBuckets.id, id), eq(storageBuckets.userId, userId)))
    .get();

  if (!bucket) {
    throwAppError('BUCKET_NOT_FOUND');
  }

  const now = new Date().toISOString();
  const newIsActive = !bucket.isActive;

  // 停用护栏：停用后解析链会跳过该桶，仍指向它的文件将无法读取
  if (!newIsActive) {
    if (bucket.isDefault) {
      throwAppError('BUCKET_IS_DEFAULT', '默认存储桶不能停用，请先将其他存储桶设为默认');
    }

    const usage = await inspectBucketUsage(db, userId, id);
    const otherActive = await db
      .select({ id: storageBuckets.id })
      .from(storageBuckets)
      .where(and(eq(storageBuckets.userId, userId), eq(storageBuckets.isActive, true)))
      .all();

    if (usage.explicitFiles > 0 || usage.inheritedFiles > 0 || usage.pendingDeletions > 0) {
      throwAppError(
        'BUCKET_IN_USE',
        `该存储桶仍被 ${usage.explicitFiles} 个文件显式引用、${usage.inheritedFiles} 个文件继承引用${
          usage.pendingDeletions > 0 ? `，并有 ${usage.pendingDeletions} 个待补偿删除任务` : ''
        }，停用会导致这些文件无法访问`
      );
    }

    if (usage.unresolvedFiles > 0 && otherActive.filter((b) => b.id !== id).length === 0) {
      throwAppError(
        'BUCKET_LAST_ACTIVE',
        `仍有 ${usage.unresolvedFiles} 个文件依赖默认/兜底解析，不能停用最后一个活跃存储桶`
      );
    }
  }

  await db.update(storageBuckets).set({ isActive: newIsActive, updatedAt: now }).where(eq(storageBuckets.id, id));

  // 返回实际写入的值而非内存中的旧值，防止并发时返回错误状态
  return c.json({ success: true, data: { isActive: newIsActive } });
});

// ── POST /api/buckets/:id/test — test connectivity ────────────────────────
app.post('/:id/test', async (c) => {
  const userId = c.get('userId')!;
  const id = c.req.param('id');
  const db = getDb(c.env.DB);
  const encKey = getEncryptionKey(c.env);

  const bucket = await db
    .select()
    .from(storageBuckets)
    .where(and(eq(storageBuckets.id, id), eq(storageBuckets.userId, userId)))
    .get();

  if (!bucket) {
    throwAppError('BUCKET_NOT_FOUND');
  }

  // ── Telegram 专用测试路径 ──────────────────────────────────────────────
  if (bucket.provider === 'telegram') {
    try {
      const { tgTestConnection } = await import('../lib/telegramClient');
      const { decryptSecret } = await import('../lib/s3client');
      const botToken = await decryptSecret(bucket.accessKeyId, encKey);
      const tgResult = await tgTestConnection({
        botToken,
        chatId: bucket.bucketName,
        apiBase: bucket.endpoint || undefined,
      });
      return c.json({
        success: tgResult.connected,
        data: {
          connected: tgResult.connected,
          message: tgResult.message,
          statusCode: tgResult.connected ? 200 : 400,
        },
      });
    } catch (err: any) {
      // 连接失败必须是错误状态；返回 200 会让通用拦截器与会话统计把失败当成功
      throwAppError('BUCKET_CONNECTION_FAILED', String(err.message || 'Telegram 连接失败'));
    }
  }

  try {
    const cfg = await makeBucketConfigAsync(bucket, encKey, db);
    const testResult = await testS3Connection(cfg);
    return c.json({ success: true, data: testResult });
  } catch (err: any) {
    throwAppError('BUCKET_CONNECTION_FAILED', String(err.message || '连接失败'));
  }
});

// ── POST /api/buckets/health-check — 巡检当前用户所有启用的桶 ─────────────
// 并发限制 3，逐个返回延迟与错误；不写库，避免把瞬时网络抖动持久化成状态。
app.post('/health-check', async (c) => {
  const userId = c.get('userId');
  if (!userId) throwAppError('UNAUTHORIZED');
  const db = getDb(c.env.DB);
  const encKey = getEncryptionKey(c.env);

  const buckets = await db
    .select()
    .from(storageBuckets)
    .where(and(eq(storageBuckets.userId, userId), eq(storageBuckets.isActive, true)))
    .all();

  const checkOne = async (bucket: (typeof buckets)[number]) => {
    const started = Date.now();
    try {
      if (bucket.provider === 'telegram') {
        const { tgTestConnection } = await import('../lib/telegramClient');
        const { decryptSecret } = await import('../lib/s3client');
        const botToken = await decryptSecret(bucket.accessKeyId, encKey);
        const result = await tgTestConnection({
          botToken,
          chatId: bucket.bucketName,
          apiBase: bucket.endpoint || undefined,
        });
        return {
          id: bucket.id,
          name: bucket.name,
          provider: bucket.provider,
          healthy: result.connected,
          message: result.message,
          latencyMs: Date.now() - started,
        };
      }

      const cfg = await makeBucketConfigAsync(bucket, encKey, db);
      const result = await testS3Connection(cfg);
      return {
        id: bucket.id,
        name: bucket.name,
        provider: bucket.provider,
        healthy: result.connected,
        message: result.message,
        latencyMs: Date.now() - started,
      };
    } catch (error) {
      return {
        id: bucket.id,
        name: bucket.name,
        provider: bucket.provider,
        healthy: false,
        message: error instanceof Error ? error.message : String(error),
        latencyMs: Date.now() - started,
      };
    }
  };

  const items: Awaited<ReturnType<typeof checkOne>>[] = [];
  const CONCURRENCY = 3;
  for (let i = 0; i < buckets.length; i += CONCURRENCY) {
    const chunk = buckets.slice(i, i + CONCURRENCY);
    items.push(...(await Promise.all(chunk.map(checkOne))));
  }

  return c.json({
    success: true,
    data: {
      checked: items.length,
      healthy: items.filter((item) => item.healthy).length,
      items,
    },
  });
});

// ── DELETE /api/buckets/:id — delete bucket config ────────────────────────
app.delete('/:id', async (c) => {
  const userId = c.get('userId')!;
  const id = c.req.param('id');
  const db = getDb(c.env.DB);

  const bucket = await db
    .select()
    .from(storageBuckets)
    .where(and(eq(storageBuckets.id, id), eq(storageBuckets.userId, userId)))
    .get();

  if (!bucket) {
    throwAppError('BUCKET_NOT_FOUND');
  }

  // ── 删除护栏 ──────────────────────────────────────────────────────────
  // 1) 显式引用（含回收站：软删除不会删除物理对象，配置删掉后将无法恢复）
  // 2) bucketId 为空、沿祖先链继承到该桶的文件
  // 3) 待补偿删除任务（配置删除后重试将永久失败）
  const usage = await inspectBucketUsage(db, userId, id);

  if (usage.explicitFiles > 0 || usage.inheritedFiles > 0 || usage.pendingDeletions > 0) {
    throwAppError(
      'BUCKET_IN_USE',
      `该存储桶仍被 ${usage.explicitFiles} 个文件直接引用（含回收站）、${usage.inheritedFiles} 个文件继承引用${
        usage.pendingDeletions > 0 ? `，并有 ${usage.pendingDeletions} 个待补偿删除任务` : ''
      }，请先迁移或彻底删除相关文件`
    );
  }

  // 4) 未显式指定桶的文件会回落到默认桶（无默认时回落到任意活跃桶）
  if (usage.unresolvedFiles > 0) {
    const activeDefault = await db
      .select({ id: storageBuckets.id })
      .from(storageBuckets)
      .where(
        and(eq(storageBuckets.userId, userId), eq(storageBuckets.isDefault, true), eq(storageBuckets.isActive, true))
      )
      .get();

    if (bucket.isDefault || !activeDefault) {
      throwAppError(
        'BUCKET_IN_USE',
        `仍有 ${usage.unresolvedFiles} 个文件依赖默认/兜底解析落到该桶，删除配置会导致这些文件无法访问`
      );
    }
  }

  if (bucket.isDefault) {
    // 晋升最早创建的存储桶为新默认桶（确定性，避免随机顺序）
    const remaining = await db
      .select()
      .from(storageBuckets)
      .where(and(eq(storageBuckets.userId, userId), eq(storageBuckets.isActive, true)))
      .all();
    const next = remaining.filter((b) => b.id !== id).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (next) {
      const now = new Date().toISOString();
      await db.update(storageBuckets).set({ isDefault: true, updatedAt: now }).where(eq(storageBuckets.id, next.id));
    }
  }

  await db.delete(storageBuckets).where(eq(storageBuckets.id, id));

  sendNotification(c, {
    userId,
    type: 'bucket_deleted',
    title: '存储桶已删除',
    body: `存储桶「${bucket.name}」已删除`,
    data: {
      bucketId: id,
      bucketName: bucket.name,
      provider: bucket.provider,
    },
  });

  return c.json({ success: true, data: { message: '已删除存储桶配置' } });
});

export default app;
