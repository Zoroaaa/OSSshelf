/**
 * share.access.integration.test.ts
 * 分享访问统计：浏览计数、明细日志、所有者可见、非所有者不可见。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import app from './share';
import { installErrorHandler } from '../middleware/error';
import { apiCall, createTestContext, NOW, type TestContext } from '../test/harness';

installErrorHandler(app);

let t: TestContext;

beforeEach(() => {
  t = createTestContext();
  t.addUser('u1');
  t.addUser('u2');
  t.addFile('f1', 'u1', { mimeType: 'image/png' });
  t.run(
    `INSERT INTO shares (id, file_id, user_id, created_at) VALUES ('s1', 'f1', 'u1', ?)`,
    NOW
  );
});

const rows = () =>
  t.sqlite.prepare(`SELECT view_count, last_accessed_at FROM shares WHERE id = 's1'`).all()[0] as {
    view_count: number;
    last_accessed_at: string | null;
  };

describe('分享访问统计', () => {
  it('公开访问一次记一次浏览并写明细', async () => {
    const res = await apiCall(app, t, 'POST', '/s1');
    expect(res.status).toBe(200);
    await t.settle();

    const share = rows();
    expect(share.view_count).toBe(1);
    expect(share.last_accessed_at).toBeTruthy();

    const log = t.sqlite
      .prepare(`SELECT action, share_id FROM share_access_logs WHERE share_id = 's1'`)
      .all() as Array<{ action: string; share_id: string }>;
    expect(log).toEqual([{ action: 'view', share_id: 's1' }]);
  });

  it('所有者可查看统计，非所有者返回 404', async () => {
    const token1 = await t.tokenFor('u1');
    const token2 = await t.tokenFor('u2');
    await apiCall(app, t, 'POST', '/s1');
    await t.settle();

    const stats = await apiCall(app, t, 'GET', '/s1/stats', { token: token1 });
    expect(stats.status).toBe(200);
    const data = stats.body.data as {
      viewCount: number;
      downloadCount: number;
      daily: Array<{ date: string; views: number }>;
      recent: unknown[];
    };
    expect(data.viewCount).toBe(1);
    expect(data.daily).toHaveLength(7);
    expect(data.daily.at(-1)?.views).toBe(1);
    expect(data.recent).toHaveLength(1);

    const denied = await apiCall(app, t, 'GET', '/s1/stats', { token: token2 });
    expect(denied.status).toBe(404);
  });

  it('过期分享不记录浏览', async () => {
    t.run(`UPDATE shares SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = 's1'`);
    const res = await apiCall(app, t, 'POST', '/s1');
    expect(res.status).toBe(410);
    await t.settle();
    expect(rows().view_count).toBe(0);
  });
});
