/**
 * socleProbe.test.ts — 模型测试 / 视觉探测的 Socle 内核直调回归测试
 *
 * 覆盖：
 * - Workers AI 视觉走 chat messages + image_url（由 @socle/adapters 组装）
 * - OpenAI 兼容把图片 part 转换为 image_url data URL
 * - 流式探测返回首字时间（TTFT）供批量探测统计
 * - 鉴权失败映射为业务 AiError 码
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@socle/core';
import type { Env } from '../../types/env';
import type { ModelConfig } from './types';
import { probeChatWithSocle } from './socleProbe';

const IMAGE_BASE64 = 'aGVsbG8=';

function baseConfig(overrides: Partial<ModelConfig>): ModelConfig {
  return {
    id: 'test-model',
    userId: 'user-1',
    name: '测试模型',
    provider: 'workers_ai',
    modelId: '@cf/meta/llama-4-scout-17b-16e-instruct',
    isActive: true,
    capabilities: ['vision'],
    temperature: 0.7,
    configJson: {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function visionMessages(prompt: string): ChatMessage[] {
  return [
    {
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        { type: 'image', dataUrl: `data:image/png;base64,${IMAGE_BASE64}` },
      ],
    },
  ];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Socle 探测调用', () => {
  it('Workers AI 视觉走 chat messages + image_url', async () => {
    const run = vi.fn(
      async () => ({ response: '一只狗', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })
    );
    const env = { AI: { run } } as unknown as Env;

    const result = await probeChatWithSocle(env, baseConfig({}), {
      messages: visionMessages('请描述这张图片'),
      featureType: 'image_caption',
    });

    expect(run).toHaveBeenCalledTimes(1);
    const [modelId, input] = run.mock.calls[0] as unknown as [
      string,
      { messages: Array<{ content: Array<{ type: string; image_url?: { url: string } }> }> },
    ];
    expect(modelId).toBe('@cf/meta/llama-4-scout-17b-16e-instruct');
    const imagePart = input.messages[0].content.find((part) => part.type === 'image_url');
    expect(imagePart?.image_url?.url).toBe(`data:image/png;base64,${IMAGE_BASE64}`);
    expect(result.content).toBe('一只狗');
    expect(result.modelId).toBe('@cf/meta/llama-4-scout-17b-16e-instruct');
  });

  it('OpenAI 兼容视觉把图片转换为 image_url data URL', async () => {
    const fetchMock = vi.fn(async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as {
        messages: Array<{ content: Array<{ type: string; image_url?: { url: string }; text?: string }> }>;
      };
      const parts = body.messages[0].content;
      const image = parts.find((part) => part.type === 'image_url');
      expect(image?.image_url?.url).toBe(`data:image/png;base64,${IMAGE_BASE64}`);

      return new Response(
        JSON.stringify({
          id: 'resp-1',
          choices: [{ message: { role: 'assistant', content: '一张图片' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const env = {} as unknown as Env;
    const config = baseConfig({
      provider: 'openai_compatible',
      modelId: 'qwen-vl',
      apiEndpoint: 'https://example.com/v1',
      apiKeyEncrypted: 'test-key',
      requiresApiKey: true,
    });

    const result = await probeChatWithSocle(env, config, {
      messages: visionMessages('请描述这张图片'),
      featureType: 'image_caption',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.content).toBe('一张图片');
  });

  it('流式探测记录首字时间（TTFT）', async () => {
    const run = vi.fn(async () => ({ response: 'OK' }));
    const env = { AI: { run } } as unknown as Env;

    const result = await probeChatWithSocle(
      env,
      baseConfig({ modelId: '@cf/meta/llama-3-8b-instruct', capabilities: [] }),
      {
        messages: [{ role: 'user', content: '这是一次连通性探测，请只回复 OK。' }],
        temperature: 0,
        maxRetries: 0,
        stream: true,
      }
    );

    expect(result.content).toBe('OK');
    expect(typeof result.ttftMs).toBe('number');
    expect(result.ttftMs).toBeGreaterThanOrEqual(0);
    const callOptions = run.mock.calls[0] as unknown as [string, unknown, { stream?: boolean } | undefined];
    expect(callOptions[2]?.stream).toBe(true);
  });

  it('鉴权失败映射为 AI_UNAUTHORIZED', async () => {
    const fetchMock = vi.fn(async () => new Response('unauthorized', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const env = {} as unknown as Env;
    const config = baseConfig({
      provider: 'openai_compatible',
      modelId: 'm',
      apiEndpoint: 'https://example.com/v1',
      apiKeyEncrypted: 'k',
      requiresApiKey: true,
    });

    await expect(
      probeChatWithSocle(env, config, {
        messages: [{ role: 'user', content: 'hi' }],
        maxRetries: 0,
      })
    ).rejects.toMatchObject({ code: 'AI_UNAUTHORIZED' });
  });
});
