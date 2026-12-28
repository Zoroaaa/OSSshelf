/**
 * catalog.ts — models.dev 快照查询、能力派生与运行时快照构建
 *
 * 只做纯函数查询与压缩，不做网络请求与存储（运行时快照由宿主持久化后传入）。
 */
import { MODELS_DEV_SNAPSHOT } from './modelsDevCatalog.js';
import type { CatalogProviderItem, ModelCapability, ModelMetadata, ModelsDevModelMeta, ModelsDevProviderMeta, ModelsDevSnapshot, ModelOperation } from './types.js';
/**
 * 按模型能力推导默认操作：多模态对话（含 vision）优先走 chat，
 * 其次 embedding / rerank / speech_to_text / image_generation；未标注能力按 chat 处理。
 */
export declare function resolveModelOperation(capabilities: readonly string[]): ModelOperation;
export declare function getModelsDevProvider(providerId: string | undefined | null): ModelsDevProviderMeta | undefined;
export declare function lookupModelMetaInProvider(provider: ModelsDevProviderMeta | undefined | null, modelId: string): ModelsDevModelMeta | undefined;
export declare function lookupModelMeta(metadataProviderId: string | undefined | null, modelId: string): ModelsDevModelMeta | undefined;
interface CapabilityHints {
    hasImage?: boolean;
    hasTools?: boolean;
    outputModalities?: string[];
}
export declare function deriveCapabilities(modelId: string, hints?: CapabilityHints): ModelCapability[];
export declare function metadataFromProviderMeta(provider: ModelsDevProviderMeta | undefined | null, modelId: string, fallbackInput: string[]): ModelMetadata | null;
export declare function metadataFromProviderResponse(modelId: string, raw: Record<string, unknown>, fallbackInput: string[]): ModelMetadata;
export declare function manualMetadata(modelId: string, fallbackInput: string[]): ModelMetadata;
/** 合并策略：models.dev 快照优先，供应商实时响应补齐缺失字段，最后回落手工元数据 */
export declare function resolveModelMetadataFromProvider(provider: ModelsDevProviderMeta | undefined | null, modelId: string, fallbackInput: string[], providerRaw?: Record<string, unknown>): ModelMetadata;
/** 同步版本：只查代码内置快照 */
export declare function resolveModelMetadata(metadataProviderId: string | undefined | null, modelId: string, fallbackInput: string[], providerRaw?: Record<string, unknown>): ModelMetadata;
/** 从 models.dev 原始 api.json 构建精简快照（纯函数，供同步与测试） */
export declare function buildSnapshotFromRaw(source: Record<string, unknown>, options?: {
    generatedAt?: string;
    presets?: readonly {
        metadataProviderId?: string;
    }[];
}): ModelsDevSnapshot;
export declare function countSnapshot(snapshot: ModelsDevSnapshot): {
    providerCount: number;
    modelCount: number;
};
/**
 * 生成新建连接可选的 models.dev provider 目录。
 * 过滤规则：必须有可直连的 https 地址；排除含 ${} 占位符的模板 URL（如 Workers AI 的 accounts/${ID}）。
 */
export declare function listCatalogProviders(snapshot: ModelsDevSnapshot, presets?: readonly {
    metadataProviderId?: string;
}[]): CatalogProviderItem[];
export { MODELS_DEV_SNAPSHOT };
