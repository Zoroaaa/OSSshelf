/**
 * admin.integration.test.ts
 * 管理端路由集成测试：权限门槛与用户列表聚合。
 *
 * 回归点（对应 F-4 的 N+1 改造）：
 * - 非管理员访问返回 403 ADMIN_REQUIRED；
 * - 用户列表的 storageUsed/fileCount/bucketCount 来自聚合查询，
 *   只统计未删除文件、排除文件夹与停用桶。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import app from './admin';
import { installErrorHandler } from '../middleware/error';
import { apiCall, createTestContext, NOW, type TestContext } from '../test/harness';

installErrorHandler(app);

let t: TestContext;

interface AdminUserRow {
  id: string;
  storageUsed: number;
  fileCount: number;
  bucketCount: number;
}

function addBucket(id: string, userId: string, isActive: boolean) {
  t.run(
    `INSERT INTO storage_buckets
      (id, user_id, name, provider, bucket_name, access_key_id, secret_access_key, is_active, created_at, updated_at)
     VALUES (?, ?, ?, 's3', ?, 'ak', 'sk', ?, ?, ?)`,
    id,
    userId,
    id,
    id,
    isActive ? 1 : 0,
    NOW,
    NOW
  );
}

beforeEach(() => {
  t = createTestContext();
  t.addUser('admin', { role: 'admin' });
  t.addUser('u1');
});

describe('权限门槛', () => {
  it('普通用户访问管理端返回 403 ADMIN_REQUIRED', async () => {
    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'GET', '/users', { token });
    expect(res.status).toBe(403);
    expect(res.body.error?.name).toBe('ADMIN_REQUIRED');
  });
});

describe('GET /admin/users 聚合', () => {
  it('按用户聚合存储与桶数量，排除文件夹、已删除文件与停用桶', async () => {
    t.addFile('f1', 'u1', { size: 100 });
    t.addFile('folder', 'u1', { isFolder: true, size: 50 });
    t.addFile('deleted', 'u1', { size: 200, deletedAt: NOW });
    addBucket('b1', 'u1', true);
    addBucket('b2', 'u1', false);

    const token = await t.tokenFor('admin', 'admin');
    const res = await apiCall(app, t, 'GET', '/users', { token });

    expect(res.status).toBe(200);
    const rows = res.body.data as AdminUserRow[];
    const u1 = rows.find((r) => r.id === 'u1');
    if (!u1) throw new Error('缺少 u1 用户');
    expect(u1).toMatchObject({ storageUsed: 100, fileCount: 1, bucketCount: 1 });

    const admin = rows.find((r) => r.id === 'admin');
    if (!admin) throw new Error('缺少 admin 用户');
    expect(admin).toMatchObject({ storageUsed: 0, fileCount: 0, bucketCount: 0 });
  });

  it('查询不存在的用户返回 404 USER_NOT_FOUND', async () => {
    const token = await t.tokenFor('admin', 'admin');
    const res = await apiCall(app, t, 'GET', '/users/ghost', { token });
    expect(res.status).toBe(404);
    expect(res.body.error?.name).toBe('USER_NOT_FOUND');
  });
});

describe('CORS 跨域白名单配置', () => {
  it('默认回退环境变量，管理员可保存规范化来源、校验非法值并重置', async () => {
    const token = await t.tokenFor('admin', 'admin');
    (t.env as { CORS_ORIGINS?: string }).CORS_ORIGINS = 'https://env.example.com';

    let res = await apiCall(app, t, 'GET', '/cors', { token });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      origins: ['https://env.example.com'],
      source: 'env',
      envOrigins: ['https://env.example.com'],
    });

    res = await apiCall(app, t, 'PUT', '/cors', {
      token,
      body: { origins: ['https://app.example.com/', 'https://app.example.com', 'http://localhost:5174'] },
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      origins: ['https://app.example.com', 'http://localhost:5174'],
      source: 'kv',
    });
    expect(JSON.parse(t.kv.store.get('admin:cors_origins') ?? '[]')).toEqual([
      'https://app.example.com',
      'http://localhost:5174',
    ]);

    res = await apiCall(app, t, 'PUT', '/cors', { token, body: { origins: ['https://bad.example.com/path'] } });
    expect(res.status).toBe(400);
    expect(res.body.error?.name).toBe('VALIDATION_ERROR');

    res = await apiCall(app, t, 'DELETE', '/cors', { token });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      origins: ['https://env.example.com'],
      source: 'env',
    });
    expect(t.kv.store.has('admin:cors_origins')).toBe(false);
  });
});
