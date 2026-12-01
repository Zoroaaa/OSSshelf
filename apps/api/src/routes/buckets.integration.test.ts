/**
 * buckets.integration.test.ts
 * 存储桶巡检路由（N-6）：鉴权与空桶场景不触发任何外部网络调用。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import app from './buckets';
import { installErrorHandler } from '../middleware/error';
import { apiCall, createTestContext, type TestContext } from '../test/harness';

installErrorHandler(app);

let t: TestContext;

beforeEach(() => {
  t = createTestContext();
  t.addUser('u1');
});

describe('POST /buckets/health-check', () => {
  it('未登录返回 401', async () => {
    const res = await apiCall(app, t, 'POST', '/health-check');
    expect(res.status).toBe(401);
  });

  it('没有启用的存储桶时返回 checked=0，healthy=0', async () => {
    const token = await t.tokenFor('u1');
    const res = await apiCall(app, t, 'POST', '/health-check', { token });

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ checked: 0, healthy: 0, items: [] });
  });
});
