/** 内置操作标识：chat 为文本对话，其余为非文本模态（扩展操作仍可用任意非空字符串） */
export type BuiltinOperation = 'chat' | 'embed' | 'transcribe' | 'image' | 'rerank';
export declare const BUILTIN_OPERATIONS: readonly BuiltinOperation[];
/** driver 结果中的 provider 家族标识 */
export type OperationProviderKind = 'external' | 'workers';
export interface EmbedOperationInput {
    /** 单条文本或多条文本；顺序与输出 embeddings 一一对应 */
    input: string | string[];
}
export interface EmbedOperationOutput {
    embeddings: number[][];
    model: string;
    providerKind: OperationProviderKind;
    providerId?: string;
}
export interface TranscribeOperationInput {
    /** 音频 base64 data URL（data:audio/wav;base64,...） */
    audio: string;
    /** 上传文件名；省略时按 data URL 的 mime 推导 */
    filename?: string;
    language?: string;
    prompt?: string;
}
export interface TranscribeOperationOutput {
    text: string;
    language?: string;
    durationSeconds?: number;
    model: string;
    providerKind: OperationProviderKind;
    providerId?: string;
}
export interface ImageOperationInput {
    prompt: string;
    negativePrompt?: string;
    /** OpenAI 兼容尺寸（如 1024x1024）；与 width/height 二选一 */
    size?: string;
    width?: number;
    height?: number;
    steps?: number;
    seed?: number;
}
export interface GeneratedImage {
    dataUrl?: string;
    url?: string;
    mimeType?: string;
    revisedPrompt?: string;
}
export interface ImageOperationOutput {
    images: GeneratedImage[];
    model: string;
    providerKind: OperationProviderKind;
    providerId?: string;
}
export interface RerankOperationInput {
    query: string;
    documents: string[];
    topN?: number;
}
export interface RerankResultItem {
    index: number;
    relevanceScore: number;
    document?: string;
}
export interface RerankOperationOutput {
    results: RerankResultItem[];
    model: string;
    providerKind: OperationProviderKind;
    providerId?: string;
}
