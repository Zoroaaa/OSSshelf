/**
 * aiOrganize.integration.test.ts
 * AI 文件整理：预览不移动、执行真实移动、可撤销、跨用户隔离。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import app from './ai';
import { installErrorHandler } from '../middleware/error';
import { apiCall, createTestContext, type TestContext } from '../test/harness';

installErrorHandler(app);

let t: TestContext;

function seedFolder(id: string, userId: string, parentId: string | null = null) {
  t.addFile(id, userId, { parentId, isFolder: true });
}

beforeEach(() => {
  t = createTestContext();
  t.addUser('u1');
  t.addUser('u2');

  seedFolder('folder-target', 'u1');
  seedFolder('folder-other', 'u2');

  for (let i = 0; i < 4; i += 1) {
    t.addFile(`img-${i}`, 'u1', { parentId: 'folder-target', mimeType: 'image/png', size: 10 });
  }
  for (let i = 0; i < 3; i += 1) {
    t.addFile(`doc-${i}`, 'u1', { parentId: 'folder-target', mimeType: 'application/pdf', size: 10 });
  }
  // 视频只有 2 个，不足 3 个，应保持原位
  for (let i = 0; i < 2; i += 1) {
    t.addFile(`video-${i}`, 'u1', { parentId: 'folder-target', mimeType: 'video/mp4', size: 10 });
  }
});

describe('POST /ai/organize/preview', () => {
  it('只生成计划，不移动文件', async () => {
    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'POST', '/organize/preview', {
      token,
      body: { scopeFolderId: 'folder-target', strategy: 'mixed' },
    });
    expect(res.status).toBe(200);

    const data = res.body.data as {
      batchId: string;
      scannedCount: number;
      plannedCount: number;
      skippedCount: number;
      targetFolders: Array<{ name: string; count: number }>;
      items: Array<{ fileName: string; targetFolderName: string; confidence: string }>;
    };
    expect(data.scannedCount).toBe(9);
    expect(data.plannedCount).toBe(7);
    expect(data.skippedCount).toBe(2);
    expect(data.targetFolders).toEqual(
      expect.arrayContaining([
        { name: '图片', count: 4 },
        { name: 'PDF', count: 3 },
      ])
    );
    expect(data.items.every((item) => item.targetFolderName !== '视频')).toBe(true);

    const unchanged = t.sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM files WHERE user_id = 'u1' AND parent_id = 'folder-target'`)
      .all()[0] as { cnt: number };
    expect(unchanged.cnt).toBe(9);
  });

  it('目标文件夹不存在或不属于当前用户时返回 404', async () => {
    const token = await t.tokenFor('u2');
    const res = await apiCall(app, t, 'POST', '/organize/preview', {
      token,
      body: { scopeFolderId: 'folder-target', strategy: 'mixed' },
    });
    expect(res.status).toBe(404);
  });

  it('按类型策略也只生成可解释的计划', async () => {
    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'POST', '/organize/preview', {
      token,
      body: { scopeFolderId: 'folder-target', strategy: 'by_type' },
    });
    expect(res.status).toBe(200);
    const data = res.body.data as { items: Array<{ confidence: string }> };
    expect(data.items.every((item) => item.confidence === 'high')).toBe(true);
  });
});

describe('POST /ai/organize/apply + revert', () => {
  it('执行后移动文件，撤销后恢复原位置', async () => {
    const token = await t.tokenFor('u1');
    const preview = await apiCall(app, t, 'POST', '/organize/preview', {
      token,
      body: { scopeFolderId: 'folder-target', strategy: 'mixed' },
    });
    const batchId = (preview.body.data as { batchId: string }).batchId;

    const apply = await apiCall(app, t, 'POST', '/organize/apply', {
      token,
      body: { batchId },
    });
    expect(apply.status).toBe(200);
    const applyData = apply.body.data as { successCount: number; failCount: number; createdFolders: number };
    expect(applyData.successCount).toBe(7);
    expect(applyData.failCount).toBe(0);
    expect(applyData.createdFolders).toBe(2);

    const imgFolder = t.sqlite
      .prepare(`SELECT id FROM files WHERE user_id = 'u1' AND name = '图片' AND is_folder = 1`)
      .all()[0] as { id: string };
    expect(imgFolder?.id).toBeTruthy();

    const movedImages = t.sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM files WHERE parent_id = ? AND mime_type = 'image/png'`)
      .all(imgFolder.id)[0] as { cnt: number };
    expect(movedImages.cnt).toBe(4);

    // 文件不被重命名
    const renamed = t.sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM files WHERE id LIKE 'img-%' AND name <> id || '.txt'`)
      .all()[0] as { cnt: number };
    expect(renamed.cnt).toBe(0);

    const revert = await apiCall(app, t, 'POST', '/organize/revert', { token, body: { batchId } });
    expect(revert.status).toBe(200);
    const revertData = revert.body.data as { successCount: number };
    expect(revertData.successCount).toBe(7);

    const back = t.sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM files WHERE user_id = 'u1' AND parent_id = 'folder-target' AND is_folder = 0`)
      .all()[0] as { cnt: number };
    expect(back.cnt).toBe(9);
  });

  it('同一批次不能重复执行', async () => {
    const token = await t.tokenFor('u1');
    const preview = await apiCall(app, t, 'POST', '/organize/preview', {
      token,
      body: { scopeFolderId: 'folder-target', strategy: 'by_type' },
    });
    const batchId = (preview.body.data as { batchId: string }).batchId;

    const first = await apiCall(app, t, 'POST', '/organize/apply', { token, body: { batchId } });
    expect(first.status).toBe(200);

    const second = await apiCall(app, t, 'POST', '/organize/apply', { token, body: { batchId } });
    expect(second.status).toBe(400);
    expect(second.body.error?.name).toBe('VALIDATION_ERROR');
  });

  it('其他用户无法执行该批次', async () => {
    const token = await t.tokenFor('u1');
    const preview = await apiCall(app, t, 'POST', '/organize/preview', {
      token,
      body: { scopeFolderId: 'folder-target', strategy: 'by_type' },
    });
    const batchId = (preview.body.data as { batchId: string }).batchId;

    const otherToken = await t.tokenFor('u2');
    const res = await apiCall(app, t, 'POST', '/organize/apply', { token: otherToken, body: { batchId } });
    expect(res.status).toBe(404);
  });
});
