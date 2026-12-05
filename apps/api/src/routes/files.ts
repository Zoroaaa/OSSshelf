/**
 * files.ts
 * 文件管理路由
 *
 * 功能:
 * - 文件/文件夹的增删改查
 * - 文件上传与下载
 * - 回收站管理
 * - 文件预览与缩略图
 */

import { Hono, type Context } from 'hono';
import {
  buildPathUnderParent,
  insertFileWithUniqueName,
  normalizeEntryName,
  normalizeParentId,
  pathPrefix,
  pathPrefixCondition,
} from '../lib/pathUtils';
import { isFileNameConflictError } from '../lib/dbErrors';
import { eq, and, isNull, isNotNull, like, or, inArray, sql, count, gt, ne, exists } from 'drizzle-orm';
import {
  getDb,
  files,
  users,
  storageBuckets,
  filePermissions,
  telegramFileRefs,
  fileVersions,
  groupMembers,
  userStars,
  shares,
  auditLogs,
  fileTags,
} from '../db';
import { checkFilePermission } from './permissions';
import { inheritParentPermissions } from './permissions';
import {
  restoreFile as serviceRestoreFile,
  renameFile as serviceRenameFile,
  moveFile as serviceMoveFile,
  softDeleteFile as serviceSoftDeleteFile,
  toggleStar as serviceToggleStar,
  calculateFoldersSize,
  type FolderSizeStats,
} from '../lib/fileService';
import { authMiddleware, requireApiKeyScope } from '../middleware/auth';
import { throwAppError, AppError } from '../middleware/error';
import {
  MAX_FILE_SIZE,
  MAX_BUFFERED_TRANSFER_BYTES,
  isPreviewableMimeType,
  inferMimeType,
  logger,
  isEditableFile,
  MAX_EDITABLE_SIZE,
} from '@osshelf/shared';
import type { ErrorCode } from '@osshelf/shared';
import type { Env, Variables } from '../types/env';
import { getTrashRetentionDays } from '../types/env';
import { z } from 'zod';
import { sendNotification } from '../lib/notificationUtils';
import { checkStorageQuotaWarning } from '../lib/quotaNotifier';
import { s3Put, s3Get, decryptSecret } from '../lib/s3client';
import { deleteObjectSafely } from '../lib/storageGC';
import { resolveBucketConfig, checkBucketQuota } from '../lib/bucketResolver';
import { checkFolderMimeTypeRestriction } from '../lib/folderPolicy';
import { getEncryptionKey } from '../lib/crypto';
import { createZipStream, assertZipLimits } from '../lib/zipStream';
import { openFileStream } from '../lib/fileContentHelper';
import { readFileContent } from '../lib/fileContentHelper';
import { toWebVtt } from '../lib/subtitles';
import { createAuditLog, getClientIp, getUserAgent } from '../lib/audit';
import { contentRangeHeader, parseRangeHeader, type ByteRange } from '../lib/httpRange';
import { recordActivityWithEnv } from '../lib/teamActivityService';
import { tgUploadFile, tgDownloadFile, TG_MAX_CHUNKED_FILE_SIZE, type TelegramBotConfig } from '../lib/telegramClient';
import {
  needsChunking,
  tgUploadChunked,
  tgDownloadChunked,
  tgDeleteChunked,
  isChunkedFileId,
} from '../lib/telegramChunked';
import { checkAndClaimDedup, releaseFileRef, computeSha256Hex } from '../lib/dedup';
import { createVersionSnapshot, shouldCreateVersion } from '../lib/versionManager';
import { autoProcessFile, isAIConfigured, enqueueAutoProcessFile } from '../lib/ai/features';
import { deleteFileVector } from '../lib/ai/vectorIndex';
import { invalidateAsset } from '../lib/ai/assetInvalidation';
import { dispatchWebhook } from '../lib/webhook';

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// ── Shared auth helper for pre-middleware routes ───────────────────────────
/**
 * preview / download 路由位于 authMiddleware 挂载点之前，需手动解析 token。
 * 支持 Authorization: Bearer <token> 和 ?token=<token> 两种方式。
 */

async function resolveUserFromRequest(c: Context): Promise<string | undefined> {
  const env = c.env as Env;
  const { verifyJWT } = await import('../lib/crypto');

  const authHeader = c.req.header('Authorization');
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : c.req.query('token');
  if (!token) return undefined;

  try {
    const payload = await verifyJWT(token, env.JWT_SECRET);
    if (!payload?.userId) return undefined;

    // 与 authMiddleware 对齐：校验 KV session 存活与改密时间，确保登出/改密后旧 token 立即失效
    const session = await env.KV.get(`session:${token}`);
    if (!session) return undefined;

    const db = getDb(env.DB);
    const user = await db
      .select({ id: users.id, passwordChangedAt: users.passwordChangedAt })
      .from(users)
      .where(eq(users.id, payload.userId as string))
      .get();
    if (!user) return undefined;

    if (user.passwordChangedAt && payload.iat) {
      const passwordChangedAt = new Date(user.passwordChangedAt).getTime() / 1000;
      if (passwordChangedAt > payload.iat) {
        await env.KV.delete(`session:${token}`);
        return undefined;
      }
    }

    return user.id;
  } catch {
    return undefined;
  }
}

// ── Telegram helper ────────────────────────────────────────────────────────
async function resolveTgBucketConfig(
  db: ReturnType<typeof getDb>,
  bucketId: string,
  encKey: string
): Promise<TelegramBotConfig | null> {
  const bucket = await db.select().from(storageBuckets).where(eq(storageBuckets.id, bucketId)).get();
  if (!bucket || bucket.provider !== 'telegram') return null;
  const botToken = await decryptSecret(bucket.accessKeyId, encKey);
  return {
    botToken,
    chatId: bucket.bucketName,
    apiBase: bucket.endpoint || undefined,
  };
}

const createFolderSchema = z.object({
  name: z.string().min(1, '文件夹名称不能为空').max(255, '名称过长'),
  parentId: z.string().nullable().optional(),
  bucketId: z.string().nullable().optional(),
});

const createFileSchema = z.object({
  name: z.string().min(1, '文件名称不能为空').max(255, '名称过长'),
  content: z.string().optional().default(''),
  parentId: z.string().nullable().optional(),
  bucketId: z.string().nullable().optional(),
  mimeType: z.string().optional(),
});

const updateFileSchema = z.object({
  name: z.string().min(1, '名称不能为空').max(255, '名称过长').optional(),
  parentId: z.string().nullable().optional(),
});

const updateFolderSettingsSchema = z.object({
  allowedMimeTypes: z.array(z.string()).nullable().optional(),
});

const moveFileSchema = z.object({
  targetParentId: z.string().nullable(),
});

// ── Preview (before authMiddleware, supports token query param) ─────────────
app.get('/:id/preview', async (c) => {
  const userId = await resolveUserFromRequest(c);
  if (!userId) throwAppError('UNAUTHORIZED');
  const fileId = c.req.param('id');
  const db = getDb(c.env.DB);
  const encKey = getEncryptionKey(c.env);

  const { hasAccess } = await checkFilePermission(db, fileId, userId!, 'read', c.env);
  if (!hasAccess) throwAppError('FILE_ACCESS_DENIED', '无权访问此文件');

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), isNull(files.deletedAt)))
    .get();
  if (!file) throwAppError('FILE_NOT_FOUND');
  if (file.isFolder) throwAppError('FOLDER_VERSION_NOT_SUPPORTED', '无法预览文件夹');
  if (!isPreviewableMimeType(file.mimeType, file.name)) throwAppError('FILE_PREVIEW_NOT_SUPPORTED');
  const bucketConfig = await resolveBucketConfig(db, file.userId, encKey, file.bucketId, file.parentId);
  const baseHeaders = {
    'Content-Type': file.mimeType || 'application/octet-stream',
    // 私有文件不允许被共享缓存；同时禁止浏览器嗅探 MIME，降低存储型 XSS 风险
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  // 播放器拖动进度依赖 206 + Content-Range；不支持的存储路径显式声明 Accept-Ranges: none
  const rangeHeader = c.req.header('Range');
  // 历史数据可能没有 size：无法校验范围时退回完整响应，避免播放器收到 416
  const parsedRange = file.size > 0 ? parseRangeHeader(rangeHeader, file.size) : null;
  if (parsedRange === 'invalid') {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${file.size}`, 'Accept-Ranges': 'bytes' },
    });
  }
  const range: ByteRange | null = parsedRange;

  const rangedHeaders = (r: ByteRange) => ({
    ...baseHeaders,
    'Content-Length': String(r.end - r.start + 1),
    'Content-Range': contentRangeHeader(r, file.size),
    'Accept-Ranges': 'bytes' as const,
  });
  const fullHeaders = {
    ...baseHeaders,
    'Content-Length': String(file.size),
    'Accept-Ranges': 'bytes' as const,
  };

  // ── Telegram 桶预览路径 ───────────────────────────────────────────────
  if (file.bucketId) {
    const bkt = await db.select().from(storageBuckets).where(eq(storageBuckets.id, file.bucketId)).get();
    if (bkt?.provider === 'telegram') {
      const ref = await db.select().from(telegramFileRefs).where(eq(telegramFileRefs.fileId, fileId)).get();
      if (!ref) {
        throwAppError('TG_REF_NOT_FOUND', '未找到 Telegram 文件引用');
      }
      const tgConfig = await resolveTgBucketConfig(db, file.bucketId, encKey);
      if (!tgConfig) {
        throwAppError('TG_CONFIG_ERROR', '无法加载 Telegram 配置');
      }
      try {
        const body = isChunkedFileId(ref.tgFileId)
          ? await tgDownloadChunked(tgConfig, ref.tgFileId, db)
          : (await tgDownloadFile(tgConfig, ref.tgFileId)).body;
        // Telegram 分片文件无法低成本随机访问，明确不支持 Range，避免播放器误以为可拖动
        return new Response(body, { headers: { ...baseHeaders, 'Content-Length': String(file.size), 'Accept-Ranges': 'none' } });
      } catch (e: any) {
        throwAppError('TG_DOWNLOAD_FAILED', String(e?.message || 'Telegram 下载失败'));
      }
    }
  }

  if (bucketConfig) {
    const s3Res = await s3Get(
      bucketConfig,
      file.r2Key,
      range ? { range: `bytes=${range.start}-${range.end}` } : undefined
    );
    if (range && s3Res.status === 206) {
      return new Response(s3Res.body, { status: 206, headers: rangedHeaders(range) });
    }
    return new Response(s3Res.body, { headers: fullHeaders });
  }
  if (c.env.FILES) {
    const obj = await c.env.FILES.get(
      file.r2Key,
      range ? { range: { offset: range.start, length: range.end - range.start + 1 } } : undefined
    );
    if (!obj) throwAppError('FILE_CONTENT_NOT_FOUND');
    return range
      ? new Response(obj.body, { status: 206, headers: rangedHeaders(range) })
      : new Response(obj.body, { headers: fullHeaders });
  }
  throwAppError('NO_STORAGE_CONFIGURED', '存储桶未配置');
});

// ── Thumbnail (before authMiddleware, supports token query param) ───────────
/**
 * 相册缩略图：`<img>` 无法带 Authorization 头，因此与 preview 一样支持 ?token=。
 * 绑定 Cloudflare Images 时缩放为 WebP；未绑定时直接回退原图，接口契约保持一致。
 */
app.get('/:id/thumbnail', async (c) => {
  const userId = await resolveUserFromRequest(c);
  if (!userId) throwAppError('UNAUTHORIZED');
  const fileId = c.req.param('id');
  const db = getDb(c.env.DB);
  const encKey = getEncryptionKey(c.env);

  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'read', c.env);
  if (!hasAccess) throwAppError('FILE_ACCESS_DENIED', '无权访问此文件');

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), isNull(files.deletedAt)))
    .get();
  if (!file) throwAppError('FILE_NOT_FOUND');
  if (file.isFolder) throwAppError('FOLDER_VERSION_NOT_SUPPORTED', '无法缩略文件夹');
  if (!file.mimeType?.startsWith('image/')) {
    throwAppError('VALIDATION_ERROR', '仅图片支持缩略图');
  }

  const widthRaw = parseInt(c.req.query('w') || '480', 10);
  const width = Number.isFinite(widthRaw) ? Math.min(1280, Math.max(64, widthRaw)) : 480;

  // 取原始对象流：Telegram / S3 兼容桶 / R2 三条路径与预览一致
  let body: ReadableStream | null = null;
  if (file.bucketId) {
    const bkt = await db.select().from(storageBuckets).where(eq(storageBuckets.id, file.bucketId)).get();
    if (bkt?.provider === 'telegram') {
      const ref = await db.select().from(telegramFileRefs).where(eq(telegramFileRefs.fileId, fileId)).get();
      if (!ref) throwAppError('TG_REF_NOT_FOUND', '未找到 Telegram 文件引用');
      const tgConfig = await resolveTgBucketConfig(db, file.bucketId, encKey);
      if (!tgConfig) throwAppError('TG_CONFIG_ERROR', '无法加载 Telegram 配置');
      body = isChunkedFileId(ref.tgFileId)
        ? await tgDownloadChunked(tgConfig, ref.tgFileId, db)
        : (await tgDownloadFile(tgConfig, ref.tgFileId)).body;
    } else {
      const bucketConfig = await resolveBucketConfig(db, file.userId, encKey, file.bucketId, file.parentId);
      if (bucketConfig) body = (await s3Get(bucketConfig, file.r2Key)).body;
    }
  } else if (c.env.FILES) {
    body = (await c.env.FILES.get(file.r2Key))?.body ?? null;
  }
  if (!body) throwAppError('FILE_CONTENT_NOT_FOUND');

  if (c.env.IMAGES) {
    const output = await c.env.IMAGES.input(body)
      .transform({ width, fit: 'scale-down' })
      .output({ format: 'image/webp', quality: 80 });
    return new Response(output.body, {
      headers: {
        'Content-Type': 'image/webp',
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  return new Response(body, {
    headers: {
      'Content-Type': file.mimeType || 'application/octet-stream',
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

// ── Download (before authMiddleware, supports token query param) ───────────
app.get('/:id/download', async (c) => {
  const userId = await resolveUserFromRequest(c);
  if (!userId) throwAppError('UNAUTHORIZED');
  const fileId = c.req.param('id');
  const db = getDb(c.env.DB);
  const encKey = getEncryptionKey(c.env);
  const { hasAccess } = await checkFilePermission(db, fileId, userId!, 'read', c.env);
  if (!hasAccess) throwAppError('FILE_ACCESS_DENIED', '无权下载此文件');

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), isNull(files.deletedAt)))
    .get();
  if (!file) throwAppError('FILE_NOT_FOUND');
  if (file.isFolder) throwAppError('FOLDER_VERSION_NOT_SUPPORTED', '无法下载文件夹');
  const bucketConfig = await resolveBucketConfig(db, file.userId, encKey, file.bucketId, file.parentId);
  const dlHeaders = {
    'Content-Type': file.mimeType || 'application/octet-stream',
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    'Content-Length': file.size.toString(),
  };

  // ── Telegram 桶下载路径 ───────────────────────────────────────────────
  if (file.bucketId) {
    const bkt = await db.select().from(storageBuckets).where(eq(storageBuckets.id, file.bucketId)).get();
    if (bkt?.provider === 'telegram') {
      const ref = await db.select().from(telegramFileRefs).where(eq(telegramFileRefs.fileId, fileId)).get();
      if (!ref) {
        throwAppError('TG_REF_NOT_FOUND', '未找到 Telegram 文件引用，文件可能已损坏');
      }
      const tgConfig = await resolveTgBucketConfig(db, file.bucketId, encKey);
      if (!tgConfig) {
        throwAppError('TG_CONFIG_ERROR', '无法加载 Telegram 配置');
      }
      try {
        const body = isChunkedFileId(ref.tgFileId)
          ? await tgDownloadChunked(tgConfig, ref.tgFileId, db)
          : (await tgDownloadFile(tgConfig, ref.tgFileId)).body;
        return new Response(body, { headers: dlHeaders });
      } catch (e: any) {
        throwAppError('TG_DOWNLOAD_FAILED', e?.message || 'Telegram 下载失败');
      }
    }
  }

  if (bucketConfig) {
    const s3Res = await s3Get(bucketConfig, file.r2Key);

    sendNotification(c, {
      userId,
      type: 'file_downloaded',
      title: '文件下载成功',
      body: `文件「${file.name}」已成功下载`,
      data: {
        fileId,
        fileName: file.name,
        size: file.size,
        mimeType: file.mimeType,
      },
    });

    return new Response(s3Res.body, { headers: dlHeaders });
  }
  if (c.env.FILES) {
    const obj = await c.env.FILES.get(file.r2Key);
    if (!obj) throwAppError('FILE_CONTENT_NOT_FOUND');

    sendNotification(c, {
      userId,
      type: 'file_downloaded',
      title: '文件下载成功',
      body: `文件「${file.name}」已成功下载`,
      data: {
        fileId,
        fileName: file.name,
        size: file.size,
        mimeType: file.mimeType,
      },
    });

    return new Response(obj.body, { headers: dlHeaders });
  }
  throwAppError('NO_STORAGE_CONFIGURED', '存储桶未配置');
});

// ── Folder download as ZIP ───────────────────────────────────────────────
app.use('*', authMiddleware);
app.use('*', requireApiKeyScope('files:read', 'files:write'));

// GET /:id/zip?fileIds=id1,id2,...
// 文件夹打包下载（支持选择部分文件；必须位于 authMiddleware 之后，确保 userId 已注入）
app.get('/:id/zip', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const fileIdsParam = c.req.query('fileIds'); // 可选：逗号分隔的文件 ID
  const db = getDb(c.env.DB);

  // 校验读权限（支持所有者及共享/团队协作者）
  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'read', c.env);
  if (!hasAccess) throwAppError('FILE_ACCESS_DENIED', '无权访问此文件夹');

  // 查询文件夹
  const folder = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.isFolder, true), isNull(files.deletedAt)))
    .get();

  if (!folder) throwAppError('FILE_NOT_FOUND');

  // 收集要打包的文件
  let entries: Array<{ file: typeof files.$inferSelect; relativePath: string }>;

  if (fileIdsParam) {
    // 仅打包用户指定的文件（需验证属于此文件夹；按 90 分片避开 D1 100 绑定参数上限）
    const selectedIds = [...new Set(fileIdsParam.split(',').filter(Boolean))];
    const selectedFiles: Array<typeof files.$inferSelect> = [];
    for (let i = 0; i < selectedIds.length; i += 90) {
      const chunk = selectedIds.slice(i, i + 90);
      const rows = await db
        .select()
        .from(files)
        .where(and(eq(files.parentId, fileId), inArray(files.id, chunk), isNull(files.deletedAt)))
        .all();
      selectedFiles.push(...rows);
    }
    entries = selectedFiles.filter((f) => !f.isFolder).map((f) => ({ file: f, relativePath: f.name }));
  } else {
    // 打包整个文件夹（递归收集）
    entries = await collectFolderFiles(db, fileId, '');
  }

  if (entries.length === 0) {
    throwAppError('VALIDATION_ERROR', '文件夹为空或无可下载文件');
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

  // 流式打包：逐个文件按 chunk 透传，不再把整个目录读入 Worker 内存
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

/**
 * 递归收集文件夹下的所有非文件夹文件（已通过父目录读权限校验，允许打包团队/协作者文件）
 */
async function collectFolderFiles(
  db: ReturnType<typeof getDb>,
  folderId: string,
  basePath: string
): Promise<Array<{ file: typeof files.$inferSelect; relativePath: string }>> {
  const children = await db
    .select()
    .from(files)
    .where(and(eq(files.parentId, folderId), isNull(files.deletedAt)))
    .all();

  const result: Array<{ file: typeof files.$inferSelect; relativePath: string }> = [];

  for (const child of children) {
    if (child.isFolder) {
      const sub = await collectFolderFiles(db, child.id, `${basePath}${child.name}/`);
      result.push(...sub);
    } else {
      result.push({ file: child, relativePath: `${basePath}${child.name}` });
    }
  }

  return result;
}

// ── Upload ─────────────────────────────────────────────────────────────────
app.post('/upload', async (c) => {
  const userId = c.get('userId')!;
  const contentType = c.req.header('Content-Type') || '';
  if (!contentType.includes('multipart/form-data')) {
    throwAppError('VALIDATION_ERROR', '请使用 multipart/form-data 格式上传');
  }

  // 先看 Content-Length，避免超大请求进入 formData() 全量缓冲
  const declaredLength = Number(c.req.header('Content-Length') || '0');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BUFFERED_TRANSFER_BYTES + 1024 * 1024) {
    throwAppError(
      'FILE_TOO_LARGE',
      `代理上传单文件上限 ${MAX_BUFFERED_TRANSFER_BYTES / 1024 / 1024}MB，请使用前端分片上传`
    );
  }

  const formData = await c.req.formData();
  const uploadFile = formData.get('file') as File | null;
  const rawParentId = formData.get('parentId') as string | null;
  const requestedBucketId = formData.get('bucketId') as string | null;

  if (!uploadFile) throwAppError('VALIDATION_ERROR', '请选择要上传的文件');
  if (uploadFile.size > MAX_FILE_SIZE)
    throwAppError('FILE_TOO_LARGE', `文件大小超过限制（最大 ${MAX_FILE_SIZE / 1024 / 1024 / 1024}GB）`);

  const db = getDb(c.env.DB);

  // 统一入口：文件名与父目录先校验/规范化，后续落库、路径与对象键全部使用该值
  const parentId = normalizeParentId(rawParentId);
  const rawFileName = String(uploadFile.name);
  const safeFileName = normalizeEntryName(rawFileName);

  const fileMime = inferMimeType(safeFileName, uploadFile.type);
  const mimeCheck = await checkFolderMimeTypeRestriction(db, parentId, fileMime);
  if (!mimeCheck.allowed) {
    throwAppError('VALIDATION_ERROR', `此文件夹仅允许上传以下类型的文件: ${mimeCheck.allowedTypes?.join(', ')}`);
  }

  if (parentId) {
    const { hasAccess } = await checkFilePermission(db, parentId, userId, 'write', c.env);
    if (!hasAccess) {
      throwAppError('FORBIDDEN', '无权向此目录上传文件');
    }
  }

  const encKey = getEncryptionKey(c.env);
  const bucketConfig = await resolveBucketConfig(db, userId, encKey, requestedBucketId, parentId);

  // ── 检测是否为 Telegram 存储桶 ─────────────────────────────────────────
  const effectiveBucketId = bucketConfig?.id ?? requestedBucketId ?? null;
  let isTelegramBucket = false;
  if (effectiveBucketId) {
    const bkt = await db.select().from(storageBuckets).where(eq(storageBuckets.id, effectiveBucketId)).get();
    if (bkt?.provider === 'telegram') isTelegramBucket = true;
  }

  // Telegram 文件大小检查（分片上传最大 2GB；≤50MB 直接上传，>50MB 自动分片）
  if (isTelegramBucket && uploadFile.size > TG_MAX_CHUNKED_FILE_SIZE) {
    throwAppError(
      'FILE_TOO_LARGE',
      `Telegram 存储桶文件上限 2GB，当前文件 ${(uploadFile.size / 1024 / 1024 / 1024).toFixed(2)}GB`
    );
  }

  const user = await db.select().from(users).where(eq(users.id, userId)).get();
  if (uploadFile.size > MAX_BUFFERED_TRANSFER_BYTES) {
    throwAppError(
      'FILE_TOO_LARGE',
      `代理上传单文件上限 ${MAX_BUFFERED_TRANSFER_BYTES / 1024 / 1024}MB，请使用分片上传`
    );
  }
  if (user && user.storageQuota! < 999999 * 1024 ** 3 && user.storageUsed + uploadFile.size > user.storageQuota!) {
    throwAppError('STORAGE_EXCEEDED', '用户存储配额已满');
  }
  if (bucketConfig) {
    const quotaErr = await checkBucketQuota(db, bucketConfig.id, uploadFile.size);
    if (quotaErr) throwAppError('STORAGE_EXCEEDED', quotaErr);
  }

  const fileId = crypto.randomUUID();
  const now = new Date().toISOString();
  const r2Key = `files/${userId}/${fileId}/${safeFileName}`;
  const finalBucketId = isTelegramBucket ? effectiveBucketId : (bucketConfig?.id ?? null);

  // ── CoW 去重：单次读取 buffer，计算 hash，查找可复用对象 ───────────────
  const fileBuffer = await uploadFile.arrayBuffer();
  const hash = await computeSha256Hex(fileBuffer);
  const dedupResult = await checkAndClaimDedup(db, hash, finalBucketId, userId);
  const finalR2Key = dedupResult.isDuplicate ? dedupResult.existingR2Key! : r2Key;

  if (!dedupResult.isDuplicate) {
    // 未命中去重：正常写入存储后端
    if (isTelegramBucket && effectiveBucketId) {
      const tgConfig = await resolveTgBucketConfig(db, effectiveBucketId, encKey);
      if (!tgConfig) {
        throwAppError('TG_CONFIG_ERROR', '无法加载 Telegram 配置');
      }
      let tgFileId: string;
      let tgFileSize: number;
      try {
        if (needsChunking(fileBuffer.byteLength)) {
          // 大文件：分片上传（每块 ≤49MB）
          const chunked = await tgUploadChunked(tgConfig, fileBuffer, safeFileName, fileMime, db, effectiveBucketId);
          tgFileId = chunked.virtualFileId; // "chunked:{groupId}"
          tgFileSize = chunked.totalBytes;
        } else {
          // 小文件：直接上传
          const caption = `📁 ${safeFileName}\n🗂 OSSshelf | ${now.slice(0, 10)}`;
          const result = await tgUploadFile(tgConfig, fileBuffer, safeFileName, fileMime, caption);
          tgFileId = result.fileId;
          tgFileSize = result.fileSize;
        }
      } catch (e: any) {
        throwAppError('TG_UPLOAD_FAILED', e?.message || 'Telegram 上传失败');
      }
      await db.insert(telegramFileRefs).values({
        id: crypto.randomUUID(),
        fileId,
        r2Key: finalR2Key,
        tgFileId,
        tgFileSize,
        bucketId: effectiveBucketId,
        createdAt: now,
      });
    } else if (bucketConfig) {
      await s3Put(bucketConfig, finalR2Key, fileBuffer, fileMime, {
        userId,
        originalName: safeFileName,
      });
    } else if (c.env.FILES) {
      await c.env.FILES.put(finalR2Key, fileBuffer, {
        httpMetadata: { contentType: fileMime },
        customMetadata: { userId, originalName: safeFileName },
      });
    } else {
      throwAppError('STORAGE_NOT_CONFIGURED', '未配置存储桶，请先在「存储桶管理」中添加至少一个存储桶');
    }
  } else if (isTelegramBucket && effectiveBucketId) {
    // 去重命中 Telegram：为新 fileId 创建指向同一 tgFileId 的引用记录
    const origRef = await db.select().from(telegramFileRefs).where(eq(telegramFileRefs.r2Key, finalR2Key)).get();
    if (!origRef) {
      // origRef 缺失说明去重状态不一致，报错而非静默跳过（避免创建无法下载的孤儿记录）
      throwAppError('TG_REF_MISSING', 'Telegram 去重引用记录缺失，请重新上传');
    }
    await db.insert(telegramFileRefs).values({
      id: crypto.randomUUID(),
      fileId,
      r2Key: finalR2Key,
      tgFileId: origRef.tgFileId,
      tgFileSize: origRef.tgFileSize,
      bucketId: effectiveBucketId,
      createdAt: now,
    });
  }

  // 同名不覆盖也不跳过：自动加后缀；并发撞到唯一索引时由 helper 重新解析后重试。
  const { name: finalName, path } = await insertFileWithUniqueName(db, {
    parentId,
    userId,
    name: safeFileName,
    toValues: (name, path) => ({
      id: fileId,
      userId,
      parentId: parentId || null,
      name,
      path,
      type: 'file',
      size: uploadFile.size,
      r2Key: finalR2Key,
      mimeType: fileMime || null,
      hash,
      refCount: 1,
      isFolder: false,
      bucketId: finalBucketId,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    }),
  });

  await inheritParentPermissions(db, fileId, parentId);

  // 存储统计由 080/114 迁移中的 files 触发器统一维护（单一来源），
  // 这里不再手动 updateUserStorage / updateBucketStats，避免双重记账。

  c.executionCtx.waitUntil(checkStorageQuotaWarning(c.env, userId));

  sendNotification(c, {
    userId,
    type: 'file_uploaded',
    title: '文件上传成功',
    body: `文件「${finalName}」已成功上传`,
    data: {
      fileId,
      fileName: finalName,
      size: uploadFile.size,
      mimeType: fileMime,
      bucketId: finalBucketId,
      deduped: dedupResult.isDuplicate,
    },
  });

  c.executionCtx.waitUntil(
    dispatchWebhook(c.env, userId, 'file.uploaded', {
      fileId,
      fileName: finalName,
      size: uploadFile.size,
      mimeType: fileMime,
      bucketId: finalBucketId,
    })
  );

  c.executionCtx.waitUntil(
    (async () => {
      try {
        if (isAIConfigured(c.env)) {
          await autoProcessFile(c.env, fileId);
        }
      } catch (error) {
        logger.error('FILES', '自动处理文件失败', { fileId }, error);
      }
    })()
  );

  return c.json({
    success: true,
    data: {
      id: fileId,
      name: finalName,
      size: uploadFile.size,
      mimeType: fileMime,
      path,
      bucketId: finalBucketId,
      deduped: dedupResult.isDuplicate,
      createdAt: now,
    },
  });
});

// ── List files ─────────────────────────────────────────────────────────────
app.get('/', async (c) => {
  const userId = c.get('userId')!;
  const parentId = c.req.query('parentId') || null;
  const search = c.req.query('search') || '';
  const isFolderParam = c.req.query('isFolder');
  const ALLOWED_SORT_FIELDS = ['createdAt', 'updatedAt', 'name', 'size', 'mimeType'] as const;
  const sortByRaw = c.req.query('sortBy') || 'createdAt';
  const sortBy = ALLOWED_SORT_FIELDS.includes(sortByRaw as any) ? sortByRaw : 'createdAt';
  const sortOrder = c.req.query('sortOrder') || 'desc';
  const starred = c.req.query('starred') === 'true';

  // 标签筛选（逗号分隔或重复参数）
  const rawTags = c.req.query('tags');
  const tagNames = rawTags
    ? rawTags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
    : [];

  // 分页参数（默认第1页，每页50条，最大100条）
  const rawPage = parseInt(c.req.query('page') || '1', 10);
  const rawLimit = parseInt(c.req.query('limit') || '50', 10);
  const page = Number.isFinite(rawPage) ? Math.max(1, rawPage) : 1;
  const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 50;
  const offset = (page - 1) * limit;
  const scope = c.req.query('scope'); // 'all' 表示搜索用户全部文件（不限目录层级）

  const db = getDb(c.env.DB);

  // 如果指定了 parentId，需要检查用户是否有权限访问该目录
  if (parentId) {
    const { hasAccess } = await checkFilePermission(db, parentId, userId, 'read', c.env);
    if (!hasAccess) {
      throwAppError('FILE_ACCESS_DENIED', '无权访问此目录');
    }
  }

  // 构建查询条件
  const conditions: Array<ReturnType<typeof isNull> | ReturnType<typeof eq>> = [isNull(files.deletedAt)];

  // 被授权文件 -> 当前用户拥有的最高权限（用于列表返回真实 accessPermission）
  const permittedPermissionMap = new Map<string, string>();
  const permissionRank: Record<string, number> = { read: 1, write: 2, admin: 3 };
  const rememberPermission = (fileId: string, permission: string | null) => {
    if (!permission) return;
    const current = permittedPermissionMap.get(fileId);
    if (!current || (permissionRank[permission] ?? 0) > (permissionRank[current] ?? 0)) {
      permittedPermissionMap.set(fileId, permission);
    }
  };

  // 用户所属分组：授权过滤与列表回填共用，避免重复查询
  let groupIds: string[] = [];

  // 收藏筛选改为相关子查询：收藏数量增长时不会把全部 ID 塞进 SQL 绑定参数
  if (starred) {
    conditions.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(userStars)
          .where(and(eq(userStars.userId, userId), eq(userStars.fileId, files.id)))
      )
    );
  }

  // 标签筛选（file_id 为 NULL 的是标签定义行，不指向任何文件，必须排除）
  if (tagNames.length > 0) {
    conditions.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(fileTags)
          .where(
            and(
              eq(fileTags.userId, userId),
              inArray(fileTags.name, tagNames),
              isNotNull(fileTags.fileId),
              eq(fileTags.fileId, files.id)
            )
          )
      )
    );
  }

  if (parentId) {
    // 如果指定了 parentId，查询该目录下的文件
    // 用户需要有权限访问该目录（已在上面检查）
    conditions.push(eq(files.parentId, parentId));
  } else if (tagNames.length > 0) {
    // 标签筛选模式：只返回用户自己打标签的文件（tags 已限定 ID 范围）
    conditions.push(eq(files.userId, userId));
  } else if (!starred) {
    // 未指定 parentId 且无标签/收藏筛选，返回：
    // 1. 用户自己的根目录文件
    // 2. 被授权访问的文件（无论在哪个目录）

    // 获取用户所属的用户组
    const userGroups = await db
      .select({ groupId: groupMembers.groupId })
      .from(groupMembers)
      .where(eq(groupMembers.userId, userId))
      .all();
    groupIds = userGroups.map((g) => g.groupId);

    // 直接授权与组授权都用 EXISTS 判定，不再先取全量授权文件 ID。
    // 授权数量增长时，SQL 绑定参数数量保持常量。
    const directPermission = exists(
      db
        .select({ one: sql`1` })
        .from(filePermissions)
        .where(
          and(
            eq(filePermissions.fileId, files.id),
            eq(filePermissions.userId, userId),
            eq(filePermissions.subjectType, 'user'),
            sql`${files.userId} != ${userId}`
          )
        )
    );
    const groupPermission =
      groupIds.length > 0
        ? exists(
            db
              .select({ one: sql`1` })
              .from(filePermissions)
              .where(
                and(
                  eq(filePermissions.fileId, files.id),
                  eq(filePermissions.subjectType, 'group'),
                  inArray(filePermissions.groupId, groupIds),
                  sql`${files.userId} != ${userId}`
                )
              )
          )
        : sql`0=1`;

    // 根目录查询条件（或全局搜索模式）：
    // - 默认：用户自己的根目录文件 (userId = current AND parentId IS NULL)
    // - 或被直接/通过用户组授权访问的文件
    // - scope=all 时：用户自己的全部文件 + 被授权访问的文件
    const ownershipCondition = or(
      and(eq(files.userId, userId), scope === 'all' ? sql`1=1` : isNull(files.parentId)),
      or(directPermission, groupPermission)
    );
    if (ownershipCondition) conditions.push(ownershipCondition);
  } else {
    // 收藏筛选时，只返回用户自己的收藏文件
    conditions.push(eq(files.userId, userId));
  }

  if (isFolderParam === 'true' || isFolderParam === 'false') {
    conditions.push(eq(files.isFolder, isFolderParam === 'true'));
  }

  if (search) {
    // 转义 LIKE 特殊字符（% _ \），防止搜索词变成通配符
    const escapedSearch = search.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
    conditions.push(like(files.name, `%${escapedSearch}%`));
  }

  // 查询总数（用于分页）
  const totalCountResult = await db
    .select({ count: count() })
    .from(files)
    .where(and(...conditions.filter(Boolean)))
    .get();
  const total = totalCountResult?.count ?? 0;

  // 使用 SQL 排序和分页，避免内存爆炸
  const orderColumn = (() => {
    switch (sortBy) {
      case 'updatedAt':
        return files.updatedAt;
      case 'name':
        return files.name;
      case 'size':
        return files.size;
      case 'mimeType':
        return files.mimeType;
      default:
        return files.createdAt;
    }
  })();
  const orderDir = sortOrder === 'asc' ? sql`ASC` : sql`DESC`;

  const items = await db
    .select()
    .from(files)
    .where(and(...conditions.filter(Boolean)))
    // 文件夹优先，保证跨页顺序稳定（前端不再做页内排序）
    .orderBy(sql`${files.isFolder} DESC, ${orderColumn} ${orderDir}`)
    .limit(limit)
    .offset(offset)
    .all();

  // 批量查询存储桶信息（避免 N+1）
  const bucketIds = [...new Set(items.map((f) => f.bucketId).filter(Boolean))] as string[];
  const bucketMap: Record<string, { id: string; name: string; provider: string }> = {};
  if (bucketIds.length > 0) {
    const bucketRows = await db
      .select({ id: storageBuckets.id, name: storageBuckets.name, provider: storageBuckets.provider })
      .from(storageBuckets)
      .where(inArray(storageBuckets.id, bucketIds))
      .all();
    for (const b of bucketRows) bucketMap[b.id] = b;
  }

  // 批量查询文件归属人信息（避免 N+1）
  const ownerIds = [...new Set(items.map((f) => f.userId).filter(Boolean))] as string[];
  const ownerMap: Record<string, { id: string; name: string | null; email: string }> = {};
  if (ownerIds.length > 0) {
    const ownerRows = await db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(inArray(users.id, ownerIds))
      .all();
    for (const u of ownerRows) ownerMap[u.id] = u;
  }

  // 授权信息只按当前页中“非本人文件”回填，数量受分页上限约束；
  // 过滤阶段已改用 EXISTS，不再需要预取全量授权记录。
  const delegatedIds = items.filter((f) => f.userId !== userId).map((f) => f.id);
  if (delegatedIds.length > 0) {
    const delegatedPerms = await db
      .select({ fileId: filePermissions.fileId, permission: filePermissions.permission })
      .from(filePermissions)
      .where(
        and(
          inArray(filePermissions.fileId, delegatedIds),
          or(
            and(eq(filePermissions.subjectType, 'user'), eq(filePermissions.userId, userId)),
            groupIds.length > 0
              ? and(eq(filePermissions.subjectType, 'group'), inArray(filePermissions.groupId, groupIds))
              : sql`0=1`
          )
        )
      )
      .all();
    for (const p of delegatedPerms) rememberPermission(p.fileId, p.permission);
  }

  // 权限信息
  const permissionsMap: Record<string, { permission: string | null; isOwner: boolean }> = {};
  for (const file of items) {
    const isOwner = file.userId === userId;
    permissionsMap[file.id] = {
      permission: isOwner ? 'admin' : (permittedPermissionMap.get(file.id) ?? null),
      isOwner,
    };
  }

  const withBucket = items.map((f) => ({
    ...f,
    bucket: f.bucketId ? (bucketMap[f.bucketId] ?? null) : null,
    owner: ownerMap[f.userId] ?? null,
    accessPermission: permissionsMap[f.id]?.permission,
    isOwner: permissionsMap[f.id]?.isOwner,
  }));

  return c.json({
    success: true,
    data: withBucket,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  });
});

// ── Media library ──────────────────────────────────────────────────────────
// GET /api/files/media?type=image|video|audio|document
// 媒体库入口专用：只返回当前用户自己的非文件夹文件，按类型与时间浏览。
const MEDIA_CATEGORY_FILTERS: Record<
  string,
  { mimePrefixes: string[]; extensions: string[] }
> = {
  image: {
    mimePrefixes: ['image/'],
    extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'svg', 'heic', 'heif', 'tiff'],
  },
  video: {
    mimePrefixes: ['video/'],
    extensions: ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi', 'ogv'],
  },
  audio: {
    mimePrefixes: ['audio/'],
    extensions: ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus', 'wma'],
  },
  document: {
    mimePrefixes: [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument',
      'application/vnd.ms-excel',
      'application/vnd.ms-powerpoint',
      'application/vnd.oasis.opendocument',
      'application/rtf',
      'application/epub+zip',
      'text/plain',
      'text/markdown',
      'text/csv',
    ],
    extensions: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'markdown', 'csv', 'rtf', 'epub', 'odt', 'ods', 'odp'],
  },
};

app.get('/media', async (c) => {
  const userId = c.get('userId')!;
  const category = c.req.query('type') || 'image';
  const filter = MEDIA_CATEGORY_FILTERS[category];
  if (!filter) {
    throwAppError('VALIDATION_ERROR', '不支持的文件类型，可选 image/video/audio/document');
  }

  const rawPage = parseInt(c.req.query('page') || '1', 10);
  const rawLimit = parseInt(c.req.query('limit') || '60', 10);
  const page = Number.isFinite(rawPage) ? Math.max(1, rawPage) : 1;
  const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 60;
  const offset = (page - 1) * limit;
  const search = c.req.query('search') || '';

  const ALLOWED_SORT_FIELDS = ['createdAt', 'updatedAt', 'name', 'size'] as const;
  const sortByRaw = c.req.query('sortBy') || 'createdAt';
  const sortBy = ALLOWED_SORT_FIELDS.includes(sortByRaw as any) ? sortByRaw : 'createdAt';
  const sortOrder = c.req.query('sortOrder') === 'asc' ? sql`ASC` : sql`DESC`;

  const db = getDb(c.env.DB);

  const mimeConditions = filter.mimePrefixes.map((prefix) => like(files.mimeType, `${prefix}%`));
  const extensionConditions = filter.extensions.map(
    (ext) => sql`lower(${files.name}) LIKE ${`%.${ext}`}`
  );
  const categoryCondition = or(...mimeConditions, ...extensionConditions);

  const conditions = [
    isNull(files.deletedAt),
    eq(files.isFolder, false),
    eq(files.userId, userId),
    categoryCondition,
  ];
  if (search) {
    const escapedSearch = search.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
    conditions.push(like(files.name, `%${escapedSearch}%`));
  }

  const total = (
    await db
      .select({ count: count() })
      .from(files)
      .where(and(...conditions))
      .get()
  )?.count ?? 0;

  const orderColumn = (() => {
    switch (sortBy) {
      case 'updatedAt':
        return files.updatedAt;
      case 'name':
        return files.name;
      case 'size':
        return files.size;
      default:
        return files.createdAt;
    }
  })();

  const items = await db
    .select()
    .from(files)
    .where(and(...conditions))
    .orderBy(sql`${orderColumn} ${sortOrder}`, sql`${files.id} DESC`)
    .limit(limit)
    .offset(offset)
    .all();

  return c.json({
    success: true,
    data: items,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  });
});

// ── Subtitle sidecar (same folder, same base name, .vtt/.srt) ──────────────
/**
 * 字幕约定：视频同目录下同名 `xxx.vtt` 或 `xxx.srt` 视为字幕侧车文件。
 * 返回统一转成 WebVTT 的文本，前端用 blob URL 挂到 <track>，避免再开一条直链。
 */
app.get('/:id/subtitle', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const db = getDb(c.env.DB);

  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'read', c.env);
  if (!hasAccess) throwAppError('FILE_ACCESS_DENIED', '无权访问此文件');

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), isNull(files.deletedAt)))
    .get();
  if (!file || file.isFolder) throwAppError('FILE_NOT_FOUND');

  const base = file.name.replace(/\.[^.]+$/, '');
  const candidates = new Set<string>([`${base}.vtt`, `${base}.srt`]);
  try {
    const decoded = decodeURIComponent(base);
    if (decoded !== base) {
      candidates.add(`${decoded}.vtt`);
      candidates.add(`${decoded}.srt`);
    }
  } catch {
    // 非法百分号编码时只用原始名匹配
  }

  const namespaceCondition = file.teamId ? eq(files.teamId, file.teamId) : isNull(files.teamId);
  const parentCondition = file.parentId ? eq(files.parentId, file.parentId) : isNull(files.parentId);
  const siblings = await db
    .select()
    .from(files)
    .where(
      and(
        eq(files.userId, file.userId),
        namespaceCondition,
        parentCondition,
        eq(files.isFolder, false),
        isNull(files.deletedAt),
        inArray(files.name, [...candidates])
      )
    )
    .all();

  if (siblings.length === 0) {
    return c.body(null, 204);
  }

  const preferred =
    siblings.find((s) => s.name.toLowerCase().endsWith('.vtt')) ??
    siblings.find((s) => s.name.toLowerCase().endsWith('.srt'));
  if (!preferred) return c.body(null, 204);

  const read = await readFileContent(c.env, preferred, userId);
  if (!read.success || read.content == null) {
    throwAppError('FILE_CONTENT_NOT_FOUND', '字幕文件读取失败');
  }

  let content = read.content;
  content = toWebVtt(content, preferred.name);

  return c.body(content, 200, {
    'Content-Type': 'text/vtt; charset=utf-8',
    'Cache-Control': 'private, max-age=60',
    'X-Content-Type-Options': 'nosniff',
  });
});

// ── Playback progress (KV) ─────────────────────────────────────────────────
const progressSchema = z.object({
  position: z.number().finite().min(0),
  duration: z.number().finite().min(0).optional(),
});

app.get('/:id/progress', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const db = getDb(c.env.DB);
  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'read', c.env);
  if (!hasAccess) throwAppError('FILE_ACCESS_DENIED', '无权访问此文件');
  if (!c.env.KV) return c.json({ success: true, data: null });

  const raw = await c.env.KV.get(`progress:${userId}:${fileId}`);
  if (!raw) return c.json({ success: true, data: null });
  try {
    return c.json({ success: true, data: JSON.parse(raw) });
  } catch {
    return c.json({ success: true, data: null });
  }
});

app.put('/:id/progress', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const parsed = progressSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) throwAppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? '参数错误');

  const db = getDb(c.env.DB);
  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'read', c.env);
  if (!hasAccess) throwAppError('FILE_ACCESS_DENIED', '无权访问此文件');

  const { position, duration } = parsed.data;
  // 防止把超过时长的位置写进去导致下次直接跳到末尾
  const safePosition = duration && duration > 0 ? Math.min(position, duration) : position;
  const payload = { position: safePosition, duration: duration ?? null, updatedAt: new Date().toISOString() };
  if (c.env.KV) {
    await c.env.KV.put(`progress:${userId}:${fileId}`, JSON.stringify(payload), {
      expirationTtl: 60 * 60 * 24 * 180,
    });
  }
  return c.json({ success: true, data: payload });
});

// ── Batch folder size stats ──────────────────────────────────────────────
// POST /api/files/folders/size
// Body: { folderIds: string[] }
// 批量获取文件夹大小统计（避免前端 N+1 请求）
app.post('/folders/size', async (c) => {
  const userId = c.get('userId')!;
  const db = getDb(c.env.DB);
  const body = await c.req.json();

  const schema = z.object({
    folderIds: z.array(z.string().min(1)).max(50).default([]),
  });
  const result = schema.safeParse(body);
  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { folderIds } = result.data;

  if (folderIds.length === 0) {
    return c.json({ success: true, data: {} });
  }

  // 验证所有文件夹都属于当前用户且存在
  const folderRecords = await db
    .select({ id: files.id })
    .from(files)
    .where(
      and(inArray(files.id, folderIds), eq(files.userId, userId), eq(files.isFolder, true), isNull(files.deletedAt))
    )
    .all();

  const validFolderIds = folderRecords.map((f) => f.id);

  if (validFolderIds.length === 0) {
    return c.json({ success: true, data: {}, message: '未找到有效文件夹' });
  }

  // 批量计算文件夹大小
  const sizeStats = await calculateFoldersSize(db, validFolderIds, userId);

  // 转换为普通对象
  const data: Record<string, FolderSizeStats> = {};
  for (const [folderId, stats] of sizeStats) {
    data[folderId] = stats;
  }

  return c.json({
    success: true,
    data,
    requested: folderIds.length,
    found: validFolderIds.length,
  });
});

// ── Trash: list ────────────────────────────────────────────────────────────
app.get('/trash', async (c) => {
  const userId = c.get('userId')!;
  const db = getDb(c.env.DB);
  const rawPage = parseInt(c.req.query('page') || '1', 10);
  const rawLimit = parseInt(c.req.query('limit') || '50', 10);
  const page = Number.isFinite(rawPage) ? Math.max(1, rawPage) : 1;
  const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 50;
  const offset = (page - 1) * limit;

  // SQL 层面排序+分页，避免全量加载到内存
  const totalCountResult = await db
    .select({ count: count() })
    .from(files)
    .where(and(eq(files.userId, userId), isNotNull(files.deletedAt)))
    .get();
  const total = totalCountResult?.count ?? 0;

  const items = await db
    .select()
    .from(files)
    .where(and(eq(files.userId, userId), isNotNull(files.deletedAt)))
    .orderBy(sql`${files.deletedAt} DESC`)
    .limit(limit)
    .offset(offset)
    .all();

  // 返回清理到期时间，前端据此显示“剩余 N 天”，避免用户误以为回收站永久保留
  const retentionDays = getTrashRetentionDays(c.env);
  const data = items.map((item) => ({
    ...item,
    purgeAt: item.deletedAt
      ? new Date(new Date(item.deletedAt).getTime() + retentionDays * 86_400_000).toISOString()
      : null,
  }));

  return c.json({ success: true, data, total, page, limit });
});

// ── Trash: restore ─────────────────────────────────────────────────────────
app.post('/trash/:id/restore', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');

  const result = await serviceRestoreFile(c.env, userId, fileId);
  if (!result.success) throwAppError('FILE_NOT_FOUND', result.error);

  return c.json({ success: true, data: { message: result.message } });
});

// ── Trash: permanent delete ────────────────────────────────────────────────
app.delete('/trash/:id', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const db = getDb(c.env.DB);
  const encKey = getEncryptionKey(c.env);
  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, userId), isNotNull(files.deletedAt)))
    .get();
  if (!file) throwAppError('FILE_NOT_FOUND');

  if (file.isFolder) {
    const folderPrefix = pathPrefix(file.path);
    const allFiles = await db
      .select()
      .from(files)
      .where(and(eq(files.userId, userId), isNotNull(files.deletedAt)))
      .all();

    // 精确匹配：确保前缀后面是 / 分隔的子路径，避免 /docs 误匹配 /docs-backup/
    const childFiles = allFiles.filter((f) => f.path && f.path.startsWith(folderPrefix));

    for (const child of childFiles) {
      if (!child.isFolder) {
        const { shouldDeleteStorage } = await releaseFileRef(db, child.id);
        if (shouldDeleteStorage) {
          await deleteFileFromStorage(c.env, db, userId, encKey, child);
        }
      }
      await db.delete(files).where(eq(files.id, child.id));
    }
  } else {
    const { shouldDeleteStorage } = await releaseFileRef(db, fileId);
    if (shouldDeleteStorage) {
      await deleteFileFromStorage(c.env, db, userId, encKey, file);
    }
  }

  await db.delete(files).where(eq(files.id, fileId));

  // 配额在软删除时已由触发器扣减，永久删除不再重复扣减。

  return c.json({ success: true, data: { message: '已永久删除' } });
});

// ── Trash: empty ───────────────────────────────────────────────────────────
app.delete('/trash', async (c) => {
  const userId = c.get('userId')!;
  const db = getDb(c.env.DB);
  const encKey = getEncryptionKey(c.env);
  const trashed = await db
    .select()
    .from(files)
    .where(and(eq(files.userId, userId), isNotNull(files.deletedAt)))
    .all();
  for (const file of trashed) {
    if (!file.isFolder) {
      // CoW 引用计数：仅最后一个引用归零时才删除存储对象
      const { shouldDeleteStorage } = await releaseFileRef(db, file.id);
      if (shouldDeleteStorage) {
        await deleteFileFromStorage(c.env, db, userId, encKey, file);
      }
    }
    await db.delete(files).where(eq(files.id, file.id));
  }
  // 配额在软删除时已由触发器扣减，此处不再重复扣减。
  return c.json({ success: true, data: { message: `已清空回收站，释放 ${trashed.length} 个文件` } });
});

// ── Create folder ──────────────────────────────────────────────────────────
app.post('/', async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const result = createFolderSchema.safeParse(body);
  if (!result.success) throwAppError('VALIDATION_ERROR', result.error.issues[0].message);

  const { name: rawName, parentId: rawParentId, bucketId: requestedBucketId } = result.data;
  const name = normalizeEntryName(rawName);
  const parentId = normalizeParentId(rawParentId);
  const db = getDb(c.env.DB);
  const encKey = getEncryptionKey(c.env);

  const existing = await db
    .select()
    .from(files)
    .where(
      and(
        eq(files.userId, userId),
        eq(files.name, name),
        parentId ? eq(files.parentId, parentId) : isNull(files.parentId),
        eq(files.isFolder, true),
        isNull(files.deletedAt)
      )
    )
    .get();
  if (existing) throwAppError('FOLDER_ALREADY_EXISTS', '同名文件夹已存在');

  let effectiveBucketId: string | null = null;
  if (requestedBucketId) {
    const bucketRow = await db
      .select()
      .from(storageBuckets)
      .where(
        and(
          eq(storageBuckets.id, requestedBucketId),
          eq(storageBuckets.userId, userId),
          eq(storageBuckets.isActive, true)
        )
      )
      .get();
    if (!bucketRow) throwAppError('VALIDATION_ERROR', '指定的存储桶不存在或未激活');
    effectiveBucketId = requestedBucketId;
  } else {
    const bucketConfig = await resolveBucketConfig(db, userId, encKey, null, parentId);
    effectiveBucketId = bucketConfig?.id ?? null;
  }

  const folderId = crypto.randomUUID();
  const now = new Date().toISOString();
  const path = await buildPathUnderParent(db, parentId, name, userId);
  const newFolder = {
    id: folderId,
    userId,
    parentId: parentId || null,
    name,
    path,
    type: 'folder',
    size: 0,
    r2Key: `folders/${folderId}`,
    mimeType: null,
    hash: null,
    isFolder: true,
    bucketId: effectiveBucketId,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  try {
    await db.insert(files).values(newFolder);
  } catch (error) {
    // 并发下同名文件夹会撞 119 唯一索引，返回明确冲突而不是 500。
    if (isFileNameConflictError(error)) throwAppError('FOLDER_ALREADY_EXISTS', '同名文件夹已存在');
    throw error;
  }
  await inheritParentPermissions(db, folderId, parentId || null);

  let bucketInfo: { id: string; name: string; provider: string } | null = null;
  if (effectiveBucketId) {
    const b = await db.select().from(storageBuckets).where(eq(storageBuckets.id, effectiveBucketId)).get();
    if (b) bucketInfo = { id: b.id, name: b.name, provider: b.provider };
  }
  return c.json({ success: true, data: { ...newFolder, bucket: bucketInfo } });
});

// ── Create file (direct text content) ───────────────────────────────────────
app.post('/create', async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const result = createFileSchema.safeParse(body);
  if (!result.success) throwAppError('VALIDATION_ERROR', result.error.issues[0].message);

  const {
    name: rawName,
    content,
    parentId: rawParentId,
    bucketId: requestedBucketId,
    mimeType: providedMimeType,
  } = result.data;
  const name = normalizeEntryName(rawName);
  const parentId = normalizeParentId(rawParentId);
  const db = getDb(c.env.DB);
  const encKey = getEncryptionKey(c.env);

  const fileMime = inferMimeType(name, providedMimeType);

  const mimeCheck = await checkFolderMimeTypeRestriction(db, parentId, fileMime);
  if (!mimeCheck.allowed) {
    throwAppError('VALIDATION_ERROR', `此文件夹仅允许上传以下类型的文件: ${mimeCheck.allowedTypes?.join(', ')}`);
  }

  if (parentId) {
    const { hasAccess } = await checkFilePermission(db, parentId, userId, 'write', c.env);
    if (!hasAccess) {
      throwAppError('FORBIDDEN', '无权向此目录创建文件');
    }
  }

  const existing = await db
    .select()
    .from(files)
    .where(
      and(
        eq(files.userId, userId),
        eq(files.name, name),
        parentId ? eq(files.parentId, parentId) : isNull(files.parentId),
        eq(files.isFolder, false),
        isNull(files.deletedAt)
      )
    )
    .get();
  if (existing) throwAppError('FILE_ALREADY_EXISTS', '同名文件已存在');

  const bucketConfig = await resolveBucketConfig(db, userId, encKey, requestedBucketId, parentId);
  const effectiveBucketId = bucketConfig?.id ?? requestedBucketId ?? null;

  let isTelegramBucket = false;
  if (effectiveBucketId) {
    const bkt = await db.select().from(storageBuckets).where(eq(storageBuckets.id, effectiveBucketId)).get();
    if (bkt?.provider === 'telegram') isTelegramBucket = true;
  }

  const fileBuffer = new TextEncoder().encode(content || '');
  const fileArrayBuffer = fileBuffer.buffer as ArrayBuffer;
  const fileSize = fileBuffer.byteLength;

  const user = await db.select().from(users).where(eq(users.id, userId)).get();
  if (user && user.storageQuota! < 999999 * 1024 ** 3 && user.storageUsed + fileSize > user.storageQuota!) {
    throwAppError('STORAGE_EXCEEDED', '用户存储配额已满');
  }
  if (bucketConfig) {
    const quotaErr = await checkBucketQuota(db, bucketConfig.id, fileSize);
    if (quotaErr) throwAppError('STORAGE_EXCEEDED', quotaErr);
  }

  const fileId = crypto.randomUUID();
  const now = new Date().toISOString();
  const r2Key = `files/${userId}/${fileId}/${name}`;
  const path = await buildPathUnderParent(db, parentId, name, userId);
  const hash = await computeSha256Hex(fileArrayBuffer);

  const dedupResult = await checkAndClaimDedup(db, hash, effectiveBucketId, userId);
  const finalR2Key = dedupResult.isDuplicate ? dedupResult.existingR2Key! : r2Key;

  if (!dedupResult.isDuplicate) {
    if (isTelegramBucket && effectiveBucketId) {
      const tgConfig = await resolveTgBucketConfig(db, effectiveBucketId, encKey);
      if (!tgConfig) {
        throwAppError('TG_CONFIG_ERROR', '无法加载 Telegram 配置');
      }
      let tgFileId: string;
      let tgFileSize: number;
      try {
        const caption = `📁 ${name}\n🗂 OSSshelf | ${now.slice(0, 10)}`;
        const result = await tgUploadFile(tgConfig, fileArrayBuffer, name, fileMime, caption);
        tgFileId = result.fileId;
        tgFileSize = result.fileSize;
      } catch (e: any) {
        throwAppError('TG_UPLOAD_FAILED', e?.message || 'Telegram 上传失败');
      }
      await db.insert(telegramFileRefs).values({
        id: crypto.randomUUID(),
        fileId,
        r2Key: finalR2Key,
        tgFileId,
        tgFileSize,
        bucketId: effectiveBucketId,
        createdAt: now,
      });
    } else if (bucketConfig) {
      await s3Put(bucketConfig, finalR2Key, fileBuffer, fileMime, {
        userId,
        originalName: name,
      });
    } else if (c.env.FILES) {
      await c.env.FILES.put(finalR2Key, fileArrayBuffer, {
        httpMetadata: { contentType: fileMime },
        customMetadata: { userId, originalName: name },
      });
    } else {
      throwAppError('STORAGE_NOT_CONFIGURED', '未配置存储桶，请先在「存储桶管理」中添加至少一个存储桶');
    }
  } else if (isTelegramBucket && effectiveBucketId) {
    const origRef = await db.select().from(telegramFileRefs).where(eq(telegramFileRefs.r2Key, finalR2Key)).get();
    if (!origRef) {
      throwAppError('TG_REF_MISSING', 'Telegram 去重引用记录缺失，请重新上传');
    }
    await db.insert(telegramFileRefs).values({
      id: crypto.randomUUID(),
      fileId,
      r2Key: finalR2Key,
      tgFileId: origRef.tgFileId,
      tgFileSize: origRef.tgFileSize,
      bucketId: effectiveBucketId,
      createdAt: now,
    });
  }

  try {
    await db.insert(files).values({
      id: fileId,
      userId,
      parentId: parentId || null,
      name,
      path,
      type: 'file',
      size: fileSize,
      r2Key: finalR2Key,
      mimeType: fileMime || null,
      hash,
      refCount: 1,
      isFolder: false,
      bucketId: effectiveBucketId,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
  } catch (error) {
    // 并发下同名文件会撞 119 唯一索引，返回明确冲突而不是 500。
    if (isFileNameConflictError(error)) throwAppError('FILE_ALREADY_EXISTS', '同名文件已存在');
    throw error;
  }

  await inheritParentPermissions(db, fileId, parentId || null);

  // 存储统计由 files 触发器统一维护，避免双重记账。

  let bucketInfo: { id: string; name: string; provider: string } | null = null;
  if (effectiveBucketId) {
    const b = await db.select().from(storageBuckets).where(eq(storageBuckets.id, effectiveBucketId)).get();
    if (b) bucketInfo = { id: b.id, name: b.name, provider: b.provider };
  }

  c.executionCtx.waitUntil(
    (async () => {
      try {
        if (isAIConfigured(c.env)) {
          await autoProcessFile(c.env, fileId);
        }
      } catch (error) {
        logger.error('FILES', '自动处理文件失败', { fileId }, error);
      }
    })()
  );

  return c.json({
    success: true,
    data: {
      id: fileId,
      name,
      size: fileSize,
      mimeType: fileMime,
      path,
      bucketId: effectiveBucketId,
      bucket: bucketInfo,
      deduped: dedupResult.isDuplicate,
      createdAt: now,
    },
  });
});

// ── Batch metadata lookup ─────────────────────────────────────────────────
// 供对话内 [FILE:id:name] 引用一次性补名：逐个 GET /:id 在长回复里会打出几十个请求
const batchGetSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100),
});

app.post('/batch-get', async (c) => {
  const userId = c.get('userId');
  if (!userId) throwAppError('UNAUTHORIZED');
  const parsed = batchGetSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) throwAppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? '参数错误');
  const uniqueIds = Array.from(new Set(parsed.data.ids));
  const db = getDb(c.env.DB);

  const rows = await db
    .select({
      id: files.id,
      name: files.name,
      isFolder: files.isFolder,
      mimeType: files.mimeType,
      size: files.size,
    })
    .from(files)
    .where(and(inArray(files.id, uniqueIds), eq(files.userId, userId), isNull(files.deletedAt)))
    .all();

  return c.json({ success: true, data: rows });
});

// ── Get single file ────────────────────────────────────────────────────────
app.get('/:id', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const db = getDb(c.env.DB);

  // 使用权限检查函数，允许被授权的用户访问
  const { hasAccess, permission, isOwner } = await checkFilePermission(db, fileId, userId, 'read', c.env);
  if (!hasAccess) {
    throwAppError('FILE_ACCESS_DENIED', '无权访问此文件');
  }

  const file = await db.select().from(files).where(eq(files.id, fileId)).get();
  if (!file) throwAppError('FILE_NOT_FOUND');

  // 供前端判断当前目录是否可写（根目录不请求此接口，默认可写）
  const canWrite = isOwner || permission === 'write' || permission === 'admin';

  let bucketInfo: { id: string; name: string; provider: string } | null = null;
  if (file.bucketId) {
    const b = await db.select().from(storageBuckets).where(eq(storageBuckets.id, file.bucketId)).get();
    if (b) bucketInfo = { id: b.id, name: b.name, provider: b.provider };
  }

  // 获取归属人信息
  let ownerInfo = null;
  if (!isOwner && file.userId) {
    const owner = await db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, file.userId))
      .get();
    if (owner) ownerInfo = owner;
  }

  return c.json({
    success: true,
    data: { ...file, bucket: bucketInfo, owner: ownerInfo, isOwner, accessPermission: permission, canWrite },
  });
});

// ── File Detail (完整详情) - Phase 4 ──────────────────────────────────────
app.get('/:id/detail', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const db = getDb(c.env.DB);

  // 权限检查
  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'read', c.env);
  if (!hasAccess) {
    throwAppError('FILE_ACCESS_DENIED', '无权访问此文件');
  }

  const file = await db.select().from(files).where(eq(files.id, fileId)).get();
  if (!file) throwAppError('FILE_NOT_FOUND');

  // 获取桶名称
  let bucketName: string | null = null;
  if (file.bucketId) {
    const b = await db
      .select({ name: storageBuckets.name })
      .from(storageBuckets)
      .where(eq(storageBuckets.id, file.bucketId))
      .get();
    if (b) bucketName = b.name;
  }

  // 解析 AI 标签
  let aiTagsArray: string[] = [];
  try {
    aiTagsArray = file.aiTags ? JSON.parse(file.aiTags as string) : [];
  } catch {
    aiTagsArray = [];
  }

  // 活跃分享数
  const activeShareCountResult = await db
    .select({ count: count() })
    .from(shares)
    .where(and(eq(shares.fileId, fileId), or(isNull(shares.expiresAt), gt(shares.expiresAt, new Date().toISOString()))))
    .get();

  const activeShareCount = activeShareCountResult?.count ?? 0;

  // 文件夹专属信息（WITH RECURSIVE）
  let folderStats = null;
  if (file.isFolder) {
    // 直接子文件数和文件夹数
    const childFiles = await db
      .select()
      .from(files)
      .where(and(eq(files.parentId, fileId), isNull(files.deletedAt), eq(files.isFolder, false)))
      .all();

    const childFolders = await db
      .select()
      .from(files)
      .where(and(eq(files.parentId, fileId), isNull(files.deletedAt), eq(files.isFolder, true)))
      .all();

    // WITH RECURSIVE 递归统计所有子文件
    let totalFileCount = childFiles.length;
    let totalSize = childFiles.reduce((sum, f) => sum + Number(f.size || 0), 0);
    try {
      const recursiveResult = await db.run(sql`
        WITH RECURSIVE file_tree AS (
          SELECT id, isFolder, size, parentId
          FROM files
          WHERE id = ${fileId} AND deletedAt IS NULL AND userId = ${userId}
          UNION ALL
          SELECT f.id, f.isFolder, f.size, f.parentId
          FROM files f
          INNER JOIN file_tree ft ON f.parentId = ft.id
          WHERE f.deletedAt IS NULL AND f.userId = ${userId}
        )
        SELECT COUNT(*) as totalFileCount, COALESCE(SUM(size), 0) as totalSize
        FROM file_tree WHERE isFolder = 0
      `);

      const recursiveStats = recursiveResult as unknown as Array<{ totalFileCount: number; totalSize: number }>;
      if (recursiveStats && recursiveStats.length > 0) {
        totalFileCount = recursiveStats[0].totalFileCount ?? totalFileCount;
        totalSize = recursiveStats[0].totalSize ?? totalSize;
      }
    } catch {
      // WITH RECURSIVE 可能失败，使用直接子文件统计作为降级
    }

    folderStats = {
      childFileCount: childFiles.length,
      childFolderCount: childFolders.length,
      totalFileCount,
      totalSize,
    };
  }

  return c.json({
    success: true,
    data: {
      // 基础信息
      id: file.id,
      name: file.name,
      path: file.path || '',
      size: Number(file.size),
      mimeType: file.mimeType,
      isFolder: file.isFolder,
      createdAt: file.createdAt,
      updatedAt: file.updatedAt,
      description: file.description,

      // 存储信息
      bucketId: file.bucketId,
      bucketName,
      r2Key: file.r2Key,

      // 版本信息
      currentVersion: file.currentVersion ?? 1,
      maxVersions: file.maxVersions ?? 10,
      versionRetentionDays: file.versionRetentionDays ?? 30,

      // AI 信息
      aiSummary: file.aiSummary,
      aiTags: aiTagsArray,
      vectorIndexedAt: file.vectorIndexedAt,
      aiSummaryAt: file.aiSummaryAt,
      aiTagsAt: file.aiTagsAt,

      // 分享状态
      activeShareCount,

      // 文件夹专属
      ...folderStats,
    },
  });
});

// ── File access logs ───────────────────────────────────────────────────
// GET /:id/logs?limit=50&action=download
// 获取文件的访问日志（谁在什么时候访问/下载/修改了这个文件）
app.get('/:id/logs', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const db = getDb(c.env.DB);

  // 分页和筛选参数
  const limit = Math.min(100, Math.max(1, parseInt(c.req.query('limit') || '50', 10)));
  const offset = Math.max(0, parseInt(c.req.query('offset') || '0', 10));
  const action = c.req.query('action'); // 可选：过滤特定操作类型

  // 权限检查
  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'read', c.env);
  if (!hasAccess) {
    throwAppError('FILE_ACCESS_DENIED', '无权查看此文件日志');
  }

  // 查询文件是否存在
  const file = await db.select().from(files).where(eq(files.id, fileId)).get();
  if (!file) throwAppError('FILE_NOT_FOUND');

  // 构建查询条件
  const conditions = [eq(auditLogs.resourceId, fileId), eq(auditLogs.resourceType, 'file')];

  if (action) {
    conditions.push(eq(auditLogs.action, action));
  }

  // 查询总数
  const totalCountResult = await db
    .select({ count: count() })
    .from(auditLogs)
    .where(and(...conditions))
    .get();
  const total = totalCountResult?.count ?? 0;

  // 查询日志（按时间倒序）
  const logs = await db
    .select({
      id: auditLogs.id,
      userId: auditLogs.userId,
      action: auditLogs.action,
      ipAddress: auditLogs.ipAddress,
      userAgent: auditLogs.userAgent,
      status: auditLogs.status,
      errorMessage: auditLogs.errorMessage,
      details: auditLogs.details,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .where(and(...conditions))
    .orderBy(sql`${auditLogs.createdAt} DESC`)
    .limit(limit)
    .offset(offset)
    .all();

  // 批量查询用户信息
  const userIds = [...new Set(logs.map((l) => l.userId).filter(Boolean))] as string[];
  const userMap: Record<string, { name: string | null; email: string }> = {};
  if (userIds.length > 0) {
    const userRows = await db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(inArray(users.id, userIds))
      .all();
    for (const u of userRows) userMap[u.id] = { name: u.name, email: u.email };
  }

  // 统计各操作类型的数量
  const actionStatsResult = await db.run(sql`
    SELECT action, COUNT(*) as count
    FROM audit_logs
    WHERE resource_id = ${fileId} AND resource_type = 'file'
    GROUP BY action
    ORDER BY count DESC
  `);
  const actionStats = (actionStatsResult?.results as Array<{ action: string; count: number }>) || [];

  return c.json({
    success: true,
    data: {
      fileId,
      fileName: file.name,
      logs: logs.map((log) => ({
        ...log,
        user: log.userId ? (userMap[log.userId] ?? null) : null,
      })),
      stats: actionStats,
      pagination: {
        limit,
        offset,
        total,
        totalPages: Math.ceil(total / limit),
      },
    },
  });
});

// ── Update (rename / move) ───────────────────────────────────────────────
app.put('/:id', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const body = await c.req.json();
  const result = updateFileSchema.safeParse(body);
  if (!result.success) throwAppError('VALIDATION_ERROR', result.error.issues[0].message);

  const name = result.data.name ? normalizeEntryName(result.data.name) : undefined;
  const parentId = result.data.parentId !== undefined ? normalizeParentId(result.data.parentId) : undefined;

  if (name) {
    const renameResult = await serviceRenameFile(c.env, userId, fileId, { name });
    if (!renameResult.success) {
      if (renameResult.error === '已存在同名文件') {
        throwAppError('FILE_ALREADY_EXISTS', renameResult.error);
      }
      throwAppError('FILE_NOT_FOUND', renameResult.error);
    }
  }

  if (parentId !== undefined) {
    const moveResult = await serviceMoveFile(c.env, userId, fileId, { targetParentId: parentId });
    if (!moveResult.success) {
      const errorMap: Record<string, ErrorCode> = {
        目标位置已存在同名文件: 'FILE_ALREADY_EXISTS',
        不能将文件夹移动到自身或其子文件夹中: 'CANNOT_MOVE_TO_SUBFOLDER',
        无权向目标目录移动文件: 'FORBIDDEN',
      };
      // 错误码自带 HTTP 状态（403/409/400），无需再按码名推断
      throwAppError(errorMap[moveResult.error] ?? 'VALIDATION_ERROR', moveResult.error);
    }
  }

  return c.json({ success: true, data: { message: '更新成功' } });
});

// ── Get file raw content (for editing) ─────────────────────────────────────
app.get('/:id/raw', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const db = getDb(c.env.DB);

  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'read', c.env);
  if (!hasAccess) {
    throwAppError('FILE_ACCESS_DENIED', '无权访问此文件');
  }

  const file = await db.select().from(files).where(eq(files.id, fileId)).get();
  if (!file) throwAppError('FILE_NOT_FOUND');
  if (file.isFolder) throwAppError('FOLDER_VERSION_NOT_SUPPORTED', '无法获取文件夹内容');

  if (!isEditableFile(file.mimeType, file.name)) {
    throwAppError('FILE_NOT_EDITABLE', '此文件类型不支持在线编辑');
  }

  const maxEditableSize = MAX_EDITABLE_SIZE;
  if (file.size > maxEditableSize) {
    throwAppError('FILE_EDIT_TOO_LARGE', '文件过大，不支持在线编辑（最大 1MB）');
  }

  const encKey = getEncryptionKey(c.env);
  const bucketConfig = await resolveBucketConfig(db, file.userId, encKey, file.bucketId, file.parentId);

  let content: string;

  if (bucketConfig) {
    const response = await s3Get(bucketConfig, file.r2Key);
    const buffer = await response.arrayBuffer();
    content = new TextDecoder('utf-8').decode(buffer);
  } else if (c.env.FILES) {
    const obj = await c.env.FILES.get(file.r2Key);
    if (!obj) throwAppError('FILE_CONTENT_NOT_FOUND');
    content = await obj.text();
  } else {
    throwAppError('NO_STORAGE_CONFIGURED', '存储桶未配置');
  }

  return c.json({
    success: true,
    data: {
      content,
      mimeType: file.mimeType,
      size: file.size,
      name: file.name,
    },
  });
});

// ── Update file content (with version snapshot) ─────────────────────────────
const updateContentSchema = z.object({
  content: z.string(),
  changeSummary: z.string().max(500).optional(),
});

app.put('/:id/content', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const body = await c.req.json();
  const result = updateContentSchema.safeParse(body);
  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { content, changeSummary } = result.data;
  const db = getDb(c.env.DB);

  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'write', c.env);
  if (!hasAccess) {
    throwAppError('FILE_WRITE_DENIED', '无权修改此文件');
  }

  const file = await db.select().from(files).where(eq(files.id, fileId)).get();
  if (!file) throwAppError('FILE_NOT_FOUND');
  if (file.isFolder) throwAppError('FOLDER_VERSION_NOT_SUPPORTED', '无法修改文件夹内容');

  if (!isEditableFile(file.mimeType, file.name)) {
    throwAppError('FILE_NOT_EDITABLE', '此文件类型不支持在线编辑');
  }

  const contentBuffer = new TextEncoder().encode(content);
  const contentArrayBuffer = contentBuffer.buffer as ArrayBuffer;
  const newSize = contentBuffer.byteLength;

  const maxEditableSize = MAX_EDITABLE_SIZE;
  if (newSize > maxEditableSize) {
    throwAppError('FILE_EDIT_TOO_LARGE', '内容过大，不支持在线编辑（最大 1MB）');
  }

  const newHash = await computeSha256Hex(contentArrayBuffer);
  const encKey = getEncryptionKey(c.env);

  const needsVersion = await shouldCreateVersion(db, fileId, newHash);
  if (needsVersion && file.hash) {
    await createVersionSnapshot(db, c.env, file, {
      changeSummary: changeSummary ?? '内容更新',
      createdBy: userId,
    });
  }

  const bucketConfig = await resolveBucketConfig(db, file.userId, encKey, file.bucketId, file.parentId);

  const currentVersion = file.currentVersion ?? 1;
  const newR2Key = `files/${file.userId}/${fileId}/v${currentVersion + 1}_${file.name}`;

  if (bucketConfig) {
    await s3Put(bucketConfig, newR2Key, contentArrayBuffer, file.mimeType || 'text/plain', {
      userId,
      originalName: file.name,
    });
  } else if (c.env.FILES) {
    await c.env.FILES.put(newR2Key, contentArrayBuffer, {
      httpMetadata: { contentType: file.mimeType || 'text/plain' },
      customMetadata: { userId, originalName: file.name },
    });
  } else {
    throwAppError('NO_STORAGE_CONFIGURED', '存储桶未配置');
  }

  const now = new Date().toISOString();

  await db
    .update(files)
    .set({
      r2Key: newR2Key,
      size: newSize,
      hash: newHash,
      currentVersion: currentVersion + 1,
      updatedAt: now,
      // 内容已变，旧派生素材全部作废：保留会让摘要/标签/索引继续描述旧内容
      documentText: null,
      extractVersion: null,
      ocrText: null,
      transcriptText: null,
      aiSummary: null,
      aiSummaryAt: null,
      aiTags: null,
      aiTagsAt: null,
      vectorIndexedAt: null,
    })
    .where(eq(files.id, fileId));

  // 旧向量分块必须删除；FTS 同步为清空后的元数据
  await deleteFileVector(c.env, fileId);
  await invalidateAsset(c.env, fileId, { reason: 'content_update' });

  // 存储统计（size 变化、bucket 变化）由 files 触发器统一维护。

  c.executionCtx.waitUntil(
    dispatchWebhook(c.env, userId, 'file.updated', {
      fileId,
      fileName: file.name,
      size: newSize,
    })
  );

  // 内容变更后重新触发 AI 摘要 + 向量索引
  c.executionCtx.waitUntil(
    enqueueAutoProcessFile(c.env, fileId, userId).catch((err) =>
      logger.error('FILES', '内容更新后AI处理失败', { fileId }, err)
    )
  );

  return c.json({
    success: true,
    data: {
      message: '文件内容已更新',
      size: newSize,
      hash: newHash,
      versionCreated: needsVersion,
    },
  });
});

// ── Update folder settings (upload type control) ───────────────────────────
app.put('/:id/settings', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const body = await c.req.json();
  const result = updateFolderSettingsSchema.safeParse(body);
  if (!result.success) throwAppError('VALIDATION_ERROR', result.error.issues[0].message);

  const db = getDb(c.env.DB);
  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, userId)))
    .get();
  if (!file) throwAppError('FILE_NOT_FOUND');
  if (!file.isFolder) throwAppError('FOLDER_VERSION_NOT_SUPPORTED', '只有文件夹可以设置上传类型限制');

  const { allowedMimeTypes } = result.data;
  const now = new Date().toISOString();

  await db
    .update(files)
    .set({
      allowedMimeTypes: allowedMimeTypes ? JSON.stringify(allowedMimeTypes) : null,
      updatedAt: now,
    })
    .where(eq(files.id, fileId));

  return c.json({
    success: true,
    data: {
      message: '设置已更新',
      allowedMimeTypes: allowedMimeTypes || null,
    },
  });
});

// ── Move ───────────────────────────────────────────────────────────────────
app.post('/:id/move', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const body = await c.req.json();
  const result = moveFileSchema.safeParse(body);
  if (!result.success) throwAppError('VALIDATION_ERROR', result.error.issues[0].message);

  const { targetParentId } = result.data;
  const moveResult = await serviceMoveFile(c.env, userId, fileId, { targetParentId });

  if (!moveResult.success) {
    // ── 跨桶移动特殊处理 ──────────────────────────────────────
    if (moveResult.error === 'CROSS_BUCKET') {
      throw new AppError('CROSS_BUCKET', {
        message: '目标文件夹位于不同存储桶，需要迁移文件内容',
        details: { sourceBucketId: moveResult.sourceBucketId, targetBucketId: moveResult.targetBucketId },
      });
    }
    // ─────────────────────────────────────────────────────────

    const errorMap: Record<string, ErrorCode> = {
      文件不存在或无权访问: 'FILE_NOT_FOUND',
      目标位置已存在同名文件: 'FILE_ALREADY_EXISTS',
      不能将文件夹移动到自身或其子文件夹中: 'CANNOT_MOVE_TO_SUBFOLDER',
      无权向目标目录移动文件: 'FORBIDDEN',
    };
    // 错误码自带 HTTP 状态（403/409/400），无需再按码名推断
    throwAppError(errorMap[moveResult.error] ?? 'VALIDATION_ERROR', moveResult.error);
  }

  return c.json({ success: true, data: { message: '移动成功' } });
});

// ── Soft delete ────────────────────────────────────────────────────────────
app.delete('/:id', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const db = getDb(c.env.DB);

  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'admin', c.env);
  if (!hasAccess) {
    throwAppError('FILE_DELETE_DENIED', '无权删除此文件');
  }

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), isNull(files.deletedAt)))
    .get();
  if (!file) throwAppError('FILE_NOT_FOUND');

  const result = await serviceSoftDeleteFile(c.env, userId, fileId);
  if (!result.success) throwAppError('FILE_NOT_FOUND', result.error);

  // 团队活动记录：文件/文件夹删除
  if (file.teamId) {
    c.executionCtx.waitUntil(
      recordActivityWithEnv(c.env, {
        teamId: file.teamId,
        userId,
        action: 'file_deleted',
        resourceType: 'file',
        resourceId: fileId,
        details: { fileName: file.name, isFolder: file.isFolder },
      }).catch(() => {})
    );
  }

  sendNotification(c, {
    userId,
    type: file.isFolder ? 'folder_deleted' : 'file_deleted',
    title: file.isFolder ? '文件夹已删除' : '文件已删除',
    body: `${file.isFolder ? '文件夹' : '文件'}「${file.name}」已移入回收站`,
    data: {
      fileId,
      fileName: file.name,
      isFolder: file.isFolder,
    },
  });

  c.executionCtx.waitUntil(
    dispatchWebhook(c.env, userId, 'file.deleted', {
      fileId,
      fileName: file.name,
      isFolder: file.isFolder,
    })
  );

  return c.json({ success: true, data: { message: result.message } });
});

// ── Shared helper ──────────────────────────────────────────────────────────
/**
 * 从对象存储中物理删除文件。
 * 此函数只应在 r2_key 已无其它引用时调用（由 releaseFileRef 判断）。
 * 存储统计由 files 触发器维护（软删除时已扣减），这里不再调整计数。
 * 同时清理关联的 file_versions 记录（版本 r2Key 去重 + 物理删除）。
 */
async function deleteFileFromStorage(
  env: Env,
  db: ReturnType<typeof getDb>,
  userId: string,
  encKey: string,
  file: typeof files.$inferSelect
) {
  // ── 收集所有版本的 r2Key（排除与主文件相同的）
  const versions = await db
    .select({ r2Key: fileVersions.r2Key })
    .from(fileVersions)
    .where(eq(fileVersions.fileId, file.id))
    .all();

  // 收集所有需要删除的版本 r2Key（去重后）
  const versionKeysToDelete = new Set(versions.filter((v) => v.r2Key !== file.r2Key).map((v) => v.r2Key));

  // 版本对象可能被其它文件通过去重共享：仅删除不再被任何记录引用的 key
  let versionKeys = Array.from(versionKeysToDelete);
  if (versionKeys.length > 0) {
    const stillReferenced = await db
      .select({ r2Key: files.r2Key })
      .from(files)
      .where(and(inArray(files.r2Key, versionKeys), ne(files.id, file.id)))
      .all();
    const referencedKeys = new Set(stillReferenced.map((r) => r.r2Key));
    versionKeys = versionKeys.filter((k) => !referencedKeys.has(k));
  }

  // ── Telegram 桶：清理 DB 引用（物理文件在 Telegram 服务器，无法强制删除）
  if (file.bucketId) {
    const bkt = await db.select().from(storageBuckets).where(eq(storageBuckets.id, file.bucketId)).get();
    if (bkt?.provider === 'telegram') {
      const ref = await db.select().from(telegramFileRefs).where(eq(telegramFileRefs.r2Key, file.r2Key)).get();
      if (ref && isChunkedFileId(ref.tgFileId)) {
        await tgDeleteChunked(db, ref.tgFileId);
      }
      await db.delete(telegramFileRefs).where(eq(telegramFileRefs.r2Key, file.r2Key));
      for (const vKey of versionKeys) {
        const vRef = await db.select().from(telegramFileRefs).where(eq(telegramFileRefs.r2Key, vKey)).get();
        if (vRef) {
          if (isChunkedFileId(vRef.tgFileId)) {
            await tgDeleteChunked(db, vRef.tgFileId).catch((error) => {
              logger.error('FILES', 'Telegram分片删除失败', { tgFileId: vRef.tgFileId }, error);
            });
          }
          await db.delete(telegramFileRefs).where(eq(telegramFileRefs.r2Key, vKey));
        }
      }
      // 删除所有版本记录
      await db.delete(fileVersions).where(eq(fileVersions.fileId, file.id));
      return;
    }
  }

  // 主文件 + 版本对象统一走补偿删除：失败自动入队重试
  await deleteObjectSafely(env, db, {
    userId,
    bucketId: file.bucketId,
    parentId: file.parentId,
    r2Key: file.r2Key,
    reason: 'permanent-delete',
  });
  for (const vKey of versionKeys) {
    await deleteObjectSafely(env, db, {
      userId,
      bucketId: file.bucketId,
      parentId: file.parentId,
      r2Key: vKey,
      reason: 'permanent-delete-version',
    });
  }

  // 删除所有版本记录
  await db.delete(fileVersions).where(eq(fileVersions.fileId, file.id));
}

// ── Star/Unstar file ───────────────────────────────────────────────────────
app.post('/:id/star', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const db = getDb(c.env.DB);

  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'read', c.env);
  if (!hasAccess) {
    throwAppError('FILE_ACCESS_DENIED', '无权访问此文件');
  }

  const file = await db.select().from(files).where(eq(files.id, fileId)).get();
  if (!file) throwAppError('FILE_NOT_FOUND');

  await serviceToggleStar(c.env, userId, fileId, true);

  sendNotification(c, {
    userId,
    type: 'file_starred',
    title: '文件已收藏',
    body: `您已收藏${file.isFolder ? '文件夹' : '文件'}「${file.name}」`,
    data: { fileId, fileName: file.name, isFolder: file.isFolder },
  });

  return c.json({ success: true, data: { message: '已收藏', isStarred: true } });
});

// ── 更改文件夹存储桶（级联子文件夹）────────────────────────────────────────
app.put('/:id/bucket', async (c) => {
  const userId = c.get('userId')!;
  const folderId = c.req.param('id');
  const db = getDb(c.env.DB);
  const body = await c.req.json();

  const targetBucketId = body?.bucketId as string | undefined;
  if (!targetBucketId) {
    throwAppError('VALIDATION_ERROR', '缺少 targetBucketId');
  }

  // 验证文件夹存在且是文件夹
  const folder = await db
    .select()
    .from(files)
    .where(and(eq(files.id, folderId), eq(files.userId, userId), eq(files.isFolder, true), isNull(files.deletedAt)))
    .get();
  if (!folder) {
    throwAppError('FILE_NOT_FOUND', '文件夹不存在');
  }
  if (folder.bucketId === targetBucketId) {
    return c.json({ success: true, data: { message: '已是目标存储桶，无需更改', updatedCount: 0 } });
  }

  // 验证目标桶存在且可用
  const targetBucket = await db
    .select()
    .from(storageBuckets)
    .where(
      and(eq(storageBuckets.id, targetBucketId), eq(storageBuckets.userId, userId), eq(storageBuckets.isActive, true))
    )
    .get();
  if (!targetBucket) {
    throwAppError('BUCKET_NOT_FOUND', '目标存储桶不存在或已停用');
  }

  // ── 换桶护栏：只改元数据不会迁移物理对象 ──────────────────────────────
  // 子树内 bucketId 为空的文件依赖祖先继承；文件夹换桶后它们会被解析到新桶，
  // 而数据仍在旧桶，读取将 404。必须阻断，待迁移能力上线后再放开。
  const inheritedFiles = await db
    .select({ count: count() })
    .from(files)
    .where(
      and(
        eq(files.userId, userId),
        folder.teamId ? eq(files.teamId, folder.teamId) : isNull(files.teamId),
        eq(files.isFolder, false),
        isNull(files.deletedAt),
        isNull(files.bucketId),
        pathPrefixCondition(files.path, folder.path)
      )
    )
    .get();

  const inheritedCount = Number(inheritedFiles?.count ?? 0);
  if (inheritedCount > 0) {
    throw new AppError('BUCKET_SWITCH_REQUIRES_MIGRATION', {
      message: `该文件夹下有 ${inheritedCount} 个文件依赖继承存储桶，换桶不会迁移已有数据，请先迁移文件或逐个指定存储桶`,
      details: { inheritedFiles: inheritedCount },
    });
  }

  const now = new Date().toISOString();
  let updatedCount = 0;

  // 递归收集所有子文件夹 ID（含自身）
  async function collectSubfolderIds(parentId: string): Promise<string[]> {
    const collected = [parentId];
    const children = await db
      .select({ id: files.id })
      .from(files)
      .where(
        and(eq(files.parentId, parentId), eq(files.isFolder, true), eq(files.userId, userId), isNull(files.deletedAt))
      )
      .all();
    for (const child of children) {
      collected.push(...(await collectSubfolderIds(child.id)));
    }
    return collected;
  }

  const allFolderIds = await collectSubfolderIds(folderId);

  // 批量更新所有子文件夹的 bucketId
  for (const fid of allFolderIds) {
    await db.update(files).set({ bucketId: targetBucketId, updatedAt: now }).where(eq(files.id, fid));
    updatedCount++;
  }

  createAuditLog({
    env: c.env,
    userId,
    action: 'file.update',
    resourceType: 'folder',
    details: {
      action: 'change_bucket',
      folderId,
      oldBucketId: folder.bucketId,
      newBucketId: targetBucketId,
      updatedFolderCount: updatedCount,
    },
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });

  return c.json({
    success: true,
    data: { message: `已将 ${updatedCount} 个文件夹的存储桶更改为 ${targetBucket.name}`, updatedCount },
  });
});

app.delete('/:id/star', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('id');
  const db = getDb(c.env.DB);

  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'read', c.env);
  if (!hasAccess) {
    throwAppError('FILE_ACCESS_DENIED', '无权访问此文件');
  }

  const file = await db.select().from(files).where(eq(files.id, fileId)).get();
  if (!file) throwAppError('FILE_NOT_FOUND');

  await serviceToggleStar(c.env, userId, fileId, false);

  sendNotification(c, {
    userId,
    type: 'file_unstarred',
    title: '已取消收藏',
    body: `您已取消收藏${file.isFolder ? '文件夹' : '文件'}「${file.name}」`,
    data: { fileId, fileName: file.name, isFolder: file.isFolder },
  });

  return c.json({ success: true, data: { message: '已取消收藏', isStarred: false } });
});

export default app;
