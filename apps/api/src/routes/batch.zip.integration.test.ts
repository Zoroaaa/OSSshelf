/**
 * batch.zip.integration.test.ts — 批量 ZIP 下载回归测试
 *
 * 回归点：
 * - 选中文件夹必须递归展开并保留目录结构，不能只返回空壳 ZIP；
 * - 公开下载端点只认短时签名票据，不依赖 Authorization 头；
 * - 空选/无权限/伪造票据都必须返回明确 4xx。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@osshelf/shared';
import app from './batch';
import { installErrorHandler } from '../middleware/error';
import { apiCall, createTestContext, NOW, type TestContext } from '../test/harness';

installErrorHandler(app);

let t: TestContext;
const objects = new Map<string, string>();

const encoder = new TextEncoder();

function addFolder(id: string, userId: string, name: string, parentId: string | null, path: string) {
  t.run(
    `INSERT INTO files (id, user_id, parent_id, name, path, size, r2_key, is_folder, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, 1, ?, ?)`,
    id,
    userId,
    parentId,
    name,
    path,
    `key-${id}`,
    NOW,
    NOW
  );
  return id;
}

function addStoredFile(
  id: string,
  userId: string,
  opts: { name: string; parentId?: string | null; path: string; content: string }
) {
  objects.set(`key-${id}`, opts.content);
  t.run(
    `INSERT INTO files (id, user_id, parent_id, name, path, size, r2_key, mime_type, is_folder, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'text/plain', 0, ?, ?)`,
    id,
    userId,
    opts.parentId ?? null,
    opts.name,
    opts.path,
    encoder.encode(opts.content).length,
    `key-${id}`,
    NOW,
    NOW
  );
  return id;
}

async function requestZip(path: string, token?: string) {
  const res = await app.request(
    path,
    { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    t.env,
    t.ctx
  );
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { res, bytes, text: new TextDecoder().decode(bytes) };
}

beforeEach(() => {
  objects.clear();
  t = createTestContext();
  t.addUser('u1');
  t.addUser('u2');
  (t.env as unknown as { FILES?: unknown }).FILES = {
    get: async (key: string) => {
      const content = objects.get(key);
      if (content === undefined) return null;
      const bytes = encoder.encode(content);
      return {
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      };
    },
  };
});

describe('批量 ZIP：文件夹递归展开', () => {
  beforeEach(() => {
    addFolder('folder-a', 'u1', '相册', null, '/相册');
    addFolder('sub', 'u1', '子目录', 'folder-a', '/相册/子目录');
    addStoredFile('f1', 'u1', { name: 'a.txt', parentId: 'folder-a', path: '/相册/a.txt', content: 'AAA' });
    addStoredFile('f2', 'u1', { name: 'b.txt', parentId: 'sub', path: '/相册/子目录/b.txt', content: 'BBB' });
  });

  it('票据下载返回完整目录结构，不再只有空壳', async () => {
    const token = await t.tokenFor('u1');
    const ticketRes = await apiCall(app, t, 'POST', '/zip/ticket', { token, body: { fileIds: ['folder-a'] } });
    expect(ticketRes.status).toBe(200);
    const ticket = (ticketRes.body.data as { ticket: string }).ticket;
    expect(ticket).toBeTruthy();

    const { res, text } = await requestZip(`/zip/download?ticket=${encodeURIComponent(ticket)}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/zip');
    expect(text).toContain('相册/a.txt');
    expect(text).toContain('相册/子目录/b.txt');
    expect(text).toContain('AAA');
    expect(text).toContain('BBB');
  });

  it('旧 POST /zip 同样展开文件夹（API 兼容）', async () => {
    const token = await t.tokenFor('u1');
    const res = await app.request(
      '/zip',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ fileIds: ['folder-a'], zipName: '相册' }),
      },
      t.env,
      t.ctx
    );
    expect(res.status).toBe(200);
    const text = new TextDecoder().decode(new Uint8Array(await res.arrayBuffer()));
    expect(text).toContain('相册/a.txt');
    expect(text).toContain('相册/子目录/b.txt');
  });

  it('同时勾选文件夹与其中文件时同一文件只写入一次', async () => {
    const token = await t.tokenFor('u1');
    const ticketRes = await apiCall(app, t, 'POST', '/zip/ticket', {
      token,
      body: { fileIds: ['folder-a', 'f1'] },
    });
    expect(ticketRes.status).toBe(200);
    const ticket = (ticketRes.body.data as { ticket: string }).ticket;
    const { text } = await requestZip(`/zip/download?ticket=${encodeURIComponent(ticket)}`);
    expect(text.match(/AAA/g)?.length).toBe(1);
  });

  it('顶层重名自动追加后缀，避免解压时互相覆盖', async () => {
    addFolder('other', 'u1', '其它', null, '/其它');
    addStoredFile('n1', 'u1', { name: 'note.txt', parentId: 'folder-a', path: '/相册/note.txt', content: 'N1' });
    addStoredFile('n2', 'u1', { name: 'note.txt', parentId: 'other', path: '/其它/note.txt', content: 'N2' });

    const token = await t.tokenFor('u1');
    const ticketRes = await apiCall(app, t, 'POST', '/zip/ticket', { token, body: { fileIds: ['n1', 'n2'] } });
    expect(ticketRes.status).toBe(200);
    const ticket = (ticketRes.body.data as { ticket: string }).ticket;
    const { text } = await requestZip(`/zip/download?ticket=${encodeURIComponent(ticket)}`);
    expect(text).toContain('note.txt');
    expect(text).toContain('note (1).txt');
  });

  it('只选空文件夹时直接报错，不返回空 ZIP', async () => {
    addFolder('empty', 'u1', '空目录', null, '/空目录');
    const token = await t.tokenFor('u1');
    const ticketRes = await apiCall(app, t, 'POST', '/zip/ticket', { token, body: { fileIds: ['empty'] } });
    expect(ticketRes.status).toBe(400);
    expect(ticketRes.body.error?.code).toBe(ERROR_CODES.VALIDATION_ERROR.code);
  });
});

describe('批量 ZIP：票据校验', () => {
  it('无权限文件返回 403，不签发下载票据', async () => {
    addStoredFile('u2-file', 'u2', { name: 'secret.txt', path: '/secret.txt', content: 'SECRET' });
    const token = await t.tokenFor('u1');
    const ticketRes = await apiCall(app, t, 'POST', '/zip/ticket', { token, body: { fileIds: ['u2-file'] } });
    expect(ticketRes.status).toBe(403);
    expect(ticketRes.body.error?.code).toBe(ERROR_CODES.FILE_ACCESS_DENIED.code);
  });

  it('缺少或伪造票据返回 400，且不需要绕过认证即可拦截', async () => {
    const missing = await requestZip('/zip/download');
    expect(missing.res.status).toBe(400);

    const forged = await requestZip('/zip/download?ticket=forged.signature');
    expect(forged.res.status).toBe(400);
    expect(forged.text).toContain('下载链接已失效');
  });
});
