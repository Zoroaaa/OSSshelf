/**
 * share.ts
 * 文件分享路由
 *
 * 功能：
 * - 创建下载分享链接（文件 / 文件夹）
 * - 创建上传链接（允许外部用户向文件夹上传）
 * - 密码保护、有效期、下载次数限制
 * - 文件夹分享：列出子文件 + ZIP 打包下载
 * - 上传链接：无需账号，遵循文件夹 MIME 类型限制
 */

import { Hono, type Context } from 'hono';
import { eq, and, inArray, isNull, sql, gt, count, desc, gte } from 'drizzle-orm';
import { getDb, files, shares, shareAccessLogs, storageBuckets, telegramFileRefs, users, loginAttempts } from '../db';
import { s3Get, s3Put } from '../lib/s3client';
import { resolveBucketConfig } from '../lib/bucketResolver';
import { authMiddleware, requireApiKeyScope } from '../middleware/auth';
import {
  ERROR_CODES,
  SHARE_DEFAULT_EXPIRY,
  MAX_FILE_SIZE,
  MAX_BUFFERED_TRANSFER_BYTES,
  inferMimeType,
  isPreviewableMimeType,
  getPreviewType,
  logger,
} from '@osshelf/shared';
import { getEncryptionKey, verifyPassword } from '../lib/crypto';
import { checkFolderMimeTypeRestriction } from '../lib/folderPolicy';
import { tgUploadFile, tgDownloadFile, type TelegramBotConfig } from '../lib/telegramClient';
import { isChunkedFileId, tgDownloadChunked, needsChunking, tgUploadChunked } from '../lib/telegramChunked';
import { decryptSecret } from '../lib/s3client';
import { createZipStream, assertZipLimits } from '../lib/zipStream';
import { openFileStream } from '../lib/fileContentHelper';
import { encodeFilename } from '../lib/utils';
import { buildFilePath, buildTeamFilePath, normalizeEntryName } from '../lib/pathUtils';
import { sliceReadableStream } from '../lib/streamUtils';
import { throwAppError, throwApiError } from '../middleware/error';
import type { Env, Variables } from '../types/env';
import { z } from 'zod';
import { createNotification } from '../lib/notificationUtils';
import { dispatchWebhook } from '../lib/webhook';
import {
  createShareLink as serviceCreateShareLink,
  revokeShare as serviceRevokeShare,
  createUploadLink as serviceCreateUploadLink,
} from '../lib/shareService';

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

async function resolveTgBucketConfig(
  db: ReturnType<typeof getDb>,
  bucketId: string,
  encKey: string
): Promise<{ botToken: string; chatId: string; apiBase?: string } | null> {
  const bucket = await db.select().from(storageBuckets).where(eq(storageBuckets.id, bucketId)).get();
  if (!bucket || bucket.provider !== 'telegram') return null;
  const botToken = await decryptSecret(bucket.accessKeyId, encKey);
  return { botToken, chatId: bucket.bucketName, apiBase: bucket.endpoint || undefined };
}

// ── Validation schemas ─────────────────────────────────────────────────────

const createShareSchema = z.object({
  fileId: z.string().min(1, '文件ID不能为空'),
  password: z.string().optional(),
  expiresAt: z.string().optional(),
  downloadLimit: z.number().int().min(1).optional(),
});

const createUploadLinkSchema = z.object({
  /** 目标文件夹 ID */
  folderId: z.string().min(1, '文件夹ID不能为空'),
  password: z.string().optional(),
  expiresAt: z.string().optional(),
  /** 单文件大小上限（字节），null = 继承系统上限 */
  maxUploadSize: z.number().int().min(1).optional(),
  /** 允许的 MIME 类型列表，null = 继承文件夹 allowedMimeTypes */
  allowedMimeTypes: z.array(z.string()).optional(),
  /** 最多可上传文件数，null = 不限 */
  maxUploadCount: z.number().int().min(1).optional(),
});

// ── Helpers ───────────────────────────────────────────────────────────────

async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  if (a.length !== b.length) return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode('timing-safe-compare'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
  const sigA = await crypto.subtle.sign('HMAC', key, encoder.encode(a));
  const sigB = await crypto.subtle.sign('HMAC', key, encoder.encode(b));
  const validA = await crypto.subtle.verify('HMAC', key, sigB, encoder.encode(a));
  const validB = await crypto.subtle.verify('HMAC', key, sigA, encoder.encode(b));
  return validA && validB;
}

/**
 * 统一的分享密码校验入口（限流 + 常量时间比较 + 旧明文兼容）。
 * 下载分享与上传分享共用，避免各处各写一份限流逻辑。
 */
async function verifySharePassword(
  env: Env | undefined,
  shareId: string,
  attempt: string,
  stored: string
): Promise<{ ok: true } | { ok: false; error: { code: string; message: string }; status: 401 | 429 }> {
  const rateKey = `share_pwd_attempt:${shareId}`;
  if (env) {
    const count = parseInt((await env.KV.get(rateKey)) || '0', 10);
    if (count >= 10) {
      return {
        ok: false,
        error: { code: ERROR_CODES.RATE_LIMIT_EXCEEDED.code, message: '密码尝试次数过多，请稍后再试' },
        status: 429,
      };
    }
  }

  const valid = stored.startsWith('pbkdf2:')
    ? await verifyPassword(attempt, stored)
    : await timingSafeEqual(stored, attempt);

  if (!valid) {
    if (env) {
      const prev = parseInt((await env.KV.get(rateKey)) || '0', 10);
      await env.KV.put(rateKey, String(prev + 1), { expirationTtl: 300 });
    }
    return {
      ok: false,
      error: { code: ERROR_CODES.SHARE_PASSWORD_INVALID.code, message: '密码错误' },
      status: 401,
    };
  }

  if (env) await env.KV.delete(rateKey);
  return { ok: true };
}

/**
 * 验证分享链接有效性（expiry + password），返回 share 记录或 error。
 * 适用于下载类分享（is_upload_link = false）。
 */
async function resolveDownloadShare(db: ReturnType<typeof getDb>, shareId: string, password?: string, env?: Env) {
  const share = await db.select().from(shares).where(eq(shares.id, shareId)).get();
  if (!share) return { error: { code: ERROR_CODES.NOT_FOUND.code, message: '分享链接不存在' }, status: 404 as const };
  if (share.isUploadLink)
    return {
      error: { code: ERROR_CODES.VALIDATION_ERROR.code, message: '此链接为上传链接，不可下载' },
      status: 400 as const,
    };
  if (share.expiresAt && new Date(share.expiresAt) < new Date()) {
    return { error: { code: ERROR_CODES.SHARE_EXPIRED.code, message: '分享链接已过期' }, status: 410 as const };
  }
  if (share.password) {
    if (password === undefined) {
      return {
        error: { code: ERROR_CODES.SHARE_PASSWORD_REQUIRED.code, message: '需要密码访问' },
        status: 401 as const,
      };
    }
    const verified = await verifySharePassword(env, shareId, password, share.password);
    if (!verified.ok) return { error: verified.error, status: verified.status };
  }
  return { share };
}

/**
 * 记录一次分享访问。
 * - view 额外累加 shares.view_count；下载/上传只更新最近访问时间（次数已由各自字段维护）。
 * - 明细日志用于所有者查看趋势与最近访问，失败不影响主流程。
 */
async function recordShareAccess(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  shareId: string,
  action: 'view' | 'download' | 'upload'
): Promise<void> {
  const db = getDb(c.env.DB);
  const now = new Date().toISOString();
  try {
    await db
      .update(shares)
      .set(
        action === 'view'
          ? { viewCount: sql`${shares.viewCount} + 1`, lastAccessedAt: now }
          : { lastAccessedAt: now }
      )
      .where(eq(shares.id, shareId));
    await db.insert(shareAccessLogs).values({
      id: crypto.randomUUID(),
      shareId,
      action,
      ipAddress: c.req.header('CF-Connecting-IP') || c.req.header('x-forwarded-for') || null,
      userAgent: c.req.header('User-Agent') || null,
      createdAt: now,
    });
  } catch (error) {
    logger.warn('SHARE', '记录分享访问失败', { shareId, action }, error);
  }
}

/**
 * 验证上传链接有效性（token + expiry + password）。
 */
async function resolveUploadShare(db: ReturnType<typeof getDb>, uploadToken: string, password?: string, env?: Env) {
  const share = await db.select().from(shares).where(eq(shares.uploadToken, uploadToken)).get();
  if (!share) return { error: { code: ERROR_CODES.NOT_FOUND.code, message: '上传链接不存在' }, status: 404 as const };
  if (!share.isUploadLink)
    return {
      error: { code: ERROR_CODES.VALIDATION_ERROR.code, message: '此链接为下载链接，不可上传' },
      status: 400 as const,
    };
  if (share.expiresAt && new Date(share.expiresAt) < new Date()) {
    return { error: { code: ERROR_CODES.SHARE_EXPIRED.code, message: '上传链接已过期' }, status: 410 as const };
  }
  if (share.password) {
    if (password === undefined) {
      return {
        error: { code: ERROR_CODES.SHARE_PASSWORD_REQUIRED.code, message: '需要密码访问' },
        status: 401 as const,
      };
    }
    const verified = await verifySharePassword(env, share.id, password, share.password);
    if (!verified.ok) return { error: verified.error, status: verified.status };
  }
  return { share };
}

/**
 * 从对象存储中下载文件内容，返回 ArrayBuffer。
 * 统一处理 S3 / Telegram / legacy R2 三种情况。
 */
async function fetchFileContent(
  env: Env,
  db: ReturnType<typeof getDb>,
  encKey: string,
  file: typeof files.$inferSelect
): Promise<ArrayBuffer> {
  if (file.bucketId) {
    const bkt = await db.select().from(storageBuckets).where(eq(storageBuckets.id, file.bucketId)).get();
    if (bkt?.provider === 'telegram') {
      const ref = await db.select().from(telegramFileRefs).where(eq(telegramFileRefs.fileId, file.id)).get();
      if (!ref) throw new Error(`Telegram 文件引用不存在: ${file.id}`);
      const botToken = await decryptSecret(bkt.accessKeyId, encKey);
      const tgConfig: TelegramBotConfig = {
        botToken,
        chatId: bkt.bucketName,
        apiBase: bkt.endpoint || undefined,
      };
      if (isChunkedFileId(ref.tgFileId)) {
        const stream = await tgDownloadChunked(tgConfig, ref.tgFileId, db);
        const reader = stream.getReader();
        const chunks: Uint8Array[] = [];
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) chunks.push(value);
        }
        const total = chunks.reduce((n, c) => n + c.length, 0);
        const out = new Uint8Array(total);
        let pos = 0;
        for (const c of chunks) {
          out.set(c, pos);
          pos += c.length;
        }
        return out.buffer;
      }
      const resp = await tgDownloadFile(tgConfig, ref.tgFileId);
      return resp.arrayBuffer();
    }
  }
  const bucketCfg = await resolveBucketConfig(db, file.userId, encKey, file.bucketId, file.parentId);
  if (bucketCfg) {
    const resp = await s3Get(bucketCfg, file.r2Key);
    return resp.arrayBuffer();
  }
  if (env.FILES) {
    const obj = await env.FILES.get(file.r2Key);
    if (!obj) throw new Error(`文件内容不存在: ${file.r2Key}`);
    return obj.arrayBuffer();
  }
  throw new Error('存储桶未配置');
}

/**
 * 递归收集文件夹下的所有非文件夹文件（用于 ZIP 打包）。
 * 返回 [{file, relativePath}]，relativePath 相对于分享文件夹根。
 */
async function collectFolderFiles(
  db: ReturnType<typeof getDb>,
  folderId: string,
  basePath: string,
  userId: string
): Promise<Array<{ file: typeof files.$inferSelect; relativePath: string }>> {
  const children = await db
    .select()
    .from(files)
    .where(and(eq(files.parentId, folderId), eq(files.userId, userId), isNull(files.deletedAt)))
    .all();

  const result: Array<{ file: typeof files.$inferSelect; relativePath: string }> = [];
  for (const child of children) {
    if (child.isFolder) {
      const sub = await collectFolderFiles(db, child.id, `${basePath}${child.name}/`, userId);
      result.push(...sub);
    } else {
      result.push({ file: child, relativePath: `${basePath}${child.name}` });
    }
  }
  return result;
}

// ═══════════════════════════════════════════════════════════════════════════
// 下载分享（有账号端点）
// ═══════════════════════════════════════════════════════════════════════════

// ── Create download share ────────────────────────────────────────────────
app.post('/', authMiddleware, requireApiKeyScope('shares:read', 'shares:write'), async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const result = createShareSchema.safeParse(body);
  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { fileId, password, expiresAt, downloadLimit } = result.data;
  const serviceResult = await serviceCreateShareLink(c.env, userId, {
    fileId,
    password,
    expiresAt,
    maxUses: downloadLimit,
  });
  if (!serviceResult.success) {
    if (serviceResult.error === '无权分享此文件') throwAppError('FILE_ACCESS_DENIED', serviceResult.error);
    if (serviceResult.error === '文件不存在') throwAppError('FILE_NOT_FOUND');
    throwAppError('INVALID_REQUEST', serviceResult.error);
  }

  c.executionCtx.waitUntil(
    dispatchWebhook(c.env, userId, 'share.created', {
      shareId: serviceResult.shareId,
      fileId,
      expiresAt: serviceResult.share.expiresAt,
    })
  );

  const db = getDb(c.env.DB);
  const file = await db.select().from(files).where(eq(files.id, fileId)).get();

  return c.json({
    success: true,
    data: {
      id: serviceResult.shareId,
      fileId,
      isFolder: file?.isFolder ?? false,
      expiresAt: serviceResult.share.expiresAt,
      downloadLimit,
      createdAt: serviceResult.share.createdAt,
      shareUrl: `/share/${serviceResult.shareId}`,
    },
  });
});

// ── List user's shares ────────────────────────────────────────────────────
app.get('/', authMiddleware, requireApiKeyScope('shares:read', 'shares:write'), async (c) => {
  const userId = c.get('userId')!;
  const db = getDb(c.env.DB);

  const userShares = await db.select().from(shares).where(eq(shares.userId, userId)).all();

  // Batch fetch files (避免 N+1)
  const fileIds = [...new Set(userShares.map((s) => s.fileId))];
  const fileRows = fileIds.length > 0 ? await db.select().from(files).where(inArray(files.id, fileIds)).all() : [];
  const fileMap = Object.fromEntries(fileRows.map((f) => [f.id, f]));

  const enriched = userShares.map((share) => {
    const file = fileMap[share.fileId];
    return {
      ...share,
      file: file
        ? { id: file.id, name: file.name, size: file.size, mimeType: file.mimeType, isFolder: file.isFolder }
        : null,
    };
  });

  return c.json({ success: true, data: enriched });
});

// ── Share access stats (owner only) ───────────────────────────────────────
app.get('/:id/stats', authMiddleware, requireApiKeyScope('shares:read', 'shares:write'), async (c) => {
  const userId = c.get('userId')!;
  const shareId = c.req.param('id');
  const db = getDb(c.env.DB);

  const share = await db
    .select()
    .from(shares)
    .where(and(eq(shares.id, shareId), eq(shares.userId, userId)))
    .get();
  if (!share) throwAppError('SHARE_NOT_FOUND');

  // 近 7 天（含今天）明细用于趋势；最近 20 条用于访问列表。
  const since = new Date();
  since.setUTCHours(0, 0, 0, 0);
  since.setUTCDate(since.getUTCDate() - 6);

  const [recent, recentLogs] = await Promise.all([
    db
      .select({ action: shareAccessLogs.action, createdAt: shareAccessLogs.createdAt })
      .from(shareAccessLogs)
      .where(and(eq(shareAccessLogs.shareId, shareId), gte(shareAccessLogs.createdAt, since.toISOString())))
      .all(),
    db
      .select()
      .from(shareAccessLogs)
      .where(eq(shareAccessLogs.shareId, shareId))
      .orderBy(desc(shareAccessLogs.createdAt))
      .limit(20)
      .all(),
  ]);

  const daily: Array<{ date: string; views: number; downloads: number; uploads: number }> = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(since);
    d.setUTCDate(since.getUTCDate() + i);
    daily.push({ date: d.toISOString().slice(0, 10), views: 0, downloads: 0, uploads: 0 });
  }
  const dayMap = new Map(daily.map((item) => [item.date, item]));
  for (const log of recent) {
    const bucket = dayMap.get(log.createdAt.slice(0, 10));
    if (!bucket) continue;
    if (log.action === 'view') bucket.views++;
    else if (log.action === 'download') bucket.downloads++;
    else if (log.action === 'upload') bucket.uploads++;
  }

  return c.json({
    success: true,
    data: {
      id: share.id,
      isUploadLink: share.isUploadLink,
      viewCount: share.viewCount,
      downloadCount: share.downloadCount,
      uploadCount: share.uploadCount,
      lastAccessedAt: share.lastAccessedAt,
      createdAt: share.createdAt,
      daily,
      recent: recentLogs.map((log) => ({
        id: log.id,
        action: log.action,
        ipAddress: log.ipAddress,
        userAgent: log.userAgent,
        createdAt: log.createdAt,
      })),
    },
  });
});

// ── Delete share ──────────────────────────────────────────────────────────
app.delete('/:id', authMiddleware, requireApiKeyScope('shares:read', 'shares:write'), async (c) => {
  const userId = c.get('userId')!;
  const shareId = c.req.param('id');

  const result = await serviceRevokeShare(c.env, userId, shareId);
  if (!result.success) {
    throwAppError('SHARE_NOT_FOUND');
  }

  return c.json({ success: true, data: { message: result.message } });
});

// ═══════════════════════════════════════════════════════════════════════════
// 上传链接（有账号端点：创建 / 列表）
// ═══════════════════════════════════════════════════════════════════════════

// ── Create upload link ────────────────────────────────────────────────────
app.post('/upload-link', authMiddleware, requireApiKeyScope('shares:read', 'shares:write'), async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const result = createUploadLinkSchema.safeParse(body);
  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { folderId, password, expiresAt, maxUploadSize, allowedMimeTypes, maxUploadCount } = result.data;

  const serviceResult = await serviceCreateUploadLink(c.env, userId, {
    folderId,
    password,
    expiresInHours: expiresAt ? Math.round((new Date(expiresAt).getTime() - Date.now()) / (1000 * 60 * 60)) : undefined,
    maxSizeBytes: maxUploadSize,
    allowedMimeTypes,
    maxUploads: maxUploadCount,
  });
  if (!serviceResult.success) {
    throwAppError('FOLDER_NOT_FOUND', serviceResult.error);
  }

  return c.json({
    success: true,
    data: {
      id: serviceResult.uploadLinkId,
      folderId,
      folderName: serviceResult.folderName,
      uploadToken: serviceResult.url.replace('/upload/', ''),
      expiresAt: new Date(
        Date.now() + (expiresAt ? new Date(expiresAt).getTime() - Date.now() : SHARE_DEFAULT_EXPIRY)
      ).toISOString(),
      maxUploadSize,
      allowedMimeTypes: allowedMimeTypes ?? null,
      maxUploadCount: maxUploadCount ?? null,
      createdAt: new Date().toISOString(),
      uploadUrl: serviceResult.url,
    },
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 公开端点（无鉴权，通过 shareId / uploadToken 访问）
// ═══════════════════════════════════════════════════════════════════════════

// ── Public: get share info（含文件夹子文件列表）────────────────────────────
// POST /api/share/:id  body: { password? } —— 密码走 body，避免出现在 URL / 访问日志
app.post('/:id', async (c) => {
  const shareId = c.req.param('id');
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const password = typeof body?.password === 'string' ? body.password : undefined;
  const db = getDb(c.env.DB);

  const resolved = await resolveDownloadShare(db, shareId, password, c.env);
  if ('error' in resolved) {
    throwApiError(resolved.error!);
  }

  const { share } = resolved;
  // 已进入回收站（软删除）的文件不再通过分享对外提供
  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, share.fileId), isNull(files.deletedAt)))
    .get();
  if (!file) throwAppError('FILE_NOT_FOUND');

  // 文件夹分享：返回一层子文件列表（不递归，支持前端分页浏览）
  let children: Array<{
    id: string;
    name: string;
    size: number;
    mimeType: string | null;
    isFolder: boolean;
    updatedAt: string;
  }> | null = null;
  if (file.isFolder) {
    const rows = await db
      .select()
      .from(files)
      .where(and(eq(files.parentId, file.id), eq(files.userId, share.userId), isNull(files.deletedAt)))
      .all();
    children = rows.map((f) => ({
      id: f.id,
      name: f.name,
      size: f.size,
      mimeType: f.mimeType,
      isFolder: f.isFolder,
      updatedAt: f.updatedAt,
    }));
  }

  // 只有成功拿到分享内容才计一次浏览：密码错误 / 过期在 resolveDownloadShare 就已拦截。
  c.executionCtx.waitUntil(recordShareAccess(c, share.id, 'view'));

  return c.json({
    success: true,
    data: {
      id: share.id,
      file: {
        id: file.id,
        name: file.name,
        size: file.size,
        mimeType: file.mimeType,
        isFolder: file.isFolder,
      },
      children,
      expiresAt: share.expiresAt,
      downloadLimit: share.downloadLimit,
      downloadCount: share.downloadCount,
      hasPassword: !!share.password,
    },
  });
});

/**
 * 验证文件夹是否属于分享文件夹的子目录（递归验证）
 * 返回从分享根目录到目标文件夹的路径信息
 */
async function validateSubfolder(
  db: ReturnType<typeof getDb>,
  shareRootId: string,
  targetFolderId: string
): Promise<{ valid: boolean; path: Array<{ id: string; name: string; isFolder: true }> }> {
  if (targetFolderId === shareRootId) {
    return { valid: true, path: [] };
  }

  const path: Array<{ id: string; name: string; isFolder: true }> = [];
  let currentId: string | null = targetFolderId;
  const visited = new Set<string>();

  while (currentId && currentId !== shareRootId) {
    if (visited.has(currentId)) {
      return { valid: false, path: [] };
    }
    visited.add(currentId);

    const folder = await db
      .select()
      .from(files)
      .where(and(eq(files.id, currentId), eq(files.isFolder, true), isNull(files.deletedAt)))
      .get();

    if (!folder) {
      return { valid: false, path: [] };
    }

    path.unshift({ id: folder.id, name: folder.name, isFolder: true });
    currentId = folder.parentId;
  }

  if (currentId !== shareRootId) {
    return { valid: false, path: [] };
  }

  return { valid: true, path };
}

// ── Public: get subfolder contents（获取子文件夹内容）────────────────────────
// POST /api/share/:id/folder/:folderId  body: { password? }
app.post('/:id/folder/:folderId', async (c) => {
  const shareId = c.req.param('id');
  const folderId = c.req.param('folderId');
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const password = typeof body?.password === 'string' ? body.password : undefined;
  const db = getDb(c.env.DB);

  const resolved = await resolveDownloadShare(db, shareId, password, c.env);
  if ('error' in resolved) {
    throwApiError(resolved.error!);
  }

  const { share } = resolved;
  const rootFolder = await db
    .select()
    .from(files)
    .where(and(eq(files.id, share.fileId), isNull(files.deletedAt)))
    .get();
  if (!rootFolder?.isFolder) {
    throwAppError('SHARE_FOLDER_NOT_FOUND', '分享文件夹不存在');
  }

  // 验证请求的文件夹是否属于分享文件夹的子目录
  const validation = await validateSubfolder(db, rootFolder.id, folderId);
  if (!validation.valid) {
    throwAppError('FILE_NOT_FOUND', '文件夹不存在或不属于此分享');
  }

  // 获取目标文件夹信息
  const targetFolder = await db
    .select()
    .from(files)
    .where(and(eq(files.id, folderId), eq(files.isFolder, true), isNull(files.deletedAt)))
    .get();
  if (!targetFolder) {
    throwAppError('FILE_NOT_FOUND', '文件夹不存在');
  }

  // 获取子文件列表
  const rows = await db
    .select()
    .from(files)
    .where(and(eq(files.parentId, folderId), eq(files.userId, share.userId), isNull(files.deletedAt)))
    .all();

  const children = rows.map((f) => ({
    id: f.id,
    name: f.name,
    size: f.size,
    mimeType: f.mimeType,
    isFolder: f.isFolder,
    updatedAt: f.updatedAt,
  }));

  return c.json({
    success: true,
    data: {
      folder: {
        id: targetFolder.id,
        name: targetFolder.name,
        size: targetFolder.size,
        mimeType: targetFolder.mimeType,
        isFolder: true,
      },
      children,
      path: validation.path,
    },
  });
});

const MAX_PREVIEW_SIZE = 10 * 1024 * 1024;

// ── Public: preview（支持图片/视频/音频/PDF/文本）────────────────────────────
app.get('/:id/preview', async (c) => {
  const shareId = c.req.param('id');
  const password = c.req.query('password');
  const db = getDb(c.env.DB);

  const resolved = await resolveDownloadShare(db, shareId, password, c.env);
  if ('error' in resolved) {
    throwApiError(resolved.error!);
  }

  const { share } = resolved;
  // 已进入回收站（软删除）的文件不再通过分享对外提供
  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, share.fileId), isNull(files.deletedAt)))
    .get();
  if (!file) throwAppError('FILE_NOT_FOUND');

  if (!isPreviewableMimeType(file.mimeType, file.name)) {
    throwAppError('VALIDATION_ERROR', '该文件类型不支持预览');
  }

  if (file.size > MAX_PREVIEW_SIZE && !file.mimeType?.startsWith('video/') && !file.mimeType?.startsWith('audio/')) {
    // 这是「已有文件太大无法预览」，不是请求体过大，413 语义不贴切，保留 400
    throwAppError('PREVIEW_TOO_LARGE', '文件过大，请下载后查看');
  }

  try {
    const stream = await openFileStream(c.env, file);
    return new Response(stream, {
      headers: { 'Content-Type': file.mimeType!, 'Cache-Control': 'private, max-age=300' },
    });
  } catch (e: any) {
    throwAppError('FILE_DOWNLOAD_FAILED', String(e?.message || '下载失败'));
  }
});

// ── Public: stream preview（视频/音频流式预览，支持 Range）────────────────────
app.get('/:id/stream', async (c) => {
  const shareId = c.req.param('id');
  const password = c.req.query('password');
  const db = getDb(c.env.DB);

  const resolved = await resolveDownloadShare(db, shareId, password, c.env);
  if ('error' in resolved) {
    throwApiError(resolved.error!);
  }

  const { share } = resolved;
  // 已进入回收站（软删除）的文件不再通过分享对外提供
  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, share.fileId), isNull(files.deletedAt)))
    .get();
  if (!file) throwAppError('FILE_NOT_FOUND');

  if (!file.mimeType?.startsWith('video/') && !file.mimeType?.startsWith('audio/')) {
    throwAppError('VALIDATION_ERROR', '仅支持视频/音频流式预览');
  }

  const encKey = getEncryptionKey(c.env);
  const range = c.req.header('Range');

  try {
    // ── Telegram 桶路径 ───────────────────────────────────────────────
    if (file.bucketId) {
      const bkt = await db.select().from(storageBuckets).where(eq(storageBuckets.id, file.bucketId)).get();
      if (bkt?.provider === 'telegram') {
        const ref = await db.select().from(telegramFileRefs).where(eq(telegramFileRefs.fileId, file.id)).get();
        if (!ref) throwAppError('TG_REF_NOT_FOUND', '未找到 Telegram 文件引用');
        const tgConfig = await resolveTgBucketConfig(db, file.bucketId, encKey);
        if (!tgConfig) throwAppError('TG_CONFIG_ERROR', '无法加载 Telegram 配置');

        const body = isChunkedFileId(ref.tgFileId)
          ? await tgDownloadChunked(tgConfig, ref.tgFileId, db)
          : (await tgDownloadFile(tgConfig, ref.tgFileId)).body;
        if (!body) throwAppError('FILE_CONTENT_NOT_FOUND');
        const fileSize = file.size;

        if (range) {
          const parts = range.replace(/bytes=/, '').split('-');
          const start = parseInt(parts[0] || '0', 10);
          const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
          return new Response(sliceReadableStream(body, start, end), {
            status: 206,
            headers: {
              'Content-Type': file.mimeType!,
              'Content-Length': String(end - start + 1),
              'Content-Range': `bytes ${start}-${end}/${fileSize}`,
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'private, max-age=300',
            },
          });
        }
        return new Response(body, {
          headers: {
            'Content-Type': file.mimeType!,
            'Content-Length': String(fileSize),
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'private, max-age=300',
          },
        });
      }
    }

    // ── S3/R2/OSS 等标准存储路径 ───────────────────────────────────
    const bucketConfig = await resolveBucketConfig(db, share.userId, encKey, file.bucketId, file.parentId);
    if (!bucketConfig) throwAppError('NO_STORAGE_CONFIGURED', '存储桶未配置');

    const rangeHeader = range ? `bytes=${range.replace(/bytes=/, '')}` : undefined;
    const s3Res = await s3Get(bucketConfig, file.r2Key, rangeHeader ? { range: rangeHeader } : undefined);
    if (!s3Res.ok && s3Res.status !== 206) throwAppError('FILE_CONTENT_NOT_FOUND');

    const fileSize = file.size || parseInt(s3Res.headers.get('content-length') || '0', 10);

    if (s3Res.status === 206 || range) {
      const parts = range!.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0] || '0', 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      const chunkSize = end - start + 1;

      return new Response(s3Res.body, {
        status: 206,
        headers: {
          'Content-Type': file.mimeType!,
          'Content-Length': String(chunkSize),
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, max-age=300',
        },
      });
    }

    return new Response(s3Res.body, {
      headers: {
        'Content-Type': file.mimeType!,
        'Content-Length': String(fileSize),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=300',
      },
    });
  } catch (e: any) {
    throwAppError('FILE_DOWNLOAD_FAILED', String(e?.message || '下载失败'));
  }
});

// ── Public: raw text content（文本内容预览）──────────────────────────────────
app.get('/:id/raw', async (c) => {
  const shareId = c.req.param('id');
  const password = c.req.query('password');
  const db = getDb(c.env.DB);

  const resolved = await resolveDownloadShare(db, shareId, password, c.env);
  if ('error' in resolved) {
    throwApiError(resolved.error!);
  }

  const { share } = resolved;
  // 已进入回收站（软删除）的文件不再通过分享对外提供
  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, share.fileId), isNull(files.deletedAt)))
    .get();
  if (!file) throwAppError('FILE_NOT_FOUND');

  const isTextFile =
    file.mimeType?.startsWith('text/') ||
    file.mimeType === 'application/json' ||
    file.mimeType === 'application/xml' ||
    file.mimeType === 'application/javascript' ||
    file.mimeType === 'application/typescript';

  if (!isTextFile) {
    throwAppError('VALIDATION_ERROR', '仅支持文本文件预览');
  }

  if (file.size > MAX_PREVIEW_SIZE) {
    // 这是「已有文件太大无法预览」，不是请求体过大，413 语义不贴切，保留 400
    throwAppError('PREVIEW_TOO_LARGE', '文件过大，请下载后查看');
  }

  const encKey = getEncryptionKey(c.env);
  try {
    const buf = await fetchFileContent(c.env, db, encKey, file);
    let text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
    if (/[\ufffd]/.test(text)) {
      try {
        const gbkDecoder = new TextDecoder('gbk', { fatal: false });
        text = gbkDecoder.decode(buf);
      } catch {
        // GBK 解码失败，保持 UTF-8 结果
      }
    }
    return c.json({ success: true, data: { content: text, mimeType: file.mimeType } });
  } catch (e: any) {
    throwAppError('FILE_DOWNLOAD_FAILED', String(e?.message || '下载失败'));
  }
});

// ── Public: preview info（获取预览信息）──────────────────────────────────────
app.get('/:id/preview-info', async (c) => {
  const shareId = c.req.param('id');
  const password = c.req.query('password');
  const db = getDb(c.env.DB);

  const resolved = await resolveDownloadShare(db, shareId, password, c.env);
  if ('error' in resolved) {
    throwApiError(resolved.error!);
  }

  const { share } = resolved;
  // 已进入回收站（软删除）的文件不再通过分享对外提供
  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, share.fileId), isNull(files.deletedAt)))
    .get();
  if (!file) throwAppError('FILE_NOT_FOUND');

  const previewType = getPreviewType(file.mimeType, file.name);
  const canPreview = isPreviewableMimeType(file.mimeType, file.name);

  return c.json({
    success: true,
    data: {
      id: file.id,
      name: file.name,
      size: file.size,
      mimeType: file.mimeType,
      previewType,
      canPreview,
    },
  });
});

// ── Public: download single file via share ────────────────────────────────
app.get('/:id/download', async (c) => {
  const shareId = c.req.param('id');
  const password = c.req.query('password');
  const db = getDb(c.env.DB);

  const resolved = await resolveDownloadShare(db, shareId, password, c.env);
  if ('error' in resolved) {
    throwApiError(resolved.error!);
  }

  const { share } = resolved;

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, share.fileId), isNull(files.deletedAt)))
    .get();
  if (!file) throwAppError('FILE_NOT_FOUND');
  if (file.isFolder) {
    throwAppError('VALIDATION_ERROR', '文件夹请使用 /zip 端点下载');
  }

  const atomicIncrement = await db
    .update(shares)
    .set({ downloadCount: sql`${shares.downloadCount} + 1` })
    .where(and(eq(shares.id, shareId), sql`(download_limit IS NULL OR download_count < download_limit)`))
    .run();
  if (atomicIncrement.meta.changes === 0) {
    throwAppError('SHARE_DOWNLOAD_LIMIT_EXCEEDED', '下载次数已达上限');
  }
  c.executionCtx.waitUntil(recordShareAccess(c, shareId, 'download'));

  try {
    const stream = await openFileStream(c.env, file);

    c.executionCtx.waitUntil(
      (async () => {
        try {
          await createNotification(c.env, {
            userId: share.userId,
            type: 'share_received',
            title: '您的分享文件被下载',
            body: `文件「${file.name}」已被下载`,
            data: {
              shareId,
              fileId: file.id,
              fileName: file.name,
              downloadCount: share.downloadCount + 1,
            },
          });
        } catch (error) {
          logger.error('SHARE', '发送通知失败', {}, error);
        }
      })()
    );

    return new Response(stream, {
      headers: {
        'Content-Type': file.mimeType || 'application/octet-stream',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        'Content-Length': file.size.toString(),
      },
    });
  } catch (e: any) {
    throwAppError('FILE_DOWNLOAD_FAILED', String(e?.message || '下载失败'));
  }
});

// ── Public: download folder as ZIP ────────────────────────────────────────
// GET /api/share/:id/zip?password=...&fileIds=id1,id2,...
// fileIds 为可选筛选（仅打包指定子文件，不传则打包全部）
app.get('/:id/zip', async (c) => {
  const shareId = c.req.param('id');
  const password = c.req.query('password');
  const fileIdsParam = c.req.query('fileIds'); // 可选：逗号分隔的文件 ID
  const db = getDb(c.env.DB);

  const resolved = await resolveDownloadShare(db, shareId, password, c.env);
  if ('error' in resolved) {
    throwApiError(resolved.error!);
  }

  const { share } = resolved;

  const folder = await db
    .select()
    .from(files)
    .where(and(eq(files.id, share.fileId), isNull(files.deletedAt)))
    .get();
  if (!folder) throwAppError('FOLDER_NOT_FOUND');
  if (!folder.isFolder) {
    throwAppError('VALIDATION_ERROR', '此分享不是文件夹');
  }

  // 收集要打包的文件
  let entries: Array<{ file: typeof files.$inferSelect; relativePath: string }>;
  if (fileIdsParam) {
    // 仅打包用户指定的文件 ID（需验证它们属于此文件夹）
    const selectedIds = fileIdsParam.split(',').filter(Boolean);
    const selectedFiles = await db
      .select()
      .from(files)
      .where(and(eq(files.parentId, folder.id), inArray(files.id, selectedIds), isNull(files.deletedAt)))
      .all();
    entries = selectedFiles.filter((f) => !f.isFolder).map((f) => ({ file: f, relativePath: f.name }));
  } else {
    entries = await collectFolderFiles(db, folder.id, '', share.userId);
  }

  if (entries.length === 0) {
    throwAppError('VALIDATION_ERROR', '文件夹为空');
  }

  // 安全限制：单次 ZIP 最多 200 个文件（总量受 ZIP32 4GB 上限约束）
  const MAX_ZIP_FILES = 200;
  if (entries.length > MAX_ZIP_FILES) {
    throwAppError('VALIDATION_ERROR', `ZIP 打包最多 ${MAX_ZIP_FILES} 个文件，当前 ${entries.length} 个`);
  }
  try {
    assertZipLimits(entries.map((e) => e.file));
  } catch (error) {
    throwAppError('VALIDATION_ERROR', error instanceof Error ? error.message : 'ZIP 打包参数超出限制');
  }

  // 更新下载计数（整个 ZIP 算一次下载）— 原子操作，防止超额下载
  const atomicIncrement = await db
    .update(shares)
    .set({ downloadCount: sql`${shares.downloadCount} + 1` })
    .where(and(eq(shares.id, shareId), sql`(download_limit IS NULL OR download_count < download_limit)`))
    .run();
  if (atomicIncrement.meta.changes === 0) {
    throwAppError('SHARE_DOWNLOAD_LIMIT_EXCEEDED', '下载次数已达上限');
  }
  c.executionCtx.waitUntil(recordShareAccess(c, shareId, 'download'));

  // 流式打包：文件内容不进入 Worker 内存
  const sources = entries.map(({ file, relativePath }) => ({
    name: relativePath,
    size: file.size,
    modDate: new Date(file.updatedAt),
    open: () => openFileStream(c.env, file),
  }));

  const zipName = `${folder.name}.zip`;

  return new Response(createZipStream(sources), {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`,
    },
  });
});

// ── Public: download single child file within a folder share ──────────────
// GET /api/share/:id/file/:fileId/download?password=...
app.get('/:id/file/:fileId/download', async (c) => {
  const shareId = c.req.param('id');
  const childFileId = c.req.param('fileId');
  const password = c.req.query('password');
  const db = getDb(c.env.DB);

  const resolved = await resolveDownloadShare(db, shareId, password, c.env);
  if ('error' in resolved) {
    throwApiError(resolved.error!);
  }

  const { share } = resolved;
  const folder = await db
    .select()
    .from(files)
    .where(and(eq(files.id, share.fileId), isNull(files.deletedAt)))
    .get();
  if (!folder?.isFolder) {
    throwAppError('SHARE_FOLDER_NOT_FOUND', '分享文件夹不存在');
  }

  // 验证 childFileId 属于此文件夹（一级，防止路径遍历）
  const childFile = await db
    .select()
    .from(files)
    .where(and(eq(files.id, childFileId), eq(files.parentId, folder.id), isNull(files.deletedAt)))
    .get();
  if (!childFile || childFile.isFolder) {
    throwAppError('FILE_NOT_FOUND');
  }

  try {
    const stream = await openFileStream(c.env, childFile);
    c.executionCtx.waitUntil(recordShareAccess(c, shareId, 'download'));
    return new Response(stream, {
      headers: {
        'Content-Type': childFile.mimeType || 'application/octet-stream',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(childFile.name)}`,
        'Content-Length': childFile.size.toString(),
      },
    });
  } catch (e: any) {
    throwAppError('FILE_DOWNLOAD_FAILED', String(e?.message || '下载失败'));
  }
});

// ── Public: preview child file within a folder share ────────────────────────
// GET /api/share/:id/file/:fileId/preview?password=...
app.get('/:id/file/:fileId/preview', async (c) => {
  const shareId = c.req.param('id');
  const childFileId = c.req.param('fileId');
  const password = c.req.query('password');
  const db = getDb(c.env.DB);

  const resolved = await resolveDownloadShare(db, shareId, password, c.env);
  if ('error' in resolved) {
    throwApiError(resolved.error!);
  }

  const { share } = resolved;
  const folder = await db
    .select()
    .from(files)
    .where(and(eq(files.id, share.fileId), isNull(files.deletedAt)))
    .get();
  if (!folder?.isFolder) {
    throwAppError('SHARE_FOLDER_NOT_FOUND', '分享文件夹不存在');
  }

  const childFile = await db
    .select()
    .from(files)
    .where(and(eq(files.id, childFileId), eq(files.parentId, folder.id), isNull(files.deletedAt)))
    .get();
  if (!childFile || childFile.isFolder) {
    throwAppError('FILE_NOT_FOUND');
  }

  if (!isPreviewableMimeType(childFile.mimeType, childFile.name)) {
    throwAppError('VALIDATION_ERROR', '该文件类型不支持预览');
  }

  if (
    childFile.size > MAX_PREVIEW_SIZE &&
    !childFile.mimeType?.startsWith('video/') &&
    !childFile.mimeType?.startsWith('audio/')
  ) {
    // 这是「已有文件太大无法预览」，不是请求体过大，413 语义不贴切，保留 400
    throwAppError('PREVIEW_TOO_LARGE', '文件过大，请下载后查看');
  }

  try {
    const stream = await openFileStream(c.env, childFile);
    return new Response(stream, {
      headers: { 'Content-Type': childFile.mimeType!, 'Cache-Control': 'private, max-age=300' },
    });
  } catch (e: any) {
    throwAppError('STORAGE_FETCH_FAILED', e?.message);
  }
});

// ── Public: stream child file (video/audio) within a folder share ───────────
// GET /api/share/:id/file/:fileId/stream?password=...
app.get('/:id/file/:fileId/stream', async (c) => {
  const shareId = c.req.param('id');
  const childFileId = c.req.param('fileId');
  const password = c.req.query('password');
  const db = getDb(c.env.DB);

  const resolved = await resolveDownloadShare(db, shareId, password, c.env);
  if ('error' in resolved) {
    throwApiError(resolved.error!);
  }

  const { share } = resolved;
  const folder = await db
    .select()
    .from(files)
    .where(and(eq(files.id, share.fileId), isNull(files.deletedAt)))
    .get();
  if (!folder?.isFolder) {
    throwAppError('SHARE_FOLDER_NOT_FOUND', '分享文件夹不存在');
  }

  const childFile = await db
    .select()
    .from(files)
    .where(and(eq(files.id, childFileId), eq(files.parentId, folder.id), isNull(files.deletedAt)))
    .get();
  if (!childFile || childFile.isFolder) {
    throwAppError('FILE_NOT_FOUND');
  }

  if (!childFile.mimeType?.startsWith('video/') && !childFile.mimeType?.startsWith('audio/')) {
    throwAppError('FILE_PREVIEW_NOT_SUPPORTED', '仅支持视频/音频流式预览');
  }

  const encKey = getEncryptionKey(c.env);
  const range = c.req.header('Range');

  try {
    // ── Telegram 桶路径 ───────────────────────────────────────────────
    if (childFile.bucketId) {
      const bkt = await db.select().from(storageBuckets).where(eq(storageBuckets.id, childFile.bucketId)).get();
      if (bkt?.provider === 'telegram') {
        const ref = await db.select().from(telegramFileRefs).where(eq(telegramFileRefs.fileId, childFile.id)).get();
        if (!ref) throwAppError('TG_REF_NOT_FOUND', '未找到 Telegram 文件引用');
        const tgConfig = await resolveTgBucketConfig(db, childFile.bucketId, encKey);
        if (!tgConfig) throwAppError('TG_CONFIG_ERROR', '无法加载 Telegram 配置');

        const body = isChunkedFileId(ref.tgFileId)
          ? await tgDownloadChunked(tgConfig, ref.tgFileId, db)
          : (await tgDownloadFile(tgConfig, ref.tgFileId)).body;
        if (!body) throwAppError('FILE_CONTENT_NOT_FOUND');
        const fileSize = childFile.size;

        if (range) {
          const parts = range.replace(/bytes=/, '').split('-');
          const start = parseInt(parts[0] || '0', 10);
          const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
          return new Response(sliceReadableStream(body, start, end), {
            status: 206,
            headers: {
              'Content-Type': childFile.mimeType!,
              'Content-Length': String(end - start + 1),
              'Content-Range': `bytes ${start}-${end}/${fileSize}`,
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'private, max-age=300',
            },
          });
        }
        return new Response(body, {
          headers: {
            'Content-Type': childFile.mimeType!,
            'Content-Length': String(fileSize),
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'private, max-age=300',
          },
        });
      }
    }

    // ── S3/R2/OSS 等标准存储路径 ───────────────────────────────────
    const bucketConfig = await resolveBucketConfig(db, share.userId, encKey, childFile.bucketId, childFile.parentId);
    if (!bucketConfig) throwAppError('NO_STORAGE_CONFIGURED', '存储桶未配置');

    const rangeHeader = range ? `bytes=${range.replace(/bytes=/, '')}` : undefined;
    const s3Res = await s3Get(bucketConfig, childFile.r2Key, rangeHeader ? { range: rangeHeader } : undefined);
    if (!s3Res.ok && s3Res.status !== 206) throwAppError('FILE_CONTENT_NOT_FOUND');

    const fileSize = childFile.size || parseInt(s3Res.headers.get('content-length') || '0', 10);

    if (s3Res.status === 206 || range) {
      const parts = range!.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0] || '0', 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      const chunkSize = end - start + 1;

      return new Response(s3Res.body, {
        status: 206,
        headers: {
          'Content-Type': childFile.mimeType!,
          'Content-Length': String(chunkSize),
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, max-age=300',
        },
      });
    }

    return new Response(s3Res.body, {
      headers: {
        'Content-Type': childFile.mimeType!,
        'Content-Length': fileSize.toString(),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=300',
      },
    });
  } catch (e: any) {
    throwAppError('STORAGE_FETCH_FAILED', e?.message);
  }
});

// ── Public: raw text content of child file within a folder share ────────────
// GET /api/share/:id/file/:fileId/raw?password=...
app.get('/:id/file/:fileId/raw', async (c) => {
  const shareId = c.req.param('id');
  const childFileId = c.req.param('fileId');
  const password = c.req.query('password');
  const db = getDb(c.env.DB);

  const resolved = await resolveDownloadShare(db, shareId, password, c.env);
  if ('error' in resolved) {
    throwApiError(resolved.error!);
  }

  const { share } = resolved;
  const folder = await db
    .select()
    .from(files)
    .where(and(eq(files.id, share.fileId), isNull(files.deletedAt)))
    .get();
  if (!folder?.isFolder) {
    throwAppError('SHARE_FOLDER_NOT_FOUND', '分享文件夹不存在');
  }

  const childFile = await db
    .select()
    .from(files)
    .where(and(eq(files.id, childFileId), eq(files.parentId, folder.id), isNull(files.deletedAt)))
    .get();
  if (!childFile || childFile.isFolder) {
    throwAppError('FILE_NOT_FOUND');
  }

  const isTextFile =
    childFile.mimeType?.startsWith('text/') ||
    childFile.mimeType === 'application/json' ||
    childFile.mimeType === 'application/xml' ||
    childFile.mimeType === 'application/javascript' ||
    childFile.mimeType === 'application/typescript';

  if (!isTextFile) {
    throwAppError('VALIDATION_ERROR', '仅支持文本文件预览');
  }

  if (childFile.size > MAX_PREVIEW_SIZE) {
    // 这是「已有文件太大无法预览」，不是请求体过大，413 语义不贴切，保留 400
    throwAppError('PREVIEW_TOO_LARGE', '文件过大，请下载后查看');
  }

  const encKey = getEncryptionKey(c.env);
  try {
    const buf = await fetchFileContent(c.env, db, encKey, childFile);
    let text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
    if (/[\ufffd]/.test(text)) {
      try {
        const gbkDecoder = new TextDecoder('gbk', { fatal: false });
        text = gbkDecoder.decode(buf);
      } catch {
        // GBK 解码失败，保持 UTF-8 结果
      }
    }
    return c.json({ success: true, data: { content: text, mimeType: childFile.mimeType } });
  } catch (e: any) {
    throwAppError('STORAGE_FETCH_FAILED', e?.message);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// 上传链接公开端点
// ═══════════════════════════════════════════════════════════════════════════

// ── Public: get upload link info ──────────────────────────────────────────
// GET /api/share/upload/:token?password=...
app.get('/upload/:token', async (c) => {
  const token = c.req.param('token');
  const password = c.req.query('password');
  const db = getDb(c.env.DB);

  const resolved = await resolveUploadShare(db, token, password, c.env);
  if ('error' in resolved) {
    throwApiError(resolved.error!);
  }

  const { share } = resolved;
  const folder = await db
    .select()
    .from(files)
    .where(and(eq(files.id, share.fileId), isNull(files.deletedAt)))
    .get();
  if (!folder) throwAppError('FOLDER_NOT_FOUND', '目标文件夹不存在');

  const parsedAllowedMimes: string[] | null = share.uploadAllowedMimeTypes
    ? JSON.parse(share.uploadAllowedMimeTypes)
    : null;

  return c.json({
    success: true,
    data: {
      token,
      folderName: folder.name,
      expiresAt: share.expiresAt,
      hasPassword: !!share.password,
      maxUploadSize: share.maxUploadSize ?? MAX_FILE_SIZE,
      allowedMimeTypes: parsedAllowedMimes,
      maxUploadCount: share.maxUploadCount,
      uploadCount: share.uploadCount,
    },
  });
});

// ── Public: upload file via upload link ───────────────────────────────────
// POST /api/share/upload/:token
// Body: multipart/form-data { file, password? }
app.post('/upload/:token', async (c) => {
  const token = c.req.param('token');
  const contentType = c.req.header('Content-Type') || '';
  if (!contentType.includes('multipart/form-data')) {
    throwAppError('VALIDATION_ERROR', '请使用 multipart/form-data 格式上传');
  }

  // 先看 Content-Length，避免超大请求进入 formData() 全量缓冲
  const declaredLength = Number(c.req.header('Content-Length') || '0');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BUFFERED_TRANSFER_BYTES + 1024 * 1024) {
    throwAppError('FILE_TOO_LARGE', `单次上传上限 ${MAX_BUFFERED_TRANSFER_BYTES / 1024 / 1024}MB`);
  }

  const formData = await c.req.formData();
  const password = formData.get('password') as string | null;
  const uploadFile = formData.get('file') as File | null;

  if (!uploadFile) {
    throwAppError('VALIDATION_ERROR', '请选择文件');
  }
  // 统一入口：文件名先校验/规范化
  const safeFileName = normalizeEntryName(uploadFile.name);

  const db = getDb(c.env.DB);

  // 上传链接密码尝试限流：同一 token + IP 15 分钟内最多 10 次失败
  const attemptKey = `share-upload:${token}`;
  const clientIp = c.req.header('CF-Connecting-IP') || c.req.header('X-Forwarded-For') || 'unknown';
  const attemptWindowStart = new Date(Date.now() - 15 * 60_000).toISOString();
  const failedAttempts = await db
    .select({ cnt: count(loginAttempts.id) })
    .from(loginAttempts)
    .where(
      and(
        eq(loginAttempts.email, attemptKey),
        eq(loginAttempts.ipAddress, clientIp),
        eq(loginAttempts.success, false),
        gt(loginAttempts.createdAt, attemptWindowStart)
      )
    )
    .get();

  if ((failedAttempts?.cnt ?? 0) >= 10) {
    throwAppError('RATE_LIMIT_EXCEEDED', '密码错误次数过多，请稍后再试');
  }

  const resolved = await resolveUploadShare(db, token, password ?? undefined, c.env);
  if ('error' in resolved) {
    if (resolved.error?.code === ERROR_CODES.SHARE_PASSWORD_INVALID.code) {
      await db.insert(loginAttempts).values({
        id: crypto.randomUUID(),
        email: attemptKey,
        ipAddress: clientIp,
        success: false,
        userAgent: c.req.header('User-Agent') ?? null,
        createdAt: new Date().toISOString(),
      });
    }
    throwApiError(resolved.error!);
  }

  const { share } = resolved;

  // 检查文件大小（同时受网关内存硬上限约束，避免 Worker OOM）
  const maxSize = Math.min(share.maxUploadSize ?? MAX_FILE_SIZE, MAX_BUFFERED_TRANSFER_BYTES);
  if (uploadFile.size > maxSize) {
    throwAppError('FILE_TOO_LARGE', `文件大小超过限制（此链接最大 ${(maxSize / 1024 / 1024).toFixed(0)}MB）`);
  }

  // 检查 MIME 类型（优先使用上传链接自身的限制，其次继承文件夹限制）
  const fileMime = inferMimeType(safeFileName, uploadFile.type);
  const parsedLinkMimes: string[] | null = share.uploadAllowedMimeTypes
    ? JSON.parse(share.uploadAllowedMimeTypes)
    : null;

  if (parsedLinkMimes && parsedLinkMimes.length > 0) {
    const allowed = parsedLinkMimes.some((m) =>
      m.endsWith('/*') ? fileMime.startsWith(m.slice(0, -1)) : m === fileMime
    );
    if (!allowed) {
      throwAppError('VALIDATION_ERROR', `此上传链接仅允许上传以下类型的文件: ${parsedLinkMimes.join(', ')}`);
    }
  } else {
    // 继承文件夹 allowedMimeTypes 限制
    const mimeCheck = await checkFolderMimeTypeRestriction(db, share.fileId, fileMime);
    if (!mimeCheck.allowed) {
      throwAppError('VALIDATION_ERROR', `目标文件夹仅允许上传以下类型的文件: ${mimeCheck.allowedTypes?.join(', ')}`);
    }
  }

  // 获取目标文件夹和存储桶配置（以文件夹 owner 身份写入）
  const folder = await db
    .select()
    .from(files)
    .where(and(eq(files.id, share.fileId), eq(files.userId, share.userId), isNull(files.deletedAt)))
    .get();
  if (!folder) {
    throwAppError('FOLDER_NOT_FOUND', '目标文件夹不存在');
  }

  const folderOwnerId = folder.userId;
  const encKey = getEncryptionKey(c.env);
  const bucketConfig = await resolveBucketConfig(db, folderOwnerId, encKey, folder.bucketId, folder.id);

  if (!bucketConfig && !c.env.FILES) {
    throwAppError('NO_STORAGE_CONFIGURED', '存储桶未配置');
  }

  // 检查文件所有者的个人存储配额（防止通过分享链接绕过限制）
  const ownerUser = await db.select().from(users).where(eq(users.id, folderOwnerId)).get();
  if (
    ownerUser &&
    ownerUser.storageQuota !== null &&
    (ownerUser.storageUsed ?? 0) + uploadFile.size > (ownerUser.storageQuota ?? 0)
  ) {
    throwAppError('STORAGE_EXCEEDED', '文件所有者存储空间不足，无法上传');
  }

  const fileId = crypto.randomUUID();
  const now = new Date().toISOString();
  const r2Key = `files/${folderOwnerId}/${fileId}/${encodeFilename(safeFileName)}`;
  const path = folder.teamId
    ? await buildTeamFilePath(db, folder.teamId, share.fileId, safeFileName)
    : await buildFilePath(db, folderOwnerId, share.fileId, safeFileName);

  // 原子占用一次上传名额：先读后增在并发下会突破 maxUploadCount
  const reservation = await db
    .update(shares)
    .set({ uploadCount: sql`${shares.uploadCount} + 1` })
    .where(
      share.maxUploadCount !== null
        ? and(eq(shares.id, share.id), sql`${shares.uploadCount} < ${share.maxUploadCount}`)
        : eq(shares.id, share.id)
    )
    .returning({ uploadCount: shares.uploadCount });

  if (reservation.length === 0) {
    // 上传次数达上限用专用码（S005/403），不要退化成参数错误（G100/400）
    throwAppError('SHARE_UPLOAD_LIMIT_EXCEEDED', `此上传链接最多允许上传 ${share.maxUploadCount} 个文件，已达上限`);
  }
  const newUploadCount = reservation[0].uploadCount;

  const fileBuffer = await uploadFile.arrayBuffer();

  // 写入存储
  if (bucketConfig?.provider === 'telegram') {
    const bkt = await db.select().from(storageBuckets).where(eq(storageBuckets.id, bucketConfig.id)).get();
    if (!bkt) {
      throwAppError('TG_CONFIG_ERROR', '无法加载 Telegram 配置');
    }
    const botToken = await decryptSecret(bkt.accessKeyId, encKey);
    const tgConfig: TelegramBotConfig = {
      botToken,
      chatId: bkt.bucketName,
      apiBase: bkt.endpoint || undefined,
    };
    let tgFileId: string;
    let tgFileSize: number;
    if (needsChunking(fileBuffer.byteLength)) {
      const chunked = await tgUploadChunked(tgConfig, fileBuffer, safeFileName, fileMime, db, bucketConfig.id);
      tgFileId = chunked.virtualFileId;
      tgFileSize = chunked.totalBytes;
    } else {
      const caption = `📁 ${safeFileName}\n🗂 OSSshelf Upload Link | ${now.slice(0, 10)}`;
      const result = await tgUploadFile(tgConfig, fileBuffer, safeFileName, fileMime, caption);
      tgFileId = result.fileId;
      tgFileSize = result.fileSize;
    }
    await db.insert(telegramFileRefs).values({
      id: crypto.randomUUID(),
      fileId,
      r2Key,
      tgFileId,
      tgFileSize,
      bucketId: bucketConfig.id,
      createdAt: now,
    });
  } else if (bucketConfig) {
    await s3Put(bucketConfig, r2Key, fileBuffer, fileMime, {
      userId: folderOwnerId,
      originalName: safeFileName,
      uploadedVia: 'upload-link',
    });
  } else if (c.env.FILES) {
    await c.env.FILES.put(r2Key, fileBuffer, {
      httpMetadata: { contentType: fileMime },
      customMetadata: { userId: folderOwnerId, originalName: safeFileName },
    });
  }

  // 写入 files 表
  await db.insert(files).values({
    id: fileId,
    userId: folderOwnerId,
    parentId: share.fileId,
    teamId: folder.teamId ?? null,
    name: safeFileName,
    path,
    type: 'file',
    size: uploadFile.size,
    r2Key,
    mimeType: fileMime || null,
    hash: null,
    refCount: 1,
    isFolder: false,
    bucketId: bucketConfig?.id ?? null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });

  // 存储统计由 files 触发器统一维护。
  c.executionCtx.waitUntil(recordShareAccess(c, share.id, 'upload'));

  c.executionCtx.waitUntil(
    (async () => {
      try {
        await createNotification(c.env, {
          userId: share.userId,
          type: 'upload_link_received',
          title: '您的上传链接收到新文件',
          body: `文件「${safeFileName}」已通过上传链接上传到文件夹「${folder.name}」`,
          data: {
            shareId: share.id,
            fileId,
            fileName: safeFileName,
            folderId: share.fileId,
            folderName: folder.name,
            uploadCount: newUploadCount,
          },
        });
      } catch (error) {
        logger.error('SHARE', '发送通知失败', {}, error);
      }
    })()
  );

  return c.json({
    success: true,
    data: {
      id: fileId,
      name: safeFileName,
      size: uploadFile.size,
      mimeType: fileMime,
      createdAt: now,
    },
  });
});

export default app;
