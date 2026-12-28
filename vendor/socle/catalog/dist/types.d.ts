/**
 * types.ts — 目录包共享类型
 *
 * 纯类型，无运行时依赖：模型能力/价格/元数据、models.dev 快照形状、Workers AI 目录形状。
 */
/** 模型默认操作（由能力派生：chat 优先，其次 embed / rerank / transcribe / image） */
export type ModelOperation = 'chat' | 'embed' | 'transcribe' | 'image' | 'rerank';
/** 逻辑模型层级（用于组件声明偏好档位而非写死模型名） */
export type ModelTier = 'fast' | 'balanced' | 'reasoning' | 'vision' | 'embed' | 'rerank';
export type ModelCapability = 'chat' | 'completion' | 'embedding' | 'vision' | 'function_calling' | 'image_generation' | 'text_to_speech' | 'speech_to_text' | 'translation' | 'rerank' | 'summarization' | 'classification' | 'image_analysis' | 'video_generation';
export interface ModelPricing {
    /** 输入价格（美元 / 百万 tokens，models.dev 口径） */
    input?: number;
    output?: number;
    reasoning?: number;
    cacheRead?: number;
    cacheWrite?: number;
    /** 分阶梯价格阈值（如 200_000 tokens 以上切换高阶单价） */
    tierThresholdTokens?: number;
    tierInput?: number;
    tierOutput?: number;
    /** 按次计费（生图等非 token 操作，美元 / 次） */
    perRequest?: number;
}
export interface ModelMetadata {
    displayName?: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    inputModalities: string[];
    capabilities: ModelCapability[];
    pricing?: ModelPricing;
    supportsThinking: boolean;
    status?: 'alpha' | 'beta' | 'deprecated';
    releaseDate?: string;
    source: 'models.dev' | 'provider' | 'manual';
}
export interface ModelsDevReasoningOption {
    type: 'toggle' | 'effort' | string;
    values?: string[];
}
export interface ModelsDevModelMeta {
    name?: string;
    attachment?: boolean;
    reasoning?: boolean;
    reasoningOptions?: ModelsDevReasoningOption[];
    toolCall?: boolean;
    modalities?: {
        input?: string[];
        output?: string[];
    };
    limit?: {
        context?: number;
        input?: number;
        output?: number;
    };
    cost?: {
        input?: number;
        output?: number;
        reasoning?: number;
        cacheRead?: number;
    };
    status?: 'alpha' | 'beta' | 'deprecated';
    releaseDate?: string;
}
export interface ModelsDevProviderMeta {
    name: string;
    api?: string;
    doc?: string;
    npm?: string;
    env?: string[];
    /** models.dev 上的完整模型数量（快照仅白名单 provider 保留模型明细） */
    modelCount?: number;
    models: Record<string, ModelsDevModelMeta>;
}
export interface ModelsDevSnapshot {
    generatedAt: string;
    providers: Record<string, ModelsDevProviderMeta>;
}
/** 新建供应商时可选的 models.dev 目录条目 */
export interface CatalogProviderItem {
    id: string;
    name: string;
    api?: string;
    doc?: string;
    npm?: string;
    env: string[];
    modelCount: number;
    logoUrl: string;
    /** 是否已有内置预设 */
    hasPreset: boolean;
}
export interface WorkersAiFallbackModel {
    id: string;
    name: string;
    capabilities: string[];
    description: string;
}
export interface WorkersAiCatalogProperty {
    key: string;
    value: string;
}
export interface WorkersAiCatalogModel {
    id: string;
    name: string;
    description: string;
    task: string;
    capabilities: string[];
    properties: WorkersAiCatalogProperty[];
    pricing: string | null;
    beta: boolean;
    deprecated: boolean;
}
export interface WorkersAiCatalog {
    source: 'live' | 'fallback';
    configured: boolean;
    fetchedAt: string | null;
    error?: string;
    /** 未注入的凭据变量名，便于宿主给出配置指引 */
    missing: string[];
    models: WorkersAiCatalogModel[];
}
