/**
 * auth.integration.test.ts
 * 认证路由集成测试：注册、登录、会话校验、登出。
 *
 * 回归点：
 * - 首个注册用户必须是 admin 且免邮箱验证；
 * - 错误密码返回 401 WRONG_PASSWORD，而不是 500；
 * - 缺少/伪造/已登出的令牌必须返回统一错误码。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import app from './auth';
import { installErrorHandler } from '../middleware/error';
import { hashPassword } from '../lib/crypto';
import { apiCall, createTestContext, type TestContext } from '../test/harness';

installErrorHandler(app);

let t: TestContext;

beforeEach(() => {
  t = createTestContext();
});

describe('POST /auth/register', () => {
  it('首个用户注册为 admin，直接签发可用会话', async () => {
    const res = await apiCall(app, t, 'POST', '/register', {
      body: { email: 'owner@test.dev', password: 'secret123' },
    });

    expect(res.status).toBe(200);
    const data = res.body.data as { user: { role: string; emailVerified: boolean }; token: string };
    expect(data.user).toMatchObject({ role: 'admin', emailVerified: true });
    expect(t.kv.store.has(`session:${data.token}`)).toBe(true);

    const me = await apiCall(app, t, 'GET', '/me', { token: data.token });
    expect(me.status).toBe(200);
    expect((me.body.data as { email: string }).email).toBe('owner@test.dev');
  });

  it('邮箱格式非法返回 400 VALIDATION_ERROR', async () => {
    const res = await apiCall(app, t, 'POST', '/register', {
      body: { email: 'not-an-email', password: 'secret123' },
    });
    expect(res.status).toBe(400);
    expect(res.body.error?.name).toBe('VALIDATION_ERROR');
  });

  it('邮箱已注册返回 409 EMAIL_ALREADY_REGISTERED', async () => {
    t.addUser('u1');
    const res = await apiCall(app, t, 'POST', '/register', {
      body: { email: 'u1@test.dev', password: 'secret123' },
    });
    expect(res.status).toBe(409);
    expect(res.body.error?.name).toBe('EMAIL_ALREADY_REGISTERED');
  });
});

describe('POST /auth/login', () => {
  it('密码正确时返回令牌，并能访问 /me', async () => {
    t.addUser('u1', { passwordHash: await hashPassword('secret123') });

    const res = await apiCall(app, t, 'POST', '/login', {
      body: { email: 'u1@test.dev', password: 'secret123' },
    });
    expect(res.status).toBe(200);

    const data = res.body.data as { token: string; user: { id: string } };
    const me = await apiCall(app, t, 'GET', '/me', { token: data.token });
    expect(me.status).toBe(200);
    expect((me.body.data as { id: string }).id).toBe('u1');
  });

  it('密码错误返回 401 WRONG_PASSWORD', async () => {
    t.addUser('u1', { passwordHash: await hashPassword('secret123') });

    const res = await apiCall(app, t, 'POST', '/login', {
      body: { email: 'u1@test.dev', password: 'wrong-password' },
    });
    expect(res.status).toBe(401);
    expect(res.body.error?.name).toBe('WRONG_PASSWORD');
  });
});

describe('会话校验', () => {
  it('未携带令牌返回 401 UNAUTHORIZED', async () => {
    const res = await apiCall(app, t, 'GET', '/me');
    expect(res.status).toBe(401);
    expect(res.body.error?.name).toBe('UNAUTHORIZED');
  });

  it('伪造令牌返回 401 TOKEN_INVALID', async () => {
    const res = await apiCall(app, t, 'GET', '/me', { token: 'a.b.c' });
    expect(res.status).toBe(401);
    expect(res.body.error?.name).toBe('TOKEN_INVALID');
  });

  it('登出后原令牌失效（会话已删除）', async () => {
    t.addUser('u1');
    const token = await t.tokenFor('u1');

    const logout = await apiCall(app, t, 'POST', '/logout', { token });
    expect(logout.status).toBe(200);

    const me = await apiCall(app, t, 'GET', '/me', { token });
    expect(me.status).toBe(401);
    expect(me.body.error?.name).toBe('SESSION_EXPIRED');
  });
});
