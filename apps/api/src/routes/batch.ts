/**
 * batch.ts
 * 批量操作路由
 *
 * 功能:
 * - 批量删除文件
 * - 批量移动文件
 * - 批量重命名
 * - 批量永久删除
 * - 批量恢复
 */

import { Hono } from 'hono';
import { eq, and, isNull, isNotNull, inArray } from 'drizzle-orm';
import { getDb, files } from '../db';
import { authMiddleware, requireApiKeyScope } from '../middleware/auth';
import { throwAppError } from '../middleware/error';
import type { Env, Variables } from '../types/env';
import { z } from 'zod';
import { deleteObjectSafely } from '../lib/storageGC';
import { normalizeParentId, pathPrefixCondition } from '../lib/pathUtils';
import { createAuditLog, getClientIp, getUserAgent } from '../lib/audit';
import { releaseFileRef } from '../lib/dedup';
import { createZipStream, assertZipLimits } from '../lib/zipStream';
import { collectFolderFiles, MAX_ZIP_FILES, type ZipEntryFile, type ZipFileRow } from '../lib/zipEntries';
import { signZipTicket, verifyZipTicket } from '../lib/zipTicket';
import { openFileStream } from '../lib/fileContentHelper';
import { restoreFile, softDeleteFile, moveFile, renameFile } from '../lib/fileService';
import { checkFilePermission } from '../lib/permissionService';

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// ── 票据下载（公开端点）──────────────────────────────────────────────────────
// 浏览器原生下载无法携带 Authorization 头，凭证由 URL 中的短时签名票据提供。
// 必须注册在 authMiddleware 之前：Hono 按注册顺序匹配，命中并返回响应后不再进入后续中间件。
app.get('/zip/download', async (c) => {
  const ticket = c.req.query('ticket');
  if (!ticket) throwAppError('VALIDATION_ERROR', '缺少下载票据');
  const payload = await verifyZipTicket(ticket, c.env.JWT_SECRET);
  if (!payload) throwAppError('VALIDATION_ERROR', '下载链接已失效，请重新发起批量下载');

  const db = getDb(c.env.DB);
  const entries = await resolveBatchZipEntries(c.env, db, payload.userId, payload.fileIds);
  return buildZipResponse(c.env, entries, payload.zipName);
});

app.use('*', authMiddleware);
app.use('*', requireApiKeyScope('files:read', 'files:write'));

const batchDeleteSchema = z.object({
  fileIds: z.array(z.string().min(1)).min(1).max(100),
});

const batchMoveSchema = z.object({
  fileIds: z.array(z.string().min(1)).min(1).max(100),
  targetParentId: z.string().nullable(),
});

const batchRenameSchema = z.object({
  items: z
    .array(
      z.object({
        fileId: z.string().min(1),
        newName: z.string().min(1).max(255),
      })
    )
    .min(1)
    .max(100),
});

interface BatchResult {
  success: number;
  failed: number;
  errors: Array<{ id: string; error: string }>;
}

app.post('/delete', async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const result = batchDeleteSchema.safeParse(body);
  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { fileIds } = result.data;
  const batchResult: BatchResult = { success: 0, failed: 0, errors: [] };

  for (const fileId of fileIds) {
    try {
      // 与单条删除同一套语义：按文件校验 admin 权限，而不是只看 userId。
      const deleted = await softDeleteFile(c.env, userId, fileId);
      if (!deleted.success) {
        batchResult.failed++;
        batchResult.errors.push({ id: fileId, error: deleted.error });
        continue;
      }
      batchResult.success++;
    } catch (error) {
      batchResult.failed++;
      batchResult.errors.push({ id: fileId, error: error instanceof Error ? error.message : '未知错误' });
    }
  }

  await createAuditLog({
    env: c.env,
    userId,
    action: 'file.delete',
    resourceType: 'batch',
    details: { action: 'delete', count: fileIds.length, success: batchResult.success },
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });

  return c.json({ success: true, data: batchResult });
});

app.post('/move', async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const result = batchMoveSchema.safeParse(body);
  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { fileIds, targetParentId: rawTargetParentId } = result.data;
  // 统一入口：目标父目录先校验/规范化
  const targetParentId = normalizeParentId(rawTargetParentId);
  const db = getDb(c.env.DB);
  const batchResult: BatchResult = { success: 0, failed: 0, errors: [] };

  if (targetParentId) {
    const targetFolder = await db
      .select({ id: files.id })
      .from(files)
      .where(and(eq(files.id, targetParentId), eq(files.isFolder, true), isNull(files.deletedAt)))
      .get();
    if (!targetFolder) {
      throwAppError('FOLDER_NOT_FOUND', '目标文件夹不存在');
    }
    // 与单条移动一致：目标目录要求 write 权限（共享目录同样适用），而不是要求目标必须属于自己。
    const { hasAccess } = await checkFilePermission(db, targetParentId, userId, 'write', c.env);
    if (!hasAccess) {
      throwAppError('FORBIDDEN', '无权向目标目录移动文件');
    }
  }

  for (const fileId of fileIds) {
    try {
      // 复用单条移动：源文件归属、目标写权限、跨桶与循环移动校验全部一致。
      const moved = await moveFile(c.env, userId, fileId, { targetParentId });
      if (!moved.success) {
        batchResult.failed++;
        batchResult.errors.push({ id: fileId, error: moved.error });
        continue;
      }
      batchResult.success++;
    } catch (error) {
      batchResult.failed++;
      batchResult.errors.push({ id: fileId, error: error instanceof Error ? error.message : '未知错误' });
    }
  }

  await createAuditLog({
    env: c.env,
    userId,
    action: 'file.move',
    resourceType: 'batch',
    details: { action: 'move', count: fileIds.length, success: batchResult.success, targetParentId },
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });

  return c.json({ success: true, data: batchResult });
});

app.post('/rename', async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const result = batchRenameSchema.safeParse(body);
  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { items } = result.data;
  const batchResult: BatchResult = { success: 0, failed: 0, errors: [] };

  for (const item of items) {
    try {
      // 复用单条重命名：权限（write）、路径与子树同步、全文索引更新保持一致。
      const renamed = await renameFile(c.env, userId, item.fileId, { name: item.newName });
      if (!renamed.success) {
        batchResult.failed++;
        batchResult.errors.push({ id: item.fileId, error: renamed.error });
        continue;
      }
      batchResult.success++;
    } catch (error) {
      batchResult.failed++;
      batchResult.errors.push({ id: item.fileId, error: error instanceof Error ? error.message : '重命名失败' });
    }
  }

  await createAuditLog({
    env: c.env,
    userId,
    action: 'file.rename',
    resourceType: 'batch',
    details: { action: 'rename', count: items.length, success: batchResult.success },
    ipAddress: getClientIp(c),
    userAgent: getUserAgent(c),
  });

  return c.json({ success: true, data: batchResult });
});

app.post('/permanent-delete', async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const result = batchDeleteSchema.safeParse(body);
  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { fileIds } = result.data;
  const db = getDb(c.env.DB);
  const batchResult: BatchResult = { success: 0, failed: 0, errors: [] };
  let totalFreed = 0;

  for (const fileId of fileIds) {
    try {
      const file = await db
        .select()
        .from(files)
        .where(and(eq(files.id, fileId), eq(files.userId, userId), isNotNull(files.deletedAt)))
        .get();

      if (!file) {
        batchResult.failed++;
        batchResult.errors.push({ id: fileId, error: '文件不存在或不在回收站中' });
        continue;
      }

      const idsToDelete: string[] = [];
      const objectsToDelete: Array<{
        userId: string;
        bucketId: string | null;
        parentId: string | null;
        r2Key: string;
      }> = [];

      if (file.isFolder) {
        const namespaceCondition = file.teamId ? eq(files.teamId, file.teamId) : isNull(files.teamId);
        const childFiles = await db
          .select()
          .from(files)
          .where(
            and(
              eq(files.userId, userId),
              namespaceCondition,
              isNotNull(files.deletedAt),
              pathPrefixCondition(files.path, file.path)
            )
          )
          .all();

        for (const child of childFiles) {
          if (!child.isFolder) {
            const { shouldDeleteStorage } = await releaseFileRef(db, child.id);
            if (shouldDeleteStorage) {
              objectsToDelete.push({
                userId,
                bucketId: child.bucketId,
                parentId: child.parentId,
                r2Key: child.r2Key,
              });
            }
            totalFreed += child.size;
          }
          idsToDelete.push(child.id);
        }
      } else {
        const { shouldDeleteStorage } = await releaseFileRef(db, fileId);
        if (shouldDeleteStorage) {
          objectsToDelete.push({
            userId,
            bucketId: file.bucketId,
            parentId: file.parentId,
            r2Key: file.r2Key,
          });
        }
        totalFreed += file.size;
      }

      idsToDelete.push(fileId);
      // 先分批删库（每批 <= 90 避开 D1 100 参数上限），再删物理对象；
      // 即使对象删除失败也由 storage_deletion_queue 补偿，避免出现「文件已删但库里仍在」的僵尸记录
      const D1_BATCH_SIZE = 90;
      for (let i = 0; i < idsToDelete.length; i += D1_BATCH_SIZE) {
        const chunk = idsToDelete.slice(i, i + D1_BATCH_SIZE);
        await db.delete(files).where(and(eq(files.userId, userId), inArray(files.id, chunk)));
      }

      for (const obj of objectsToDelete) {
        await deleteObjectSafely(c.env, db, {
          ...obj,
          reason: 'batch-permanent-delete',
        });
      }
      batchResult.success++;
    } catch (error) {
      batchResult.failed++;
      batchResult.errors.push({ id: fileId, error: error instanceof Error ? error.message : '删除失败' });
    }
  }

  // 配额在软删除时已由 files 触发器扣减，永久删除不重复扣减。

  return c.json({
    success: true,
    data: {
      ...batchResult,
      freedBytes: totalFreed,
      message: `已永久删除 ${batchResult.success} 个文件，释放 ${(totalFreed / 1024 / 1024).toFixed(2)} MB`,
    },
  });
});

app.post('/restore', async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const result = batchDeleteSchema.safeParse(body);
  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { fileIds } = result.data;
  const batchResult: BatchResult = { success: 0, failed: 0, errors: [] };

  for (const fileId of fileIds) {
    try {
      // 复用单条恢复逻辑：会一并恢复被删除的祖先目录，避免子项成为不可见的孤儿。
      const restored = await restoreFile(c.env, userId, fileId);
      if (!restored.success) {
        batchResult.failed++;
        batchResult.errors.push({ id: fileId, error: restored.error });
        continue;
      }
      batchResult.success++;
    } catch (error) {
      batchResult.failed++;
      batchResult.errors.push({ id: fileId, error: error instanceof Error ? error.message : '恢复失败' });
    }
  }

  return c.json({ success: true, data: batchResult });
});

const batchZipSchema = z.object({
  // 单 ID 限长：票据要放进 URL，100 个 ID 必须能控制在 Workers 16KB URL 上限内
  fileIds: z.array(z.string().min(1).max(64)).min(1).max(100),
  zipName: z.string().max(100).optional(),
});

/**
 * 解析批量 ZIP 的最终条目：
 * - 与单条下载一致，逐项校验 read 权限（共享给自己的文件也能下载）；
 * - 文件夹按 parentId 递归展开并保留目录结构（含文件夹名作顶层目录）；
 * - 同一文件只出现一次（同时勾选文件夹与其子文件时去重）；
 * - 顶层重名追加 " (n)" 后缀，避免解压时互相覆盖。
 */
async function resolveBatchZipEntries(
  env: Env,
  db: ReturnType<typeof getDb>,
  userId: string,
  fileIds: string[]
): Promise<ZipEntryFile[]> {
  const uniqueIds = [...new Set(fileIds)];

  const permittedIds: string[] = [];
  for (const fileId of uniqueIds) {
    const { hasAccess } = await checkFilePermission(db, fileId, userId, 'read', env);
    if (hasAccess) permittedIds.push(fileId);
  }
  if (permittedIds.length === 0) {
    throwAppError('FILE_ACCESS_DENIED', '没有可下载的文件');
  }

  // 分批查询避开 D1 100 绑定参数上限
  const rows: ZipFileRow[] = [];
  for (let i = 0; i < permittedIds.length; i += 90) {
    const chunk = permittedIds.slice(i, i + 90);
    const found = await db
      .select()
      .from(files)
      .where(and(isNull(files.deletedAt), inArray(files.id, chunk)))
      .all();
    rows.push(...found);
  }
  const rowById = new Map(rows.map((row) => [row.id, row]));

  const entries: ZipEntryFile[] = [];
  const seenFileIds = new Set<string>();
  const usedRootNames = new Set<string>();

  for (const id of permittedIds) {
    const row = rowById.get(id);
    if (!row) continue;

    if (row.isFolder) {
      const rootName = uniqueRootName(usedRootNames, row.name);
      const descendants = await collectFolderFiles(db, row.id, `${rootName}/`);
      for (const item of descendants) {
        if (seenFileIds.has(item.file.id)) continue;
        seenFileIds.add(item.file.id);
        entries.push(item);
      }
    } else {
      if (seenFileIds.has(row.id)) continue;
      seenFileIds.add(row.id);
      entries.push({ file: row, relativePath: uniqueRootName(usedRootNames, row.name) });
    }
  }

  if (entries.length === 0) {
    throwAppError('VALIDATION_ERROR', '没有可下载的文件');
  }
  if (entries.length > MAX_ZIP_FILES) {
    throwAppError('VALIDATION_ERROR', `ZIP 打包最多 ${MAX_ZIP_FILES} 个文件，当前 ${entries.length} 个`);
  }
  try {
    assertZipLimits(entries.map((entry) => entry.file));
  } catch (error) {
    throwAppError('VALIDATION_ERROR', error instanceof Error ? error.message : 'ZIP 打包参数超出限制');
  }

  return entries;
}

/** 顶层条目重名时追加 " (n)" 后缀 */
function uniqueRootName(used: Set<string>, name: string): string {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 1; i <= 999; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  const fallback = `${name} (${used.size + 1})`;
  used.add(fallback);
  return fallback;
}

function buildZipResponse(env: Env, entries: ZipEntryFile[], zipName: string): Response {
  const sources = entries.map(({ file, relativePath }) => ({
    name: relativePath,
    size: file.size,
    modDate: new Date(file.updatedAt),
    open: () => openFileStream(env, file),
  }));

  return new Response(createZipStream(sources), {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}.zip`,
    },
  });
}

app.post('/zip', async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const result = batchZipSchema.safeParse(body);
  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { fileIds, zipName = 'download' } = result.data;
  const db = getDb(c.env.DB);
  const entries = await resolveBatchZipEntries(c.env, db, userId, fileIds);
  return buildZipResponse(c.env, entries, zipName);
});

// 生成短时下载票据：先完整校验权限/展开/限额，失败直接以 JSON 返回给前端 toast；
// 校验通过后由浏览器原生下载 /api/batch/zip/download，避免 Blob 缓冲与 axios 超时。
app.post('/zip/ticket', async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const result = batchZipSchema.safeParse(body);
  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { fileIds, zipName = 'download' } = result.data;
  const db = getDb(c.env.DB);
  await resolveBatchZipEntries(c.env, db, userId, fileIds);
  const ticket = await signZipTicket({ userId, fileIds: [...new Set(fileIds)], zipName }, c.env.JWT_SECRET);
  return c.json({ success: true, data: { ticket } });
});

export default app;
