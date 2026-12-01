/**
 * commentService.ts — 文件评论/批注
 *
 * 权限沿用文件读权限（能看文件即可评论；删除/解决需评论作者或文件所有者）。
 * 通知复用 'reply' 类型：新评论通知文件所有者，回复额外通知被回复人。
 * 只支持一层回复（parent 不能再有 parent），避免无限嵌套。
 */
import { and, desc, eq, isNull } from 'drizzle-orm';
import { getDb, fileComments, files, users } from '../db';
import type { Env } from '../types/env';
import { checkFilePermission } from './permissionService';
import { createNotification } from './notificationUtils';

export type CommentErrorCode = 'FILE_NOT_FOUND' | 'FORBIDDEN' | 'FILE_COMMENT_NOT_FOUND' | 'VALIDATION_ERROR';

export interface CommentView {
  id: string;
  fileId: string;
  userId: string;
  authorName: string | null;
  authorEmail: string;
  parentId: string | null;
  body: string;
  anchor: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

type Result<T> = { success: true; data: T } | { success: false; code: CommentErrorCode; message: string };

async function loadAccessibleFile(env: Env, fileId: string, userId: string) {
  const db = getDb(env.DB);
  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), isNull(files.deletedAt)))
    .get();
  if (!file) return { db, file: null, error: 'FILE_NOT_FOUND' as const };
  const access = await checkFilePermission(db, fileId, userId, 'read', env);
  if (!access.hasAccess) return { db, file: null, error: 'FORBIDDEN' as const };
  return { db, file, error: null };
}

export async function listFileComments(env: Env, fileId: string, userId: string): Promise<Result<CommentView[]>> {
  const { db, file, error } = await loadAccessibleFile(env, fileId, userId);
  if (!file) {
    return {
      success: false,
      code: error,
      message: error === 'FILE_NOT_FOUND' ? '文件不存在' : '无权访问此文件',
    };
  }

  const rows = await db
    .select({
      id: fileComments.id,
      fileId: fileComments.fileId,
      userId: fileComments.userId,
      parentId: fileComments.parentId,
      body: fileComments.body,
      anchor: fileComments.anchor,
      resolvedAt: fileComments.resolvedAt,
      createdAt: fileComments.createdAt,
      updatedAt: fileComments.updatedAt,
      authorName: users.name,
      authorEmail: users.email,
    })
    .from(fileComments)
    .leftJoin(users, eq(users.id, fileComments.userId))
    .where(eq(fileComments.fileId, fileId))
    .orderBy(desc(fileComments.createdAt))
    .all();

  return {
    success: true,
    data: rows.map((r) => ({
      ...r,
      authorName: r.authorName ?? null,
      authorEmail: r.authorEmail ?? '',
    })),
  };
}

export async function createFileComment(
  env: Env,
  fileId: string,
  userId: string,
  input: { body: string; parentId?: string; anchor?: string }
): Promise<Result<CommentView>> {
  const body = input.body.trim();
  if (!body) return { success: false, code: 'VALIDATION_ERROR', message: '评论内容不能为空' };
  if (body.length > 4000) return { success: false, code: 'VALIDATION_ERROR', message: '评论内容过长' };

  const { db, file, error } = await loadAccessibleFile(env, fileId, userId);
  if (!file) {
    return {
      success: false,
      code: error,
      message: error === 'FILE_NOT_FOUND' ? '文件不存在' : '无权访问此文件',
    };
  }

  let parentAuthorId: string | null = null;
  if (input.parentId) {
    const parent = await db
      .select()
      .from(fileComments)
      .where(and(eq(fileComments.id, input.parentId), eq(fileComments.fileId, fileId)))
      .get();
    if (!parent) return { success: false, code: 'FILE_COMMENT_NOT_FOUND', message: '被回复的评论不存在' };
    if (parent.parentId) return { success: false, code: 'VALIDATION_ERROR', message: '回复层级最多一层' };
    parentAuthorId = parent.userId;
  }

  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  await db.insert(fileComments).values({
    id,
    fileId,
    userId,
    parentId: input.parentId ?? null,
    body,
    anchor: input.anchor ?? null,
    createdAt: now,
    updatedAt: now,
  });

  const author = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId)).get();
  const authorName = author?.name || author?.email || '用户';
  const preview = body.length > 80 ? `${body.slice(0, 80)}…` : body;

  // 通知去重：被回复人与文件所有者可能是同一人
  const targets = new Set<string>();
  if (file.userId !== userId) targets.add(file.userId);
  if (parentAuthorId && parentAuthorId !== userId) targets.add(parentAuthorId);

  for (const target of targets) {
    await createNotification(env, {
      userId: target,
      type: 'reply',
      title: '文件有新评论',
      body: `${authorName} 评论了「${file.name}」：${preview}`,
      data: { fileId, commentId: id, parentId: input.parentId ?? null },
    }).catch(() => undefined);
  }

  return {
    success: true,
    data: {
      id,
      fileId,
      userId,
      authorName: author?.name ?? null,
      authorEmail: author?.email ?? '',
      parentId: input.parentId ?? null,
      body,
      anchor: input.anchor ?? null,
      resolvedAt: null,
      createdAt: now,
      updatedAt: now,
    },
  };
}

async function loadCommentWithFile(env: Env, commentId: string) {
  const db = getDb(env.DB);
  const comment = await db.select().from(fileComments).where(eq(fileComments.id, commentId)).get();
  if (!comment) return { db, comment: null, file: null };
  const file = await db.select().from(files).where(eq(files.id, comment.fileId)).get();
  return { db, comment, file: file ?? null };
}

export async function setCommentResolved(
  env: Env,
  commentId: string,
  userId: string,
  resolved: boolean
): Promise<Result<{ id: string; resolvedAt: string | null }>> {
  const { db, comment, file } = await loadCommentWithFile(env, commentId);
  if (!comment || !file) return { success: false, code: 'FILE_COMMENT_NOT_FOUND', message: '评论不存在' };
  if (comment.userId !== userId && file.userId !== userId) {
    return { success: false, code: 'FORBIDDEN', message: '只有评论作者或文件所有者可以操作' };
  }

  const now = new Date().toISOString();
  const resolvedAt = resolved ? now : null;
  await db.update(fileComments).set({ resolvedAt, updatedAt: now }).where(eq(fileComments.id, commentId));
  return { success: true, data: { id: commentId, resolvedAt } };
}

export async function deleteFileComment(
  env: Env,
  commentId: string,
  userId: string
): Promise<Result<{ id: string }>> {
  const { db, comment, file } = await loadCommentWithFile(env, commentId);
  if (!comment || !file) return { success: false, code: 'FILE_COMMENT_NOT_FOUND', message: '评论不存在' };
  if (comment.userId !== userId && file.userId !== userId) {
    return { success: false, code: 'FORBIDDEN', message: '只有评论作者或文件所有者可以删除' };
  }

  await db.delete(fileComments).where(eq(fileComments.id, commentId));
  return { success: true, data: { id: commentId } };
}
