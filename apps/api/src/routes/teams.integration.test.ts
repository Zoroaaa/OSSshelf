/**
 * teams.integration.test.ts
 * 团队路由集成测试：成员信息、资源详情、角色越权边界。
 *
 * 回归点：
 * - 成员列表一次 join 返回邮箱，不再逐成员补查；
 * - 资源列表一次 join 返回文件路径/大小等扁平字段；
 * - 管理员不能把他人提成管理员，也不能修改配额/默认角色（仅 owner 可）；
 * - owner 可以正常添加管理员与修改配额。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import app from './teams';
import { installErrorHandler } from '../middleware/error';
import { apiCall, createTestContext, NOW, type TestContext } from '../test/harness';

installErrorHandler(app);

let t: TestContext;

function seedTeam(teamId: string, ownerId: string, members: Array<{ userId: string; role: string }>) {
  t.run(
    `INSERT INTO teams (id, owner_id, name, description, settings, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    teamId,
    ownerId,
    '产品研发组',
    null,
    '{}',
    NOW,
    NOW
  );
  for (const member of members) {
    t.run(
      `INSERT INTO team_members (id, team_id, user_id, role, added_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      `tm-${teamId}-${member.userId}`,
      teamId,
      member.userId,
      member.role,
      ownerId,
      NOW
    );
  }
}

beforeEach(() => {
  t = createTestContext();
  t.addUser('owner', { name: '所有者' });
  t.addUser('admin', { name: '管理员' });
  t.addUser('member', { name: '成员' });
  t.addUser('target', { name: '新成员' });
  seedTeam('t1', 'owner', [
    { userId: 'owner', role: 'owner' },
    { userId: 'admin', role: 'admin' },
    { userId: 'member', role: 'member' },
  ]);
});

describe('团队信息与成员', () => {
  it('团队列表返回正确的成员数（分组计数）', async () => {
    const token = await t.tokenFor('owner');
    const res = await apiCall(app, t, 'GET', '/', { token });

    expect(res.status).toBe(200);
    const data = res.body.data as { owned: Array<{ id: string; memberCount: number }> };
    expect(data.owned).toEqual([expect.objectContaining({ id: 't1', memberCount: 3 })]);
  });

  it('成员列表包含邮箱，无需逐成员补查', async () => {
    const token = await t.tokenFor('owner');
    const res = await apiCall(app, t, 'GET', '/t1/members', { token });

    expect(res.status).toBe(200);
    const members = res.body.data as Array<{ userId: string; name: string | null; email: string | null }>;
    expect(members).toHaveLength(3);
    expect(members.find((m) => m.userId === 'admin')?.email).toBe('admin@test.dev');
  });
});

describe('团队资源', () => {
  it('资源列表返回文件路径与大小等扁平字段', async () => {
    t.addFile('f1', 'owner', { size: 2048 });
    t.run(
      `INSERT INTO team_resources (id, team_id, file_id, mounted_by, mounted_at)
       VALUES (?, ?, ?, ?, ?)`,
      'tr1',
      't1',
      'f1',
      'owner',
      NOW
    );

    const token = await t.tokenFor('owner');
    const res = await apiCall(app, t, 'GET', '/t1/resources/list', { token });

    expect(res.status).toBe(200);
    const resources = res.body.data as Array<{ fileId: string; filePath: string | null; size: number }>;
    expect(resources).toEqual([
      expect.objectContaining({ fileId: 'f1', filePath: '/f1.txt', size: 2048 }),
    ]);
  });
});

describe('角色越权边界', () => {
  it('管理员不能把其他成员添加为管理员', async () => {
    const token = await t.tokenFor('admin');
    const res = await apiCall(app, t, 'POST', '/t1/members', {
      token,
      body: { userId: 'target', role: 'admin' },
    });

    expect(res.status).toBe(500);
    expect(res.body.error?.message).toContain('所有者');
    const rows = t.sqlite
      .prepare(`SELECT role FROM team_members WHERE team_id = 't1' AND user_id = 'target'`)
      .all();
    expect(rows).toEqual([]);
  });

  it('管理员不能修改存储配额或默认角色', async () => {
    const token = await t.tokenFor('admin');
    const res = await apiCall(app, t, 'PUT', '/t1', {
      token,
      body: { storageQuota: 104857600 },
    });

    expect(res.status).toBe(500);
    expect(res.body.error?.message).toContain('所有者');
  });

  it('所有者可以添加管理员并修改配额', async () => {
    const token = await t.tokenFor('owner');

    const addRes = await apiCall(app, t, 'POST', '/t1/members', {
      token,
      body: { userId: 'target', role: 'admin' },
    });
    expect(addRes.status).toBe(200);

    const updateRes = await apiCall(app, t, 'PUT', '/t1', {
      token,
      body: { storageQuota: 104857600 },
    });
    expect(updateRes.status).toBe(200);

    const rows = t.sqlite
      .prepare(`SELECT role FROM team_members WHERE team_id = 't1' AND user_id = 'target'`)
      .all() as Array<{ role: string }>;
    expect(rows).toEqual([{ role: 'admin' }]);
  });
});
