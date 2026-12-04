/**
 * ai.ts
 * AI 功能路由
 *
 * 功能:
 * - 向量索引管理
 * - 语义搜索
 * - 文件摘要生成
 * - 图片标签生成
 * - 智能重命名建议
 */

import { Hono } from 'hono';
import { eq, and, isNull, sql, inArray, or, lt } from 'drizzle-orm';
import { getDb, files, fileChunks, aiTasks, aiTaskItems } from '../db';
import { authMiddleware, denyApiKeyAuth } from '../middleware';
import { aiRateLimit } from '../middleware/aiRateLimit';
import { logger } from '@osshelf/shared';
import type { Env, Variables } from '../types/env';
import { z } from 'zod';

import { deleteFileVector, deleteFileVectors, isAIConfigured } from '../lib/ai/vectorIndex';
import { searchFilesHybrid } from '../lib/ai/retrievalService';
import {
  generateFileSummary,
  generateImageTags,
  suggestFileName,
  suggestFileNameFromContent,
  canGenerateSummary,
  isAudioFile,
  isVideoFile,
  generateImageOcr,
  generateAudioTranscript,
} from '../lib/ai/features';
import { sendNotification } from '../lib/notificationUtils';
import {
  enqueueAiTasks,
  createTaskRecord,
  cancelTask,
  getLatestTaskByUserType,
  recoverStaleTasks,
  markTaskFailed,
  getTaskRecord,
  retryFailedTaskItems,
} from '../lib/ai/aiTaskQueue';
import { rebuildFtsForUser } from '../lib/ai/retrieval/fts';
import { buildSuggestions, applySuggestionActions } from '../lib/ai/suggestionService';
import { previewOrganize, applyOrganize, revertOrganize, listOrganizeBatches } from '../lib/ai/organizeService';
import { throwAppError } from '../middleware/error';

const app = new Hono<{ Bindings: Env; Variables: Variables }>();
app.use('/*', authMiddleware);
// 模型调用会产生费用且工具可读写用户文件：AI 端点禁用 API Key 认证
app.use('/*', denyApiKeyAuth());

// 仅入队的端点不消耗模型 token（由后台任务消费），只做请求级限流
const aiEnqueueGuard = aiRateLimit({ estimatedTokens: 0 });
for (const path of [
  '/index/all',
  '/index/rebuild',
  '/summarize/batch',
  '/summarize/rebuild',
  '/tags/batch',
  '/tags/rebuild',
  '/process-selected',
]) {
  app.use(path, aiEnqueueGuard);
}

// 同步调用模型的端点：预扣估算 token，处理函数可上报真实用量结算
const aiQuotaGuard = aiRateLimit();
for (const path of ['/search', '/summarize/:fileId', '/tags/:fileId', '/rename-suggest/:fileId', '/name-suggest']) {
  app.use(path, aiQuotaGuard);
}

/** ai_tags 为空数组时视为「未生成」：模型全失败会写入 '[]'，不能因此永远跳过重试 */
function hasGeneratedTags(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) && parsed.length > 0;
  } catch {
    return false;
  }
}

const searchSchema = z.object({
  query: z.string().min(0),
  limit: z.number().int().min(1).max(50).default(20),
  threshold: z.number().min(0).max(1).default(0.7),
  mimeType: z.string().optional(),
});

app.get('/suggestions', async (c) => {
  const userId = c.get('userId')!;
  const report = await buildSuggestions(c.env, userId);
  return c.json({ success: true, data: report });
});

const suggestionApplySchema = z.object({
  toolName: z.string().min(1),
  items: z.array(z.record(z.string(), z.unknown())).min(1).max(50),
  confirm: z.boolean().optional(),
});

app.post('/suggestions/apply', aiRateLimit({ estimatedTokens: 0 }), async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const parsed = suggestionApplySchema.safeParse(body);
  if (!parsed.success) {
    throwAppError('VALIDATION_ERROR', parsed.error.issues[0].message);
  }

  try {
    const result = await applySuggestionActions(c.env, userId, parsed.data.toolName, parsed.data.items, {
      confirm: parsed.data.confirm === true,
    });
    return c.json({ success: true, data: result });
  } catch (error) {
    if (error instanceof Error) {
      throwAppError('VALIDATION_ERROR', error.message);
    }
    throw error;
  }
});

const organizePreviewSchema = z.object({
  scopeFolderId: z.string().nullable().optional(),
  strategy: z.enum(['mixed', 'by_type', 'by_time']).optional(),
  maxFiles: z.number().int().min(1).max(200).optional(),
});

app.post('/organize/preview', aiRateLimit({ estimatedTokens: 0 }), async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const parsed = organizePreviewSchema.safeParse(body ?? {});
  if (!parsed.success) {
    throwAppError('VALIDATION_ERROR', parsed.error.issues[0].message);
  }
  const result = await previewOrganize(c.env, userId, parsed.data);
  return c.json({ success: true, data: result });
});

const organizeApplySchema = z.object({
  batchId: z.string().min(1),
  selectedFileIds: z.array(z.string()).max(200).optional(),
});

app.post('/organize/apply', aiRateLimit({ estimatedTokens: 0 }), async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const parsed = organizeApplySchema.safeParse(body);
  if (!parsed.success) {
    throwAppError('VALIDATION_ERROR', parsed.error.issues[0].message);
  }
  const result = await applyOrganize(c.env, userId, parsed.data);
  return c.json({ success: true, data: result });
});

const organizeRevertSchema = z.object({ batchId: z.string().min(1) });

app.post('/organize/revert', aiRateLimit({ estimatedTokens: 0 }), async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const parsed = organizeRevertSchema.safeParse(body);
  if (!parsed.success) {
    throwAppError('VALIDATION_ERROR', parsed.error.issues[0].message);
  }
  const result = await revertOrganize(c.env, userId, parsed.data.batchId);
  return c.json({ success: true, data: result });
});

app.get('/organize/batches', async (c) => {
  const userId = c.get('userId')!;
  const batches = await listOrganizeBatches(c.env, userId);
  return c.json({ success: true, data: batches });
});

app.get('/status', async (c) => {
  const configured = await isAIConfigured(c.env);
  return c.json({
    success: true,
    data: {
      configured,
      queueConfigured: !!c.env.AI_TASKS_QUEUE,
      features: {
        semanticSearch: configured,
        summary: !!c.env.AI,
        imageTags: !!c.env.AI,
        renameSuggest: !!c.env.AI,
      },
    },
  });
});

// ── 具体路径必须在 :fileId 参数路由之前，否则 Hono 会把 "batch"/"all"/"status" 当 fileId 匹配 ──

app.post('/index/all', async (c) => {
  const userId = c.get('userId')!;

  if (!c.env.AI_TASKS_QUEUE) {
    throwAppError('SERVICE_UNAVAILABLE', 'AI 任务队列未配置，请联系管理员');
  }

  await recoverStaleTasks(c.env, userId);

  const existingTask = await getLatestTaskByUserType(c.env, userId, 'index');
  if (existingTask && existingTask.status === 'running') {
    throwAppError('CONFLICT', '已有索引任务正在运行，请等待完成');
  }

  const db = getDb(c.env.DB);
  const allUnindexed = await db
    .select({ id: files.id, mimeType: files.mimeType, size: files.size })
    .from(files)
    .where(
      and(eq(files.userId, userId), isNull(files.deletedAt), eq(files.isFolder, false), isNull(files.vectorIndexedAt))
    )
    .all();

  if (allUnindexed.length === 0) {
    return c.json({
      success: true,
      data: {
        message: '没有需要索引的文件',
        task: { status: 'completed', total: 0, processed: 0, failed: 0 },
      },
    });
  }

  // 不在此处过滤：shouldIndexFile 的判断在 enqueueAutoProcessFile 层统一执行，
  // 避免两处维护不同步，且大文件大小限制已从 shouldIndexFile 移除。
  const indexableFiles = allUnindexed;

  const task = await createTaskRecord(c.env, 'index', userId, indexableFiles.length);
  const fileIds = indexableFiles.map((f) => f.id);

  try {
    await enqueueAiTasks(c.env, 'index', fileIds, userId, task.id);

    return c.json({
      success: true,
      data: {
        message: `索引任务已启动，共 ${indexableFiles.length} 个文件`,
        task,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '启动任务失败';
    await markTaskFailed(c.env, task.id, message);
    throwAppError('INTERNAL_ERROR', message);
  }
});

app.post('/index/rebuild', async (c) => {
  const userId = c.get('userId')!;

  if (!c.env.AI_TASKS_QUEUE) {
    throwAppError('SERVICE_UNAVAILABLE', 'AI 任务队列未配置，请联系管理员');
  }

  await recoverStaleTasks(c.env, userId);

  const existingTask = await getLatestTaskByUserType(c.env, userId, 'index');
  if (existingTask && existingTask.status === 'running') {
    throwAppError('CONFLICT', '已有索引任务正在运行');
  }

  const db = getDb(c.env.DB);
  const userFiles = await db
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.userId, userId), isNull(files.deletedAt), eq(files.isFolder, false)))
    .all();

  if (userFiles.length === 0) {
    return c.json({ success: true, data: { message: '没有可重建的文件', task: null } });
  }

  const task = await createTaskRecord(c.env, 'index', userId, userFiles.length);
  const rebuildStartedAt = new Date().toISOString();
  try {
    await enqueueAiTasks(
      c.env,
      'index',
      userFiles.map((file) => file.id),
      userId,
      task.id
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : '启动重建任务失败';
    await markTaskFailed(c.env, task.id, message);
    throwAppError('INTERNAL_ERROR', message);
  }

  // 入队成功后再清标记：入队失败时保留原索引状态，避免全库永久显示未索引。
  // 只清入队开始前的时间戳，避免覆盖 worker 在并发中刚写入的新索引标记。
  await db
    .update(files)
    .set({ vectorIndexedAt: null })
    .where(
      and(
        eq(files.userId, userId),
        isNull(files.deletedAt),
        eq(files.isFolder, false),
        or(isNull(files.vectorIndexedAt), lt(files.vectorIndexedAt, rebuildStartedAt))
      )
    );

  c.executionCtx.waitUntil(rebuildFtsForUser(c.env, userId));

  return c.json({
    success: true,
    data: { message: `索引重建任务已启动，共 ${userFiles.length} 个文件`, task },
  });
});

/**
 * 单文件重新索引：摘要/标签/OCR/转写更新后，用该入口把最新派生素材写入向量库。
 * 与批量重建共用索引队列，避免为改一个文件清空全库索引。
 */
app.post('/index/:fileId', async (c) => {
  const userId = c.get('userId')!;
  if (!c.env.AI_TASKS_QUEUE) {
    throwAppError('SERVICE_UNAVAILABLE', 'AI 任务队列未配置，请联系管理员');
  }

  const fileId = c.req.param('fileId');
  const db = getDb(c.env.DB);
  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, userId), isNull(files.deletedAt)))
    .get();
  if (!file) throwAppError('NOT_FOUND', '文件不存在');
  if (file.isFolder) throwAppError('VALIDATION_ERROR', '文件夹不支持单独索引');

  await recoverStaleTasks(c.env, userId);

  const task = await createTaskRecord(c.env, 'index', userId, 1);
  try {
    await enqueueAiTasks(c.env, 'index', [fileId], userId, task.id);
    return c.json({ success: true, data: { message: `已提交「${file.name}」的索引任务`, task } });
  } catch (error) {
    const message = error instanceof Error ? error.message : '启动索引任务失败';
    await markTaskFailed(c.env, task.id, message);
    throwAppError('INTERNAL_ERROR', message);
  }
});

/**
 * 失败明细：供前端排查批量索引/摘要/标签的失败原因。
 * error 来自 ai_task_items（每个文件的最终失败信息），taskError 是任务级错误（如停滞回收）。
 */
app.get('/tasks/failed-items', async (c) => {
  const userId = c.get('userId')!;
  const taskId = c.req.query('taskId') || '';
  const limit = Math.min(Math.max(parseInt(c.req.query('limit') || '50', 10) || 50, 1), 200);

  if (!taskId) {
    throwAppError('VALIDATION_ERROR', '缺少任务ID');
  }

  const db = getDb(c.env.DB);
  const task = await db
    .select()
    .from(aiTasks)
    .where(and(eq(aiTasks.id, taskId), eq(aiTasks.userId, userId)))
    .get();

  if (!task) {
    throwAppError('NOT_FOUND', '任务不存在');
  }

  const items = await db
    .select()
    .from(aiTaskItems)
    .where(and(eq(aiTaskItems.taskId, taskId), eq(aiTaskItems.status, 'failed')))
    .limit(limit)
    .all();

  const fileIds = Array.from(new Set(items.map((item) => item.fileId)));
  const nameMap = new Map<string, string>();
  const DB_CHUNK = 100;
  for (let i = 0; i < fileIds.length; i += DB_CHUNK) {
    const rows = await db
      .select({ id: files.id, name: files.name })
      .from(files)
      .where(inArray(files.id, fileIds.slice(i, i + DB_CHUNK)))
      .all();
    for (const row of rows) nameMap.set(row.id, row.name);
  }

  return c.json({
    success: true,
    data: {
      taskId,
      taskError: task.error ?? null,
      taskStatus: task.status,
      items: items.map((item) => ({
        fileId: item.fileId,
        fileName: nameMap.get(item.fileId) ?? item.fileId,
        error: item.error ?? '未知错误',
        attempts: item.attempts,
        updatedAt: item.updatedAt,
      })),
    },
  });
});

/**
 * 重试失败项：只允许任务归属者操作；可选 fileIds 精确重试。
 * 复用队列幂等链路，不需要重建任务项。
 */
app.post('/tasks/retry-failed', async (c) => {
  const userId = c.get('userId');
  if (!userId) throwAppError('UNAUTHORIZED');
  const body = await c.req.json();
  const parsed = z
    .object({ taskId: z.string().min(1), fileIds: z.array(z.string().min(1)).max(500).optional() })
    .safeParse(body);
  if (!parsed.success) throwAppError('VALIDATION_ERROR', parsed.error.issues[0].message);

  const task = await getTaskRecord(c.env, parsed.data.taskId);
  if (!task || task.userId !== userId) throwAppError('NOT_FOUND', '任务不存在');
  if (task.status === 'running') throwAppError('VALIDATION_ERROR', '任务正在运行，无需重试');
  if (!c.env.AI_TASKS_QUEUE) throwAppError('VALIDATION_ERROR', 'AI 任务队列未配置');

  const retried = await retryFailedTaskItems(c.env, task, parsed.data.fileIds);
  return c.json({ success: true, data: { retried } });
});

app.get('/index/status', async (c) => {
  const userId = c.get('userId')!;
  await recoverStaleTasks(c.env, userId);
  const task = await getLatestTaskByUserType(c.env, userId, 'index');
  if (!task) {
    return c.json({ success: true, data: { id: '', status: 'idle', total: 0, processed: 0, failed: 0 } });
  }
  return c.json({ success: true, data: task });
});

app.delete('/index/task', async (c) => {
  const userId = c.get('userId')!;
  const task = await cancelTask(c.env, userId, 'index');
  if (!task) {
    return c.json({ success: true, data: { message: '没有需要取消的任务' } });
  }
  return c.json({ success: true, data: { message: '索引任务已取消', task } });
});

// 批量处理路由必须在 :fileId 参数路由之前
app.post('/summarize/batch', async (c) => {
  const userId = c.get('userId')!;

  if (!c.env.AI_TASKS_QUEUE) {
    throwAppError('SERVICE_UNAVAILABLE', 'AI 任务队列未配置，请联系管理员');
  }

  await recoverStaleTasks(c.env, userId);

  const existingTask = await getLatestTaskByUserType(c.env, userId, 'summarize');
  if (existingTask && existingTask.status === 'running') {
    throwAppError('CONFLICT', '已有摘要生成任务正在运行，请等待完成');
  }

  const db = getDb(c.env.DB);
  const allFiles = await db
    .select()
    .from(files)
    .where(and(eq(files.userId, userId), isNull(files.deletedAt), eq(files.isFolder, false)))
    .all();

  // 批量摘要按文件类型自动分流：文本/文档/音视频走 summary，图片走 tags（生成描述即摘要）
  const summaryFiles = allFiles.filter((f) => !f.aiSummary && canGenerateSummary(f.mimeType, f.name));
  const imageFiles = allFiles.filter(
    (f) => f.mimeType?.startsWith('image/') && (!hasGeneratedTags(f.aiTags) || !f.aiSummary)
  );

  if (summaryFiles.length === 0 && imageFiles.length === 0) {
    return c.json({
      success: true,
      data: {
        message: '所有可摘要文件都已有摘要；如需按最新规则覆盖更新，请使用「重建全部摘要」',
        task: { status: 'completed', total: 0, processed: 0, failed: 0 },
      },
    });
  }

  const total = summaryFiles.length + imageFiles.length;
  const task = await createTaskRecord(c.env, 'summary', userId, total);

  try {
    if (summaryFiles.length > 0) {
      await enqueueAiTasks(
        c.env,
        'summary',
        summaryFiles.map((f) => f.id),
        userId,
        task.id
      );
    }
    if (imageFiles.length > 0) {
      await enqueueAiTasks(
        c.env,
        'tags',
        imageFiles.map((f) => f.id),
        userId,
        task.id
      );
    }

    return c.json({
      success: true,
      data: {
        message: `摘要任务已启动，共 ${total} 个文件（摘要 ${summaryFiles.length}，图片描述 ${imageFiles.length}）`,
        task,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '启动任务失败';
    await markTaskFailed(c.env, task.id, message);
    throwAppError('INTERNAL_ERROR', message);
  }
});

/**
 * 重建全部摘要：不筛选 ai_summary，所有可抽取正文的文件重新生成。
 * 走 AI_TASKS_QUEUE，并带 force 跳过 KV 摘要缓存。
 */
app.post('/summarize/rebuild', async (c) => {
  const userId = c.get('userId')!;

  if (!c.env.AI_TASKS_QUEUE) {
    throwAppError('SERVICE_UNAVAILABLE', 'AI 任务队列未配置，请联系管理员');
  }

  await recoverStaleTasks(c.env, userId);

  const existingTask = await getLatestTaskByUserType(c.env, userId, 'summarize');
  if (existingTask && existingTask.status === 'running') {
    throwAppError('CONFLICT', '已有摘要生成任务正在运行，请等待完成');
  }

  const db = getDb(c.env.DB);
  const allFiles = await db
    .select()
    .from(files)
    .where(and(eq(files.userId, userId), isNull(files.deletedAt), eq(files.isFolder, false)))
    .all();

  const summaryFiles = allFiles.filter((f) => canGenerateSummary(f.mimeType, f.name));
  const imageFiles = allFiles.filter((f) => f.mimeType?.startsWith('image/'));

  if (summaryFiles.length === 0 && imageFiles.length === 0) {
    return c.json({
      success: true,
      data: {
        message: '没有可重建摘要的文件',
        task: { status: 'completed', total: 0, processed: 0, failed: 0 },
      },
    });
  }

  const total = summaryFiles.length + imageFiles.length;
  const task = await createTaskRecord(c.env, 'summary', userId, total);

  try {
    if (summaryFiles.length > 0) {
      await enqueueAiTasks(
        c.env,
        'summary',
        summaryFiles.map((f) => f.id),
        userId,
        task.id,
        undefined,
        undefined,
        undefined,
        { force: true }
      );
    }
    if (imageFiles.length > 0) {
      await enqueueAiTasks(
        c.env,
        'tags',
        imageFiles.map((f) => f.id),
        userId,
        task.id
      );
    }

    return c.json({
      success: true,
      data: {
        message: `摘要重建任务已启动，共 ${total} 个文件（摘要 ${summaryFiles.length}，图片描述 ${imageFiles.length}）`,
        task,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '启动任务失败';
    await markTaskFailed(c.env, task.id, message);
    throwAppError('INTERNAL_ERROR', message);
  }
});

app.get('/summarize/task', async (c) => {
  const userId = c.get('userId')!;
  await recoverStaleTasks(c.env, userId);
  const task = await getLatestTaskByUserType(c.env, userId, 'summarize');
  if (!task) {
    return c.json({ success: true, data: { id: '', status: 'idle', total: 0, processed: 0, failed: 0 } });
  }
  return c.json({ success: true, data: task });
});

app.post('/tags/batch', async (c) => {
  const userId = c.get('userId')!;

  if (!c.env.AI_TASKS_QUEUE) {
    throwAppError('SERVICE_UNAVAILABLE', 'AI 任务队列未配置，请联系管理员');
  }

  await recoverStaleTasks(c.env, userId);

  const existingTask = await getLatestTaskByUserType(c.env, userId, 'tags');
  if (existingTask && existingTask.status === 'running') {
    throwAppError('CONFLICT', '已有标签生成任务正在运行，请等待完成');
  }

  const db = getDb(c.env.DB);
  const allImages = await db
    .select()
    .from(files)
    .where(
      and(
        eq(files.userId, userId),
        isNull(files.deletedAt),
        eq(files.isFolder, false),
        // 空数组也是失败产物：生成标签时两个模型都失败会写入 '[]'，必须允许重试
        or(isNull(files.aiTags), eq(files.aiTags, ''), eq(files.aiTags, '[]')),
        sql`${files.mimeType} LIKE 'image/%'`
      )
    )
    .all();

  if (allImages.length === 0) {
    return c.json({
      success: true,
      data: {
        message: '没有需要生成标签的图片',
        task: { status: 'completed', total: 0, processed: 0, failed: 0 },
      },
    });
  }

  const task = await createTaskRecord(c.env, 'tags', userId, allImages.length);
  const fileIds = allImages.map((f) => f.id);

  try {
    await enqueueAiTasks(c.env, 'tags', fileIds, userId, task.id);

    return c.json({
      success: true,
      data: {
        message: `标签生成任务已启动，共 ${allImages.length} 张图片`,
        task,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '启动任务失败';
    await markTaskFailed(c.env, task.id, message);
    throwAppError('INTERNAL_ERROR', message);
  }
});

/**
 * 重建全部图片标签：不筛选 ai_tags，所有图片重新生成标签与描述。
 * 与 /tags/batch 同一队列链路；generateImageTags 不做缓存，重复入队即重新调用视觉模型，
 * 描述会覆盖写入 aiSummary，因此不需要额外的 force 参数。
 */
app.post('/tags/rebuild', async (c) => {
  const userId = c.get('userId')!;

  if (!c.env.AI_TASKS_QUEUE) {
    throwAppError('SERVICE_UNAVAILABLE', 'AI 任务队列未配置，请联系管理员');
  }

  await recoverStaleTasks(c.env, userId);

  const existingTask = await getLatestTaskByUserType(c.env, userId, 'tags');
  if (existingTask && existingTask.status === 'running') {
    throwAppError('CONFLICT', '已有标签生成任务正在运行，请等待完成');
  }

  const db = getDb(c.env.DB);
  const allImages = await db
    .select()
    .from(files)
    .where(
      and(
        eq(files.userId, userId),
        isNull(files.deletedAt),
        eq(files.isFolder, false),
        sql`${files.mimeType} LIKE 'image/%'`
      )
    )
    .all();

  if (allImages.length === 0) {
    return c.json({
      success: true,
      data: {
        message: '没有可重建标签的图片',
        task: { status: 'completed', total: 0, processed: 0, failed: 0 },
      },
    });
  }

  const task = await createTaskRecord(c.env, 'tags', userId, allImages.length);

  try {
    await enqueueAiTasks(
      c.env,
      'tags',
      allImages.map((f) => f.id),
      userId,
      task.id
    );

    return c.json({
      success: true,
      data: { message: `标签重建任务已启动，共 ${allImages.length} 张图片`, task },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '启动重建任务失败';
    await markTaskFailed(c.env, task.id, message);
    throwAppError('INTERNAL_ERROR', message);
  }
});

// 取消摘要任务
app.delete('/summarize/batch', async (c) => {
  const userId = c.get('userId')!;
  const task = await cancelTask(c.env, userId, 'summarize');
  if (!task) {
    return c.json({ success: true, data: { message: '没有需要取消的任务' } });
  }
  return c.json({ success: true, data: { message: '摘要任务已取消', task } });
});

// 取消标签任务
app.delete('/tags/batch', async (c) => {
  const userId = c.get('userId')!;
  const task = await cancelTask(c.env, userId, 'tags');
  if (!task) {
    return c.json({ success: true, data: { message: '没有需要取消的任务' } });
  }
  return c.json({ success: true, data: { message: '标签任务已取消', task } });
});

app.get('/tags/task', async (c) => {
  const userId = c.get('userId')!;
  await recoverStaleTasks(c.env, userId);
  const task = await getLatestTaskByUserType(c.env, userId, 'tags');
  if (!task) {
    return c.json({ success: true, data: { id: '', status: 'idle', total: 0, processed: 0, failed: 0 } });
  }
  return c.json({ success: true, data: task });
});

const processSelectedSchema = z.object({
  // 选中项可能是文件夹，真正入队数量由后端展开后决定；这里只限制请求体规模
  fileIds: z.array(z.string().min(1)).min(1).max(1000),
  types: z.array(z.enum(['summary', 'tags'])).min(1),
});

app.post('/process-selected', async (c) => {
  const userId = c.get('userId')!;

  if (!c.env.AI_TASKS_QUEUE) {
    throwAppError('SERVICE_UNAVAILABLE', 'AI 任务队列未配置，请联系管理员');
  }

  const body = await c.req.json();
  const result = processSelectedSchema.safeParse(body);
  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { fileIds, types } = result.data;
  const db = getDb(c.env.DB);

  // 选中项可能是文件夹：加载当前用户全部未删除项目，按 parentId 逐级展开所有后代文件。
  // 不能只按 isFolder=false 过滤，否则选文件夹会直接得到「没有需要处理的文件」。
  const allItems = await db
    .select()
    .from(files)
    .where(and(eq(files.userId, userId), isNull(files.deletedAt)))
    .all();

  const byId = new Map(allItems.map((item) => [item.id, item]));
  const childrenByParent = new Map<string, typeof allItems>();
  for (const item of allItems) {
    if (!item.parentId) continue;
    const siblings = childrenByParent.get(item.parentId) ?? [];
    siblings.push(item);
    childrenByParent.set(item.parentId, siblings);
  }

  const collected: typeof allItems = [];
  const visited = new Set<string>();
  const queue = fileIds.map((id) => byId.get(id)).filter((item) => item !== undefined);
  while (queue.length > 0) {
    const item = queue.shift()!;
    if (visited.has(item.id)) continue;
    visited.add(item.id);
    if (item.isFolder) {
      queue.push(...(childrenByParent.get(item.id) ?? []));
    } else {
      collected.push(item);
    }
  }

  const filteredFiles = collected.filter((item) => !item.isFolder);

  if (filteredFiles.length === 0) {
    return c.json({
      success: true,
      data: {
        message: '没有需要处理的文件',
        task: { status: 'completed', total: 0, processed: 0, failed: 0 },
      },
    });
  }

  const summaryFiles = types.includes('summary')
    ? filteredFiles.filter((f) => canGenerateSummary(f.mimeType, f.name))
    : [];

  const tagFiles = types.includes('tags') ? filteredFiles.filter((f) => f.mimeType?.startsWith('image/')) : [];

  const totalTasks = summaryFiles.length + tagFiles.length;

  if (totalTasks === 0) {
    return c.json({
      success: true,
      data: {
        message: '选中的文件没有可处理的内容',
        task: { status: 'completed', total: 0, processed: 0, failed: 0 },
      },
    });
  }

  const task = await createTaskRecord(c.env, 'summary', userId, totalTasks);

  try {
    if (summaryFiles.length > 0) {
      await enqueueAiTasks(
        c.env,
        'summary',
        summaryFiles.map((f) => f.id),
        userId,
        task.id
      );
    }

    if (tagFiles.length > 0) {
      await enqueueAiTasks(
        c.env,
        'tags',
        tagFiles.map((f) => f.id),
        userId,
        task.id
      );
    }

    return c.json({
      success: true,
      data: {
        message: `已提交 ${totalTasks} 个AI摘要任务（摘要: ${summaryFiles.length}，标签: ${tagFiles.length}）`,
        task,
        summaryCount: summaryFiles.length,
        tagsCount: tagFiles.length,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '启动任务失败';
    throwAppError('INTERNAL_ERROR', message);
  }
});

// 具体路径路由必须在 :fileId 参数路由之前
app.get('/index/stats', async (c) => {
  const userId = c.get('userId')!;
  const db = getDb(c.env.DB);

  const allFiles = await db
    .select()
    .from(files)
    .where(and(eq(files.userId, userId), isNull(files.deletedAt), eq(files.isFolder, false)))
    .all();

  const stats = {
    editable: { total: 0, noSummary: 0, notIndexed: 0 },
    image: { total: 0, noTags: 0, notIndexed: 0 },
    audio: { total: 0, noSummary: 0, notIndexed: 0 },
    other: { total: 0, notIndexed: 0 },
  };

  for (const file of allFiles) {
    const isImage = file.mimeType?.startsWith('image/') ?? false;
    // 音频/视频单独成组：摘要口径包含音视频，但不能计入「可编辑文件」
    const isMedia = isAudioFile(file.mimeType) || isVideoFile(file.mimeType);

    if (isImage) {
      stats.image.total++;
      if (!hasGeneratedTags(file.aiTags)) stats.image.noTags++;
      if (!file.vectorIndexedAt) stats.image.notIndexed++;
    } else if (isMedia) {
      stats.audio.total++;
      if (!file.aiSummary) stats.audio.noSummary++;
      if (!file.vectorIndexedAt) stats.audio.notIndexed++;
    } else if (canGenerateSummary(file.mimeType, file.name)) {
      stats.editable.total++;
      if (!file.aiSummary) stats.editable.noSummary++;
      if (!file.vectorIndexedAt) stats.editable.notIndexed++;
    } else {
      stats.other.total++;
      if (!file.vectorIndexedAt) stats.other.notIndexed++;
    }
  }

  return c.json({ success: true, data: stats });
});

app.get('/index/vectors', async (c) => {
  const userId = c.get('userId')!;
  const db = getDb(c.env.DB);
  const page = parseInt(c.req.query('page') || '1');
  const pageSize = parseInt(c.req.query('pageSize') || '20');
  const search = c.req.query('search') || '';

  const allFiles = await db
    .select()
    .from(files)
    .where(and(eq(files.userId, userId), isNull(files.deletedAt), eq(files.isFolder, false)))
    .all();

  const indexedFiles = allFiles
    .filter((f) => f.vectorIndexedAt)
    .filter((f) => !search || f.name.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => new Date(b.vectorIndexedAt!).getTime() - new Date(a.vectorIndexedAt!).getTime());

  const total = indexedFiles.length;
  const totalPages = Math.ceil(total / pageSize);
  const offset = (page - 1) * pageSize;
  const paginatedFiles = indexedFiles.slice(offset, offset + pageSize);

  // 真实索引数据以 file_chunks 为准
  const pageIds = paginatedFiles.map((file) => file.id);
  const chunkRows = pageIds.length
    ? await db
        .select({
          fileId: fileChunks.fileId,
          chunkCount: sql<number>`count(*)`,
          textLength: sql<number>`coalesce(sum(length(${fileChunks.content})), 0)`,
        })
        .from(fileChunks)
        .where(inArray(fileChunks.fileId, pageIds))
        .groupBy(fileChunks.fileId)
        .all()
    : [];
  const chunkMap = new Map(chunkRows.map((row) => [row.fileId, row]));

  const vectorsWithMetadata = paginatedFiles.map((file) => {
    const chunk = chunkMap.get(file.id);
    return {
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      size: file.size,
      vectorIndexedAt: file.vectorIndexedAt,
      aiSummary: file.aiSummary,
      chunkCount: chunk?.chunkCount ?? 0,
      indexedTextLength: chunk?.textLength ?? 0,
      indexedTextPreview: file.name + (file.aiSummary ? ` - ${file.aiSummary.slice(0, 100)}...` : ''),
    };
  });

  return c.json({
    success: true,
    data: {
      vectors: vectorsWithMetadata,
      pagination: {
        page,
        pageSize,
        total,
        totalPages,
      },
    },
  });
});

app.post('/index/vectors/batch-delete', async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json().catch(() => ({}));
  const rawIds: unknown[] = Array.isArray(body?.fileIds) ? body.fileIds : [];
  const fileIds = rawIds.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, 200);

  if (fileIds.length === 0) {
    throwAppError('VALIDATION_ERROR', '请提供文件ID列表');
  }

  const db = getDb(c.env.DB);
  // D1 单条 SQL 绑定参数上限为 100，查询条件含 userId，故每批最多 99 个 id
  const DB_CHUNK = 99;
  const ownedIds: string[] = [];
  for (let i = 0; i < fileIds.length; i += DB_CHUNK) {
    const rows = await db
      .select({ id: files.id })
      .from(files)
      .where(and(eq(files.userId, userId), inArray(files.id, fileIds.slice(i, i + DB_CHUNK))))
      .all();
    ownedIds.push(...rows.map((file) => file.id));
  }

  if (ownedIds.length === 0) {
    return c.json({ success: true, data: { deleted: 0 } });
  }

  await deleteFileVectors(c.env, ownedIds);
  for (let i = 0; i < ownedIds.length; i += DB_CHUNK) {
    await db
      .update(files)
      .set({ vectorIndexedAt: null })
      .where(inArray(files.id, ownedIds.slice(i, i + DB_CHUNK)));
  }

  return c.json({ success: true, data: { deleted: ownedIds.length } });
});

app.delete('/index/vectors/all', async (c) => {
  const userId = c.get('userId')!;
  const db = getDb(c.env.DB);

  let deleted = 0;
  const PAGE = 100;
  // 分批处理：既避免一次性加载全部文件，也避开 D1 绑定参数上限
  for (let guard = 0; guard < 200; guard++) {
    const batch = await db
      .select({ id: files.id })
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          isNull(files.deletedAt),
          eq(files.isFolder, false),
          sql`${files.vectorIndexedAt} IS NOT NULL`
        )
      )
      .limit(PAGE)
      .all();

    if (batch.length === 0) break;

    const ids = batch.map((file) => file.id);
    await deleteFileVectors(c.env, ids);
    await db.update(files).set({ vectorIndexedAt: null }).where(inArray(files.id, ids));
    deleted += ids.length;

    if (ids.length < PAGE) break;
  }

  logger.info('AI', 'All vectors cleared', { userId, deleted });
  return c.json({ success: true, data: { deleted } });
});

app.get('/index/sample/:fileId', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('fileId');
  const db = getDb(c.env.DB);

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, userId)))
    .get();

  if (!file) {
    throwAppError('NOT_FOUND', '文件不存在');
  }

  const chunks = await db
    .select({
      chunkIndex: fileChunks.chunkIndex,
      content: fileChunks.content,
      embeddingModel: fileChunks.embeddingModel,
      tokenCount: fileChunks.tokenCount,
      contentHash: fileChunks.contentHash,
    })
    .from(fileChunks)
    .where(eq(fileChunks.fileId, fileId))
    .orderBy(fileChunks.chunkIndex)
    .all();

  const result = {
    file: {
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      vectorIndexedAt: file.vectorIndexedAt,
      aiSummary: file.aiSummary,
      aiSummaryAt: file.aiSummaryAt,
    },
    chunkCount: chunks.length,
    vectorize: null as {
      found: boolean;
      metadata: Record<string, unknown> | null;
    } | null,
    indexedText: chunks
      .slice(0, 3)
      .map((chunk) => chunk.content)
      .join('\n---\n')
      .slice(0, 1200),
  };

  try {
    if (c.env.VECTORIZE && chunks.length > 0) {
      const vectors = await c.env.VECTORIZE.getByIds([`${fileId}:0`]);
      result.vectorize = {
        found: vectors.length > 0 && vectors[0].id === `${fileId}:0`,
        metadata: vectors.length > 0 ? ((vectors[0].metadata as Record<string, unknown>) ?? null) : null,
      };
    }
  } catch (error) {
    logger.error('AI', 'Failed to check vectorize', { fileId }, error);
  }

  return c.json({ success: true, data: result });
});

app.delete('/index/:fileId', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('fileId');
  const db = getDb(c.env.DB);

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, userId)))
    .get();

  if (!file) {
    throwAppError('NOT_FOUND', '文件不存在');
  }

  await deleteFileVector(c.env, fileId);

  await db.update(files).set({ vectorIndexedAt: null }).where(eq(files.id, fileId));

  return c.json({ success: true });
});

app.post('/search', async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const result = searchSchema.safeParse(body);

  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { query, limit, threshold, mimeType } = result.data;

  // searchAndFetchFiles 内部用 inArray 单次查询，避免全表扫描
  const items = await searchFilesHybrid(c.env, query, userId, {
    limit,
    threshold,
    mimeType,
  });

  return c.json({ success: true, data: items });
});

app.post('/summarize/:fileId', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('fileId');
  const db = getDb(c.env.DB);

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, userId)))
    .get();

  if (!file) {
    throwAppError('NOT_FOUND', '文件不存在');
  }

  try {
    // force=1 强制跳过 KV 缓存：前端「重新生成」必须真正重跑模型
    const force = c.req.query('force') === '1' || c.req.query('force') === 'true';
    const result = await generateFileSummary(c.env, fileId, undefined, userId, undefined, { force });

    sendNotification(c, {
      userId,
      type: 'ai_complete',
      title: 'AI 摘要生成完成',
      body: `文件「${file.name}」的摘要已生成`,
      data: {
        fileId,
        fileName: file.name,
        feature: 'summary',
      },
    });

    return c.json({ success: true, data: result });
  } catch (error) {
    const message = error instanceof Error ? error.message : '生成摘要失败';
    throwAppError('INTERNAL_ERROR', message);
  }
});

/** 图片 OCR：提取文字并写入检索文本（N-5，复用视觉模型与配额计量） */
app.post('/ocr/:fileId', async (c) => {
  const userId = c.get('userId');
  if (!userId) throwAppError('UNAUTHORIZED');
  const fileId = c.req.param('fileId');
  const db = getDb(c.env.DB);

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, userId)))
    .get();
  if (!file) throwAppError('NOT_FOUND', '文件不存在');

  try {
    const result = await generateImageOcr(c.env, fileId, userId);
    return c.json({ success: true, data: result });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'OCR 失败';
    throwAppError('INTERNAL_ERROR', message);
  }
});

/** 音视频转写：Whisper → files.transcript_text → 检索文本（N-5） */
app.post('/transcribe/:fileId', async (c) => {
  const userId = c.get('userId');
  if (!userId) throwAppError('UNAUTHORIZED');
  const fileId = c.req.param('fileId');
  const db = getDb(c.env.DB);

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, userId)))
    .get();
  if (!file) throwAppError('NOT_FOUND', '文件不存在');

  try {
    const result = await generateAudioTranscript(c.env, fileId, userId);
    return c.json({ success: true, data: result });
  } catch (error) {
    const message = error instanceof Error ? error.message : '转写失败';
    throwAppError('INTERNAL_ERROR', message);
  }
});

app.post('/tags/:fileId', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('fileId');
  const db = getDb(c.env.DB);

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, userId)))
    .get();

  if (!file) {
    throwAppError('NOT_FOUND', '文件不存在');
  }

  if (!file.mimeType?.startsWith('image/')) {
    throwAppError('VALIDATION_ERROR', '仅支持图片文件');
  }

  try {
    const result = await generateImageTags(c.env, fileId, undefined, userId);

    sendNotification(c, {
      userId,
      type: 'ai_complete',
      title: 'AI 标签生成完成',
      body: `图片「${file.name}」的标签已生成`,
      data: {
        fileId,
        fileName: file.name,
        feature: 'tags',
      },
    });

    return c.json({ success: true, data: result });
  } catch (error) {
    const message = error instanceof Error ? error.message : '生成标签失败';
    throwAppError('INTERNAL_ERROR', message);
  }
});

app.post('/rename-suggest/:fileId', async (c) => {
  const userId = c.get('userId')!;
  const fileId = c.req.param('fileId');
  const db = getDb(c.env.DB);

  const file = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, userId)))
    .get();

  if (!file) {
    throwAppError('NOT_FOUND', '文件不存在');
  }

  try {
    const result = await suggestFileName(c.env, fileId, undefined, userId);
    return c.json({ success: true, data: result });
  } catch (error) {
    const message = error instanceof Error ? error.message : '生成重命名建议失败';
    throwAppError('INTERNAL_ERROR', message);
  }
});

const nameSuggestSchema = z.object({
  content: z.string().min(30, '文件内容至少需要30个字符'),
  mimeType: z.string().nullable().optional(),
  extension: z.string().optional(),
});

app.post('/name-suggest', async (c) => {
  const userId = c.get('userId')!;
  const body = await c.req.json();
  const result = nameSuggestSchema.safeParse(body);

  if (!result.success) {
    throwAppError('VALIDATION_ERROR', result.error.issues[0].message);
  }

  const { content, mimeType, extension } = result.data;

  try {
    const suggestions = await suggestFileNameFromContent(c.env, content, mimeType || null, extension || '', userId);
    return c.json({ success: true, data: suggestions });
  } catch (error) {
    const message = error instanceof Error ? error.message : '生成命名建议失败';
    throwAppError('INTERNAL_ERROR', message);
  }
});

export default app;
