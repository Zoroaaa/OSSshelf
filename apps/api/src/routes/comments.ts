/**
 * comments.ts — 文件评论/批注路由
 *
 * 挂载在 /api/comments；权限沿用文件读权限（见 commentService）。
 * 只允许登录令牌，不支持 API Key（与权限/团队等敏感接口一致）。
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { authMiddleware, denyApiKeyAuth } from '../middleware/auth';
import { throwAppError } from '../middleware/error';
import type { Env, Variables } from '../types/env';
import {
  createFileComment,
  deleteFileComment,
  listFileComments,
  setCommentResolved,
  type CommentErrorCode,
} from '../lib/commentService';

const app = new Hono<{ Bindings: Env; Variables: Variables }>();
app.use('*', authMiddleware);
app.use('*', denyApiKeyAuth());

const createSchema = z.object({
  fileId: z.string().min(1),
  body: z.string().min(1).max(4000),
  parentId: z.string().min(1).optional(),
  anchor: z.string().max(2000).optional(),
});

const resolveSchema = z.object({ resolved: z.boolean() });

function throwCommentError(error: { success: false; code: CommentErrorCode; message: string }): never {
  throwAppError(error.code, error.message);
}

app.get('/', async (c) => {
  const userId = c.get('userId');
  if (!userId) throwAppError('UNAUTHORIZED');
  const fileId = c.req.query('fileId');
  if (!fileId) throwAppError('VALIDATION_ERROR', '缺少 fileId');

  const result = await listFileComments(c.env, fileId, userId);
  if (!result.success) throwCommentError(result);
  return c.json({ success: true, data: result.data });
});

app.post('/', async (c) => {
  const userId = c.get('userId');
  if (!userId) throwAppError('UNAUTHORIZED');
  const body = await c.req.json();
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) throwAppError('VALIDATION_ERROR', parsed.error.issues[0].message);

  const { fileId, ...input } = parsed.data;
  const result = await createFileComment(c.env, fileId, userId, input);
  if (!result.success) throwCommentError(result);
  return c.json({ success: true, data: result.data });
});

app.patch('/:commentId/resolve', async (c) => {
  const userId = c.get('userId');
  if (!userId) throwAppError('UNAUTHORIZED');
  const body = await c.req.json();
  const parsed = resolveSchema.safeParse(body);
  if (!parsed.success) throwAppError('VALIDATION_ERROR', parsed.error.issues[0].message);

  const result = await setCommentResolved(c.env, c.req.param('commentId'), userId, parsed.data.resolved);
  if (!result.success) throwCommentError(result);
  return c.json({ success: true, data: result.data });
});

app.delete('/:commentId', async (c) => {
  const userId = c.get('userId');
  if (!userId) throwAppError('UNAUTHORIZED');
  const result = await deleteFileComment(c.env, c.req.param('commentId'), userId);
  if (!result.success) throwCommentError(result);
  return c.json({ success: true, data: result.data });
});

export default app;
