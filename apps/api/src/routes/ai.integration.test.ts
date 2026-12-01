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
