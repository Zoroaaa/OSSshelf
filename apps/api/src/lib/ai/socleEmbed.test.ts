/**
 * socleEmbed.test.ts — OSSshelf 向量化经 Socle embed 组件执行回归测试
 *
 * 覆盖：
 * - 批量文本经 Workers AI 嵌入返回二维向量；
 * - 空输入不发调用；无 Workers AI 绑定报配置错误；
 * - 带 userId 时预扣配额、成功结算并记账，配额不足时不调用模型。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../types/env';
import type { QuotaDecision, QuotaReservation, QuotaReserveResult } from './usage';

vi.mock('./usage', () => ({
  reserveAiQuota: vi.fn(),
  recordUsage: vi.fn(async () => undefined),
}));

import { createSocleEmbeddingProvider } from './socleEmbed';
import * as usage from './usage';

const MODEL_KEY = '@cf/baai/bge-m3';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Socle 向量化', () => {
  it('批量文本经 Workers AI 嵌入返回二维向量', async () => {
    const run = vi.fn(async () => ({ data: [[0.1, 0.2], [0.3, 0.4]] }));
    const env = { AI: { run } } as unknown as Env;
    const provider = await createSocleEmbeddingProvider(env, MODEL_KEY);

    const vectors = await provider.embed(['第一段', '第二段']);

    expect(vectors).toEqual([[0.1, 0.2], [0.3, 0.4]]);
    expect(run).toHaveBeenCalledTimes(1);
    const [model, input] = run.mock.calls[0] as unknown as [string, { text: string[] }];
    expect(model).toBe(MODEL_KEY);
    expect(input.text).toEqual(['第一段', '第二段']);
  });

  it('空输入不发起模型调用', async () => {
    const run = vi.fn();
    const env = { AI: { run } } as unknown as Env;
    const provider = await createSocleEmbeddingProvider(env, MODEL_KEY);

    expect(await provider.embed([])).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it('缺少 Workers AI 绑定时报配置错误', async () => {
    await expect(createSocleEmbeddingProvider({} as unknown as Env, MODEL_KEY)).rejects.toMatchObject({
      code: 'AI_CONFIG_INVALID',
    });
  });

  it('带 userId 时预扣配额、成功结算并记账', async () => {
    const settle = vi.fn(async () => undefined);
    const release = vi.fn(async () => undefined);
    const decision: QuotaDecision = {
      allowed: true,
      usedTokens: 0,
      tokenLimit: 100_000,
      usedRequests: 0,
      requestLimit: 100,
      minuteRequests: 0,
      minuteLimit: 10,
    };
    const reservation: QuotaReservation = { decision, settle, release };
    const quota: QuotaReserveResult = { allowed: true, decision, reservation };
    vi.mocked(usage.reserveAiQuota).mockResolvedValue(quota);
    const run = vi.fn(async () => ({ data: [[0.1], [0.2]] }));
    const env = { AI: { run } } as unknown as Env;

    const provider = await createSocleEmbeddingProvider(env, MODEL_KEY, { userId: 'user-1', feature: 'embedding' });
    const vectors = await provider.embed(['一', '二']);

    expect(vectors).toHaveLength(2);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    expect(vi.mocked(usage.recordUsage)).toHaveBeenCalledWith(
      env,
      expect.objectContaining({
        userId: 'user-1',
        feature: 'embedding',
        provider: 'workers_ai',
        modelId: MODEL_KEY,
        status: 'completed',
      })
    );
  });

  it('配额不足时不调用模型并抛 AI_RATE_LIMIT', async () => {
    const decision: QuotaDecision = {
      allowed: false,
      reason: 'token_quota',
      usedTokens: 100,
      tokenLimit: 100,
      usedRequests: 1,
      requestLimit: 100,
      minuteRequests: 1,
      minuteLimit: 10,
    };
    vi.mocked(usage.reserveAiQuota).mockResolvedValue({ allowed: false, reason: 'token_quota', decision });
    const run = vi.fn();
    const env = { AI: { run } } as unknown as Env;

    const provider = await createSocleEmbeddingProvider(env, MODEL_KEY, { userId: 'user-1' });
    await expect(provider.embed(['一'])).rejects.toMatchObject({ code: 'AI_RATE_LIMIT' });
    expect(run).not.toHaveBeenCalled();
  });
});
