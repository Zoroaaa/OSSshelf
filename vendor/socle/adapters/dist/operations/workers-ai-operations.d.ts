import { type EmbedOperationInput, type EmbedOperationOutput, type ImageOperationInput, type ImageOperationOutput, type OperationDriver, type RerankOperationInput, type RerankOperationOutput, type TranscribeOperationInput, type TranscribeOperationOutput } from '@socle/core';
import { type WorkersAiDriverOptions } from '../chat/workers-ai.js';
/** Workers AI 嵌入 driver：`{ text }` 输入，兼容 `data` 的二维数组 / 单条扁平向量与 `result` 包裹 */
export declare function createWorkersAiEmbedDriver(options: WorkersAiDriverOptions): OperationDriver<EmbedOperationInput, EmbedOperationOutput>;
/** Workers AI 音频转写 driver：data URL → base64 音频与可选 language / prompt，空文本视为合法转写结果 */
export declare function createWorkersAiTranscribeDriver(options: WorkersAiDriverOptions): OperationDriver<TranscribeOperationInput, TranscribeOperationOutput>;
/** Workers AI 生图 driver：兼容 `{ image: base64 }`、`{ images: [...] }`、Response / 二进制流与 url 结果 */
export declare function createWorkersAiImageDriver(options: WorkersAiDriverOptions): OperationDriver<ImageOperationInput, ImageOperationOutput>;
/** Workers AI 重排 driver（兼容 bge-reranker 系列 `{ query, contexts }` 与结果数组） */
export declare function createWorkersAiRerankDriver(options: WorkersAiDriverOptions): OperationDriver<RerankOperationInput, RerankOperationOutput>;
