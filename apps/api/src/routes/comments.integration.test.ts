/**
 * comments.integration.test.ts
 * 文件评论路由集成测试：权限、回复层级、解决与删除。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import app from './comments';
import { installErrorHandler } from '../middleware/error';
import { apiCall, createTestContext, NOW, type TestContext } from '../test/harness';

installErrorHandler(app);

let t: TestContext;

interface CommentBody {
  id: string;
  body: string;
  userId: string;
  parentId: string | null;
  resolvedAt: string | null;
}

function grantRead(fileId: string, userId: string) {
  t.run(
    `INSERT INTO file_permissions (id, file_id, user_id, permission, granted_by, subject_type, created_at, updated_at)
     VALUES (?, ?, ?, 'read', 'owner', 'user', ?, ?)`,
    `perm-${fileId}-${userId}`,
    fileId,
    userId,
    NOW,
    NOW
  );
}

beforeEach(() => {
  t = createTestContext();
  t.addUser('owner');
  t.addUser('reader');
  t.addUser('stranger');
  t.addFile('f1', 'owner');
});

const list = async (token: string) => apiCall(app, t, 'GET', '/?fileId=f1', { token });
const create = async (token: string, body: string, parentId?: string) =>
  apiCall(app, t, 'POST', '/', { token, body: { fileId: 'f1', body, parentId } });

describe('评论权限', () => {
  it('文件所有者可发表并读取评论', async () => {
    const token = await t.tokenFor('owner');
    const created = await create(token, '第一条评论');
    expect(created.status).toBe(200);
    expect((created.body.data as CommentBody).body).toBe('第一条评论');

    const res = await list(token);
    expect(res.status).toBe(200);
    expect((res.body.data as CommentBody[]).map((c) => c.body)).toEqual(['第一条评论']);
  });

  it('无权限用户不能读取或发表评论', async () => {
    const token = await t.tokenFor('stranger');
    expect((await list(token)).status).toBe(403);
    expect((await create(token, '越权评论')).status).toBe(403);
  });

  it('被授予读权限的用户可以评论', async () => {
    grantRead('f1', 'reader');
    const token = await t.tokenFor('reader');
    const res = await create(token, '协作评论');
    expect(res.status).toBe(200);
    expect((res.body.data as CommentBody).userId).toBe('reader');
  });
});

describe('回复与状态', () => {
  it('允许一层回复，拒绝回复的回复', async () => {
    grantRead('f1', 'reader');
    const ownerToken = await t.tokenFor('owner');
    const readerToken = await t.tokenFor('reader');

    const root = (await create(ownerToken, '根评论')).body.data as CommentBody;
    const reply = await create(readerToken, '回复根评论', root.id);
    expect(reply.status).toBe(200);

    const replyId = (reply.body.data as CommentBody).id;
    const nested = await create(ownerToken, '回复的回复', replyId);
    expect(nested.status).toBe(400);
    expect(nested.body.error?.name).toBe('VALIDATION_ERROR');
  });

  it('作者可标记解决；他人无权限操作', async () => {
    grantRead('f1', 'reader');
    const ownerToken = await t.tokenFor('owner');
    const readerToken = await t.tokenFor('reader');
    const comment = (await create(ownerToken, '待解决')).body.data as CommentBody;

    const denied = await apiCall(app, t, 'PATCH', `/${comment.id}/resolve`, {
      token: readerToken,
      body: { resolved: true },
    });
    expect(denied.status).toBe(403);

    const resolved = await apiCall(app, t, 'PATCH', `/${comment.id}/resolve`, {
      token: ownerToken,
      body: { resolved: true },
    });
    expect(resolved.status).toBe(200);
    expect((resolved.body.data as { resolvedAt: string | null }).resolvedAt).toBeTruthy();
  });

  it('作者可删除自己的评论，删除后列表为空', async () => {
    grantRead('f1', 'reader');
    const readerToken = await t.tokenFor('reader');
    const comment = (await create(readerToken, '稍后删除')).body.data as CommentBody;

    const deleted = await apiCall(app, t, 'DELETE', `/${comment.id}`, { token: readerToken });
    expect(deleted.status).toBe(200);
    expect((await list(readerToken)).body.data).toEqual([]);
  });
});
