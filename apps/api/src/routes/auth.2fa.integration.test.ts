/**
 * auth.2fa.integration.test.ts
 * TOTP 两步验证集成测试：启用、二次校验、恢复码、关闭。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import app from './auth';
import { installErrorHandler } from '../middleware/error';
import { hashPassword } from '../lib/crypto';
import { generateTotpCode } from '../lib/totp';
import { apiCall, createTestContext, type TestContext } from '../test/harness';

installErrorHandler(app);

let t: TestContext;
const PASSWORD = 'secret123';

const login = async () => {
  const res = await apiCall(app, t, 'POST', '/login', {
    body: { email: 'u1@test.dev', password: PASSWORD },
  });
  return { status: res.status, data: res.body.data as { requires2FA?: boolean; tempToken?: string; token?: string } };
};

/** 登录并取出正式会话令牌（2FA 关闭状态下） */
const loginToken = async () => {
  const res = await apiCall(app, t, 'POST', '/login', {
    body: { email: 'u1@test.dev', password: PASSWORD },
  });
  return (res.body.data as { token: string }).token;
};

const enableTotp = async (token: string) => {
  const setup = await apiCall(app, t, 'POST', '/2fa/setup', { token });
  if (setup.status !== 200) throw new Error(`setup failed: ${setup.status} ${JSON.stringify(setup.body)}`);
  const secret = (setup.body.data as { secret: string }).secret;
  const enabled = await apiCall(app, t, 'POST', '/2fa/enable', {
    token,
    body: { code: await generateTotpCode(secret) },
  });
  return { secret, enabled };
};

beforeEach(async () => {
  t = createTestContext();
  t.addUser('u1', { passwordHash: await hashPassword(PASSWORD) });
});

describe('启用与登录二次校验', () => {
  it('启用后登录只返回临时凭证，正确 TOTP 才签发会话', async () => {
    const token = await loginToken();
    const { secret, enabled } = await enableTotp(token);
    expect(enabled.status).toBe(200);
    expect((enabled.body.data as { recoveryCodes: string[] }).recoveryCodes).toHaveLength(10);

    const second = await login();
    expect(second.data.requires2FA).toBe(true);
    expect(second.data.token).toBeUndefined();

    const verified = await apiCall(app, t, 'POST', '/2fa/verify', {
      body: { tempToken: second.data.tempToken, code: await generateTotpCode(secret) },
    });
    expect(verified.status).toBe(200);
    const realToken = (verified.body.data as { token: string }).token;

    const me = await apiCall(app, t, 'GET', '/me', { token: realToken });
    expect(me.status).toBe(200);
  });

  it('TOTP 错误返回 401 TOTP_INVALID，临时凭证仍可重试', async () => {
    const token = await loginToken();
    const { secret } = await enableTotp(token);

    const second = await login();
    const wrong = await apiCall(app, t, 'POST', '/2fa/verify', {
      body: { tempToken: second.data.tempToken, code: '000000' },
    });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error?.name).toBe('TOTP_INVALID');

    const right = await apiCall(app, t, 'POST', '/2fa/verify', {
      body: { tempToken: second.data.tempToken, code: await generateTotpCode(secret) },
    });
    expect(right.status).toBe(200);
  });
});

describe('恢复码', () => {
  it('恢复码可用一次，重复使用被拒绝', async () => {
    const token = await loginToken();
    const { enabled } = await enableTotp(token);
    const [recoveryCode] = (enabled.body.data as { recoveryCodes: string[] }).recoveryCodes;

    const first = await login();
    const used = await apiCall(app, t, 'POST', '/2fa/verify', {
      body: { tempToken: first.data.tempToken, code: recoveryCode },
    });
    expect(used.status).toBe(200);

    const second = await login();
    const reuse = await apiCall(app, t, 'POST', '/2fa/verify', {
      body: { tempToken: second.data.tempToken, code: recoveryCode },
    });
    expect(reuse.status).toBe(401);
    expect(reuse.body.error?.name).toBe('TOTP_INVALID');
  });
});

describe('关闭两步验证', () => {
  it('密码错误拒绝关闭，密码正确后恢复单因子登录', async () => {
    const token = await loginToken();
    await enableTotp(token);

    const wrong = await apiCall(app, t, 'POST', '/2fa/disable', {
      token,
      body: { password: 'wrong-password' },
    });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error?.name).toBe('WRONG_PASSWORD');

    const disabled = await apiCall(app, t, 'POST', '/2fa/disable', {
      token,
      body: { password: PASSWORD },
    });
    expect(disabled.status).toBe(200);

    const after = await login();
    expect(after.data.requires2FA).toBeUndefined();
    expect(after.data.token).toBeTruthy();
  });
});
