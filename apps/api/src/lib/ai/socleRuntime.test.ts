/**
 * socleRuntime.test.ts — OSSshelf Socle 组件运行时适配回归测试
 *
 * 覆盖：
 * - 内核 / 组件失败到业务 AiError 的映射（含直接内核 DEADLINE_EXCEEDED）；
 * - 单配置目标构造（Workers / OpenAI 兼容 / Anthropic、思考参数与缺省校验）；
 * - runOsshelfChatComponent 降级后取实际模型、用量求和、配额结算 / 释放与记账口径。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../types/env';
import type { QuotaDecision, QuotaReservation, QuotaReserveResult } from './usage';
import type { ModelConfig } from './types';

vi.mock('./modelRuntime', () => ({
  resolveSocleModelConfig: vi.fn(),
  resolveSocleModelApiKey: vi.fn(async (_env: unknown, config: { apiKeyEncrypted?: string }) =>
    config.apiKeyEncrypted
  ),
  resolveSocleRequestSettings: vi.fn(async () => ({ maxRetries: 0, timeoutMs: 5000, thinkingBudget: 2048 })),
  resolveSocleVisionTimeoutMs: vi.fn(async () => 8000),
  resolveFallbackModelIds: vi.fn(async () => []),
}));

vi.mock('./usage', () => ({
  reserveAiQuota: vi.fn(),
  recordUsage: vi.fn(async () => undefined),
}));

import { OSSSHELF_COMPONENTS } from './ossshelfComponents';
import * as modelRuntime from './modelRuntime';
import {
  buildSocleTarget,
  buildSocleThinking,
  completeText,
  mapComponentFailure,
  runOsshelfChatComponent,
} from './socleRuntime';
import * as usage from './usage';

function baseConfig(overrides: Partial<ModelConfig> = {}): ModelConfig {
  return {
    id: 'primary-model',
    userId: 'user-1',
    name: '主模型',
    provider: 'workers_ai',
    modelId: '@cf/meta/llama-3-8b-instruct',
    isActive: true,
    capabilities: ['chat'],
    temperature: 0.5,
    configJson: {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function quotaAllowed(settle = vi.fn(async () => undefined), release = vi.fn(async () => undefined)) {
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
  const result: QuotaReserveResult = { allowed: true, decision, reservation };
  return { result, settle, release };
}

const captionInput = { image: 'data:image/png;base64,AAAA' };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(modelRuntime.resolveSocleRequestSettings).mockResolvedValue({
    maxRetries: 0,
    timeoutMs: 5000,
    thinkingBudget: 2048,
  });
  vi.mocked(modelRuntime.resolveFallbackModelIds).mockResolvedValue([]);
  vi.mocked(modelRuntime.resolveSocleModelApiKey).mockImplementation(async (_env, config) => config.apiKeyEncrypted);
});

describe('mapComponentFailure', () => {
  it('直接内核超时与组件包装超时都映射为 AI_TIMEOUT', () => {
    expect(mapComponentFailure({ code: 'DEADLINE_EXCEEDED', message: '超时' }).code).toBe('AI_TIMEOUT');
    expect(
      mapComponentFailure({ code: 'INVOCATION_FAILED', cause: 'DEADLINE_EXCEEDED', message: '超时' }).code
    ).toBe('AI_TIMEOUT');
    expect(mapComponentFailure({ code: 'MODEL_ERROR', cause: 'TIMEOUT', message: 'timeout' }).code).toBe(
      'AI_TIMEOUT'
    );
  });

  it('鉴权 / 限流 / 配置错误按内核 cause 映射', () => {
    expect(mapComponentFailure({ code: 'MODEL_ERROR', cause: 'AUTH', message: 'HTTP 401' }).code).toBe(
      'AI_UNAUTHORIZED'
    );
    expect(mapComponentFailure({ code: 'MODEL_ERROR', cause: 'RATE_LIMIT', message: 'HTTP 429' }).code).toBe(
      'AI_RATE_LIMIT'
    );
    expect(mapComponentFailure({ code: 'MODEL_ERROR', cause: 'CONFIG', message: '缺少配置' }).code).toBe(
      'AI_CONFIG_INVALID'
    );
  });

  it('未知失败与缺失 failure 回落 AI_UPSTREAM_ERROR', () => {
    expect(mapComponentFailure({ code: 'MODEL_ERROR', message: 'upstream exploded' }).code).toBe(
      'AI_UPSTREAM_ERROR'
    );
    expect(mapComponentFailure(undefined).code).toBe('AI_UPSTREAM_ERROR');
  });
});

describe('buildSocleThinking', () => {
  const thinkingModel = baseConfig({
    supportsThinking: true,
    thinkingParamFormat: 'boolean',
    thinkingParamName: 'enable_thinking',
    thinkingEnabledValue: 'true',
    thinkingDisabledValue: 'false',
  });

  it('未声明思考参数时返回 undefined', () => {
    expect(buildSocleThinking(baseConfig(), 'chat', 2048)).toBeUndefined();
  });

  it('聊天功能启用思考并按模型参数映射 enabled 值', () => {
    const policy = buildSocleThinking(thinkingModel, 'chat', 2048);
    expect(policy?.enabled).toBe(true);
    expect(policy?.param).toEqual({
      format: 'boolean',
      paramName: 'enable_thinking',
      enabledValue: true,
      disabledValue: false,
    });
  });

  it('视觉类功能默认禁用思考；Anthropic 禁用时直接不注入', () => {
    const compat = buildSocleThinking(thinkingModel, 'image_caption', 2048);
    expect(compat?.enabled).toBe(false);

    const anthropic = baseConfig({
      provider: 'anthropic',
      modelId: 'claude-3-5-sonnet',
      supportsThinking: true,
      thinkingParamFormat: 'object',
      thinkingParamName: 'thinking',
    });
    expect(buildSocleThinking(anthropic, 'image_caption', 2048)).toBeUndefined();
    const chatPolicy = buildSocleThinking(anthropic, 'chat', 2048);
    expect(chatPolicy?.enabled).toBe(true);
    expect(chatPolicy?.budgetTokens).toBe(2048);
  });
});

describe('buildSocleTarget', () => {
  const env = {} as unknown as Env;

  it('Workers 目标把温度、超时与默认思考写入 target.settings', async () => {
    const setup = await buildSocleTarget(env, baseConfig(), {
      featureType: 'chat',
      timeoutMs: 5000,
      thinkingBudget: 2048,
    });
    expect(setup.target.kind).toBe('workers');
    if (setup.target.kind === 'workers') {
      expect(setup.target.model).toBe('@cf/meta/llama-3-8b-instruct');
    }
    expect(setup.target.settings?.temperature).toBe(0.5);
    expect(setup.target.settings?.timeoutMs).toBe(5000);
    expect(setup.provider).toBeUndefined();
  });

  it('外部配置缺地址或 API Key 时抛 AI_CONFIG_INVALID', async () => {
    const missingEndpoint = baseConfig({
      provider: 'openai_compatible',
      modelId: 'qwen-max',
      apiEndpoint: undefined,
      requiresApiKey: true,
    });
    await expect(
      buildSocleTarget(env, missingEndpoint, { featureType: 'chat', timeoutMs: 1000, thinkingBudget: 0 })
    ).rejects.toMatchObject({ code: 'AI_CONFIG_INVALID' });

    vi.mocked(modelRuntime.resolveSocleModelApiKey).mockResolvedValueOnce(undefined);
    const missingKey = baseConfig({
      provider: 'anthropic',
      modelId: 'claude-3-5-sonnet',
      apiEndpoint: 'https://api.anthropic.com',
      requiresApiKey: true,
    });
    await expect(
      buildSocleTarget(env, missingKey, { featureType: 'chat', timeoutMs: 1000, thinkingBudget: 0 })
    ).rejects.toMatchObject({ code: 'AI_CONFIG_INVALID' });
  });

  it('外部配置按协议生成 provider 并透传 headers', async () => {
    const config = baseConfig({
      id: 'provider-a',
      name: '兼容供应商',
      provider: 'openai_compatible',
      modelId: 'qwen-max',
      apiEndpoint: 'https://example.com/v1',
      apiKeyEncrypted: 'sk-test',
      headers: { 'X-Tenant': 't1' },
      requiresApiKey: true,
    });
    const setup = await buildSocleTarget(env, config, {
      featureType: 'chat',
      timeoutMs: 3000,
      thinkingBudget: 0,
    });
    expect(setup.target.kind).toBe('external');
    expect(setup.provider).toMatchObject({
      id: 'provider-a',
      protocol: 'openai_compatible',
      baseUrl: 'https://example.com/v1',
      apiKey: 'sk-test',
      headers: { 'X-Tenant': 't1' },
      requiresApiKey: true,
    });
  });
});

describe('runOsshelfChatComponent', () => {
  it('主模型失败降级到备用模型：取实际模型记账并按 trace 求和结算', async () => {
    const primary = baseConfig();
    const fallback = baseConfig({
      id: 'fallback-model',
      name: '备用模型',
      modelId: '@cf/meta/llama-4-scout-17b-16e-instruct',
    });
    vi.mocked(modelRuntime.resolveSocleModelConfig).mockImplementation(async (_env, _userId, modelId) =>
      modelId === fallback.modelId ? fallback : primary
    );
    vi.mocked(modelRuntime.resolveFallbackModelIds).mockResolvedValue([fallback.modelId]);
    const { result: quota, settle, release } = quotaAllowed();
    vi.mocked(usage.reserveAiQuota).mockResolvedValue(quota);

    const run = vi.fn(async (model: string) => {
      if (model === primary.modelId) throw new Error('upstream boom');
      return { response: '一只橘猫', usage: { prompt_tokens: 12, completion_tokens: 5 } };
    });
    const env = { AI: { run } } as unknown as Env;

    const result = await runOsshelfChatComponent({
      env,
      userId: 'user-1',
      featureType: 'image_caption',
      manifest: OSSSHELF_COMPONENTS.imageCaption,
      input: captionInput,
      vision: true,
    });

    expect(result.content).toBe('一只橘猫');
    expect(result.modelId).toBe(fallback.modelId);
    expect(result.provider).toBe('workers_ai');
    expect(result.usage).toEqual({ inputTokens: 12, outputTokens: 5 });
    expect(settle).toHaveBeenCalledWith(17);
    expect(release).not.toHaveBeenCalled();
    expect(vi.mocked(usage.recordUsage)).toHaveBeenCalledWith(
      env,
      expect.objectContaining({
        feature: 'image_caption',
        provider: 'workers_ai',
        modelId: fallback.modelId,
        inputTokens: 12,
        outputTokens: 5,
        status: 'completed',
      })
    );
  });

  it('鉴权类失败释放配额预扣并记录错误用量', async () => {
    const primary = baseConfig();
    vi.mocked(modelRuntime.resolveSocleModelConfig).mockResolvedValue(primary);
    const { result: quota, settle, release } = quotaAllowed();
    vi.mocked(usage.reserveAiQuota).mockResolvedValue(quota);
    const run = vi.fn(async () => {
      throw new Error('unauthorized');
    });
    const env = { AI: { run } } as unknown as Env;

    await expect(
      runOsshelfChatComponent({
        env,
        userId: 'user-1',
        featureType: 'image_caption',
        manifest: OSSSHELF_COMPONENTS.imageCaption,
        input: captionInput,
        vision: true,
      })
    ).rejects.toMatchObject({ code: 'AI_UNAUTHORIZED' });

    expect(release).toHaveBeenCalledTimes(1);
    expect(settle).not.toHaveBeenCalled();
    expect(vi.mocked(usage.recordUsage)).toHaveBeenCalledWith(
      env,
      expect.objectContaining({ status: 'error', errorCode: 'AI_UNAUTHORIZED' })
    );
  });

  it('普通上游失败按估算输入结算，不免费放行', async () => {
    const primary = baseConfig();
    vi.mocked(modelRuntime.resolveSocleModelConfig).mockResolvedValue(primary);
    const { result: quota, settle, release } = quotaAllowed();
    vi.mocked(usage.reserveAiQuota).mockResolvedValue(quota);
    const run = vi.fn(async () => {
      throw new Error('socket hang up');
    });
    const env = { AI: { run } } as unknown as Env;

    await expect(
      runOsshelfChatComponent({
        env,
        userId: 'user-1',
        featureType: 'image_caption',
        manifest: OSSSHELF_COMPONENTS.imageCaption,
        input: captionInput,
        vision: true,
      })
    ).rejects.toMatchObject({ code: 'AI_UPSTREAM_ERROR' });

    expect(settle).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
  });

  it('配额不足时直接拒绝，不发起模型调用', async () => {
    vi.mocked(modelRuntime.resolveSocleModelConfig).mockResolvedValue(baseConfig());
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

    await expect(
      runOsshelfChatComponent({
        env,
        userId: 'user-1',
        featureType: 'image_caption',
        manifest: OSSSHELF_COMPONENTS.imageCaption,
        input: captionInput,
        vision: true,
      })
    ).rejects.toMatchObject({ code: 'AI_RATE_LIMIT' });
    expect(run).not.toHaveBeenCalled();
  });
});

describe('completeText', () => {
  it('文本调用经 Socle 内核执行并按 trace 结算记账', async () => {
    const primary = baseConfig();
    vi.mocked(modelRuntime.resolveSocleModelConfig).mockResolvedValue(primary);
    const { result: quota, settle, release } = quotaAllowed();
    vi.mocked(usage.reserveAiQuota).mockResolvedValue(quota);
    const run = vi.fn(async () => ({
      response: '新会话',
      usage: { prompt_tokens: 10, completion_tokens: 4 },
    }));
    const env = { AI: { run } } as unknown as Env;

    const result = await completeText(env, 'user-1', {
      messages: [
        { role: 'system', content: '你是会话标题生成器' },
        { role: 'user', content: '帮我总结一下这段对话' },
      ],
      featureType: 'chat',
    });

    expect(result.content).toBe('新会话');
    expect(result.modelId).toBe(primary.modelId);
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 4, cachedTokens: 0 });
    expect(settle).toHaveBeenCalledWith(14);
    expect(release).not.toHaveBeenCalled();
    expect(vi.mocked(usage.recordUsage)).toHaveBeenCalledWith(
      env,
      expect.objectContaining({
        userId: 'user-1',
        feature: 'chat',
        provider: 'workers_ai',
        modelId: primary.modelId,
        inputTokens: 10,
        outputTokens: 4,
        status: 'completed',
      })
    );
  });

  it('主模型失败降级到备用模型：返回与记账都用实际模型', async () => {
    const primary = baseConfig();
    const fallback = baseConfig({
      id: 'fallback-model',
      name: '备用文本模型',
      modelId: '@cf/meta/llama-4-scout-17b-16e-instruct',
    });
    vi.mocked(modelRuntime.resolveSocleModelConfig).mockImplementation(async (_env, _userId, modelId) =>
      modelId === fallback.modelId ? fallback : primary
    );
    vi.mocked(modelRuntime.resolveFallbackModelIds).mockResolvedValue([fallback.modelId]);
    const { result: quota, settle } = quotaAllowed();
    vi.mocked(usage.reserveAiQuota).mockResolvedValue(quota);
    const run = vi.fn(async (model: string) => {
      if (model === primary.modelId) throw new Error('upstream boom');
      return { response: '压缩后的摘要', usage: { prompt_tokens: 20, completion_tokens: 6 } };
    });
    const env = { AI: { run } } as unknown as Env;

    const result = await completeText(env, 'user-1', {
      messages: [{ role: 'user', content: '压缩历史' }],
      featureType: 'summary',
    });

    expect(result.content).toBe('压缩后的摘要');
    expect(result.modelId).toBe(fallback.modelId);
    expect(settle).toHaveBeenCalledWith(26);
    expect(vi.mocked(usage.recordUsage)).toHaveBeenCalledWith(
      env,
      expect.objectContaining({ feature: 'summary', modelId: fallback.modelId, status: 'completed' })
    );
  });

  it('PDF 附件转 OpenAI 兼容 file part 并走视觉超时', async () => {
    const config = baseConfig({
      id: 'pdf-provider',
      provider: 'openai_compatible',
      modelId: 'gemini-2.5-flash',
      apiEndpoint: 'https://example.com/v1',
      apiKeyEncrypted: 'test-key',
      requiresApiKey: true,
      systemPrompt: '你是文档分析助手',
    });
    vi.mocked(modelRuntime.resolveSocleModelConfig).mockResolvedValue(config);
    const { result: quota, settle } = quotaAllowed();
    vi.mocked(usage.reserveAiQuota).mockResolvedValue(quota);
    const fetchMock = vi.fn(async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { messages: unknown[] };
      expect(body.messages).toEqual([
        { role: 'system', content: '你是文档分析助手' },
        {
          role: 'user',
          content: [
            { type: 'text', text: '请总结这个 PDF' },
            {
              type: 'file',
              file: { filename: 'book.pdf', file_data: 'data:application/pdf;base64,JVBERi0xLjQ=' },
            },
          ],
        },
      ]);
      return new Response(
        JSON.stringify({
          id: 'resp-1',
          choices: [{ message: { role: 'assistant', content: '文档摘要' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 30, completion_tokens: 8, total_tokens: 38 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const env = {} as unknown as Env;

    try {
      const result = await completeText(env, 'user-1', {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: '请总结这个 PDF' },
              {
                type: 'file',
                file: { data: 'JVBERi0xLjQ=', mediaType: 'application/pdf', filename: 'book.pdf' },
              },
            ],
          },
        ],
        featureType: 'file_summary',
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result.content).toBe('文档摘要');
      expect(result.modelId).toBe('gemini-2.5-flash');
      expect(modelRuntime.resolveSocleVisionTimeoutMs).toHaveBeenCalled();
      expect(settle).toHaveBeenCalledWith(38);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('鉴权失败抛 AI_UNAUTHORIZED 并释放配额', async () => {
    const primary = baseConfig();
    vi.mocked(modelRuntime.resolveSocleModelConfig).mockResolvedValue(primary);
    const { result: quota, settle, release } = quotaAllowed();
    vi.mocked(usage.reserveAiQuota).mockResolvedValue(quota);
    const run = vi.fn(async () => {
      throw new Error('unauthorized');
    });
    const env = { AI: { run } } as unknown as Env;

    await expect(
      completeText(env, 'user-1', {
        messages: [{ role: 'user', content: '你好' }],
        featureType: 'chat',
      })
    ).rejects.toMatchObject({ code: 'AI_UNAUTHORIZED' });

    expect(release).toHaveBeenCalledTimes(1);
    expect(settle).not.toHaveBeenCalled();
    expect(vi.mocked(usage.recordUsage)).toHaveBeenCalledWith(
      env,
      expect.objectContaining({ status: 'error', errorCode: 'AI_UNAUTHORIZED' })
    );
  });
});
