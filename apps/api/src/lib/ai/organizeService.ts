/**
 * organizeService.ts — AI 文件整理（策略 D：混合式 + 预览 + 可撤销）
 *
 * 约束：
 * - 只处理指定文件夹的直接子文件（不递归重排既有目录），不重命名文件；
 * - 预览只落批次计划，不移动任何文件；apply 才通过 fileService 执行移动；
 * - 单批上限 200；moves 记录源/目标，revert 只按记录反向移动。
 */

import { and, desc, eq, isNull } from 'drizzle-orm';
import { getDb, files, aiOrganizeBatches, aiOrganizeMoves } from '../../db';
import type { Env } from '../../types/env';
import { createFolder, moveFile } from '../fileService';
import { throwAppError } from '../../middleware/error';

export type OrganizeStrategy = 'mixed' | 'by_type' | 'by_time';
export type OrganizeConfidence = 'high' | 'medium';

export interface OrganizePlanItem {
  fileId: string;
  fileName: string;
  mimeType: string | null;
  fromParentId: string | null;
  targetFolderName: string;
  reason: string;
  confidence: OrganizeConfidence;
  conflict: boolean;
}

export interface OrganizePreviewResult {
  batchId: string;
  strategy: OrganizeStrategy;
  scopeFolderId: string | null;
  status: 'preview';
  scannedCount: number;
  plannedCount: number;
  skippedCount: number;
  targetFolders: Array<{ name: string; count: number }>;
  items: OrganizePlanItem[];
}

export interface OrganizeApplyResult {
  batchId: string;
  successCount: number;
  failCount: number;
  createdFolders: number;
  failures: Array<{ fileId: string; fileName: string; error: string }>;
}

export interface OrganizeRevertResult {
  batchId: string;
  successCount: number;
  failCount: number;
  failures: Array<{ fileId: string; error: string }>;
}

const MAX_ORGANIZE_FILES = 200;
const MIN_GROUP_SIZE = 3;
const MAX_FOLDER_NAME_LENGTH = 40;

const TYPE_FOLDERS: Array<{ test: (mime: string) => boolean; folder: string }> = [
  { test: (mime) => mime.startsWith('image/'), folder: '图片' },
  { test: (mime) => mime.startsWith('video/'), folder: '视频' },
  { test: (mime) => mime.startsWith('audio/'), folder: '音频' },
  { test: (mime) => mime === 'application/pdf', folder: 'PDF' },
  {
    test: (mime) => mime.includes('spreadsheet') || mime.includes('excel') || mime.includes('csv'),
    folder: '表格',
  },
  { test: (mime) => mime.includes('presentation') || mime.includes('powerpoint'), folder: '演示' },
  {
    test: (mime) =>
      mime.includes('zip') ||
      mime.includes('tar') ||
      mime.includes('rar') ||
      mime.includes('7z') ||
      mime.includes('gzip'),
    folder: '压缩包',
  },
  {
    test: (mime) => mime.startsWith('text/x-') || mime.includes('javascript') || mime.includes('json'),
    folder: '代码',
  },
  {
    test: (mime) =>
      mime.startsWith('text/') ||
      mime.includes('word') ||
      mime.includes('document') ||
      mime.includes('opendocument.text'),
    folder: '文档',
  },
];

function folderForMime(mimeType: string | null): string {
  if (!mimeType) return '其他';
  for (const entry of TYPE_FOLDERS) {
    if (entry.test(mimeType)) return entry.folder;
  }
  return '其他';
}

function sanitizeFolderName(raw: string): string {
  const cleaned = raw
    .replace(/[/\\:*?"<>|]/g, ' ')
    .replace(/\p{Cc}/gu, '')
    .trim()
    .replace(/\s+/g, ' ');
  return cleaned.slice(0, MAX_FOLDER_NAME_LENGTH) || '未命名主题';
}

function parseFirstTag(aiTags: string | null): string | null {
  if (!aiTags) return null;
  try {
    const parsed = JSON.parse(aiTags) as unknown;
    if (!Array.isArray(parsed)) return null;
    const tag = parsed.find((item): item is string => typeof item === 'string' && item.trim().length > 0);
    return tag ? tag.trim() : null;
  } catch {
    return null;
  }
}

function normalizeMaxFiles(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return MAX_ORGANIZE_FILES;
  return Math.min(Math.floor(num), MAX_ORGANIZE_FILES);
}

function normalizeStrategy(value: unknown): OrganizeStrategy {
  return value === 'by_type' || value === 'by_time' ? value : 'mixed';
}

/** 校验目标范围文件夹归属；null 表示根目录 */
async function resolveScopeFolder(env: Env, userId: string, scopeFolderId: string | null) {
  if (!scopeFolderId) return null;
  const db = getDb(env.DB);
  const folder = await db
    .select({ id: files.id, name: files.name })
    .from(files)
    .where(and(eq(files.id, scopeFolderId), eq(files.userId, userId), isNull(files.deletedAt), eq(files.isFolder, true)))
    .get();
  if (!folder) throwAppError('FILE_NOT_FOUND', '指定的整理文件夹不存在或无权访问');
  return folder;
}

async function findChildFolder(env: Env, userId: string, parentId: string | null, name: string) {
  const db = getDb(env.DB);
  return db
    .select({ id: files.id })
    .from(files)
    .where(
      and(
        eq(files.userId, userId),
        eq(files.isFolder, true),
        eq(files.name, name),
        parentId ? eq(files.parentId, parentId) : isNull(files.parentId),
        isNull(files.deletedAt)
      )
    )
    .get();
}

/**
 * 生成整理计划（不落库）：规则 + AI 标签主题候选。
 * mixed：优先使用 AI 标签主题（>=3 个同标签），否则回退到文件类型分组。
 */
export async function buildOrganizePlan(
  env: Env,
  userId: string,
  input: { scopeFolderId?: string | null; strategy?: string; maxFiles?: number }
): Promise<Omit<OrganizePreviewResult, 'batchId' | 'status'>> {
  const scopeFolderId = input.scopeFolderId ?? null;
  await resolveScopeFolder(env, userId, scopeFolderId);

  const strategy = normalizeStrategy(input.strategy);
  const maxFiles = normalizeMaxFiles(input.maxFiles);
  const db = getDb(env.DB);

  const rows = await db
    .select({
      id: files.id,
      name: files.name,
      mimeType: files.mimeType,
      parentId: files.parentId,
      aiTags: files.aiTags,
      createdAt: files.createdAt,
    })
    .from(files)
    .where(
      and(
        eq(files.userId, userId),
        eq(files.isFolder, false),
        isNull(files.deletedAt),
        scopeFolderId ? eq(files.parentId, scopeFolderId) : isNull(files.parentId)
      )
    )
    .orderBy(desc(files.createdAt))
    .limit(maxFiles)
    .all();

  if (rows.length === 0) {
    throwAppError('VALIDATION_ERROR', '该文件夹下没有可整理的文件');
  }

  const typeCounts = new Map<string, number>();
  const tagCounts = new Map<string, number>();
  const tagByFile = new Map<string, string>();
  const yearCounts = new Map<string, number>();

  for (const row of rows) {
    const typeFolder = folderForMime(row.mimeType);
    typeCounts.set(typeFolder, (typeCounts.get(typeFolder) ?? 0) + 1);
    const year = String(new Date(row.createdAt).getUTCFullYear());
    yearCounts.set(year, (yearCounts.get(year) ?? 0) + 1);
    const tag = parseFirstTag(row.aiTags);
    if (tag) {
      tagByFile.set(row.id, tag);
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
  }

  const items: OrganizePlanItem[] = [];
  for (const row of rows) {
    let targetFolderName: string | null = null;
    let reason = '';
    let confidence: OrganizeConfidence = 'high';

    if (strategy === 'by_time') {
      const year = String(new Date(row.createdAt).getUTCFullYear());
      if ((yearCounts.get(year) ?? 0) >= MIN_GROUP_SIZE) {
        targetFolderName = `归档-${year}`;
        reason = `${year} 年文件共 ${yearCounts.get(year)} 个`;
      }
    } else {
      if (strategy === 'mixed') {
        const tag = tagByFile.get(row.id);
        if (tag && (tagCounts.get(tag) ?? 0) >= MIN_GROUP_SIZE) {
          targetFolderName = `AI主题-${sanitizeFolderName(tag)}`;
          reason = `AI 标签「${tag}」下有 ${tagCounts.get(tag)} 个文件`;
          confidence = 'medium';
        }
      }

      if (!targetFolderName) {
        const typeFolder = folderForMime(row.mimeType);
        if ((typeCounts.get(typeFolder) ?? 0) >= MIN_GROUP_SIZE) {
          targetFolderName = typeFolder;
          reason = `同类型文件共 ${typeCounts.get(typeFolder)} 个`;
          confidence = 'high';
        }
      }
    }

    if (!targetFolderName) continue;

    items.push({
      fileId: row.id,
      fileName: row.name,
      mimeType: row.mimeType,
      fromParentId: scopeFolderId,
      targetFolderName,
      reason,
      confidence,
      conflict: false,
    });
  }

  // 冲突检测：目标文件夹已存在时，检查是否已有同名文件（大小写沿用数据库比较口径）
  const folderNames = [...new Set(items.map((item) => item.targetFolderName))];
  const existingFolders = new Map<string, string>();
  for (const name of folderNames) {
    const folder = await findChildFolder(env, userId, scopeFolderId, name);
    if (folder) existingFolders.set(name, folder.id);
  }
  for (const item of items) {
    const folderId = existingFolders.get(item.targetFolderName);
    if (!folderId) continue;
    const conflict = await db
      .select({ id: files.id })
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          eq(files.parentId, folderId),
          eq(files.name, item.fileName),
          isNull(files.deletedAt)
        )
      )
      .get();
    item.conflict = !!conflict;
  }

  const targetFolders = folderNames
    .map((name) => ({ name, count: items.filter((item) => item.targetFolderName === name).length }))
    .sort((a, b) => b.count - a.count);

  return {
    strategy,
    scopeFolderId,
    scannedCount: rows.length,
    plannedCount: items.length,
    skippedCount: rows.length - items.length,
    targetFolders,
    items,
  };
}

/** 生成整理预览：计划落库后返回 batchId，供 apply 使用 */
export async function previewOrganize(
  env: Env,
  userId: string,
  input: { scopeFolderId?: string | null; strategy?: string; maxFiles?: number }
): Promise<OrganizePreviewResult> {
  const plan = await buildOrganizePlan(env, userId, input);
  const db = getDb(env.DB);
  const batchId = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.insert(aiOrganizeBatches).values({
    id: batchId,
    userId,
    strategy: plan.strategy,
    scopeFolderId: plan.scopeFolderId,
    status: 'preview',
    plan: JSON.stringify({
      items: plan.items,
      targetFolders: plan.targetFolders,
      scannedCount: plan.scannedCount,
    }),
    createdAt: now,
    appliedAt: null,
    revertedAt: null,
  });

  return { batchId, status: 'preview', ...plan };
}

interface StoredPlan {
  items?: OrganizePlanItem[];
  targetFolders?: Array<{ name: string; count: number }>;
  scannedCount?: number;
}

function parsePlan(raw: string): StoredPlan {
  try {
    return JSON.parse(raw) as StoredPlan;
  } catch {
    return {};
  }
}

/** 执行整理：创建目标文件夹并按计划移动；逐文件返回失败原因 */
export async function applyOrganize(
  env: Env,
  userId: string,
  input: { batchId: string; selectedFileIds?: string[] }
): Promise<OrganizeApplyResult> {
  const db = getDb(env.DB);
  const batch = await db
    .select()
    .from(aiOrganizeBatches)
    .where(and(eq(aiOrganizeBatches.id, input.batchId), eq(aiOrganizeBatches.userId, userId)))
    .get();
  if (!batch) throwAppError('NOT_FOUND', '整理批次不存在');
  if (batch.status !== 'preview') throwAppError('VALIDATION_ERROR', '该批次已执行或已撤销');

  const plan = parsePlan(batch.plan);
  const selected = new Set(input.selectedFileIds ?? []);
  const planned = (plan.items ?? []).filter(
    (item) => selected.size === 0 || selected.has(item.fileId)
  );
  if (planned.length === 0) throwAppError('VALIDATION_ERROR', '没有可执行的文件');

  const scopeFolderId = batch.scopeFolderId;
  const folderIdByName = new Map<string, string>();
  let createdFolders = 0;

  for (const name of new Set(planned.map((item) => item.targetFolderName))) {
    const existing = await findChildFolder(env, userId, scopeFolderId, name);
    if (existing) {
      folderIdByName.set(name, existing.id);
      continue;
    }
    const created = await createFolder(env, userId, name, scopeFolderId ?? undefined);
    if (!created.success) {
      // 并发创建：再查一次，拿到对方创建的目录
      const raced = await findChildFolder(env, userId, scopeFolderId, name);
      if (!raced) throwAppError('INTERNAL_ERROR', `创建文件夹失败：${created.error}`);
      folderIdByName.set(name, raced.id);
      continue;
    }
    folderIdByName.set(name, created.folderId);
    createdFolders += 1;
  }

  const failures: OrganizeApplyResult['failures'] = [];
  let successCount = 0;
  const now = new Date().toISOString();

  for (const item of planned) {
    if (item.conflict) {
      failures.push({ fileId: item.fileId, fileName: item.fileName, error: '目标位置已存在同名文件' });
      continue;
    }
    const targetFolderId = folderIdByName.get(item.targetFolderName);
    if (!targetFolderId) {
      failures.push({ fileId: item.fileId, fileName: item.fileName, error: '目标文件夹未就绪' });
      continue;
    }
    const result = await moveFile(env, userId, item.fileId, { targetParentId: targetFolderId });
    if (!result.success) {
      failures.push({ fileId: item.fileId, fileName: item.fileName, error: result.error });
      continue;
    }
    successCount += 1;
    await db.insert(aiOrganizeMoves).values({
      id: crypto.randomUUID(),
      batchId: batch.id,
      userId,
      fileId: item.fileId,
      fromParentId: item.fromParentId,
      toParentId: targetFolderId,
      createdAt: now,
    });
  }

  await db
    .update(aiOrganizeBatches)
    .set({ status: successCount > 0 ? 'applied' : 'failed', appliedAt: now })
    .where(eq(aiOrganizeBatches.id, batch.id));

  return {
    batchId: batch.id,
    successCount,
    failCount: failures.length,
    createdFolders,
    failures,
  };
}

/** 撤销整理：按 moves 反方向移动，不重新计算策略 */
export async function revertOrganize(
  env: Env,
  userId: string,
  batchId: string
): Promise<OrganizeRevertResult> {
  const db = getDb(env.DB);
  const batch = await db
    .select()
    .from(aiOrganizeBatches)
    .where(and(eq(aiOrganizeBatches.id, batchId), eq(aiOrganizeBatches.userId, userId)))
    .get();
  if (!batch) throwAppError('NOT_FOUND', '整理批次不存在');
  if (batch.status !== 'applied') throwAppError('VALIDATION_ERROR', '该批次未执行或已撤销');

  const moves = await db
    .select()
    .from(aiOrganizeMoves)
    .where(and(eq(aiOrganizeMoves.batchId, batchId), eq(aiOrganizeMoves.userId, userId)))
    .all();

  const failures: OrganizeRevertResult['failures'] = [];
  let successCount = 0;
  for (const move of moves) {
    const result = await moveFile(env, userId, move.fileId, { targetParentId: move.fromParentId });
    if (result.success) successCount += 1;
    else failures.push({ fileId: move.fileId, error: result.error });
  }

  await db
    .update(aiOrganizeBatches)
    .set({ status: 'reverted', revertedAt: new Date().toISOString() })
    .where(eq(aiOrganizeBatches.id, batchId));

  return { batchId, successCount, failCount: failures.length, failures };
}

/** 最近整理批次（不含完整计划，避免返回过大） */
export async function listOrganizeBatches(env: Env, userId: string, limit = 10) {
  const db = getDb(env.DB);
  const rows = await db
    .select()
    .from(aiOrganizeBatches)
    .where(eq(aiOrganizeBatches.userId, userId))
    .orderBy(desc(aiOrganizeBatches.createdAt))
    .limit(Math.min(limit, 20))
    .all();
  return rows.map((row) => {
    const plan = parsePlan(row.plan);
    return {
      id: row.id,
      strategy: row.strategy,
      scopeFolderId: row.scopeFolderId,
      status: row.status,
      plannedCount: plan.items?.length ?? 0,
      createdAt: row.createdAt,
      appliedAt: row.appliedAt,
      revertedAt: row.revertedAt,
    };
  });
}
