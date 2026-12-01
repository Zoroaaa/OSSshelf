/**
 * files.extras.integration.test.ts
 * 字幕侧车与播放进度：
 * - 无同名字幕返回 204，不报错；
 * - 进度按用户+文件隔离，写入时按 duration 截断，非所有者不可读写。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import app from './files';
import { installErrorHandler } from '../middleware/error';
import { apiCall, createTestContext, type TestContext } from '../test/harness';

installErrorHandler(app);

let t: TestContext;

beforeEach(() => {
  t = createTestContext();
  t.addUser('u1');
  t.addUser('u2');
  t.addFile('video', 'u1', { mimeType: 'video/mp4' });
});

describe('GET /files/:id/subtitle', () => {
  it('同目录没有 .vtt/.srt 时返回 204', async () => {
    const token = await t.tokenFor('u1');
    const res = await app.request(
      '/video/subtitle',
      { headers: { Authorization: `Bearer ${token}` } },
      t.env,
      t.ctx
    );
    expect(res.status).toBe(204);
  });

  it('未登录返回 401', async () => {
    const res = await app.request('/video/subtitle', {}, t.env, t.ctx);
    expect(res.status).toBe(401);
  });
});

describe('播放进度', () => {
  it('写入后按文件读取；超出时长会被截断', async () => {
    const token = await t.tokenFor('u1');
    const saved = await apiCall(app, t, 'PUT', '/video/progress', {
      token,
      body: { position: 95, duration: 60 },
    });
    expect(saved.status).toBe(200);
    expect((saved.body.data as { position: number }).position).toBe(60);

    const loaded = await apiCall(app, t, 'GET', '/video/progress', { token });
    expect(loaded.status).toBe(200);
    expect(loaded.body.data).toMatchObject({ position: 60, duration: 60 });
  });

  it('用户之间进度隔离', async () => {
    const token1 = await t.tokenFor('u1');
    const token2 = await t.tokenFor('u2');
    await apiCall(app, t, 'PUT', '/video/progress', { token: token1, body: { position: 30, duration: 100 } });

    const other = await apiCall(app, t, 'GET', '/video/progress', { token: token2 });
    // u2 对 u1 的文件没有读权限，直接拒绝，而不是返回别人的进度
    expect(other.status).toBe(403);
  });

  it('未播放过返回 null', async () => {
    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'GET', '/video/progress', { token });
    expect(res.status).toBe(200);
    expect(res.body.data).toBeNull();
  });
});
