/**
 * features.ts
 * AI 文件处理功能模块（重构版）
 *
 * 功能:
 * - 文件摘要生成（支持自定义模型）
 * - 图片智能标签+描述（支持自定义模型）
 * - 智能重命名建议（支持自定义模型）
 * - 自动文件处理流程
 *
 * 改进:
 * - 统一使用 modelRuntime 调用模型
 * - 支持功能级模型配置
 * - 完善默认回退机制
 */

import type { Env } from '../../types/env';
import { getDb, files, storageBuckets } from '../../db';
import { eq } from 'drizzle-orm';
import { getEncryptionKey } from '../crypto';
import { isEditableFile, logger, logAiError } from '@osshelf/shared';
import { indexFileVector, buildFileTextForVector } from './vectorIndex';
import { createTaskRecord } from './aiTaskQueue';
import { invalidateAsset } from './assetInvalidation';
import { completeText, type CompleteRequest } from './modelRuntime';
import type { ComponentManifest } from '@socle/components';
import { OSSSHELF_COMPONENTS } from './ossshelfComponents';
import { runOsshelfChatComponent, transcribeWithSocle } from './socleRuntime';
import { decryptSecret } from '../s3client';
import { AI_EXTRACT_DEFAULTS, getAiConfigString, getAiConfigBoolean, getAiConfigNumber } from './aiConfigService';
import {
  extractDocumentText,
  isDocumentFile,
  isDocumentTextFresh,
  type DocumentExtractOptions,
  type DocumentExtractResult,
} from './documentExtract';
import { uint8ArrayToBase64, fetchFileBuffer, formatBytes } from './utils';
import { decodeTextContent } from '../fileContentHelper';
import { getModelById } from './modelService';
import type { AiFeatureType } from './types';
import type { TelegramBotConfig } from '../telegramClient';

/** 摘要输入文件大小默认上限；实际以 ai.summary.max_file_bytes 配置为准 */
const DEFAULT_SUMMARY_MAX_FILE_BYTES = 30 * 1024 * 1024;

/**
 * 解码后仍含大量替换符/控制字符，说明编码未知或文件本身是二进制。
 * 这类内容送给模型只会得到「无法识别」的无效摘要，按空内容处理并给出编码提示。
 */
function isUndecodableText(text: string): boolean {
  if (!text) return true;
  let invalid = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    // U+FFFD 替换符 + 除 \t \n \r 外的控制字符
    if (code === 0xfffd || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)) invalid++;
  }
  return invalid / text.length > 0.1;
}

/**
 * Workers AI toMarkdown 解析 PDF。
 * 本地 latin1 扫描器只能处理 `(...) Tj` 字面量，中文 PDF 普遍是 `<...> Tj` + ToUnicode CID 映射，
 * 因此 PDF 必须先走 toMarkdown；未绑定 AI、超限或转换失败时返回 null 让调用方回退。
 */
async function convertPdfToText(
  env: Env,
  bytes: Uint8Array,
  fileName: string,
  maxChars: number
): Promise<string | null> {
  if (!env.AI) return null;
  const maxBytes = await getAiConfigNumber(env, 'ai.summary.max_file_bytes', DEFAULT_SUMMARY_MAX_FILE_BYTES);
  if (bytes.byteLength > maxBytes) return null;

  try {
    const result = await env.AI.toMarkdown(
      { name: fileName, blob: new Blob([bytes as BlobPart], { type: 'application/pdf' }) },
      { conversionOptions: { output: { format: 'text' }, pdf: { metadata: false } } }
    );
    if (Array.isArray(result)) return null;
    if (result.format === 'error') {
      logger.warn('AI', 'Workers AI PDF 转换失败', { fileName, error: result.error });
      return null;
    }
    return result.data?.trim().slice(0, maxChars) || null;
  } catch (error) {
    logger.warn('AI', 'Workers AI PDF 转换异常，回退本地文本层抽取', { fileName }, error);
    return null;
  }
}

/** 文档正文抽取统一入口：PDF 注入 toMarkdown，Office 仍走本地 ZIP/XML 解析 */
export async function extractDocumentTextWithAi(
  env: Env,
  buffer: ArrayBuffer,
  mimeType: string,
  fileName: string,
  maxChars: number,
  options: DocumentExtractOptions = {}
): Promise<DocumentExtractResult | null> {
  return extractDocumentText(buffer, mimeType, fileName, maxChars, {
    ...options,
    convertPdf: (bytes) => convertPdfToText(env, bytes, fileName, maxChars),
  });
}

const SUMMARY_PROMPTS: Record<string, string> = {
  default: '你是文件助手。请用简洁的中文（不超过3句话）概括文件主要内容。',
  code: '你是代码分析助手。请概括以下代码的功能、主要类/函数/接口、核心逻辑。（不超过4句话）',
  markdown: '你是技术文档助手。请概括 Markdown 文档的结构、主要章节和核心内容。（不超过3句话）',
  data: '你是数据分析助手。请概括数据/配置文件的结构、关键字段和主要内容。（不超过3句话）',
};

async function getSummaryPromptFromConfig(env: Env): Promise<Record<string, string>> {
  try {
    const defaultPrompt = await getAiConfigString(env, 'ai.summary.prompt.default', SUMMARY_PROMPTS.default);
    const codePrompt = await getAiConfigString(env, 'ai.summary.prompt.code', SUMMARY_PROMPTS.code);
    const markdownPrompt = await getAiConfigString(env, 'ai.summary.prompt.markdown', SUMMARY_PROMPTS.markdown);
    const dataPrompt = await getAiConfigString(env, 'ai.summary.prompt.data', SUMMARY_PROMPTS.data);

    return {
      default: defaultPrompt,
      code: codePrompt,
      markdown: markdownPrompt,
      data: dataPrompt,
    };
  } catch {
    logger.warn('AI', 'Failed to load prompts from config, using defaults');
    return SUMMARY_PROMPTS;
  }
}

function getSummaryPrompt(mimeType: string | null, fileName: string, customPrompts?: Record<string, string>): string {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';

  const codeExts = [
    'js',
    'jsx',
    'ts',
    'tsx',
    'py',
    'java',
    'go',
    'rs',
    'c',
    'cpp',
    'h',
    'hpp',
    'cs',
    'rb',
    'php',
    'swift',
    'kt',
    'scala',
    'r',
    'sql',
    'sh',
    'bash',
    'html',
    'htm',
    'css',
    'scss',
    'less',
    'vue',
    'svelte',
  ];

  const dataExts = ['json', 'xml', 'yaml', 'yml', 'toml', 'ini', 'env'];

  const prompts = customPrompts || SUMMARY_PROMPTS;

  if (ext === 'md' || ext === 'markdown') {
    return prompts.markdown;
  }

  if (codeExts.includes(ext)) {
    return prompts.code;
  }

  if (dataExts.includes(ext)) {
    return prompts.data;
  }

  if (
    mimeType === 'application/json' ||
    mimeType === 'application/xml' ||
    mimeType === 'application/javascript' ||
    mimeType?.includes('yaml')
  ) {
    return prompts.data;
  }

  if (mimeType?.startsWith('text/') && mimeType !== 'text/plain') {
    return prompts.code;
  }

  return prompts.default;
}

// 默认模型 ID（当用户未配置时使用）- 现在从配置表读取
async function getDefaultModels(env: Env): Promise<Record<string, string>> {
  try {
    const [chatModel, visionModel] = await Promise.all([
      getAiConfigString(env, 'ai.default_model.chat', '@cf/meta/llama-3.1-8b-instruct'),
      getAiConfigString(env, 'ai.default_model.vision', '@cf/meta/llama-4-scout-17b-16e-instruct'),
    ]);

    return {
      summary: chatModel,
      imageCaption: visionModel,
      imageTag: visionModel,
      rename: chatModel,
    };
  } catch {
    logger.warn('AI', 'Failed to load default models from config, using hardcoded fallback');
    return {
      summary: '@cf/meta/llama-3.1-8b-instruct',
      imageCaption: '@cf/meta/llama-4-scout-17b-16e-instruct',
      imageTag: '@cf/meta/llama-4-scout-17b-16e-instruct',
      rename: '@cf/meta/llama-3.1-8b-instruct',
    };
  }
}

export interface SummaryResult {
  summary: string;
  cached: boolean;
}

export interface ImageTagResult {
  tags: string[];
  caption?: string;
}

export interface RenameSuggestion {
  suggestions: string[];
}

// 功能级模型配置接口
export type { FeatureModelConfig } from './featureConfigService';
import { getFeatureModelConfig, type FeatureModelConfig } from './featureConfigService';

// AiFeatureType 到 FeatureModelConfig 键名的映射
function mapFeatureTypeToConfigKey(featureType: string): keyof FeatureModelConfig {
  const mapping: Record<string, keyof FeatureModelConfig> = {
    file_summary: 'summary',
    summary: 'summary',
    image_caption: 'imageCaption',
    image_tag: 'imageTag',
    image_analysis: 'imageCaption',
    chat: 'summary',
    rename: 'rename',
  };
  return mapping[featureType] || 'summary';
}

/**
 * 摘要能力口径：文本/代码、PDF/Office、音频、视频。
 * 视频基于音轨转写生成摘要；体积上限由 ai.transcription.max_file_size_bytes 控制。
 */
export function canGenerateSummary(mimeType: string | null, fileName: string): boolean {
  return (
    isEditableFile(mimeType, fileName) ||
    isDocumentFile(mimeType, fileName) ||
    isAudioFile(mimeType) ||
    isVideoFile(mimeType)
  );
}

export function isVideoFile(mimeType: string | null): boolean {
  return mimeType?.startsWith('video/') ?? false;
}

export function isImageFile(mimeType: string | null): boolean {
  return mimeType?.startsWith('image/') ?? false;
}

export function isAudioFile(mimeType: string | null): boolean {
  return mimeType?.startsWith('audio/') ?? false;
}

/**
 * 判断文件是否应该建立向量索引
 *
 * 核心原则：
 * 1. 向量索引通过 buildFileTextForVector() 构建文本，会自动降级到元数据
 * 2. 即使是图片/视频，如果有 AI 标签/摘要，索引也有意义
 * 3. 只排除明确无意义的情况：超大文件、压缩包、二进制可执行文件
 *
 * 使用场景：
 * - 文件上传时自动触发索引
 * - 批量手动索引时过滤无效文件
 */
export function shouldIndexFile(mimeType: string | null, _fileSize?: number): boolean {
  // 注意：不做文件大小限制。
  // buildFileTextForVector 内部已对内容截断至 50000 字符，
  // 分块上限 20 块，实际送给 embedding 的 token 量是固定的，
  // 大文件不会增加嵌入成本。

  // 无 MIME 类型时允许尝试（依赖文件名和元数据）
  if (!mimeType) return true;

  // 压缩包 → 无法提取有意义的内容，且文件名通常无语义价值
  if (
    mimeType === 'application/zip' ||
    mimeType === 'application/x-rar-compressed' ||
    mimeType === 'application/x-7z-compressed' ||
    mimeType === 'application/x-tar' ||
    mimeType === 'application/gzip'
  ) {
    return false;
  }

  // 可执行文件 → 无语义价值
  if (mimeType === 'application/x-msdownload' || mimeType === 'application/x-dosexec') {
    return false;
  }

  // 其余类型都允许索引：
  // - text/*, application/json, PDF, 代码等 → 提取内容
  // - image/video/audio → 降级使用文件名 + AI 标签 + AI 摘要
  return true;
}

export function isAIConfigured(env: Env): boolean {
  return !!(env.AI || env.VECTORIZE);
}

async function resolveFeatureModelId(
  env: Env,
  userId: string,
  featureType: AiFeatureType
): Promise<string> {
  const defaultModels = await getDefaultModels(env);
  const featureConfig = await getFeatureModelConfig(env, userId);
  const configKey = mapFeatureTypeToConfigKey(featureType);
  return featureConfig[configKey] || defaultModels[configKey] || defaultModels.summary;
}

/**
 * 通过统一模型运行时调用聊天模型
 * 自定义模型与 Workers AI 均走 AI SDK，记账在 modelRuntime 内完成
 */
async function callChatModel(
  env: Env,
  userId: string,
  featureType: AiFeatureType,
  request: CompleteRequest,
  signal?: AbortSignal,
  modelIdOverride?: string
): Promise<string> {
  const defaultModels = await getDefaultModels(env);
  const featureConfig = await getFeatureModelConfig(env, userId);
  const configKey = mapFeatureTypeToConfigKey(featureType);
  const customModelId = featureConfig[configKey];
  const effectiveModelId = modelIdOverride || customModelId || defaultModels[configKey] || defaultModels.summary;

  try {
    const result = await completeText(env, userId, { ...request, featureType }, { modelId: effectiveModelId, signal });
    return result.content;
  } catch (error) {
    if (signal?.aborted) {
      throw new DOMException('The operation was aborted', 'AbortError');
    }

    logger.error('AI', 'Chat model call failed', { featureType, modelId: effectiveModelId }, error);
    throw error;
  }
}

/**
 * 调用图片理解模型（统一走 AI SDK；Workers AI 视觉由 runtime 走原生输入）
 */
async function callVisionModel(
  env: Env,
  userId: string,
  defaultModelId: string,
  imageData: number[],
  prompt: string,
  mimeType: string = 'image/jpeg',
  /** 依次取第一个已配置的功能模型；OCR 可回退到图片描述模型 */
  featureKeys: Array<keyof FeatureModelConfig> = ['imageCaption'],
  manifest: ComponentManifest = OSSSHELF_COMPONENTS.imageCaption
): Promise<string> {
  const featureConfig = await getFeatureModelConfig(env, userId);
  const visionModelId = featureKeys.map((key) => featureConfig[key]).find(Boolean) || defaultModelId;

  try {
    const result = await runOsshelfChatComponent({
      env,
      userId,
      featureType: 'image_caption',
      manifest,
      input: { image: `data:${mimeType};base64,${uint8ArrayToBase64(imageData)}` },
      modelId: visionModelId,
      paramsOverride: { instruction: prompt },
      vision: true,
    });
    return result.content.trim() || '';
  } catch (error) {
    logger.error('AI', 'Vision model call failed', { modelId: visionModelId }, error);
    throw error;
  }
}

/**
 * 文档内图片描述：复用 OCR/图片描述模型，把说明插回文档原位置。
 * 摘要与索引共用；不写 files.ocr_text，避免覆盖单文件 OCR 结果。
 */
export async function describeDocumentImage(
  env: Env,
  userId: string,
  image: { name: string; mimeType: string; bytes: Uint8Array }
): Promise<string> {
  const defaultModels = await getDefaultModels(env);
  const raw = await callVisionModel(
    env,
    userId,
    defaultModels.imageCaption,
    Array.from(image.bytes),
    '请描述这张图片的内容，并提取图片中的所有文字。输出简洁纯文本，不要客套或解释；如果是图表，请概括图表表达的信息。',
    image.mimeType,
    ['ocr', 'imageCaption']
  );
  return raw.trim().slice(0, 1200);
}

const IMAGE_TAG_PROMPT = `请分析这张图片，生成5-8个描述性标签。

要求：
1. 标签应该描述图片的主要内容、物体、场景、颜色、风格等
2. 每个标签2-6个字，使用中文
3. 只输出标签，用逗号分隔，不要其他任何内容
4. 示例格式：风景,山脉,日落,自然,户外,宁静`;

/**
 * 调用视觉模型生成图片标签（统一走 AI SDK）
 */
async function callVisionModelForTags(
  env: Env,
  userId: string,
  defaultModelId: string,
  imageData: number[],
  mimeType: string = 'image/jpeg'
): Promise<string[]> {
  const featureConfig = await getFeatureModelConfig(env, userId);
  const visionModelId = featureConfig.imageTag || featureConfig.imageCaption || defaultModelId;

  try {
    const result = await runOsshelfChatComponent({
      env,
      userId,
      featureType: 'image_tag',
      manifest: OSSSHELF_COMPONENTS.imageTags,
      input: { image: `data:${mimeType};base64,${uint8ArrayToBase64(imageData)}` },
      modelId: visionModelId,
      paramsOverride: { instruction: IMAGE_TAG_PROMPT },
      vision: true,
    });
    return parseTagsFromText(result.content);
  } catch (error) {
    logger.error('AI', 'Vision model for tags call failed', { modelId: visionModelId }, error);
    throw error;
  }
}

/**
 * 从文本中解析标签
 */
function safeParseTags(aiTagsJson: string): string {
  try {
    const tags: string[] = JSON.parse(aiTagsJson);
    return tags.join(', ');
  } catch {
    return aiTagsJson;
  }
}

function parseTagsFromText(text: string): string[] {
  if (!text) return [];

  const tags = text
    .split(/[,，、\n]/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && t.length <= 10)
    .filter((t) => !/^\d+$/.test(t))
    .filter((t) => !/^(标签|tag|tags)$/i.test(t));

  return [...new Set(tags)].slice(0, 8);
}

/**
 * 摘要缓存版本：抽取/解码链路变更时必须递增。
 * 否则旧摘要仍按 fileId+hash 命中 KV，修复后用户重试拿到的还是上次的错误摘要。
 */
const SUMMARY_CACHE_VERSION = 'v2';

/** FNV-1a 短哈希：只用于把模型/提示词压成稳定的 KV 键片段 */
function shortHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export async function generateFileSummary(
  env: Env,
  fileId: string,
  content?: string,
  userId?: string,
  signal?: AbortSignal,
  options: { force?: boolean; autoReindex?: boolean } = {}
): Promise<SummaryResult> {
  const db = getDb(env.DB);
  const file = await db.select().from(files).where(eq(files.id, fileId)).get();

  if (!file) {
    throw new Error('File not found');
  }

  const effectiveUserId = userId || file.userId || 'default';
  const summaryModelId = await resolveFeatureModelId(env, effectiveUserId, 'summary');
  const customPrompts = await getSummaryPromptFromConfig(env);
  const summaryPrompt = getSummaryPrompt(file.mimeType, file.name, customPrompts);

  // 缓存键包含模型与提示词：切换摘要模型或修改提示词后不必等 24h 才能生效
  const cacheKey = `ai:summary:${fileId}:${file.hash || 'unknown'}:${SUMMARY_CACHE_VERSION}:${shortHash(
    `${summaryModelId}\n${summaryPrompt}`
  )}`;
  // 重建摘要必须绕过 KV，否则会直接拿回旧摘要
  const cached = options.force ? null : await env.KV.get(cacheKey);

  if (cached) {
    return { summary: cached, cached: true };
  }

  const summaryMaxFileBytes = await getAiConfigNumber(
    env,
    'ai.summary.max_file_bytes',
    DEFAULT_SUMMARY_MAX_FILE_BYTES
  );
  // 大文件不再静默跳过：明确给出上限与配置项，避免用户以为「点了没反应」
  if (file.size > summaryMaxFileBytes) {
    throw new Error(
      `文件过大（${formatBytes(file.size)}），超过摘要处理上限 ${formatBytes(summaryMaxFileBytes)}，可在 AI 系统配置中调整`
    );
  }
  let summary: string | null = null;

  // PDF 原生输入：仅当摘要模型明确声明 pdf 模态时尝试，失败自动回退文本抽取
  const isPdf = file.mimeType === 'application/pdf' || /\.pdf$/i.test(file.name);
  const isPlainTextFile = isEditableFile(file.mimeType, file.name) && !isDocumentFile(file.mimeType, file.name);
  if (isPdf && !content && file.size <= summaryMaxFileBytes) {
    try {
      const modelConfig = await getModelById(env, effectiveUserId, summaryModelId);
      if (modelConfig?.inputModalities?.includes('pdf')) {
        const pdfBuffer = await fetchFileBuffer(env, file);
        if (pdfBuffer) {
          summary = await callChatModel(
            env,
            effectiveUserId,
            'summary',
            {
              messages: [
                { role: 'system', content: summaryPrompt },
                {
                  role: 'user',
                  content: [
                    { type: 'text', text: `请阅读附件 PDF（文件名：${file.name}），并按系统要求生成摘要。` },
                    {
                      type: 'file',
                      file: {
                        data: uint8ArrayToBase64(new Uint8Array(pdfBuffer)),
                        mediaType: 'application/pdf',
                        filename: file.name,
                      },
                    },
                  ],
                },
              ],
            },
            signal,
            summaryModelId
          );
        }
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      logger.warn('AI', 'PDF 原生摘要失败，回退文本抽取', { fileId }, error);
    }
  }

  if (!summary) {
    let textContent = content;
    if (!textContent) {
      textContent = await extractTextFromFile(env, file, effectiveUserId);
    }

    if (!textContent) {
      throw new Error(
        isPdf
          ? 'PDF 未提取到文本内容，可能是扫描件或文件过大，请换用支持 PDF 原生输入的摘要模型'
          : isAudioFile(file.mimeType) || isVideoFile(file.mimeType)
            ? '无法获取音频/视频转写文本，请检查 Workers AI 配置或文件是否超过转写上限'
            : isPlainTextFile
              ? '文件内容为空或编码无法识别（支持 UTF-8 / GBK / UTF-16），请检查文件内容'
              : '无法获取文件内容，请检查文件存储配置'
      );
    }

    try {
      const result = await runOsshelfChatComponent({
        env,
        userId: effectiveUserId,
        featureType: 'summary',
        manifest: OSSSHELF_COMPONENTS.fileSummary,
        // 文件名通常概括主题（如章节/标题），与正文一起送入能提升摘要准确度
        input: { fileName: file.name, content: textContent },
        modelId: summaryModelId,
        systemOverride: summaryPrompt,
        ...(signal ? { signal } : {}),
      });
      summary = result.content;
    } catch (error) {
      logAiError('生成摘要', fileId, error);
      throw error;
    }
  }

  if (!summary) {
    throw new Error('生成摘要失败');
  }

  try {
    // 先落库再写缓存：缓存只是加速层，写失败不能回滚已生成的摘要
    await db
      .update(files)
      .set({ aiSummary: summary, aiSummaryAt: new Date().toISOString() })
      .where(eq(files.id, fileId));
    try {
      await env.KV.put(cacheKey, summary, { expirationTtl: 86400 });
    } catch (cacheError) {
      logger.warn('AI', '摘要缓存写入失败，忽略', { fileId }, cacheError);
    }

    // 调用方若自行负责索引（如上传自动流程），用 autoReindex=false 避免重复 embedding
    if (options.autoReindex !== false) {
      await invalidateAsset(env, fileId, { reason: 'summary', reindex: Boolean(file.vectorIndexedAt) });
    }

    return { summary, cached: false };
  } catch (error) {
    logAiError('生成摘要', fileId, error);
    throw error;
  }
}

export async function generateImageTags(
  env: Env,
  fileId: string,
  imageBuffer?: ArrayBuffer,
  userId?: string,
  options: { autoReindex?: boolean } = {}
): Promise<ImageTagResult> {
  const db = getDb(env.DB);
  const file = await db.select().from(files).where(eq(files.id, fileId)).get();

  if (!file) {
    throw new Error('File not found');
  }

  // 校验文件是否为图片类型，防止非图片文件被错误处理
  if (!file.mimeType || !file.mimeType.startsWith('image/')) {
    throw new Error(`不支持的文件类型: ${file.mimeType || '未知'}，仅支持图片格式`);
  }

  let imageData = imageBuffer;
  if (!imageData) {
    imageData = (await fetchFileBuffer(env, file)) ?? undefined;
  }

  if (!imageData) {
    throw new Error('无法获取图片数据，请检查文件存储配置');
  }

  const uint8Array = new Uint8Array(imageData);
  // 视觉模型对图片体积/分辨率有上限，超限在发送前明确失败，避免上游返回难懂的错误
  const maxImageBytes = await getAiConfigNumber(env, 'ai.tool.max_image_size_bytes', 5 * 1024 * 1024);
  if (uint8Array.byteLength > maxImageBytes) {
    throw new Error(
      `图片过大（${formatBytes(uint8Array.byteLength)}），超过 ${formatBytes(maxImageBytes)} 限制，无法进行视觉分析`
    );
  }
  const effectiveUserId = userId || file.userId || 'default';
  const defaultModels = await getDefaultModels(env);
  const actualMimeType = file.mimeType || 'image/jpeg';

  try {
    const [captionResult, tagResult] = await Promise.allSettled([
      callVisionModel(
        env,
        effectiveUserId,
        defaultModels.imageCaption,
        Array.from(uint8Array),
        '请详细描述这张图片的内容，包括画面主体、颜色、构图等。如果有文字请准确转录。使用中文回答。',
        actualMimeType
      ),
      callVisionModelForTags(env, effectiveUserId, defaultModels.imageTag, Array.from(uint8Array), actualMimeType),
    ]);

    let caption = '';
    if (captionResult.status === 'fulfilled') {
      caption = captionResult.value;
    } else {
      logger.warn('AI', 'Image caption failed', { fileId }, captionResult.reason);
    }

    let tags: string[] = [];
    if (tagResult.status === 'fulfilled') {
      tags = tagResult.value;
    } else {
      logger.warn('AI', 'Image tags failed', { fileId }, tagResult.reason);
    }

    if (!caption && tags.length === 0) {
      // 两个视觉调用都失败时不写空标签/空摘要，让任务记为失败并可重试
      throw new Error('图片描述与标签均生成失败，请检查视觉模型配置');
    }

    const now = new Date().toISOString();
    await db
      .update(files)
      .set({
        aiTags: JSON.stringify(tags),
        aiTagsAt: now,
        ...(caption ? { aiSummary: caption, aiSummaryAt: now } : {}),
      })
      .where(eq(files.id, fileId));

    if (options.autoReindex !== false) {
      await invalidateAsset(env, fileId, { reason: 'tags', reindex: Boolean(file.vectorIndexedAt) });
    }
    return { tags, caption };
  } catch (error) {
    logAiError('生成图片标签', fileId, error);
    throw error;
  }
}

/**
 * 图片 OCR：用视觉模型提取文字并落库，再触发资产失效重建检索文本。
 * 与图片标签共用视觉模型与体积上限；无文字时写入空字符串，避免重复调用。
 */
export async function generateImageOcr(
  env: Env,
  fileId: string,
  userId?: string
): Promise<{ text: string; cached: boolean }> {
  const db = getDb(env.DB);
  const file = await db.select().from(files).where(eq(files.id, fileId)).get();
  if (!file) throw new Error('File not found');
  if (!file.mimeType || !file.mimeType.startsWith('image/')) {
    throw new Error(`不支持的文件类型: ${file.mimeType || '未知'}，仅支持图片 OCR`);
  }
  if (file.ocrText) return { text: file.ocrText, cached: true };

  const imageData = await fetchFileBuffer(env, file);
  if (!imageData) throw new Error('无法获取图片数据，请检查文件存储配置');

  const uint8Array = new Uint8Array(imageData);
  const maxImageBytes = await getAiConfigNumber(env, 'ai.tool.max_image_size_bytes', 5 * 1024 * 1024);
  if (uint8Array.byteLength > maxImageBytes) {
    throw new Error(`图片过大（${formatBytes(uint8Array.byteLength)}），超过 OCR 上限`);
  }

  const effectiveUserId = userId || file.userId || 'default';
  const defaultModels = await getDefaultModels(env);

  try {
    const raw = await callVisionModel(
      env,
      effectiveUserId,
      defaultModels.imageCaption,
      Array.from(uint8Array),
      '请提取图片中的所有文字，按自然阅读顺序输出纯文本。不要描述图片，不要添加解释；没有文字则只输出空内容。',
      file.mimeType || 'image/jpeg',
      ['ocr', 'imageCaption'],
      OSSSHELF_COMPONENTS.imageOcr
    );
    const text = raw.trim().slice(0, 20000);
    const now = new Date().toISOString();
    await db.update(files).set({ ocrText: text, updatedAt: now }).where(eq(files.id, fileId));
    await invalidateAsset(env, fileId, { reason: 'ocr', reindex: Boolean(file.vectorIndexedAt) });
    return { text, cached: false };
  } catch (error) {
    logAiError('图片 OCR', fileId, error);
    throw error;
  }
}

/**
 * 音视频转写：Workers AI Whisper → files.transcript_text → 重建检索文本。
 * 体积上限默认 25MB（Whisper 输入上限量级），可用 ai.transcription.max_file_size_bytes 调整。
 */
export async function generateAudioTranscript(
  env: Env,
  fileId: string,
  userId?: string
): Promise<{ text: string; cached: boolean }> {
  const db = getDb(env.DB);
  const file = await db.select().from(files).where(eq(files.id, fileId)).get();
  if (!file) throw new Error('File not found');

  const mime = file.mimeType || '';
  if (!mime.startsWith('audio/') && !mime.startsWith('video/')) {
    throw new Error(`不支持的文件类型: ${mime || '未知'}，仅支持音频/视频转写`);
  }
  if (file.transcriptText) return { text: file.transcriptText, cached: true };

  const buffer = await fetchFileBuffer(env, file);
  if (!buffer) throw new Error('无法获取音视频数据，请检查文件存储配置');

  const maxBytes = await getAiConfigNumber(env, 'ai.transcription.max_file_size_bytes', 25 * 1024 * 1024);
  if (buffer.byteLength > maxBytes) {
    throw new Error(`文件过大（${formatBytes(buffer.byteLength)}），超过转写上限 ${formatBytes(maxBytes)}`);
  }

  try {
    const result = await transcribeWithSocle(env, userId || file.userId || 'default', buffer);
    const text = result.text.trim().slice(0, 50000);
    const now = new Date().toISOString();
    await db.update(files).set({ transcriptText: text, updatedAt: now }).where(eq(files.id, fileId));
    await invalidateAsset(env, fileId, { reason: 'transcript', reindex: Boolean(file.vectorIndexedAt) });
    return { text, cached: false };
  } catch (error) {
    logAiError('音视频转写', fileId, error);
    throw error;
  }
}

export async function suggestFileName(
  env: Env,
  fileId: string,
  content?: string,
  userId?: string
): Promise<RenameSuggestion> {
  const db = getDb(env.DB);
  const file = await db.select().from(files).where(eq(files.id, fileId)).get();

  if (!file) {
    throw new Error('File not found');
  }

  const ext = file.name.includes('.') ? `.${file.name.split('.').pop()}` : '';

  let contextForAI: string;
  let isContentBased = false;

  if (canGenerateSummary(file.mimeType, file.name)) {
    let textContent = content;
    if (!textContent) {
      textContent = await extractTextFromFile(env, file, userId || file.userId || 'default');
    }
    if (textContent && textContent.length >= 30) {
      contextForAI = `文件内容：\n${textContent}`;
      isContentBased = true;
    } else {
      contextForAI = `文件类型：${file.mimeType || '未知'}`;
    }
  } else {
    const hints = [
      `文件类型：${file.mimeType || '未知'}`,
      file.aiSummary ? `AI描述：${file.aiSummary}` : '',
      file.aiTags ? `AI标签：${safeParseTags(file.aiTags)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    contextForAI = hints;
  }

  try {
    const result = await runOsshelfChatComponent({
      env,
      userId: userId || file.userId || 'default',
      featureType: 'rename',
      manifest: OSSSHELF_COMPONENTS.renameFile,
      input: {
        fileName: file.name,
        extension: ext || '（无扩展名）',
        contextText: contextForAI,
      },
    });
    const responseText = result.content;

    const suggestions = responseText
      .split('\n')
      .map((s: string) => s.trim())
      .filter((s: string) => {
        if (!s || s.length === 0) return false;
        if (isContentBased && ext && !s.includes('.')) return false;
        return s.length <= 50;
      })
      .slice(0, 3);

    return { suggestions };
  } catch (error) {
    logAiError('智能重命名', fileId, error);
    throw error;
  }
}

export async function suggestFileNameFromContent(
  env: Env,
  content: string,
  mimeType: string | null,
  extension: string,
  userId?: string
): Promise<RenameSuggestion> {
  if (!content || content.trim().length < 30) {
    throw new Error('文件内容太短（少于30字符），无法生成命名建议');
  }

  const ext = extension || '';
  try {
    const result = await runOsshelfChatComponent({
      env,
      userId: userId || 'default',
      featureType: 'rename',
      manifest: OSSSHELF_COMPONENTS.renameContent,
      input: {
        mimeType: mimeType || '未知',
        extension: ext || '（无扩展名）',
        content,
      },
    });
    const responseText = result.content;

    const suggestions = responseText
      .split('\n')
      .map((s: string) => s.trim())
      .filter((s: string) => {
        if (!s || s.length === 0) return false;
        return s.length <= 50;
      })
      .slice(0, 3);

    return { suggestions };
  } catch (error) {
    logAiError('智能命名', 'new-file', error);
    throw error;
  }
}

async function extractTextFromFile(
  env: Env,
  file: typeof files.$inferSelect,
  userId?: string
): Promise<string> {
  if (!canGenerateSummary(file.mimeType, file.name)) {
    return '';
  }

  // 截断超长输入，避免大文件（如小说）token 爆炸导致超时；
  // 上限由系统配置 ai.summary.max_chars 控制（默认 8000 字符 ≈ 2000~3000 tokens）
  const summaryMaxChars = await getAiConfigNumber(
    env,
    'ai.summary.max_chars',
    AI_EXTRACT_DEFAULTS.summaryMaxChars
  );

  if (isDocumentFile(file.mimeType, file.name)) {
    if (isDocumentTextFresh(file)) {
      return (file.documentText ?? '').slice(0, summaryMaxChars);
    }
    try {
      const buffer = await fetchFileBuffer(env, file);
      if (!buffer) return '';
      const extractMaxChars = await getAiConfigNumber(env, 'ai.extract.max_chars', AI_EXTRACT_DEFAULTS.maxChars);
      const extracted = await extractDocumentTextWithAi(env, buffer, file.mimeType ?? '', file.name, extractMaxChars, {
        describeImage: (image) => describeDocumentImage(env, userId || file.userId, image),
      });
      if (!extracted) return '';
      await getDb(env.DB)
        .update(files)
        .set({ documentText: extracted.text, extractVersion: extracted.version })
        .where(eq(files.id, file.id));
      return extracted.text.slice(0, summaryMaxChars);
    } catch (error) {
      logger.warn('AI', '文档正文抽取失败，降级为空', { fileId: file.id }, error);
      return '';
    }
  }

  // 音频/视频摘要基于 Whisper 转写文本；转写失败按空内容处理，由上层给出明确失败原因
  if (isAudioFile(file.mimeType) || isVideoFile(file.mimeType)) {
    try {
      const transcript = file.transcriptText || (await generateAudioTranscript(env, file.id, userId)).text;
      return transcript.slice(0, summaryMaxChars);
    } catch (error) {
      logger.warn('AI', '音频转写失败，摘要降级为空', { fileId: file.id }, error);
      return '';
    }
  }

  try {
    const content = await fetchFileBuffer(env, file);
    if (!content) return '';

    // 与预览/向量索引共用解码（UTF-8/GBK/UTF-16），否则 GBK 文本会被当成乱码送给模型
    const text = decodeTextContent(content) ?? '';
    if (isUndecodableText(text)) {
      logger.warn('AI', '文本编码无法识别，按空内容处理', { fileId: file.id });
      return '';
    }
    return text.length > summaryMaxChars ? text.slice(0, summaryMaxChars) : text;
  } catch (error) {
    logger.error('AI', '提取文件文本失败', { fileId: file.id }, error);
    return '';
  }
}

export async function resolveTgConfig(env: Env, bucketId: string): Promise<TelegramBotConfig | null> {
  const db = getDb(env.DB);
  const bucket = await db.select().from(storageBuckets).where(eq(storageBuckets.id, bucketId)).get();
  if (!bucket || bucket.provider !== 'telegram') return null;
  const encKey = getEncryptionKey(env);
  const botToken = await decryptSecret(bucket.accessKeyId, encKey);
  return { botToken, chatId: bucket.bucketName, apiBase: bucket.endpoint || undefined };
}

export async function autoProcessFile(env: Env, fileId: string, userId?: string): Promise<void> {
  await enqueueAutoProcessFile(env, fileId, userId);
}

/**
 * 将文件上传后的自动AI处理任务入队（推荐方式）
 * 根据文件类型自动判断需要执行的任务：
 * - 图片文件：tags（标签生成）+ summary（图片描述）
 * - 可编辑文本文件：summary（摘要生成）
 * - 所有已处理文件：index（向量索引，需 VECTORIZE 配置）
 *
 * 优先使用 Queue 异步执行（独立 Worker、自动重试、不受请求 CPU 时间限制），
 * 无队列配置时降级为同步直接执行。
 */
export async function enqueueAutoProcessFile(env: Env, fileId: string, userId?: string): Promise<void> {
  if (!isAIConfigured(env)) {
    return;
  }

  const autoProcessEnabled = await getAiConfigBoolean(env, 'ai.feature.auto_process_enabled', true);
  if (!autoProcessEnabled) {
    logger.debug('AI', '自动处理功能已禁用', { fileId });
    return;
  }

  const db = getDb(env.DB);
  const file = await db.select().from(files).where(eq(files.id, fileId)).get();

  if (!file || file.isFolder) {
    return;
  }

  const effectiveUserId = userId || file.userId || 'default';

  const taskTypes: Array<'index' | 'summary' | 'tags'> = [];

  if (isImageFile(file.mimeType)) {
    taskTypes.push('tags');
  }

  if (canGenerateSummary(file.mimeType, file.name)) {
    taskTypes.push('summary');
  }

  // 向量索引：独立判断是否需要索引
  // 即使不需要 summary/tags，只要文件内容可提取就应该建立索引
  const vectorIndexEnabled = await getAiConfigBoolean(env, 'ai.feature.vector_index_enabled', true);
  if (env.VECTORIZE && vectorIndexEnabled) {
    // 检查文件是否适合建立向量索引
    if (shouldIndexFile(file.mimeType, file.size)) {
      taskTypes.push('index');
    }
  }

  if (taskTypes.length === 0) {
    return;
  }

  if (env.AI_TASKS_QUEUE) {
    try {
      // 分离内容任务和索引任务
      const contentTaskTypes = taskTypes.filter((t) => t !== 'index') as Array<'summary' | 'tags'>;
      const hasIndexOnly = contentTaskTypes.length === 0 && taskTypes.includes('index');

      // 纯索引任务：直接创建 index 任务并入队
      if (hasIndexOnly) {
        const task = await createTaskRecord(env, 'index', effectiveUserId, 1);
        await (env.AI_TASKS_QUEUE as any).send({
          body: {
            type: 'index',
            fileId,
            userId: effectiveUserId,
            taskId: task.id,
          },
        });
        logger.info('AI', '文件向量索引任务已入队（纯索引）', { fileId, userId: effectiveUserId });
        return;
      }

      // 混合任务：先执行 summary/tags，完成后自动触发 index
      const task = await createTaskRecord(env, contentTaskTypes[0], effectiveUserId, contentTaskTypes.length);
      const taskId = task.id;
      const needIndex = taskTypes.includes('index');

      const messages = contentTaskTypes.map((type, index) => ({
        body: {
          type,
          fileId,
          userId: effectiveUserId,
          taskId,
          // 只有最后一个任务且需要索引时才触发（避免重复索引）
          triggerIndexOnComplete: needIndex && index === contentTaskTypes.length - 1,
        } as import('../../types/env').AiTaskMessage,
      }));

      await env.AI_TASKS_QUEUE.sendBatch(messages);
      logger.info('AI', '文件AI处理任务已入队', {
        fileId,
        taskTypes: contentTaskTypes,
        needIndex,
        userId: effectiveUserId,
      });
      return;
    } catch (error) {
      logger.warn('AI', '队列发送失败，降级为同步处理', { fileId }, error);
    }
  }

  await autoProcessFileDirect(env, file, effectiveUserId);
}

async function autoProcessFileDirect(env: Env, file: typeof files.$inferSelect, userId: string): Promise<void> {
  const tasks: Promise<void>[] = [];

  if (isImageFile(file.mimeType)) {
    tasks.push(
      generateImageTags(env, file.id, undefined, userId, { autoReindex: false })
        .then(() => {})
        .catch((error) => {
          logAiError('自动图片标签', file.id, error);
        })
    );
  }

  if (canGenerateSummary(file.mimeType, file.name)) {
    tasks.push(
      generateFileSummary(env, file.id, undefined, userId, undefined, { autoReindex: false })
        .then(() => {})
        .catch((error) => {
          logAiError('自动摘要', file.id, error);
        })
    );
  }

  if (tasks.length > 0) {
    await Promise.all(tasks);

    if (env.VECTORIZE) {
      try {
        const text = await buildFileTextForVector(env, file.id);
        if (text && text.trim().length > 0) {
          await indexFileVector(env, file.id, text);
        }
      } catch (error) {
        logAiError('自动向量索引', file.id, error);
      }
    }
  }
}
