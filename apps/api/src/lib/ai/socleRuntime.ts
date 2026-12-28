/**
 * socleRuntime.ts — OSSshelf AI 功能的 Socle 组件运行时适配
 *
 * 设计：
 * - 后台摘要/图片理解/OCR/重命名/转写/子代理统一走 @socle/components 声明式组件；
 * - 后台通用文本（会话标题 / 压缩 / 记忆 / 工具内文本）与 PDF 原生摘要走 completeText → @socle/core 内核；
 * - 模型配置、密钥解密、超时/思考参数复用 modelRuntime 的解析逻辑；
 * - 内核降级 / 重试 / 输出校验由 Socle 负责；配额预扣、recordUsage 与业务后处理仍留在 OSSshelf。
 */
import {
  createKernel,
  type ChatContentPart as SocleContentPart,
  type ChatMessage as SocleChatMessage,
  type ChatOperationOutput,
  type ExternalProviderConfig,
  type InvocationTrace,
  type ModelTarget,
  type TargetSettings,
  type ThinkingParamConfig,
  type ThinkingPolicy,
} from '@socle/core';
import {
  createAnthropicChatDriver,
  createOpenAiCompatibleChatDriver,
  createWorkersAiChatDriver,
  createWorkersAiTranscribeDriver,
  type WorkersAiBinding,
} from '@socle/adapters';
import {
  createComponentRuntime,
  type ComponentLayerOverrides,
  type ComponentManifest,
  type ToolDefinition,
} from '@socle/components';
import { logger } from '@osshelf/shared';
import type { Env } from '../../types/env';
import { AiError, mapAiError } from './aiErrors';
import {
  resolveFallbackModelIds,
  resolveSocleModelApiKey,
  resolveSocleModelConfig,
  resolveSocleRequestSettings,
  resolveSocleVisionTimeoutMs,
} from './modelRuntime';
import { OSSSHELF_COMPONENTS, OSSSHELF_COMPONENT_IDS } from './ossshelfComponents';
import { resolveSocleComponentManifest } from './socleManager';
import { recordUsage, reserveAiQuota } from './usage';
import { estimateTokens, extractThinkingContent } from './utils';
import type { AiFeatureType, ChatMessage, ModelConfig, TokenUsage } from './types';
import { getAiConfigString } from './aiConfigService';

interface ChainEntry {
  config: ModelConfig;
  target: ModelTarget;
}

interface ModelChain {
  entries: ChainEntry[];
  providers: ExternalProviderConfig[];
  targets: ModelTarget[];
  primary: ModelConfig;
}

const DEFAULT_CONFIG_ERROR = '没有可用的模型配置';

function parseThinkingValue(value: string | undefined, format: string): string | boolean | undefined {
  if (value === undefined) return undefined;
  if (format === 'boolean') return value === 'true' || value === '1';
  return value;
}

/** 供 socleProbe.ts 复用：模型思考配置 → 内核 ThinkingPolicy */
export function buildSocleThinking(
  config: ModelConfig,
  featureType: AiFeatureType,
  budgetTokens: number
): ThinkingPolicy | undefined {
  if (!config.supportsThinking) return undefined;
  const format = config.thinkingParamFormat;
  const paramName = config.thinkingParamName;
  if (!format || !paramName) return undefined;

  let disabledFeatures = ['image_caption', 'image_tag', 'image_analysis', 'file_summary'];
  if (config.disableThinkingForFeatures) {
    try {
      const parsed: unknown = JSON.parse(config.disableThinkingForFeatures);
      if (Array.isArray(parsed)) {
        disabledFeatures = parsed.filter((item): item is string => typeof item === 'string');
      }
    } catch {
      // 配置损坏时沿用默认列表
    }
  }
  const enabled = !disabledFeatures.includes(featureType);
  if (config.provider === 'anthropic' && !enabled) return undefined;

  const param: ThinkingParamConfig = {
    format,
    paramName,
    ...(config.thinkingNestedKey ? { nestedKey: config.thinkingNestedKey } : {}),
    ...(config.thinkingEnabledValue !== undefined
      ? { enabledValue: parseThinkingValue(config.thinkingEnabledValue, format) }
      : {}),
    ...(config.thinkingDisabledValue !== undefined
      ? { disabledValue: parseThinkingValue(config.thinkingDisabledValue, format) }
      : {}),
  };
  return {
    enabled,
    param,
    ...(config.provider === 'anthropic' ? { budgetTokens } : {}),
  };
}

export interface SocleTargetSetup {
  target: ModelTarget;
  provider?: ExternalProviderConfig;
}

/**
 * 单条模型配置 → 内核目标与外部 provider 配置。
 * target.settings 注入温度、超时与思考参数；外部配置缺少 Endpoint / API Key 时抛 AiError。
 */
export async function buildSocleTarget(
  env: Env,
  config: ModelConfig,
  options: { featureType: AiFeatureType; timeoutMs: number; thinkingBudget: number }
): Promise<SocleTargetSetup> {
  const settings: TargetSettings = { temperature: config.temperature, timeoutMs: options.timeoutMs };
  const thinking = buildSocleThinking(config, options.featureType, options.thinkingBudget);
  if (thinking) settings.thinking = thinking;

  if (config.provider === 'workers_ai') {
    return { target: { kind: 'workers', model: config.modelId, settings } };
  }

  if (!config.apiEndpoint) {
    throw new AiError(
      'AI_CONFIG_INVALID',
      config.provider === 'anthropic' ? 'Anthropic 模型缺少 API Endpoint' : 'OpenAI 兼容模型缺少 API Endpoint'
    );
  }
  const apiKey = await resolveSocleModelApiKey(env, config);
  if (!apiKey && config.requiresApiKey !== false) {
    throw new AiError(
      'AI_CONFIG_INVALID',
      config.provider === 'anthropic' ? 'Anthropic 模型缺少 API Key' : 'OpenAI 兼容模型缺少 API Key'
    );
  }
  return {
    target: { kind: 'external', providerId: config.id, model: config.modelId, settings },
    provider: {
      id: config.id,
      name: config.name,
      protocol: config.provider === 'anthropic' ? 'anthropic' : 'openai_compatible',
      baseUrl: config.apiEndpoint,
      ...(apiKey ? { apiKey } : {}),
      ...(config.headers ? { headers: config.headers } : {}),
      requiresApiKey: config.requiresApiKey !== false,
    },
  };
}

async function buildModelChain(
  env: Env,
  userId: string,
  featureType: AiFeatureType,
  options: {
    modelId?: string;
    vision?: boolean;
    budgetTokens: number;
    maxRetries: number;
  }
): Promise<ModelChain> {
  const primary = await resolveSocleModelConfig(env, userId, options.modelId);
  const configs: ModelConfig[] = [primary];
  const fallbackIds = await resolveFallbackModelIds(env, primary.modelId);
  for (const fallbackId of fallbackIds) {
    try {
      configs.push(await resolveSocleModelConfig(env, userId, fallbackId));
    } catch (error) {
      logger.warn('AI', 'Failed to resolve fallback model', { fallbackId, error: String(error) });
    }
  }

  const timeoutMs = options.vision
    ? await resolveSocleVisionTimeoutMs(env)
    : (await resolveSocleRequestSettings(env)).timeoutMs;
  const entries: ChainEntry[] = [];
  const providers: ExternalProviderConfig[] = [];
  let lastError: unknown;

  for (const config of configs) {
    try {
      const setup = await buildSocleTarget(env, config, {
        featureType,
        timeoutMs,
        thinkingBudget: options.budgetTokens,
      });
      entries.push({ config, target: setup.target });
      if (setup.provider) providers.push(setup.provider);
    } catch (error) {
      lastError = error;
      if (config === primary && fallbackIds.length > 0) {
        logger.warn('AI', 'Primary model unavailable, trying fallback', {
          modelId: config.modelId,
          error: String(error),
        });
      }
    }
  }

  if (entries.length === 0) {
    if (lastError instanceof AiError) throw lastError;
    throw new AiError('AI_UPSTREAM_ERROR', lastError ? String(lastError) : DEFAULT_CONFIG_ERROR);
  }

  return {
    entries,
    providers,
    targets: entries.map((entry) => entry.target),
    primary,
  };
}

/** 供 socleProbe.ts 复用：内核 / 组件失败 → 业务 AiError */
export function mapComponentFailure(failure: { code?: string; message: string; cause?: string } | undefined): AiError {
  if (!failure) return new AiError('AI_UPSTREAM_ERROR', 'AI 调用失败');
  const cause = failure.cause ?? '';
  // 组件运行时把内核失败包成 INVOCATION_FAILED，直接调内核时 code 就是 DEADLINE_EXCEEDED
  if (
    failure.code === 'DEADLINE_EXCEEDED' ||
    (failure.code === 'INVOCATION_FAILED' && cause === 'DEADLINE_EXCEEDED')
  ) {
    return new AiError('AI_TIMEOUT', 'AI 模型响应超时');
  }
  if (failure.code === 'ABORTED' || cause === 'ABORTED') {
    return new AiError('AI_TIMEOUT', 'AI 请求已取消或超时');
  }
  if (cause === 'TIMEOUT') return new AiError('AI_TIMEOUT', 'AI 模型响应超时');
  if (cause === 'AUTH') return new AiError('AI_UNAUTHORIZED', 'AI 服务鉴权失败，请检查模型配置');
  if (cause === 'RATE_LIMIT') return new AiError('AI_RATE_LIMIT', 'AI 服务限流，请稍后重试');
  if (cause === 'CONFIG') return new AiError('AI_CONFIG_INVALID', failure.message);
  return mapAiError(new Error(failure.message));
}

function usedEntryFromTrace(chain: ModelChain, trace: { attempts: Array<{ outcome: string; targetIndex: number }> } | undefined): ChainEntry {
  const attempts = trace?.attempts ?? [];
  for (let index = attempts.length - 1; index >= 0; index -= 1) {
    const attempt = attempts[index];
    if (attempt?.outcome === 'success') {
      const entry = chain.entries[attempt.targetIndex];
      if (entry) return entry;
    }
  }
  const first = chain.entries[0];
  if (!first) throw new AiError('AI_CONFIG_INVALID', DEFAULT_CONFIG_ERROR);
  return first;
}

function sumTraceUsage(trace: { attempts: Array<{ usage?: { inputTokens: number; outputTokens: number } }> } | undefined): {
  inputTokens: number;
  outputTokens: number;
} {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const attempt of trace?.attempts ?? []) {
    inputTokens += attempt.usage?.inputTokens ?? 0;
    outputTokens += attempt.usage?.outputTokens ?? 0;
  }
  return { inputTokens, outputTokens };
}

/** 供 socleProbe.ts 复用：chat 三协议 driver（OpenAI 兼容 / Anthropic / Workers AI） */
export function createChatDrivers(env: Env) {
  const binding = { binding: () => env.AI as unknown as WorkersAiBinding | undefined };
  return [
    createOpenAiCompatibleChatDriver(),
    createAnthropicChatDriver(),
    createWorkersAiChatDriver(binding),
  ];
}

export interface OssshelfChatComponentOptions {
  env: Env;
  userId: string;
  featureType: AiFeatureType;
  manifest: ComponentManifest;
  input: unknown;
  modelId?: string;
  signal?: AbortSignal;
  /** 覆盖 manifest 的 prompt.system（如摘要按文件类型切换提示词） */
  systemOverride?: string;
  /** 覆盖 manifest 的 params（如图片理解 instruction） */
  paramsOverride?: Record<string, unknown>;
  /** 视觉调用使用独立超时 */
  vision?: boolean;
}

export interface OssshelfChatComponentResult {
  content: string;
  modelId: string;
  provider: string;
  usage: { inputTokens: number; outputTokens: number };
}

/** 以声明式组件执行一次后台 chat 功能（文本输出），保持配额预扣 / 用量记账 / 错误映射口径 */
export async function runOsshelfChatComponent(
  options: OssshelfChatComponentOptions
): Promise<OssshelfChatComponentResult> {
  const { env, userId, featureType, input } = options;
  const manifest = await resolveSocleComponentManifest(env, options.manifest);
  const runtimeSettings = await resolveSocleRequestSettings(env);
  const chain = await buildModelChain(env, userId, featureType, {
    ...(options.modelId !== undefined ? { modelId: options.modelId } : {}),
    vision: options.vision === true,
    budgetTokens: runtimeSettings.thinkingBudget,
    maxRetries: runtimeSettings.maxRetries,
  });

  const estimatedInput = Math.max(1, estimateTokens(JSON.stringify(input ?? '')));
  const quota = await reserveAiQuota(env, userId, {
    estimatedTokens: estimatedInput,
    countRequest: false,
  });
  if (!quota.allowed || !quota.reservation) {
    throw new AiError('AI_RATE_LIMIT', '今日 AI Token 配额已用完，请稍后再试');
  }
  const reservation = quota.reservation;

  const kernel = createKernel({
    drivers: createChatDrivers(env),
    providers: chain.providers,
  });
  const runtime = createComponentRuntime({ kernel });
  runtime.register(manifest);

  const userLayer: ComponentLayerOverrides = {};
  if (options.systemOverride !== undefined) {
    userLayer.prompt = { system: options.systemOverride };
  }
  if (options.paramsOverride !== undefined) {
    userLayer.params = options.paramsOverride;
  }
  const layers = {
    host: {
      model: {
        targets: chain.targets,
        maxRetriesPerTarget: runtimeSettings.maxRetries,
      },
    },
    ...(Object.keys(userLayer).length > 0 ? { user: userLayer } : {}),
  };

  const startedAt = Date.now();
  const result = await runtime.run(manifest.id, {
    input,
    layers,
    ...(options.signal ? { ctx: { signal: options.signal } } : {}),
  });

  if (result.ok) {
    const content = typeof result.value === 'string' ? result.value : (result.rawText ?? '');
    const used = usedEntryFromTrace(chain, result.trace);
    const traceUsage = sumTraceUsage(result.trace);
    const inputTokens = traceUsage.inputTokens || Math.max(1, estimateTokens(JSON.stringify(input ?? '')));
    const outputTokens = traceUsage.outputTokens || estimateTokens(content);
    await recordUsage(env, {
      userId,
      feature: featureType,
      provider: used.config.provider,
      modelId: used.config.modelId,
      inputTokens,
      outputTokens,
      latencyMs: Date.now() - startedAt,
      status: 'completed',
    });
    await reservation.settle(inputTokens + outputTokens);
    return {
      content,
      modelId: used.config.modelId,
      provider: used.config.provider,
      usage: { inputTokens, outputTokens },
    };
  }

  const mapped = mapComponentFailure(result.error);
  const fallbackConfig = chain.entries[0]?.config ?? chain.primary;
  await recordUsage(env, {
    userId,
    feature: featureType,
    provider: fallbackConfig.provider,
    modelId: fallbackConfig.modelId,
    inputTokens: estimatedInput,
    outputTokens: 0,
    latencyMs: Date.now() - startedAt,
    status: 'error',
    errorCode: mapped.code,
  });
  if (mapped.code === 'AI_CONFIG_INVALID' || mapped.code === 'AI_UNAUTHORIZED') {
    await reservation.release();
  } else {
    await reservation.settle(estimatedInput);
  }
  throw mapped;
}

export interface OssshelfTranscribeResult {
  text: string;
  modelId: string;
}

/** 音频转写经 Socle transcribe 执行器 + ossshelf.transcribe 组件（Workers AI Whisper） */
export async function transcribeWithSocle(
  env: Env,
  userId: string,
  audio: ArrayBuffer,
  options: { modelId?: string } = {}
): Promise<OssshelfTranscribeResult> {
  if (!env.AI) {
    throw new AiError('AI_CONFIG_INVALID', '未配置 Workers AI，无法进行音频转写');
  }
  const modelId =
    options.modelId ?? (await getAiConfigString(env, 'ai.default_model.transcription', '@cf/openai/whisper'));
  const reserved = await reserveAiQuota(env, userId, { estimatedTokens: 2000 });
  if (!reserved.allowed || !reserved.reservation) {
    throw new AiError('AI_RATE_LIMIT', 'AI 配额或频率超限，请稍后重试');
  }
  const reservation = reserved.reservation;

  const binding = { binding: () => env.AI as unknown as WorkersAiBinding | undefined };
  const kernel = createKernel({
    drivers: [createWorkersAiTranscribeDriver(binding)],
    providers: [],
  });
  const runtime = createComponentRuntime({ kernel });
  const transcribeManifest = await resolveSocleComponentManifest(env, OSSSHELF_COMPONENTS.transcribe);
  runtime.register(transcribeManifest);

  const bytes = new Uint8Array(audio);
  let base64 = '';
  const chunkSize = 24573;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    let binary = '';
    for (const byte of chunk) binary += String.fromCharCode(byte);
    base64 += btoa(binary);
  }

  const startedAt = Date.now();
  const result = await runtime.run(OSSSHELF_COMPONENT_IDS.transcribe, {
    input: { audio: `data:audio/wav;base64,${base64}` },
    layers: {
      host: {
        model: {
          targets: [{ kind: 'workers', model: modelId }],
          maxRetriesPerTarget: 0,
        },
      },
    },
  });

  if (!result.ok) {
    const mapped = mapComponentFailure(result.error);
    await recordUsage(env, {
      userId,
      feature: 'transcription',
      provider: 'workers-ai',
      modelId,
      inputTokens: 0,
      outputTokens: 0,
      latencyMs: Date.now() - startedAt,
      status: 'error',
      errorCode: mapped.code,
    });
    await reservation.release();
    throw mapped;
  }

  const value = result.value as { text?: unknown } | undefined;
  const text = typeof value?.text === 'string' ? value.text : (result.rawText ?? '');
  await recordUsage(env, {
    userId,
    feature: 'transcription',
    provider: 'workers-ai',
    modelId,
    inputTokens: 0,
    outputTokens: 0,
    latencyMs: Date.now() - startedAt,
    status: 'completed',
  });
  await reservation.settle(0);
  return { text, modelId };
}

export interface OssshelfSubagentRunResult {
  ok: boolean;
  text: string;
  steps: number;
  toolCalls: Array<{ id: string; name: string; arguments: string; result?: string }>;
  error?: string;
  provider: string;
  modelId: string;
  usage: { inputTokens: number; outputTokens: number };
}

/** 只读调研子代理：由 Socle agent 执行器负责工具调用循环，宿主工具经 ToolDefinition 注入 */
export async function runOssShelfReadonlySubagent(options: {
  env: Env;
  userId: string;
  task: string;
  tools: ToolDefinition[];
  maxSteps: number;
  signal?: AbortSignal;
}): Promise<OssshelfSubagentRunResult> {
  const { env, userId, task, tools } = options;
  const runtimeSettings = await resolveSocleRequestSettings(env);
  const chain = await buildModelChain(env, userId, 'chat', {
    budgetTokens: runtimeSettings.thinkingBudget,
    maxRetries: runtimeSettings.maxRetries,
  });

  const kernel = createKernel({
    drivers: createChatDrivers(env),
    providers: chain.providers,
  });
  const runtime = createComponentRuntime({ kernel, tools });
  const baseManifest = await resolveSocleComponentManifest(env, OSSSHELF_COMPONENTS.readonlySubagent);
  const maxSteps = Math.max(1, Math.min(32, Math.floor(options.maxSteps || 6)));
  runtime.register({
    ...baseManifest,
    agent: { ...(baseManifest.agent ?? {}), maxSteps, toolChoice: 'auto' },
  });

  const result = await runtime.run(baseManifest.id, {
    input: { task },
    layers: {
      host: {
        model: {
          targets: chain.targets,
          maxRetriesPerTarget: runtimeSettings.maxRetries,
        },
      },
    },
    ...(options.signal ? { ctx: { signal: options.signal } } : {}),
  });

  const traceUsage = sumTraceUsage(result.trace);
  if (result.ok) {
    const used = usedEntryFromTrace(chain, result.trace);
    const text = typeof result.value === 'string' ? result.value : (result.rawText ?? '');
    return {
      ok: true,
      text,
      steps: result.agent?.steps ?? 0,
      toolCalls: result.agent?.toolCalls ?? [],
      provider: used.config.provider,
      modelId: used.config.modelId,
      usage: {
        inputTokens: traceUsage.inputTokens,
        outputTokens: traceUsage.outputTokens || estimateTokens(text),
      },
    };
  }

  const used = chain.entries[0];
  return {
    ok: false,
    text: '',
    steps: result.agent?.steps ?? 0,
    toolCalls: result.agent?.toolCalls ?? [],
    error: result.error?.message ?? '子代理执行失败',
    provider: used?.config.provider ?? 'workers_ai',
    modelId: used?.config.modelId ?? '',
    usage: traceUsage,
  };
}

export interface CompleteRequest {
  messages: ChatMessage[];
  temperature?: number;
  signal?: AbortSignal;
  featureType?: AiFeatureType;
}

export interface CompleteResult {
  content: string;
  reasoning?: string;
  modelId: string;
  usage: TokenUsage;
}

function flattenText(content: ChatMessage['content']): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('\n');
}

function promptTextOf(messages: ChatMessage[]): string {
  return messages.map((message) => flattenText(message.content)).join('\n');
}

function hasAttachment(messages: ChatMessage[]): boolean {
  return messages.some(
    (message) =>
      Array.isArray(message.content) &&
      message.content.some((part) => part.type === 'image_url' || part.type === 'file')
  );
}

/** OSSshelf 消息 → Socle 消息：system 合并前置，图片/PDF 文件转成内核内容块 */
function toSocleMessages(messages: ChatMessage[]): SocleChatMessage[] {
  const converted: SocleChatMessage[] = [];
  let system = '';
  for (const message of messages) {
    if (message.role === 'system') {
      const text = flattenText(message.content);
      system = system ? `${system}\n${text}` : text;
      continue;
    }
    if (message.role === 'assistant') {
      converted.push({ role: 'assistant', content: flattenText(message.content) });
      continue;
    }
    if (message.role === 'tool') {
      throw new AiError('AI_CONFIG_INVALID', '非 Agent 调用不支持 tool 消息');
    }
    converted.push({ role: 'user', content: toSocleUserContent(message.content) });
  }
  return system ? [{ role: 'system', content: system }, ...converted] : converted;
}

function toSocleUserContent(content: ChatMessage['content']): SocleChatMessage['content'] {
  if (typeof content === 'string' || !Array.isArray(content)) return content ?? '';
  const parts: SocleContentPart[] = [];
  for (const part of content) {
    if (part.type === 'text') {
      parts.push({ type: 'text', text: part.text ?? '' });
      continue;
    }
    if (part.type === 'image_url' && part.image_url?.url) {
      if (!/^data:[\w.+-]+\/[\w.+-]+;base64,/i.test(part.image_url.url)) {
        throw new AiError('AI_CONFIG_INVALID', '图片输入仅支持 base64 data URL');
      }
      parts.push({
        type: 'image',
        dataUrl: part.image_url.url,
        ...(part.image_url.detail ? { detail: part.image_url.detail } : {}),
      });
      continue;
    }
    if (part.type === 'file' && part.file?.data) {
      const raw = part.file.data;
      const dataUrl = raw.startsWith('data:')
        ? raw
        : `data:${part.file.mediaType || 'application/octet-stream'};base64,${raw}`;
      if (!/^data:application\/pdf;base64,/i.test(dataUrl)) {
        throw new AiError('AI_CONFIG_INVALID', '文件附件仅支持 PDF');
      }
      parts.push({
        type: 'file',
        dataUrl,
        ...(part.file.filename ? { filename: part.file.filename } : {}),
      });
    }
  }
  return parts.length > 0 ? parts : '';
}

function lastAttemptEntry(chain: ModelChain, trace: InvocationTrace | undefined): ChainEntry {
  const attempts = trace?.attempts ?? [];
  for (let index = attempts.length - 1; index >= 0; index -= 1) {
    const attempt = attempts[index];
    if (!attempt) continue;
    const entry = chain.entries[attempt.targetIndex];
    if (entry) return entry;
  }
  const first = chain.entries[0];
  if (!first) throw new AiError('AI_CONFIG_INVALID', DEFAULT_CONFIG_ERROR);
  return first;
}

/**
 * 后台通用文本（会话标题 / 历史压缩 / 记忆提取 / 工具内文本）与 PDF 原生摘要统一入口：
 * 解析配置 → Socle 内核降级链 → 配额预扣与用量记账（口径与原 AI SDK 实现保持一致）。
 */
export async function completeText(
  env: Env,
  userId: string,
  request: CompleteRequest,
  options: { modelId?: string; signal?: AbortSignal } = {}
): Promise<CompleteResult> {
  const featureType = request.featureType ?? 'chat';
  const primary = await resolveSocleModelConfig(env, userId, options.modelId);
  const configs: ModelConfig[] = [primary];
  const fallbackIds = await resolveFallbackModelIds(env, primary.modelId);
  for (const fallbackId of fallbackIds) {
    try {
      configs.push(await resolveSocleModelConfig(env, userId, fallbackId));
    } catch (error) {
      logger.warn('AI', 'Failed to resolve fallback model', { fallbackId, error: String(error) });
    }
  }

  const runtimeSettings = await resolveSocleRequestSettings(env);
  const messages = toSocleMessages(request.messages);
  const timeoutMs = hasAttachment(request.messages)
    ? await resolveSocleVisionTimeoutMs(env)
    : runtimeSettings.timeoutMs;

  const entries: ChainEntry[] = [];
  const providers: ExternalProviderConfig[] = [];
  let lastError: unknown;
  for (const config of configs) {
    try {
      const setup = await buildSocleTarget(env, config, {
        featureType,
        timeoutMs,
        thinkingBudget: runtimeSettings.thinkingBudget,
      });
      const target: ModelTarget = config.systemPrompt
        ? { ...setup.target, settings: { ...(setup.target.settings ?? {}), systemPrompt: config.systemPrompt } }
        : setup.target;
      entries.push({ config, target });
      if (setup.provider) providers.push(setup.provider);
    } catch (error) {
      lastError = error;
      if (config === primary && fallbackIds.length > 0) {
        logger.warn('AI', 'Primary model unavailable, trying fallback', {
          modelId: config.modelId,
          error: String(error),
        });
      }
    }
  }
  if (entries.length === 0) {
    if (lastError instanceof AiError) throw lastError;
    throw new AiError('AI_UPSTREAM_ERROR', lastError ? String(lastError) : DEFAULT_CONFIG_ERROR);
  }

  const promptText = promptTextOf(request.messages);
  const estimatedInput = estimateTokens(promptText);
  const quota = await reserveAiQuota(env, userId, { estimatedTokens: estimatedInput, countRequest: false });
  if (!quota.allowed || !quota.reservation) {
    throw new AiError('AI_RATE_LIMIT', '今日 AI Token 配额已用完，请稍后再试');
  }
  const reservation = quota.reservation;

  const chain: ModelChain = {
    entries,
    providers,
    targets: entries.map((entry) => entry.target),
    primary,
  };
  const kernel = createKernel({ drivers: createChatDrivers(env), providers });
  const startedAt = Date.now();
  const signal = options.signal ?? request.signal;
  const result = await kernel
    .invoke<ChatOperationOutput>(
      'chat',
      { messages },
      {
        targets: chain.targets,
        maxRetriesPerTarget: runtimeSettings.maxRetries,
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      },
      {
        deadlineAt: startedAt + timeoutMs,
        ...(signal ? { signal } : {}),
      }
    )
    .result;
  const latencyMs = Date.now() - startedAt;

  if (result.ok) {
    const value = result.value;
    const extracted = extractThinkingContent(value?.content ?? '');
    const reasoning = [value?.reasoning?.trim(), extracted.reasoning].filter(Boolean).join('\n') || undefined;
    const usage: TokenUsage = {
      inputTokens: result.trace.usage.inputTokens || estimateTokens(promptText),
      outputTokens: result.trace.usage.outputTokens || estimateTokens(extracted.content),
      cachedTokens: 0,
    };
    const used = usedEntryFromTrace(chain, result.trace);
    await recordUsage(env, {
      userId,
      feature: featureType,
      provider: used.config.provider,
      modelId: used.config.modelId,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedTokens: 0,
      latencyMs,
      status: 'completed',
    });
    await reservation.settle(usage.inputTokens + usage.outputTokens);
    return {
      content: extracted.content,
      ...(reasoning !== undefined ? { reasoning } : {}),
      modelId: used.config.modelId,
      usage,
    };
  }

  const mapped = mapComponentFailure(result.error);
  const failed = lastAttemptEntry(chain, result.trace);
  await recordUsage(env, {
    userId,
    feature: featureType,
    provider: failed.config.provider,
    modelId: failed.config.modelId,
    inputTokens: estimatedInput,
    outputTokens: 0,
    latencyMs,
    status: 'error',
    errorCode: mapped.code,
  });
  if (mapped.code === 'AI_CONFIG_INVALID' || mapped.code === 'AI_UNAUTHORIZED') {
    await reservation.release();
  } else {
    await reservation.settle(estimatedInput);
  }
  throw mapped;
}
