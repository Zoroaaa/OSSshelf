/**
 * socleProbe.ts — 模型测试 / 视觉探测 / 批量探测经 Socle 内核直调
 *
 * 约束：
 * - 单模型单次调用，不解析用户配置、不做 fallback；配额预扣、用量记账与业务判定由调用方负责；
 * - 错误经 mapComponentFailure 统一映射为 AiError，与后台组件路径同一口径；
 * - 开启 stream 时从内核 chunk 事件取首字时间（TTFT），供批量探测统计。
 */
import {
  createKernel,
  type ChatMessage,
  type ChatOperationOutput,
  type ChatUsage,
} from '@socle/core';
import type { Env } from '../../types/env';
import { normalizeSocleModelConfig, resolveSocleRequestSettings, resolveSocleVisionTimeoutMs } from './modelRuntime';
import { buildSocleTarget, createChatDrivers, mapComponentFailure } from './socleRuntime';
import { estimateTokens } from './utils';
import type { AiFeatureType, ModelConfig } from './types';

export interface SocleProbeOptions {
  messages: ChatMessage[];
  featureType?: AiFeatureType;
  /** 覆盖模型默认温度（批量探测固定 0） */
  temperature?: number;
  /** 单层重试次数，默认取 ai.request.max_retries */
  maxRetries?: number;
  /** 整体超时（ms）；缺省按是否含图片取视觉 / 普通请求超时 */
  timeoutMs?: number;
  /** 开启流式并返回首字时间（TTFT） */
  stream?: boolean;
  signal?: AbortSignal;
}

export interface SocleProbeResult {
  content: string;
  modelId: string;
  provider: ModelConfig['provider'];
  usage: ChatUsage;
  latencyMs: number;
  ttftMs: number | null;
}

function containsImage(messages: ChatMessage[]): boolean {
  return messages.some(
    (message) =>
      Array.isArray(message.content) && message.content.some((part) => part.type === 'image')
  );
}

function promptTextOf(messages: ChatMessage[]): string {
  return messages
    .map((message) =>
      typeof message.content === 'string'
        ? message.content
        : message.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n')
    )
    .join('\n');
}

/** 用给定模型配置直接发起一次 chat 调用；不解析用户配置、不记账，失败抛 AiError */
export async function probeChatWithSocle(
  env: Env,
  config: ModelConfig,
  options: SocleProbeOptions
): Promise<SocleProbeResult> {
  const normalized = normalizeSocleModelConfig(config);
  const runtimeSettings = await resolveSocleRequestSettings(env);
  const featureType = options.featureType ?? 'chat';
  const timeoutMs =
    options.timeoutMs ??
    (containsImage(options.messages)
      ? await resolveSocleVisionTimeoutMs(env)
      : runtimeSettings.timeoutMs);
  const setup = await buildSocleTarget(env, normalized, {
    featureType,
    timeoutMs,
    thinkingBudget: runtimeSettings.thinkingBudget,
  });
  const kernel = createKernel({
    drivers: createChatDrivers(env),
    providers: setup.provider ? [setup.provider] : [],
  });

  const startedAt = Date.now();
  const handle = kernel.invoke<ChatOperationOutput>(
    'chat',
    { messages: options.messages },
    {
      targets: [setup.target],
      maxRetriesPerTarget: options.maxRetries ?? runtimeSettings.maxRetries,
      ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    },
    {
      deadlineAt: startedAt + timeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.stream ? { stream: true } : {}),
    }
  );

  let ttftMs: number | null = null;
  if (options.stream) {
    for await (const event of handle.events) {
      if (event.type === 'chunk' && ttftMs === null && (event.text ?? '').trim()) {
        ttftMs = Date.now() - startedAt;
      }
    }
  }

  const result = await handle.result;
  if (!result.ok) throw mapComponentFailure(result.error);

  const value = result.value;
  const content = value?.content ?? '';
  const usage: ChatUsage = {
    inputTokens: result.trace.usage.inputTokens || estimateTokens(promptTextOf(options.messages)),
    outputTokens: result.trace.usage.outputTokens || estimateTokens(content),
  };
  const latencyMs = Date.now() - startedAt;
  return {
    content,
    modelId: value?.model || normalized.modelId,
    provider: normalized.provider,
    usage,
    latencyMs,
    ttftMs: ttftMs ?? (options.stream ? latencyMs : null),
  };
}
