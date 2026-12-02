/**
 * ai.integration.test.ts
 * AI 任务路由集成测试（E-7）：失败项重试的鉴权与归属校验。
 * 真正入队需要 AI_TASKS_QUEUE + 模型环境，这里只覆盖不依赖外部服务的分支。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import app from './ai';
import { installErrorHandler } from '../middleware/error';
import { apiCall, createTestContext, type TestContext } from '../test/harness';

installErrorHandler(app);

let t: TestContext;

beforeEach(() => {
  t = createTestContext();
  t.addUser('u1');
});

/** 记录入队文件 ID 的队列桩，避免测试依赖真实 Cloudflare Queues */
function mockQueue(context: TestContext): string[] {
  const enqueued: string[] = [];
  (context.env as unknown as { AI_TASKS_QUEUE: unknown }).AI_TASKS_QUEUE = {
    sendBatch: async (batch: Array<{ body: { fileId: string } }>) => {
      enqueued.push(...batch.map((message) => message.body.fileId));
    },
  };
  return enqueued;
}

describe('POST /ai/tags/rebuild', () => {
  it('未登录返回 401', async () => {
    const res = await apiCall(app, t, 'POST', '/tags/rebuild');
    expect(res.status).toBe(401);
  });

  it('队列未配置返回 503', async () => {
    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'POST', '/tags/rebuild', { token });
    expect(res.status).toBe(503);
    expect(res.body.error?.name).toBe('SERVICE_UNAVAILABLE');
  });

  it('没有图片时直接返回空任务', async () => {
    mockQueue(t);
    t.addFile('text-1', 'u1', { mimeType: 'text/plain' });
    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'POST', '/tags/rebuild', { token });
    expect(res.status).toBe(200);
    expect((res.body.data as { task: { total: number; status: string } }).task).toMatchObject({
      total: 0,
      status: 'completed',
    });
  });

  it('重建时不筛选 ai_tags：已有标签的图片也会重新入队', async () => {
    const enqueued = mockQueue(t);
    t.addFile('img-1', 'u1', { mimeType: 'image/png' });
    t.addFile('img-2', 'u1', { mimeType: 'image/jpeg' });
    t.addFile('text-1', 'u1', { mimeType: 'text/plain' });
    t.run(`UPDATE files SET ai_tags = '["旧标签"]' WHERE id = ?`, 'img-1');

    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'POST', '/tags/rebuild', { token });

    expect(res.status).toBe(200);
    expect((res.body.data as { task: { total: number } }).task.total).toBe(2);
    expect(enqueued.sort()).toEqual(['img-1', 'img-2']);
  });
});

describe('音频摘要口径', () => {
  it('批量摘要包含音频与 Office，排除视频', async () => {
    const enqueued = mockQueue(t);
    t.addFile('audio-1', 'u1', { mimeType: 'audio/mpeg' });
    t.addFile('video-1', 'u1', { mimeType: 'video/mp4' });
    t.addFile('doc-1', 'u1', {
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    // 夹具默认文件名是 .txt；改成真实扩展名，避免被「可编辑文本」扩展名规则误判
    t.run(`UPDATE files SET name = 'audio-1.mp3', path = '/audio-1.mp3' WHERE id = 'audio-1'`);
    t.run(`UPDATE files SET name = 'video-1.mp4', path = '/video-1.mp4' WHERE id = 'video-1'`);
    t.run(`UPDATE files SET name = 'doc-1.docx', path = '/doc-1.docx' WHERE id = 'doc-1'`);

    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'POST', '/summarize/batch', { token });

    expect(res.status).toBe(200);
    expect((res.body.data as { task: { total: number } }).task.total).toBe(2);
    expect(enqueued.sort()).toEqual(['audio-1', 'doc-1']);
  });

  it('统计将音频单独归类，不计入可编辑文件', async () => {
    t.addFile('audio-1', 'u1', { mimeType: 'audio/mpeg' });
    t.addFile('video-1', 'u1', { mimeType: 'video/mp4' });
    t.addFile('doc-1', 'u1', { mimeType: 'text/plain' });
    t.run(`UPDATE files SET name = 'audio-1.mp3', path = '/audio-1.mp3' WHERE id = 'audio-1'`);
    t.run(`UPDATE files SET name = 'video-1.mp4', path = '/video-1.mp4' WHERE id = 'video-1'`);

    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'GET', '/index/stats', { token });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      editable: { total: 1 },
      audio: { total: 1, noSummary: 1 },
      other: { total: 1 },
    });
  });
});

describe('POST /ai/tasks/retry-failed', () => {
  it('未登录返回 401', async () => {
    const res = await apiCall(app, t, 'POST', '/tasks/retry-failed', {
      body: { taskId: 'task-1' },
    });
    expect(res.status).toBe(401);
  });

  it('缺少 taskId 返回 400 VALIDATION_ERROR', async () => {
    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'POST', '/tasks/retry-failed', { token, body: {} });
    expect(res.status).toBe(400);
    expect(res.body.error?.name).toBe('VALIDATION_ERROR');
  });

  it('任务不存在或不属于当前用户返回 404', async () => {
    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'POST', '/tasks/retry-failed', {
      token,
      body: { taskId: 'ghost-task' },
    });
    expect(res.status).toBe(404);
    expect(res.body.error?.name).toBe('NOT_FOUND');
  });
});
