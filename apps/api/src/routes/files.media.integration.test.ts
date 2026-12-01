/**
 * files.media.integration.test.ts
 * 媒体库接口：类型过滤、仅本人可见、软删除排除、分页与搜索。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import app from './files';
import { installErrorHandler } from '../middleware/error';
import { apiCall, createTestContext, NOW, type TestContext } from '../test/harness';

installErrorHandler(app);

let t: TestContext;

interface MediaRow {
  id: string;
}

const list = async (query: string, userId = 'u1') => {
  const token = await t.tokenFor(userId);
  return apiCall(app, t, 'GET', `/media${query}`, { token });
};

const ids = (body: { data?: unknown }) => ((body.data ?? []) as MediaRow[]).map((f) => f.id).sort();

beforeEach(() => {
  t = createTestContext();
  t.addUser('u1');
  t.addUser('u2');
});

describe('GET /files/media 类型过滤', () => {
  it('相册只返回本人的图片，排除视频/文件夹/软删除/他人文件', async () => {
    t.addFile('photo', 'u1', { mimeType: 'image/png' });
    t.addFile('clip', 'u1', { mimeType: 'video/mp4' });
    t.addFile('album-folder', 'u1', { isFolder: true });
    t.addFile('deleted-photo', 'u1', { mimeType: 'image/jpeg', deletedAt: NOW });
    t.addFile('other-photo', 'u2', { mimeType: 'image/jpeg' });

    const res = await list('?type=image');
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual(['photo']);
  });

  it('视频与音频按 MIME 前缀过滤', async () => {
    t.addFile('v1', 'u1', { mimeType: 'video/mp4' });
    t.addFile('v2', 'u1', { mimeType: 'video/webm' });
    t.addFile('a1', 'u1', { mimeType: 'audio/mpeg' });
    t.addFile('a2', 'u1', { mimeType: 'audio/flac' });
    t.addFile('img', 'u1', { mimeType: 'image/png' });

    expect(ids((await list('?type=video')).body)).toEqual(['v1', 'v2']);
    expect(ids((await list('?type=audio')).body)).toEqual(['a1', 'a2']);
  });

  it('文档同时覆盖 MIME 与扩展名兜底，大小写不敏感', async () => {
    t.addFile('pdf', 'u1', { mimeType: 'application/pdf' });
    t.addFile('doc-no-mime', 'u1', { mimeType: null });
    t.run(`UPDATE files SET name = 'report.DOCX', mime_type = NULL WHERE id = 'doc-no-mime'`);
    t.addFile('code', 'u1', { mimeType: null });
    t.run(`UPDATE files SET name = 'main.ts', mime_type = NULL WHERE id = 'code'`);

    const res = await list('?type=document');
    expect(ids(res.body)).toEqual(['doc-no-mime', 'pdf']);
  });

  it('未知类型返回参数错误', async () => {
    const res = await list('?type=archive');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('未登录不可访问', async () => {
    const res = await apiCall(app, t, 'GET', '/media?type=image');
    expect(res.status).toBe(401);
  });
});

describe('GET /files/media 分页与搜索', () => {
  it('返回稳定分页元数据', async () => {
    for (let i = 0; i < 5; i++) t.addFile(`p${i}`, 'u1', { mimeType: 'image/jpeg' });

    const page1 = await list('?type=image&page=1&limit=2');
    expect(page1.body.pagination).toMatchObject({ page: 1, limit: 2, total: 5, totalPages: 3 });
    expect((page1.body.data as MediaRow[]).length).toBe(2);

    const page3 = await list('?type=image&page=3&limit=2');
    expect((page3.body.data as MediaRow[]).length).toBe(1);
  });

  it('按文件名搜索，并转义 LIKE 通配符', async () => {
    t.addFile('a', 'u1', { mimeType: 'image/png' });
    t.run(`UPDATE files SET name = 'summer.jpg' WHERE id = 'a'`);
    t.addFile('b', 'u1', { mimeType: 'image/png' });
    t.run(`UPDATE files SET name = 'winter.jpg' WHERE id = 'b'`);

    expect(ids((await list('?type=image&search=summer')).body)).toEqual(['a']);
    expect(ids((await list('?type=image&search=%25')).body)).toEqual([]);
  });
});

describe('GET /files/:id/preview Range 播放', () => {
  const CONTENT = new Uint8Array(1000).map((_, i) => i % 256);

  const mockR2 = () => {
    (t.env as unknown as { FILES: unknown }).FILES = {
      get: async (_key: string, options?: { range?: { offset: number; length: number } }) => {
        const range = options?.range;
        const bytes = range ? CONTENT.slice(range.offset, range.offset + range.length) : CONTENT;
        return { body: new Response(bytes).body };
      },
    };
  };

  const preview = async (range?: string) => {
    const token = await t.tokenFor('u1');
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (range) headers.Range = range;
    return app.request('/f1/preview', { headers }, t.env, t.ctx);
  };

  beforeEach(() => {
    t.addFile('f1', 'u1', { size: 1000, mimeType: 'video/mp4' });
    mockR2();
  });

  it('无 Range 时返回完整内容与 Accept-Ranges', async () => {
    const res = await preview();
    expect(res.status).toBe(200);
    expect(res.headers.get('Accept-Ranges')).toBe('bytes');
    expect(res.headers.get('Content-Length')).toBe('1000');
    expect((await res.arrayBuffer()).byteLength).toBe(1000);
  });

  it('闭区间返回 206、Content-Range 与正确字节数', async () => {
    const res = await preview('bytes=100-199');
    expect(res.status).toBe(206);
    expect(res.headers.get('Content-Range')).toBe('bytes 100-199/1000');
    expect(res.headers.get('Content-Length')).toBe('100');
    expect(res.headers.get('Accept-Ranges')).toBe('bytes');
    expect((await res.arrayBuffer()).byteLength).toBe(100);
  });

  it('开放区间与后缀区间可用', async () => {
    const openEnded = await preview('bytes=900-');
    expect(openEnded.status).toBe(206);
    expect(openEnded.headers.get('Content-Range')).toBe('bytes 900-999/1000');

    const suffix = await preview('bytes=-100');
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get('Content-Range')).toBe('bytes 900-999/1000');
  });

  it('越界返回 416 与 bytes */size', async () => {
    const res = await preview('bytes=2000-');
    expect(res.status).toBe(416);
    expect(res.headers.get('Content-Range')).toBe('bytes */1000');
  });
});
