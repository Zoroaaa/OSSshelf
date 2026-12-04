/**
 * files.integration.test.ts
 * 文件列表路由集成测试：权限过滤、分页、软删除可见性。
 *
 * 回归点（对应 F-3 的 EXISTS 改写）：
 * - 默认根目录只返回「自己的根文件 + 被授权的他人文件」；
 * - 未授权的他人文件、已软删除文件、子目录文件不得出现；
 * - 分页元数据与 limit clamp 正确。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import app from './files';
import { installErrorHandler } from '../middleware/error';
import { apiCall, createTestContext, NOW, type TestContext } from '../test/harness';
import type { Env } from '../types/env';

installErrorHandler(app);

let t: TestContext;

interface FileRow {
  id: string;
  isOwner: boolean;
  accessPermission: string | null;
}

const listFiles = async (userId: string, query = '') => {
  const token = await t.tokenFor(userId);
  return apiCall(app, t, 'GET', `/${query}`, { token });
};

const ids = (body: { data?: unknown }) => ((body.data ?? []) as FileRow[]).map((f) => f.id).sort();

beforeEach(() => {
  t = createTestContext();
  t.addUser('u1');
  t.addUser('u2');
  t.addUser('u3');
});

describe('GET /files 权限过滤', () => {
  it('只返回自己的根文件与被授权文件，排除他人未授权/已删除/子目录文件', async () => {
    t.addFile('own-root', 'u1');
    t.addFile('own-deleted', 'u1', { deletedAt: NOW });
    t.addFile('own-child', 'u1', { parentId: 'folder-1' });
    t.addFile('other-private', 'u2');

    t.run(
      `INSERT INTO files (id, user_id, name, path, r2_key, is_folder, created_at, updated_at)
       VALUES ('folder-1','u1','folder-1','/folder-1','k-folder-1',1,?,?)`,
      NOW,
      NOW
    );
    t.addFile('other-shared', 'u2');
    t.run(
      `INSERT INTO file_permissions (id, file_id, user_id, permission, granted_by, subject_type, created_at, updated_at)
       VALUES ('perm-1','other-shared','u1','read','u2','user',?,?)`,
      NOW,
      NOW
    );

    const res = await listFiles('u1');
    expect(res.status).toBe(200);
    // folder-1 是用户自己的根目录，正常返回；own-child 在子目录中，不应出现在根列表
    expect(ids(res.body)).toEqual(['folder-1', 'other-shared', 'own-root']);

    const shared = (res.body.data as FileRow[]).find((f) => f.id === 'other-shared');
    if (!shared) throw new Error('缺少 other-shared 文件');
    expect(shared).toMatchObject({ isOwner: false, accessPermission: 'read' });
  });

  it('未授权的其他用户文件不可见', async () => {
    t.addFile('u3-private', 'u3');
    const res = await listFiles('u1');
    expect(ids(res.body)).toEqual([]);
  });
});

describe('GET /files 分页', () => {
  it('返回稳定分页元数据，第二页只剩剩余项', async () => {
    t.addFile('a', 'u1');
    t.addFile('b', 'u1');
    t.addFile('c', 'u1');

    const page1 = await listFiles('u1', '?page=1&limit=2');
    expect(page1.status).toBe(200);
    expect(page1.body.pagination).toMatchObject({ page: 1, limit: 2, total: 3, totalPages: 2 });
    expect((page1.body.data as FileRow[]).length).toBe(2);

    const page2 = await listFiles('u1', '?page=2&limit=2');
    expect(page2.body.pagination).toMatchObject({ page: 2, limit: 2, total: 3, totalPages: 2 });
    expect((page2.body.data as FileRow[]).length).toBe(1);

    // limit 超过上限时 clamp 到 100
    const clamped = await listFiles('u1', '?limit=100000');
    expect(clamped.body.pagination?.limit).toBe(100);
  });
});

describe('DELETE /files/:id 软删除', () => {
  it('删除自己的文件后列表不再返回，但记录仍存在（deletedAt 已写入）', async () => {
    t.addFile('f1', 'u1');
    const token = await t.tokenFor('u1');

    const del = await apiCall(app, t, 'DELETE', '/f1', { token });
    expect(del.status).toBe(200);

    const res = await listFiles('u1');
    expect(ids(res.body)).toEqual([]);

    const [row] = t.sqlite.prepare(`SELECT deleted_at FROM files WHERE id='f1'`).all() as Array<{
      deleted_at: string | null;
    }>;
    expect(row?.deleted_at).not.toBeNull();
  });

  it('删除他人未授权文件返回 403 FILE_DELETE_DENIED', async () => {
    t.addFile('f2', 'u2');
    const token = await t.tokenFor('u1');

    const del = await apiCall(app, t, 'DELETE', '/f2', { token });
    expect(del.status).toBe(403);
    expect(del.body.error?.name).toBe('FILE_DELETE_DENIED');
  });
});

describe('PUT /files/:id/content 派生数据失效', () => {
  it('内容更新后清空摘要/标签/派生文本与索引标记，并删除旧向量分块', async () => {
    t.addFile('doc-1', 'u1', { mimeType: 'text/plain' });
    t.run(
      `UPDATE files SET document_text = '旧正文', extract_version = 'v1', ocr_text = '旧OCR',
         transcript_text = '旧转写', ai_summary = '旧摘要', ai_summary_at = ?,
         ai_tags = '["旧标签"]', ai_tags_at = ?, vector_indexed_at = ? WHERE id = 'doc-1'`,
      NOW,
      NOW,
      NOW
    );
    t.run(
      `INSERT INTO file_chunks (id, file_id, chunk_index, content, content_hash, embedding_model, token_count, created_at)
       VALUES ('chunk-1', 'doc-1', 0, '旧分块', 'h', 'm', 1, ?)`,
      NOW
    );

    const token = await t.tokenFor('u1');
    // 路由走 R2 分支时只需要 put；测试用最小内存实现补齐绑定
    const envWithBucket = {
      ...t.env,
      FILES: { put: async () => {} },
    } as unknown as Env;

    const res = await app.request(
      '/doc-1/content',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ content: '新正文' }),
      },
      envWithBucket,
      t.ctx
    );
    expect(res.status).toBe(200);
    await t.settle();

    const [row] = t.sqlite
      .prepare(
        `SELECT document_text, extract_version, ocr_text, transcript_text, ai_summary, ai_summary_at,
                ai_tags, ai_tags_at, vector_indexed_at FROM files WHERE id = 'doc-1'`
      )
      .all() as Array<Record<string, unknown>>;
    expect(row).toMatchObject({
      document_text: null,
      extract_version: null,
      ocr_text: null,
      transcript_text: null,
      ai_summary: null,
      ai_summary_at: null,
      ai_tags: null,
      ai_tags_at: null,
      vector_indexed_at: null,
    });

    const [chunks] = t.sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM file_chunks WHERE file_id = 'doc-1'`)
      .all() as Array<{ cnt: number }>;
    expect(chunks?.cnt).toBe(0);
  });
});
