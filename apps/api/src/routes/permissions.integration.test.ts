/**
 * permissions.integration.test.ts
 * 文件权限路由集成测试：授权、撤销、申请与审批。
 *
 * 回归点：
 * - 只有文件所有者能授权/审批；
 * - 授权后写入 file_permissions，撤销后删除；
 * - 缺少目标用户等参数返回 400，而不是 500。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import app from './permissions';
import { installErrorHandler } from '../middleware/error';
import { apiCall, createTestContext, type TestContext } from '../test/harness';

installErrorHandler(app);

let t: TestContext;

beforeEach(() => {
  t = createTestContext();
  t.addUser('owner');
  t.addUser('grantee');
});

describe('POST /permissions/grant', () => {
  it('所有者授予读权限后写入授权记录', async () => {
    t.addFile('f1', 'owner');
    const token = await t.tokenFor('owner');

    const res = await apiCall(app, t, 'POST', '/grant', {
      token,
      body: { fileId: 'f1', userId: 'grantee', permission: 'read', subjectType: 'user' },
    });
    await t.settle();

    expect(res.status).toBe(200);
    const rows = t.sqlite
      .prepare(`SELECT file_id, user_id, permission FROM file_permissions`)
      .all() as Array<{ file_id: string; user_id: string; permission: string }>;
    expect(rows).toEqual([{ file_id: 'f1', user_id: 'grantee', permission: 'read' }]);
  });

  it('subjectType=user 但缺少 userId 返回 400 VALIDATION_ERROR', async () => {
    t.addFile('f1', 'owner');
    const token = await t.tokenFor('owner');

    const res = await apiCall(app, t, 'POST', '/grant', {
      token,
      body: { fileId: 'f1', permission: 'read', subjectType: 'user' },
    });
    expect(res.status).toBe(400);
    expect(res.body.error?.name).toBe('VALIDATION_ERROR');
  });

  it('对他人文件授权返回 404 FILE_NOT_FOUND', async () => {
    t.addFile('f1', 'owner');
    const token = await t.tokenFor('grantee');

    const res = await apiCall(app, t, 'POST', '/grant', {
      token,
      body: { fileId: 'f1', userId: 'owner', permission: 'read', subjectType: 'user' },
    });
    expect(res.status).toBe(404);
    expect(res.body.error?.name).toBe('FILE_NOT_FOUND');
  });
});

describe('POST /permissions/revoke', () => {
  it('撤销后授权记录被删除', async () => {
    t.addFile('f1', 'owner');
    const ownerToken = await t.tokenFor('owner');

    await apiCall(app, t, 'POST', '/grant', {
      token: ownerToken,
      body: { fileId: 'f1', userId: 'grantee', permission: 'read', subjectType: 'user' },
    });
    await t.settle();

    const res = await apiCall(app, t, 'POST', '/revoke', {
      token: ownerToken,
      body: { fileId: 'f1', userId: 'grantee' },
    });
    await t.settle();

    expect(res.status).toBe(200);
    expect(t.sqlite.prepare(`SELECT id FROM file_permissions`).all()).toEqual([]);
  });
});

describe('权限申请与审批', () => {
  it('非所有者提交申请，所有者审批后生成授权', async () => {
    t.addFile('f1', 'owner');
    const granteeToken = await t.tokenFor('grantee');

    const created = await apiCall(app, t, 'POST', '/requests', {
      token: granteeToken,
      body: { fileId: 'f1', requestedPermission: 'read', reason: '需要查看' },
    });
    expect(created.status).toBe(200);
    const requestId = (created.body.data as { requestId: string }).requestId;
    expect(requestId).toBeTruthy();

    const ownerToken = await t.tokenFor('owner');
    const reviewed = await apiCall(app, t, 'PUT', `/requests/${requestId}/review`, {
      token: ownerToken,
      body: { action: 'approve' },
    });
    await t.settle();

    expect(reviewed.status).toBe(200);
    const rows = t.sqlite
      .prepare(`SELECT user_id, file_id FROM file_permissions`)
      .all() as Array<{ user_id: string; file_id: string }>;
    expect(rows).toEqual([{ user_id: 'grantee', file_id: 'f1' }]);
  });
});
