/**
 * aiSuggestions.integration.test.ts
 * 可执行 AI 建议：真实数据聚合 + 建议动作真实执行 + 破坏性动作确认。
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
  t.addUser('u2');

  // 文本文件无摘要
  t.addFile('f-doc', 'u1', { mimeType: 'text/plain' });
  // 图片无标签
  t.addFile('f-img', 'u1', { mimeType: 'image/png' });
  // 大文件（>100MB）
  t.addFile('f-big', 'u1', { mimeType: 'video/mp4', size: 200 * 1024 * 1024 });
  // 重复文件（同 hash）
  t.addFile('f-dup-1', 'u1', { mimeType: 'text/plain', size: 10 });
  t.addFile('f-dup-2', 'u1', { mimeType: 'text/plain', size: 10 });
  t.run(`UPDATE files SET hash = 'same-hash' WHERE id IN ('f-dup-1', 'f-dup-2')`);
  // 过期分享
  t.run(
    `INSERT INTO shares (id, file_id, user_id, expires_at, download_count, is_upload_link, upload_count, created_at)
     VALUES ('s-expired', 'f-doc', 'u1', '2020-01-01T00:00:00.000Z', 0, 0, 0, '2020-01-01T00:00:00.000Z')`
  );
  // 未读通知
  t.run(
    `INSERT INTO notifications (id, user_id, type, title, body, is_read, created_at)
     VALUES ('n-1', 'u1', 'system', '测试通知', '正文', 0, '2026-11-30T00:00:00.000Z')`
  );
  // 回收站即将过期（早于保留期）
  t.addFile('f-trash', 'u1', { deletedAt: '2026-01-01T00:00:00.000Z' });
});

describe('GET /ai/suggestions', () => {
  it('未登录返回 401', async () => {
    const res = await apiCall(app, t, 'GET', '/suggestions');
    expect(res.status).toBe(401);
  });

  it('聚合真实数据并返回可执行动作', async () => {
    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'GET', '/suggestions', { token });
    expect(res.status).toBe(200);

    const report = res.body.data as {
      suggestions: Array<{ id: string; actions: Array<{ toolName: string; items: unknown[] }> }>;
      counts: { total: number };
    };
    const ids = report.suggestions.map((item) => item.id);
    expect(ids).toContain('missing-summary');
    expect(ids).toContain('missing-image-tags');
    expect(ids).toContain('duplicate-files');
    expect(ids).toContain('large-files');
    expect(ids).toContain('expired-shares');
    expect(ids).toContain('trash-expiring');
    expect(ids).toContain('unread-notifications');

    const duplicate = report.suggestions.find((item) => item.id === 'duplicate-files');
    expect(duplicate?.actions[0].toolName).toBe('batch_delete');
    expect(duplicate?.actions[0].items.length).toBe(1);

    const unread = report.suggestions.find((item) => item.id === 'unread-notifications');
    expect(unread?.actions[0].toolName).toBe('mark_notifications_read');
  });

  it('只返回当前用户的数据', async () => {
    const token = await t.tokenFor('u2');
    const res = await apiCall(app, t, 'GET', '/suggestions', { token });
    expect(res.status).toBe(200);
    const report = res.body.data as { suggestions: Array<{ id: string }> };
    expect(report.suggestions).toHaveLength(0);
  });
});

describe('POST /ai/suggestions/apply', () => {
  it('只读/无副作用动作可直接执行并落到数据库', async () => {
    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'POST', '/suggestions/apply', {
      token,
      body: { toolName: 'mark_notifications_read', items: [{}] },
    });
    expect(res.status).toBe(200);
    const data = res.body.data as { successCount: number; failCount: number };
    expect(data.successCount).toBe(1);
    expect(data.failCount).toBe(0);

    const row = t.sqlite.prepare(`SELECT is_read FROM notifications WHERE id = 'n-1'`).all()[0] as {
      is_read: number;
    };
    expect(row.is_read).toBe(1);
  });

  it('破坏性动作缺少 confirm 时拒绝执行', async () => {
    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'POST', '/suggestions/apply', {
      token,
      body: { toolName: 'purge_expired_shares', items: [{}] },
    });
    expect(res.status).toBe(400);
    expect(res.body.error?.name).toBe('VALIDATION_ERROR');

    const row = t.sqlite.prepare(`SELECT COUNT(*) AS cnt FROM shares WHERE id = 's-expired'`).all()[0] as {
      cnt: number;
    };
    expect(row.cnt).toBe(1);
  });

  it('confirm=true 后真实撤销分享', async () => {
    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'POST', '/suggestions/apply', {
      token,
      body: { toolName: 'purge_expired_shares', items: [{}], confirm: true },
    });
    expect(res.status).toBe(200);
    const data = res.body.data as { successCount: number };
    expect(data.successCount).toBe(1);

    const row = t.sqlite.prepare(`SELECT COUNT(*) AS cnt FROM shares WHERE id = 's-expired'`).all()[0] as {
      cnt: number;
    };
    expect(row.cnt).toBe(0);
  });

  it('拒绝不在白名单内的工具', async () => {
    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'POST', '/suggestions/apply', {
      token,
      body: { toolName: 'delete_file', items: [{ fileId: 'f-doc' }], confirm: true },
    });
    expect(res.status).toBe(400);
  });
});
