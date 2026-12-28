import { type EmbedOperationInput, type EmbedOperationOutput, type ImageOperationInput, type ImageOperationOutput, type OperationDriver, type TranscribeOperationInput, type TranscribeOperationOutput } from '@socle/core';
import type { OpenAiCompatibleDriverOptions } from '../chat/openai-compatible.js';
/** OpenAI 兼容 `/embeddings` driver：向量输入、顺序与用量解析；错误分类与 chat 一致 */
export declare function createOpenAiCompatibleEmbedDriver(options?: OpenAiCompatibleDriverOptions): OperationDriver<EmbedOperationInput, EmbedOperationOutput>;
/** OpenAI 兼容 multipart `/audio/transcriptions` driver：data URL → Blob 上传，空转写文本仍视为有效响应 */
export declare function createOpenAiCompatibleTranscribeDriver(options?: OpenAiCompatibleDriverOptions): OperationDriver<TranscribeOperationInput, TranscribeOperationOutput>;
/** OpenAI 兼容 `/images/generations` driver：url / b64_json 归一化为 GeneratedImage */
export declare function createOpenAiCompatibleImageDriver(options?: OpenAiCompatibleDriverOptions): OperationDriver<ImageOperationInput, ImageOperationOutput>;
