/**
 * modelRuntime.ts
 * AI 模型运行时：主 Agent 流式的模型配置解析与 AI SDK 实例构造
 *
 * 设计：
 * - 负责 AI SDK 模型解析、密钥解密与配置归一化，仅服务主 Agent 流式会话（OSSShelfAgent）
 * - 后台 AI 功能（摘要 / 图片理解 / 重命名 / 转写 / 向量化）、只读子代理与后台通用文本（含 PDF 原生摘要）
 *   已迁至 Socle 组件 / 内核（socleRuntime.ts / socleProbe.ts / socleEmbed.ts）
 * - resolveSocle* 解析函数仍由后台链路复用，保证各路径的模型配置、密钥解密与超时口径一致
 */

import type { LanguageModel, streamText } from 'ai';
import { createAI, type CloudflareLanguageModelId } from 'agents/models/ai-sdk';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createAnthropic } from '@ai-sdk/anthropic';
import type { Env } from '../../types/env';
import { logger } from '@osshelf/shared';
import {
  AI_MODEL_DEFAULTS,
  AI_REQUEST_DEFAULTS,
  getAiConfigBoolean,
  getAiConfigJson,
  getAiConfigNumber,
  getAiConfigString,
} from './aiConfigService';
import { decryptCredential, getEncryptionKey, isAesGcmFormat } from '../crypto';
import { AiError } from './aiErrors';
import { MODEL_ID_FORMAT_HINT, pickSupportedModelId } from './modelId';
import { buildWorkersAiConfig, getActiveModel, getModelById } from './modelService';
import type { AiFeatureType, ModelConfig } from './types';
import { AI_LOG_MODULE } from './constants';
import { createSocleEmbeddingProvider } from './socleEmbed';

/** OpenAI 兼容 provider 的固定名称：providerOptions 的 key 由它推导，必须与 createOpenAICompatible 的 name 一致 */
const OPENAI_COMPAT_PROVIDER_NAME = 'openaiCompatible';

/** AI SDK maxRetries 表示“重试次数”，3 次重试 = 4 次尝试；默认值与 aiConfig 注册表一致 */
const DEFAULT_MAX_RETRIES = AI_REQUEST_DEFAULTS.maxRetries;
const DEFAULT_REQUEST_TIMEOUT_MS = AI_REQUEST_DEFAULTS.timeoutMs;
const DEFAULT_EMBEDDING_MODEL = '@cf/baai/bge-m3';

/** AI SDK 未导出 ProviderOptions 类型，从 streamText 参数推导 */
type ModelProviderOptions = NonNullable<Parameters<typeof streamText>[0]['providerOptions']>;

interface ResolvedModelRuntime {
  model: LanguageModel;
  config: ModelConfig;
}

export interface EmbeddingProvider {
  modelKey: string;
  embed(texts: string[]): Promise<number[][]>;
}

/** 供 Socle 组件运行时复用同一份模型解析、密钥解密与超时配置 */
export async function resolveSocleModelConfig(env: Env, userId: string, modelId?: string): Promise<ModelConfig> {
  return resolveNormalizedConfig(env, userId, modelId);
}

export async function resolveSocleModelApiKey(env: Env, config: ModelConfig): Promise<string | undefined> {
  return resolveApiKey(env, config);
}

export async function resolveSocleRequestSettings(
  env: Env
): Promise<{ maxRetries: number; timeoutMs: number; thinkingBudget: number }> {
  return getRuntimeSettings(env);
}

export async function resolveSocleVisionTimeoutMs(env: Env): Promise<number> {
  return getVisionTimeoutMs(env);
}

/**
 * 解析调用配置：显式模型 ID → 活动模型 → 默认 Workers AI。
 * 显式传入 `@cf/...` 但未落库时合成 Workers AI 配置，保留功能配置直填模型 ID 的语义。
 */
async function resolveModelConfig(env: Env, userId: string, modelId?: string): Promise<ModelConfig> {
  if (modelId) {
    const matched = await getModelById(env, userId, modelId);
    if (matched) return matched;
    if (modelId.startsWith('@cf/')) return buildWorkersAiConfig(env, userId, modelId);
  }

  const active = await getActiveModel(env, userId);
  if (active) return active;

  return buildWorkersAiConfig(env, userId);
}

function normalizeWorkersAiConfig(config: ModelConfig): ModelConfig {
  const resolvedModelId = pickSupportedModelId(config.modelId, config.name);
  if (!resolvedModelId) {
    throw new AiError(
      'AI_CONFIG_INVALID',
      `模型「${config.name}」的 modelId「${config.modelId}」不是 Cloudflare 可识别的模型 ID，请改为 ${MODEL_ID_FORMAT_HINT}`
    );
  }

  if (resolvedModelId !== config.modelId) {
    logger.warn(AI_LOG_MODULE, 'Model config modelId repaired at runtime', {
      modelRecordId: config.id,
      storedModelId: config.modelId,
      resolvedModelId,
    });
    return { ...config, modelId: resolvedModelId };
  }

  return config;
}

/** 供 Socle 探测路径复用：Workers AI 模型 ID 归一化（与后台功能同一口径） */
export function normalizeSocleModelConfig(config: ModelConfig): ModelConfig {
  return config.provider === 'workers_ai' ? normalizeWorkersAiConfig(config) : config;
}

async function resolveApiKey(env: Env, config: ModelConfig): Promise<string | undefined> {
  if (!config.apiKeyEncrypted) return undefined;

  if (!isAesGcmFormat(config.apiKeyEncrypted)) {
    return config.apiKeyEncrypted;
  }

  try {
    return await decryptCredential(config.apiKeyEncrypted, getEncryptionKey(env));
  } catch (error) {
    throw new AiError('AI_CONFIG_INVALID', '模型 API Key 解密失败', { cause: error });
  }
}

/** ModelConfig → AI SDK LanguageModel，三种协议在这里收口 */
async function createLanguageModel(env: Env, config: ModelConfig): Promise<LanguageModel> {
  switch (config.provider) {
    case 'workers_ai': {
      if (!env.AI) {
        throw new AiError('AI_CONFIG_INVALID', 'Workers AI 绑定未配置');
      }
      const ai = createAI({ binding: env.AI });
      return ai(config.modelId as CloudflareLanguageModelId);
    }

    case 'openai_compatible': {
      if (!config.apiEndpoint) {
        throw new AiError('AI_CONFIG_INVALID', 'OpenAI 兼容模型缺少 API Endpoint');
      }
      const apiKey = await resolveApiKey(env, config);
      if (!apiKey && config.requiresApiKey !== false) {
        throw new AiError('AI_CONFIG_INVALID', 'OpenAI 兼容模型缺少 API Key');
      }
      const provider = createOpenAICompatible({
        name: OPENAI_COMPAT_PROVIDER_NAME,
        baseURL: config.apiEndpoint,
        apiKey: apiKey ?? 'not-needed',
        headers: config.headers,
      });
      return provider.languageModel(config.modelId);
    }

    case 'anthropic': {
      const apiKey = await resolveApiKey(env, config);
      if (!apiKey && config.requiresApiKey !== false) {
        throw new AiError('AI_CONFIG_INVALID', 'Anthropic 模型缺少 API Key');
      }
      const provider = createAnthropic({
        apiKey: apiKey ?? 'not-needed',
        baseURL: config.apiEndpoint || undefined,
        headers: config.headers,
      });
      return provider.languageModel(config.modelId);
    }

    default:
      throw new AiError('AI_CONFIG_INVALID', `不支持的模型供应商: ${String(config.provider)}`);
  }
}

/** 解析并创建可调用的模型实例（Agent 主链路使用） */
export async function resolveModelRuntime(env: Env, userId: string, modelId?: string): Promise<ResolvedModelRuntime> {
  const config = await resolveNormalizedConfig(env, userId, modelId);
  const model = await createLanguageModel(env, config);
  return { model, config };
}

/**
 * 回退模型列表：只读配置，去重、去空、排除主模型，最多 3 个。
 * 放在 modelRuntime 内，保证 Agent 流式与 Socle 后台链路共用同一份策略。
 */
export async function resolveFallbackModelIds(env: Env, primaryModelId: string): Promise<string[]> {
  const [enabled, raw] = await Promise.all([
    getAiConfigBoolean(env, 'ai.model.fallback_enabled', AI_MODEL_DEFAULTS.fallbackEnabled),
    getAiConfigJson<string[]>(env, 'ai.model.fallback_models', [...AI_MODEL_DEFAULTS.fallbackModels]),
  ]);
  if (!enabled || !Array.isArray(raw)) return [];

  const seen = new Set<string>([primaryModelId]);
  const result: string[] = [];
  for (const id of raw) {
    if (typeof id !== 'string') continue;
    const trimmed = id.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= 3) break;
  }
  return result;
}

/**
 * Agent 启动阶段回退：主模型配置无效/不可解析时尝试回退列表。
 * 注意：流式开始后的网络中断不在本函数覆盖范围内（那需要重放整轮对话，风险更高）。
 */
export async function resolveModelRuntimeWithFallback(
  env: Env,
  userId: string,
  modelId?: string
): Promise<ResolvedModelRuntime> {
  try {
    return await resolveModelRuntime(env, userId, modelId);
  } catch (error) {
    const fallbackIds = await resolveFallbackModelIds(env, modelId ?? '');
    for (const fallbackId of fallbackIds) {
      try {
        logger.warn(AI_LOG_MODULE, 'Primary model unavailable, trying fallback', { modelId, fallbackId });
        return await resolveModelRuntime(env, userId, fallbackId);
      } catch {
        // 继续尝试下一个
      }
    }
    throw error;
  }
}

/**
 * 思考参数 → AI SDK providerOptions。
 *
 * - OpenAI 兼容：`@ai-sdk/openai-compatible` 会把 provider 名下的未知字段原样并入请求体，
 *   与旧的 extraBody 行为等价。
 * - Anthropic：SDK 只接受 `thinking.type + budgetTokens`，预算来自配置。
 * - Workers AI：旧适配器本就忽略 extraBody，保持不传。
 */
export function buildProviderOptions(
  featureType: AiFeatureType = 'chat',
  config: ModelConfig,
  thinkingBudget: number = AI_MODEL_DEFAULTS.anthropicThinkingBudget
): ModelProviderOptions | undefined {
  if (!config.supportsThinking) return undefined;

  const { thinkingParamFormat, thinkingParamName, thinkingEnabledValue, thinkingDisabledValue, thinkingNestedKey } =
    config;
  if (!thinkingParamFormat || !thinkingParamName) return undefined;

  let disabledFeatures = ['image_caption', 'image_tag', 'image_analysis', 'file_summary'];
  if (config.disableThinkingForFeatures) {
    try {
      disabledFeatures = JSON.parse(config.disableThinkingForFeatures) as string[];
    } catch {
      // 配置损坏时沿用默认
    }
  }

  const enabled = !disabledFeatures.includes(featureType);
  const value = enabled ? (thinkingEnabledValue ?? 'enabled') : (thinkingDisabledValue ?? 'disabled');

  if (config.provider === 'anthropic') {
    if (!enabled) return undefined;
    return {
      anthropic: { thinking: { type: 'enabled', budgetTokens: thinkingBudget } },
    } as ModelProviderOptions;
  }

  if (config.provider !== 'openai_compatible') return undefined;

  let payload: Record<string, unknown>;
  switch (thinkingParamFormat) {
    case 'boolean':
      payload = { [thinkingParamName]: value === 'true' || value === '1' };
      break;
    case 'string':
      payload = { [thinkingParamName]: value };
      break;
    case 'object':
      payload = thinkingNestedKey
        ? { [thinkingParamName]: { [thinkingNestedKey]: value } }
        : { [thinkingParamName]: value };
      break;
    default:
      return undefined;
  }

  return { [OPENAI_COMPAT_PROVIDER_NAME]: payload } as ModelProviderOptions;
}

async function getRuntimeSettings(
  env: Env
): Promise<{ maxRetries: number; timeoutMs: number; thinkingBudget: number }> {
  try {
    const [maxRetries, timeoutMs, thinkingBudget] = await Promise.all([
      getAiConfigNumber(env, 'ai.request.max_retries', DEFAULT_MAX_RETRIES),
      getAiConfigNumber(env, 'ai.request.timeout_ms', DEFAULT_REQUEST_TIMEOUT_MS),
      getAiConfigNumber(env, 'ai.model.anthropic_thinking_budget', AI_MODEL_DEFAULTS.anthropicThinkingBudget),
    ]);
    return { maxRetries, timeoutMs, thinkingBudget };
  } catch {
    return {
      maxRetries: DEFAULT_MAX_RETRIES,
      timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      thinkingBudget: AI_MODEL_DEFAULTS.anthropicThinkingBudget,
    };
  }
}

async function resolveNormalizedConfig(env: Env, userId: string, modelId?: string): Promise<ModelConfig> {
  return normalizeSocleModelConfig(await resolveModelConfig(env, userId, modelId));
}

/** 视觉请求独立超时：截图/大图比纯文本慢一个数量级，复用普通请求超时会误杀 */
async function getVisionTimeoutMs(env: Env): Promise<number> {
  try {
    return await getAiConfigNumber(env, 'ai.request.vision_timeout_ms', AI_REQUEST_DEFAULTS.visionTimeoutMs);
  } catch {
    return AI_REQUEST_DEFAULTS.visionTimeoutMs;
  }
}

/** 配置校验：替代三个 adapter 各自的 validateConfig */
export function validateModelConfig(config: ModelConfig): { valid: boolean; error?: string } {
  if (config.provider === 'workers_ai') {
    if (!config.modelId) return { valid: false, error: 'Workers AI 模型 ID 不能为空' };
    if (!config.modelId.startsWith('@cf/') && config.modelId !== '__custom__') {
      return { valid: false, error: 'Invalid Workers AI model ID. Must start with @cf/' };
    }
    return { valid: true };
  }

  if (!config.apiEndpoint) {
    return {
      valid: false,
      error: config.provider === 'anthropic' ? 'Anthropic 模型缺少 API Endpoint' : '请先在供应商页配置 Base URL',
    };
  }

  try {
    new URL(config.apiEndpoint);
  } catch {
    return { valid: false, error: 'Invalid API endpoint URL' };
  }

  if (!config.modelId) {
    return { valid: false, error: 'Model ID is required' };
  }

  return { valid: true };
}

/**
 * 嵌入模型统一使用 Workers AI（向量索引与记忆召回共用）。
 * 传入 userId 时按 embedding token 预扣配额并记账：embedding 同样按量计费，
 * 调用方不再各自 recordUsage，避免漏记/重复记。
 */
export async function resolveEmbeddingProvider(
  env: Env,
  options: { userId?: string; feature?: string } = {}
): Promise<EmbeddingProvider> {
  const modelKey = await getAiConfigString(env, 'ai.default_model.embedding', DEFAULT_EMBEDDING_MODEL);
  return createSocleEmbeddingProvider(env, modelKey, options);
}
