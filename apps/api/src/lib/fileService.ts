/**
 * fileService.ts — 文件操作公共服务层
 *
 * 从 routes/files.ts 提取的核心业务逻辑，
 * 供 API 路由和 AI AgentTools 共同调用，避免重复实现。
 *
 * 功能:
 * - 文本文件创建（含存储写入、权限检查、MIME检测）
 * - 文件内容编辑（含版本快照、多存储后端支持）
 * - 文件移动（含循环检测、同名冲突、子路径更新）
 * - 软删除（含文件夹递归、通知、webhook）
 * - 重命名、收藏管理
 * - 文件夹创建
 */

import { eq, and, isNull, isNotNull, sql, inArray } from 'drizzle-orm';
import { getDb, files, users, userStars, storageBuckets, fileTags } from '../db';
import type { Env } from '../types/env';
import { logger } from '@osshelf/shared';
import { checkFilePermission } from '../lib/permissionService';
import { inheritParentPermissions } from '../lib/permissionService';
import { inferMimeType, isEditableFile, MAX_EDITABLE_SIZE } from '@osshelf/shared';
import { resolveBucketConfig, checkBucketQuota } from './bucketResolver';
import { getEncryptionKey } from './crypto';
import { createVersionSnapshot, shouldCreateVersion } from './versionManager';
import { dispatchWebhook } from './webhook';
import { readFileContent, writeFileContent } from './fileContentHelper';
import { deleteFileVector } from './ai/vectorIndex';
import { deleteFileFts } from './ai/retrieval/fts';
import { invalidateAsset } from './ai/assetInvalidation';
import {
  buildFilePath,
  buildPathUnderParent,
  buildDescendantPathUpdate,
  normalizeEntryName,
  normalizeParentId,
  pathPrefixCondition,
} from './pathUtils';
import { isFileNameConflictError } from './dbErrors';

export interface CreateTextFileInput {
  name: string;
  content: string;
  parentId?: string | null;
  bucketId?: string | null;
  mimeType?: string;
}

export interface MoveFileInput {
  targetParentId?: string | null;
}

export interface RenameFileInput {
  name: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// 创建文本文件（复用 files.ts POST /create 的核心逻辑）
// ─────────────────────────────────────────────────────────────────────────────

export async function createTextFile(
  env: Env,
  userId: string,
  input: CreateTextFileInput
): Promise<{ success: true; fileId: string; file: Record<string, unknown> } | { success: false; error: string }> {
  const db = getDb(env.DB);
  const encKey = getEncryptionKey(env);
  const {
    name: rawName,
    content,
    parentId: rawParentId,
    bucketId: requestedBucketId,
    mimeType: providedMimeType,
  } = input;

  let name: string;
  let parentId: string | null;
  try {
    name = normalizeEntryName(rawName);
    parentId = normalizeParentId(rawParentId);
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : '名称无效' };
  }

  const fileMime = inferMimeType(name, providedMimeType);

  // 权限检查
  if (parentId) {
    const { hasAccess } = await checkFilePermission(db, parentId, userId, 'write', env);
    if (!hasAccess) {
      return { success: false, error: '无权向此目录创建文件' };
    }
  }

  // 存储配额检查
  const user = await db.select().from(users).where(eq(users.id, userId)).get();
  const contentBytes = new TextEncoder().encode(content);
  if (user && user.storageQuota! < 999999 * 1024 ** 3 && user.storageUsed + contentBytes.length > user.storageQuota!) {
    return { success: false, error: '用户存储配额已满' };
  }

  // 解析目标存储桶
  const bucketConfig = await resolveBucketConfig(db, userId, encKey, requestedBucketId, parentId);

  if (bucketConfig) {
    const quotaErr = await checkBucketQuota(db, bucketConfig.id, contentBytes.length);
    if (quotaErr) return { success: false, error: quotaErr };
  }

  const parent = parentId
    ? await db
        .select({ path: files.path, teamId: files.teamId })
        .from(files)
        .where(and(eq(files.id, parentId), isNull(files.deletedAt)))
        .get()
    : null;

  const effectiveBucketId = bucketConfig?.id ?? requestedBucketId ?? null;
  const fileId = crypto.randomUUID();
  const now = new Date().toISOString();
  const r2Key = `files/${userId}/${fileId}/${name}`;
  const path = await buildPathUnderParent(db, parentId, name, userId, parent?.teamId ?? null);

  // 写入存储
  try {
    const writeResult = await writeFileContent(
      env,
      {
        id: fileId,
        r2Key,
        bucketId: effectiveBucketId,
        mimeType: fileMime,
        size: contentBytes.length,
        userId,
        parentId: parentId || null,
        name,
        path,
        isFolder: false,
        createdAt: now,
        updatedAt: now,
      } as any,
      content,
      userId
    );

    if (!writeResult.success) {
      return { success: false, error: writeResult.error || '存储写入失败' };
    }
  } catch (writeError) {
    logger.error('FileService', '写入存储失败', { fileId }, writeError);
    return { success: false, error: `存储写入失败: ${writeError instanceof Error ? writeError.message : '未知错误'}` };
  }

  // 写入数据库
  await db.insert(files).values({
    id: fileId,
    userId,
    parentId: parentId || null,
    teamId: parent?.teamId ?? null,
    name,
    path,
    type: 'file',
    size: contentBytes.length,
    r2Key,
    mimeType: fileMime,
    hash: null,
    refCount: 1,
    isFolder: false,
    bucketId: effectiveBucketId,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });

  await inheritParentPermissions(db, fileId, parentId || null);

  // 存储统计由 files 触发器统一维护，避免双重记账。

  logger.info('FileService', '文本文件创建成功', { fileId, fileName: name, size: contentBytes.length });

  return {
    success: true,
    fileId,
    file: { id: fileId, name, size: contentBytes.length, mimeType: fileMime, path, parentId },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 编辑文件内容（复用 files.ts PUT /:id/content 的核心逻辑）
// ─────────────────────────────────────────────────────────────────────────────

export async function updateFileContent(
  env: Env,
  userId: string,
  fileId: string,
  newContent: string
): Promise<{ success: true; message: string } | { success: false; error: string }> {
  const db = getDb(env.DB);

  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'write', env);
  if (!hasAccess) return { success: false, error: '无权修改此文件' };

  const file = await db.select().from(files).where(eq(files.id, fileId)).get();
  if (!file) return { success: false, error: '文件不存在' };

  if (!isEditableFile(file.mimeType, file.name)) {
    return { success: false, error: `此文件类型(${file.mimeType})不支持在线编辑` };
  }

  if (file.size > MAX_EDITABLE_SIZE) {
    return { success: false, error: '文件过大，不支持在线编辑' };
  }

  // 读取当前内容用于版本对比
  const readResult = await readFileContent(env, file, userId);
  let oldContent = '';
  if (readResult.success && readResult.content) {
    oldContent = readResult.content;
  }

  // 内容未变化时直接返回，避免产生无意义的新对象与版本
  if (oldContent === newContent) {
    return { success: true, message: '内容未变化' };
  }

  const contentBytes = new TextEncoder().encode(newContent);
  const newHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', contentBytes)))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  const currentVersion = file.currentVersion ?? 1;

  // 创建版本快照（必须在写入新对象之前，快照引用的是旧 r2Key）
  try {
    const doSnapshot = await shouldCreateVersion(db, fileId, newHash);
    if (doSnapshot) {
      await createVersionSnapshot(db, env, file, { changeSummary: 'Agent 编辑', createdBy: userId });
    }
  } catch (versionError) {
    logger.warn('FileService', '创建版本快照失败（非致命）', { fileId }, versionError);
  }

  // 写入新对象：使用新的版本化 r2Key，避免原地覆盖导致历史版本内容丢失
  const newR2Key = `files/${userId}/${fileId}/v${currentVersion + 1}_${file.name}`;
  const writeResult = await writeFileContent(env, { ...file, r2Key: newR2Key } as any, newContent, userId);

  if (!writeResult.success) {
    return { success: false, error: writeResult.error || '保存失败' };
  }

  // 更新数据库记录
  const now = new Date().toISOString();
  await db
    .update(files)
    .set({
      r2Key: newR2Key,
      size: contentBytes.length,
      hash: newHash,
      currentVersion: currentVersion + 1,
      updatedAt: now,
    })
    .where(eq(files.id, fileId));

  logger.info('FileService', '文件内容更新成功', { fileId, fileName: file.name, newSize: contentBytes.length });

  // 触发 webhook
  try {
    dispatchWebhook(env, userId, 'file.updated', { fileId, fileName: file.name });
  } catch {
    /* webhook 失败非致命 */
  }

  return { success: true, message: '文件内容已更新' };
}

// ─────────────────────────────────────────────────────────────────────────────
// 移动文件（复用 files.ts POST /:id/move 的核心逻辑）
// ─────────────────────────────────────────────────────────────────────────────

export async function moveFile(
  env: Env,
  userId: string,
  fileId: string,
  input: MoveFileInput
): Promise<
  | { success: true; message: string }
  | { success: false; error: string; sourceBucketId?: string; targetBucketId?: string }
> {
  const db = getDb(env.DB);
  const { targetParentId } = input;

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, userId), isNull(files.deletedAt)))
    .get();

  if (!file) return { success: false, error: '文件不存在或无权访问' };

  // 目标目录权限检查
  if (targetParentId) {
    const { hasAccess: targetAccess } = await checkFilePermission(db, targetParentId, userId, 'write', env);
    if (!targetAccess) return { success: false, error: '无权向目标目录移动文件' };
  }

  // ── 跨桶移动检测 ────────────────────────────────────────────────
  if (targetParentId) {
    const targetFolder = await db
      .select({ bucketId: files.bucketId })
      .from(files)
      .where(eq(files.id, targetParentId))
      .get();

    if (targetFolder?.bucketId && file.bucketId && targetFolder.bucketId !== file.bucketId) {
      return {
        success: false,
        error: 'CROSS_BUCKET',
        sourceBucketId: file.bucketId,
        targetBucketId: targetFolder.bucketId,
      };
    }
  }
  // ────────────────────────────────────────────────────────────────

  // 文件夹循环检测
  if (file.isFolder && targetParentId) {
    let checkId: string | null = targetParentId;
    while (checkId) {
      if (checkId === fileId) return { success: false, error: '不能将文件夹移动到自身或其子文件夹中' };
      const parent = await db.select().from(files).where(eq(files.id, checkId)).get();
      checkId = parent?.parentId ?? null;
    }
  }

  // 同名冲突检查：与重命名同一口径，按文件所属命名空间判断
  const conflict = await db
    .select()
    .from(files)
    .where(
      and(
        eq(files.userId, file.userId),
        file.teamId ? eq(files.teamId, file.teamId) : isNull(files.teamId),
        eq(files.name, file.name),
        targetParentId ? eq(files.parentId, targetParentId) : isNull(files.parentId),
        isNull(files.deletedAt)
      )
    )
    .get();

  if (conflict && conflict.id !== fileId) {
    return { success: false, error: '目标位置已存在同名文件' };
  }

  const now = new Date().toISOString();
  const newPath = await buildPathUnderParent(db, targetParentId, file.name, file.userId, file.teamId ?? null);

  const updateSelf = db
    .update(files)
    .set({ parentId: targetParentId, path: newPath, updatedAt: now })
    .where(eq(files.id, fileId));

  // 自身与子树 path 同一事务更新，避免中途失败留下半套路径
  try {
    if (file.isFolder) {
      await db.batch([
        updateSelf,
        buildDescendantPathUpdate(db, file.userId, file.path, newPath, now, file.teamId ?? null),
      ]);
    } else {
      await db.batch([updateSelf]);
    }
  } catch (error) {
    // 并发下目标目录刚被写入同名项：按业务冲突返回，不要冒成 500。
    if (isFileNameConflictError(error)) {
      return { success: false, error: '目标位置已存在同名文件' };
    }
    throw error;
  }

  logger.info('FileService', '文件移动成功', { fileId, fileName: file.name, targetParentId });
  return { success: true, message: '移动成功' };
}

// ─────────────────────────────────────────────────────────────────────────────
// 重命名文件（复用 files.ts PUT /:id 的部分逻辑）
// ─────────────────────────────────────────────────────────────────────────────

export async function renameFile(
  env: Env,
  userId: string,
  fileId: string,
  input: RenameFileInput
): Promise<{ success: true; message: string } | { success: false; error: string }> {
  const db = getDb(env.DB);

  let name: string;
  try {
    name = normalizeEntryName(input.name);
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : '名称无效' };
  }

  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'write', env);
  if (!hasAccess) return { success: false, error: '无权修改此文件' };

  const file = await db.select().from(files).where(eq(files.id, fileId)).get();
  if (!file) return { success: false, error: '文件不存在' };

  // 同名冲突检查：按文件所属命名空间（owner + teamId）判断，而不是按调用者。
  const conflictCondition = and(
    eq(files.userId, file.userId),
    file.teamId ? eq(files.teamId, file.teamId) : isNull(files.teamId),
    eq(files.name, name),
    file.parentId ? eq(files.parentId, file.parentId) : isNull(files.parentId),
    isNull(files.deletedAt)
  );
  const conflict = await db.select({ id: files.id }).from(files).where(conflictCondition).get();
  if (conflict && conflict.id !== fileId) {
    return { success: false, error: '已存在同名文件' };
  }

  const now = new Date().toISOString();
  // 共享/团队文件必须按其自身命名空间计算路径，否则 path 会丢掉父级前缀。
  const newPath = await buildPathUnderParent(db, file.parentId, name, file.userId, file.teamId ?? null);

  const updateSelf = db
    .update(files)
    .set({
      name,
      path: newPath,
      updatedAt: now,
    })
    .where(eq(files.id, fileId));

  // 文件夹重命名必须同步子项 path，否则递归删除/移动按旧前缀匹配不到子项
  try {
    if (file.isFolder) {
      await db.batch([
        updateSelf,
        buildDescendantPathUpdate(db, file.userId, file.path, newPath, now, file.teamId ?? null),
      ]);
    } else {
      await db.batch([updateSelf]);
    }
  } catch (error) {
    // 并发重命名撞到同名唯一索引：返回业务冲突，由路由映射为 409。
    if (isFileNameConflictError(error)) {
      return { success: false, error: '已存在同名文件' };
    }
    throw error;
  }

  await invalidateAsset(env, fileId, { reason: 'rename' });

  logger.info('FileService', '文件重命名成功', { fileId, oldName: file.name, newName: name });
  return { success: true, message: '重命名成功' };
}

// ─────────────────────────────────────────────────────────────────────────────
// 软删除文件（复用 files.ts DELETE /:id 的核心逻辑）
// ─────────────────────────────────────────────────────────────────────────────

async function softDeleteFolder(db: ReturnType<typeof getDb>, folderId: string, deletedAt: string, env: Env) {
  const folder = await db.select().from(files).where(eq(files.id, folderId)).get();
  if (!folder?.isFolder) return;

  // path 已统一为逻辑路径，可一次性取到整棵子树，再批量更新（避免递归逐条写）
  const subtree = folder.path
    ? await db
        .select({
          id: files.id,
          isFolder: files.isFolder,
          vectorIndexedAt: files.vectorIndexedAt,
        })
        .from(files)
        .where(
          and(
            eq(files.userId, folder.userId),
            folder.teamId ? eq(files.teamId, folder.teamId) : isNull(files.teamId),
            pathPrefixCondition(files.path, folder.path)
          )
        )
        .all()
    : [];

  const ids = [...new Set([folderId, ...subtree.map((row) => row.id)])];

  // 分批更新，规避 SQLite 单条语句变量数量限制
  for (let i = 0; i < ids.length; i += 500) {
    await db
      .update(files)
      .set({ deletedAt, updatedAt: deletedAt })
      .where(inArray(files.id, ids.slice(i, i + 500)));
  }

  // 仅清理非文件夹且已建立过向量索引的文件，避免对文件夹和未索引文件触发无谓的 Vectorize 请求
  const indexedFileIds = subtree.filter((row) => !row.isFolder && row.vectorIndexedAt !== null).map((row) => row.id);
  for (const id of indexedFileIds) {
    await deleteFileVector(env, id);
    await deleteFileFts(env, id);
  }

  // 向量与 FTS 已删除，必须清空索引时间戳；否则恢复后仍显示「已索引」，
  // 且 /index/all 会跳过这些文件，永远无法重建。
  for (let i = 0; i < ids.length; i += 500) {
    await db
      .update(files)
      .set({ vectorIndexedAt: null })
      .where(inArray(files.id, ids.slice(i, i + 500)));
  }
}

export async function softDeleteFile(
  env: Env,
  userId: string,
  fileId: string
): Promise<{ success: true; message: string } | { success: false; error: string }> {
  const db = getDb(env.DB);

  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'admin', env);
  if (!hasAccess) return { success: false, error: '无权删除此文件' };

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), isNull(files.deletedAt)))
    .get();

  if (!file) return { success: false, error: '文件不存在' };

  const now = new Date().toISOString();
  if (file.isFolder) await softDeleteFolder(db, fileId, now, env);
  await db.update(files).set({ deletedAt: now, updatedAt: now }).where(eq(files.id, fileId));

  // 配额与桶统计的扣减由 files 触发器（trg_files_storage_delete）完成，
  // 这里不再手动调用 updateUserStorage / updateBucketStats。

  await deleteFileVector(env, fileId);
  await deleteFileFts(env, fileId);
  // 同文件夹删除：清空索引时间戳，避免恢复后仍显示已索引但实际没有向量/FTS
  await db.update(files).set({ vectorIndexedAt: null }).where(eq(files.id, fileId));

  logger.info('FileService', '文件软删除成功', { fileId, fileName: file.name, isFolder: file.isFolder });

  try {
    dispatchWebhook(env, userId, 'file.deleted', { fileId, fileName: file.name, isFolder: file.isFolder });
  } catch {
    /* 非致命 */
  }

  return { success: true, message: file.isFolder ? '文件夹已移入回收站' : '文件已移入回收站' };
}

// ─────────────────────────────────────────────────────────────────────────────
// 收藏管理（复用 files.ts POST/DELETE /:id/star 的核心逻辑）
// ─────────────────────────────────────────────────────────────────────────────

export async function toggleStar(
  env: Env,
  userId: string,
  fileId: string,
  starred: boolean
): Promise<{ success: true; message: string } | { success: false; error: string }> {
  const db = getDb(env.DB);

  const { hasAccess } = await checkFilePermission(db, fileId, userId, 'read', env);
  if (!hasAccess) return { success: false, error: '无权访问此文件' };

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), isNull(files.deletedAt)))
    .get();

  if (!file) return { success: false, error: '文件不存在或无权访问' };

  const now = new Date().toISOString();

  if (starred) {
    const existing = await db
      .select()
      .from(userStars)
      .where(and(eq(userStars.userId, userId), eq(userStars.fileId, fileId)))
      .get();
    if (!existing) {
      await db.insert(userStars).values({ userId, fileId, createdAt: now });
    }
  } else {
    await db.delete(userStars).where(and(eq(userStars.userId, userId), eq(userStars.fileId, fileId)));
  }

  logger.info('FileService', '收藏状态更新', { fileId, starred });
  return { success: true, message: starred ? '已添加到收藏' : '已取消收藏' };
}

// ─────────────────────────────────────────────────────────────────────────────
// 创建文件夹（复用 files.ts POST / 的核心逻辑）
// ─────────────────────────────────────────────────────────────────────────────

export async function createFolder(
  env: Env,
  userId: string,
  name: string,
  parentId?: string | null,
  requestedBucketId?: string | null
): Promise<{ success: true; folderId: string; folder: Record<string, unknown> } | { success: false; error: string }> {
  const db = getDb(env.DB);
  const encKey = getEncryptionKey(env);

  try {
    name = normalizeEntryName(name);
    parentId = normalizeParentId(parentId);
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : '名称无效' };
  }

  // 同名检查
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

  if (existing) return { success: false, error: '同名文件夹已存在' };

  // 存储桶解析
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

    if (!bucketRow) {
      return { success: false, error: '指定的存储桶不存在或未激活' };
    }
    effectiveBucketId = requestedBucketId;
  } else {
    const bucketConfig = await resolveBucketConfig(db, userId, encKey, null, parentId);
    effectiveBucketId = bucketConfig?.id ?? null;
  }

  const folderId = crypto.randomUUID();
  const now = new Date().toISOString();
  const path = await buildFilePath(db, userId, parentId, name);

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

  await db.insert(files).values(newFolder);
  await inheritParentPermissions(db, folderId, parentId || null);

  logger.info('FileService', '文件夹创建成功', { folderId, name, parentId });
  return { success: true, folderId, folder: newFolder };
}

/**
 * 恢复被删除的祖先目录链。
 * 只恢复目录自身而不恢复祖先时，条目会同时从回收站与文件列表消失（父目录仍是删除态）。
 */
async function restoreDeletedAncestors(
  db: ReturnType<typeof getDb>,
  ownerId: string,
  parentId: string | null,
  now: string
): Promise<void> {
  const visited = new Set<string>();
  let currentId = parentId;

  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const parent = await db
      .select({ id: files.id, parentId: files.parentId, deletedAt: files.deletedAt })
      .from(files)
      .where(and(eq(files.id, currentId), eq(files.userId, ownerId)))
      .get();

    if (!parent) return;

    if (parent.deletedAt) {
      await db.update(files).set({ deletedAt: null, updatedAt: now }).where(eq(files.id, parent.id));
    }
    currentId = parent.parentId;
  }
}

export async function restoreFile(
  env: Env,
  userId: string,
  fileId: string
): Promise<{ success: true; message: string; fileName: string } | { success: false; error: string }> {
  const db = getDb(env.DB);

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, userId), isNotNull(files.deletedAt)))
    .get();

  if (!file) return { success: false, error: '该文件不在回收站中或不存在' };

  const now = new Date().toISOString();
  await restoreDeletedAncestors(db, file.userId, file.parentId ?? null, now);
  await db.update(files).set({ deletedAt: null, updatedAt: now }).where(eq(files.id, fileId));

  const restoredFileIds: string[] = file.isFolder ? [] : [fileId];
  if (file.isFolder) {
    const subtree = file.path
      ? await db
          .select({ id: files.id, isFolder: files.isFolder })
          .from(files)
          .where(
            and(
              eq(files.userId, userId),
              file.teamId ? eq(files.teamId, file.teamId) : isNull(files.teamId),
              isNotNull(files.deletedAt),
              pathPrefixCondition(files.path, file.path)
            )
          )
          .all()
      : [];

    const ids = subtree.map((row) => row.id);
    for (let i = 0; i < ids.length; i += 500) {
      await db
        .update(files)
        .set({ deletedAt: null, updatedAt: now })
        .where(inArray(files.id, ids.slice(i, i + 500)));
    }
    restoredFileIds.push(...subtree.filter((row) => !row.isFolder).map((row) => row.id));
  }

  // 删除时向量/FTS 已清理，恢复后自动排队重建索引（无队列或未配置 Vectorize 时跳过）
  if (restoredFileIds.length > 0 && env.AI_TASKS_QUEUE && env.VECTORIZE) {
    try {
      const { createTaskRecord, enqueueAiTasks } = await import('./ai/aiTaskQueue');
      const task = await createTaskRecord(env, 'index', userId, restoredFileIds.length);
      await enqueueAiTasks(env, 'index', restoredFileIds, userId, task.id);
    } catch (error) {
      logger.warn('FileService', '恢复文件后重建索引入队失败', { fileId }, error);
    }
  }

  logger.info('FileService', '文件恢复成功', { fileId, fileName: file.name });
  return { success: true, message: `"${file.name}" 已从回收站恢复`, fileName: file.name };
}

export interface ResolveFolderPathOptions {
  /** 相对路径的起始父目录；绝对路径始终从根目录解析 */
  startParentId?: string | null;
  /** 路径缺失时逐级创建（findOrCreateFolder 使用） */
  createMissing?: boolean;
}

/**
 * 按路径解析文件夹。
 *
 * 兼容两种历史表示：
 * - 名称路径："A/B"
 * - id 路径："/<folderId>/B"（files.path 的实际存储格式）
 */
export async function resolveFolderPath(
  env: Env,
  userId: string,
  path: string,
  options: ResolveFolderPathOptions = {}
): Promise<string | null> {
  const db = getDb(env.DB);
  const segments = path
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean);
  let parentId: string | null = path.startsWith('/') ? null : (options.startParentId ?? null);

  for (const segment of segments) {
    if (segment === '..') {
      const current = parentId
        ? await db
            .select({ parentId: files.parentId })
            .from(files)
            .where(and(eq(files.id, parentId), eq(files.userId, userId)))
            .get()
        : null;
      parentId = current?.parentId ?? null;
      continue;
    }

    // 兼容 id 路径：路径段本身是文件夹 id
    const byId = await db
      .select({ id: files.id })
      .from(files)
      .where(and(eq(files.id, segment), eq(files.userId, userId), eq(files.isFolder, true), isNull(files.deletedAt)))
      .get();
    if (byId) {
      parentId = byId.id;
      continue;
    }

    // 按名称在当前父目录下查找
    const byName = await db
      .select({ id: files.id })
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          eq(files.name, segment),
          parentId ? eq(files.parentId, parentId) : isNull(files.parentId),
          eq(files.isFolder, true),
          isNull(files.deletedAt)
        )
      )
      .get();

    if (byName) {
      parentId = byName.id;
      continue;
    }

    if (!options.createMissing) return null;

    // 复用 createFolder：同名检查、type、bucket、权限继承保持一致
    const created = await createFolder(env, userId, segment, parentId);
    if (!created.success) {
      // 并发场景下同名文件夹可能已被其他请求创建，回查一次
      const raced = await db
        .select({ id: files.id })
        .from(files)
        .where(
          and(
            eq(files.userId, userId),
            eq(files.name, segment),
            parentId ? eq(files.parentId, parentId) : isNull(files.parentId),
            eq(files.isFolder, true),
            isNull(files.deletedAt)
          )
        )
        .get();
      if (!raced) return null;
      parentId = raced.id;
      continue;
    }
    parentId = created.folderId;
  }

  return parentId;
}

export async function findOrCreateFolder(env: Env, userId: string, path: string): Promise<string | null> {
  return resolveFolderPath(env, userId, path, { createMissing: true });
}

// ─────────────────────────────────────────────────────────────────────────────
// 文件集合分析（供 AgentTools 调用）
// ─────────────────────────────────────────────────────────────────────────────

export interface FileCollectionItem {
  id: string;
  name: string;
  mimeType: string | null;
  size: number;
  summary: string;
  updatedAt: string;
}

export interface AnalyzeFileCollectionInput {
  scope: 'folder' | 'tag' | 'starred';
  folderId?: string;
  tagName?: string;
  maxFiles?: number;
}

export async function getFilesByScope(
  env: Env,
  userId: string,
  input: AnalyzeFileCollectionInput
): Promise<{ files: FileCollectionItem[]; totalCount: number; error?: string }> {
  const db = getDb(env.DB);
  const { scope, folderId, tagName, maxFiles = 20 } = input;

  const conditions = [isNull(files.deletedAt), eq(files.userId, userId)];

  switch (scope) {
    case 'folder':
      if (!folderId) {
        return { files: [], totalCount: 0, error: 'scope=folder 时必须提供 folderId' };
      }
      conditions.push(eq(files.parentId, folderId));
      break;

    case 'starred': {
      const starredFiles = await db
        .select({ fileId: userStars.fileId })
        .from(userStars)
        .where(eq(userStars.userId, userId))
        .all();

      if (starredFiles.length === 0) {
        return { files: [], totalCount: 0 };
      }

      const starredIds = starredFiles.map((s) => s.fileId);
      conditions.push(inArray(files.id, starredIds));
      break;
    }

    case 'tag': {
      if (!tagName) {
        return { files: [], totalCount: 0, error: 'scope=tag 时必须提供 tagName' };
      }

      const taggedFiles = await db
        .select({ fileId: fileTags.fileId })
        .from(fileTags)
        .where(and(eq(fileTags.userId, userId), eq(fileTags.name, tagName), isNotNull(fileTags.fileId)))
        .all();

      // 标签定义行（file_id 为 NULL）不代表任何文件，排除后再拼 IN 条件
      const taggedIds = taggedFiles.map((t) => t.fileId).filter((id): id is string => id !== null);
      if (taggedIds.length === 0) {
        return { files: [], totalCount: 0 };
      }

      conditions.push(inArray(files.id, taggedIds));
      break;
    }

    default:
      return { files: [], totalCount: 0, error: `无效的 scope: ${scope}` };
  }

  const fileList = await db
    .select({
      id: files.id,
      name: files.name,
      mimeType: files.mimeType,
      size: files.size,
      aiSummary: files.aiSummary,
      updatedAt: files.updatedAt,
      createdAt: files.createdAt,
    })
    .from(files)
    .where(and(...conditions))
    .limit(maxFiles)
    .all();

  const result: FileCollectionItem[] = [];

  for (const f of fileList) {
    let summary = f.aiSummary || '';

    if (!summary && !f.mimeType?.startsWith('image/') && !f.mimeType?.startsWith('video/')) {
      try {
        const fileRecord = { id: f.id, r2Key: '', bucketId: null, mimeType: f.mimeType, size: f.size } as any;
        const readResult = await readFileContent(env, fileRecord, userId);

        if (readResult.success && readResult.content) {
          summary = readResult.content.slice(0, 500);
        }
      } catch (e) {
        logger.warn('FileService', '读取文件内容失败用于集合分析', { fileId: f.id }, e as Error);
      }
    }

    result.push({
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      size: Number(f.size),
      summary: summary || (f.mimeType?.startsWith('image/') ? '[图片文件]' : '[二进制文件]'),
      updatedAt: f.updatedAt,
    });
  }

  logger.info('FileService', '文件集合查询完成', {
    userId,
    scope,
    count: result.length,
    total: fileList.length,
  });

  return { files: result, totalCount: fileList.length };
}

// ─────────────────────────────────────────────────────────────────────────────
// 文件夹大小统计（递归计算）
// ─────────────────────────────────────────────────────────────────────────────

export interface FolderSizeStats {
  folderId: string;
  totalSize: number;
  fileCount: number;
  folderCount: number;
  childFiles: Array<{ id: string; name: string; size: number }>;
  lastUpdated: string;
}

/**
 * 计算文件夹的总大小（递归包含所有子文件夹）
 * 使用 WITH RECURSIVE CTE 一次性查询，避免 N+1 问题
 */
export async function calculateFolderSize(
  db: ReturnType<typeof getDb>,
  folderId: string,
  userId: string
): Promise<FolderSizeStats> {
  const now = new Date().toISOString();

  // 查询直接子文件和子文件夹（第一层）
  const directChildren = await db
    .select({
      id: files.id,
      name: files.name,
      isFolder: files.isFolder,
      size: files.size,
    })
    .from(files)
    .where(and(eq(files.parentId, folderId), isNull(files.deletedAt)))
    .all();

  const childFiles = directChildren.filter((f) => !f.isFolder);
  const childFolders = directChildren.filter((f) => f.isFolder);

  // 使用 WITH RECURSIVE 递归查询所有后代文件
  let totalFileCount = childFiles.length;
  let totalSize = childFiles.reduce((sum, f) => sum + Number(f.size || 0), 0);

  try {
    const recursiveResult = await db.run(sql`
      WITH RECURSIVE file_tree AS (
        SELECT id, isFolder, size, parentId
        FROM files
        WHERE id = ${folderId} AND deletedAt IS NULL AND userId = ${userId}
        UNION ALL
        SELECT f.id, f.isFolder, f.size, f.parentId
        FROM files f
        INNER JOIN file_tree ft ON f.parentId = ft.id
        WHERE f.deletedAt IS NULL AND f.userId = ${userId}
      )
      SELECT COUNT(*) as totalCount, COALESCE(SUM(size), 0) as totalSize
      FROM file_tree WHERE isFolder = 0
    `);

    const stats = recursiveResult as unknown as Array<{ totalCount: number; totalSize: number }>;
    if (stats && stats.length > 0) {
      totalFileCount = stats[0].totalCount ?? totalFileCount;
      totalSize = stats[0].totalSize ?? totalSize;
    }
  } catch (error) {
    logger.error('FileService', '递归查询文件夹大小失败，使用直接子文件统计', { folderId }, error as Error);
  }

  // 获取最大的几个子文件信息（用于展示）
  const largestFiles = [...childFiles]
    .sort((a, b) => Number(b.size) - Number(a.size))
    .slice(0, 5)
    .map((f) => ({ id: f.id, name: f.name, size: Number(f.size) }));

  return {
    folderId,
    totalSize,
    fileCount: totalFileCount,
    folderCount: childFolders.length,
    childFiles: largestFiles,
    lastUpdated: now,
  };
}

/**
 * 批量计算多个文件夹的大小
 * @returns Map<folderId, FolderSizeStats>
 */
export async function calculateFoldersSize(
  db: ReturnType<typeof getDb>,
  folderIds: string[],
  userId: string
): Promise<Map<string, FolderSizeStats>> {
  const results = new Map<string, FolderSizeStats>();

  for (const folderId of folderIds) {
    try {
      const stats = await calculateFolderSize(db, folderId, userId);
      results.set(folderId, stats);
    } catch (error) {
      logger.error('FileService', '计算文件夹大小失败', { folderId }, error as Error);
    }
  }

  return results;
}
