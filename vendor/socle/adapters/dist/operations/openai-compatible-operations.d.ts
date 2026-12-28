import { type EmbedOperationInput, type EmbedOperationOutput, type ImageOperationInput, type ImageOperationOutput, type OperationDriver, type RerankOperationInput, type RerankOperationOutput, type TranscribeOperationInput, type TranscribeOperationOutput } from '@socle/core';
import type { OpenAiCompatibleDriverOptions } from '../chat/openai-compatible.js';
export interface OpenAiEmbedDriverOptions extends OpenAiCompatibleDriverOptions {
    /** 单批最大文本数（超出自动分片并按原顺序拼接，默认 64） */
    maxBatchSize?: number;
}
/** OpenAI 兼容 `/embeddings` driver：支持自动分批、向量顺序还原与用量累计 */
export declare function createOpenAiCompatibleEmbedDriver(options?: OpenAiEmbedDriverOptions): OperationDriver<EmbedOperationInput, EmbedOperationOutput>;
/** OpenAI 兼容 multipart `/audio/transcriptions` driver：data URL → Blob 上传，空转写文本仍视为有效响应 */
export declare function createOpenAiCompatibleTranscribeDriver(options?: OpenAiCompatibleDriverOptions): OperationDriver<TranscribeOperationInput, TranscribeOperationOutput>;
/** OpenAI 兼容 `/images/generations` driver：url / b64_json 归一化为 GeneratedImage */
export declare function createOpenAiCompatibleImageDriver(options?: OpenAiCompatibleDriverOptions): OperationDriver<ImageOperationInput, ImageOperationOutput>;
/** OpenAI 兼容 / Cohere / Jina / SiliconFlow `/rerank` driver */
export declare function createOpenAiCompatibleRerankDriver(options?: OpenAiCompatibleDriverOptions): OperationDriver<RerankOperationInput, RerankOperationOutput>;
