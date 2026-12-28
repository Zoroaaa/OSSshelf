import type { WorkersAiCatalog, WorkersAiCatalogModel, WorkersAiFallbackModel } from './types.js';
export declare const WORKERS_AI_FALLBACK_MODELS: WorkersAiFallbackModel[];
/** 规范化 Cloudflare 实时目录条目；非可调用模型 ID（UUID 等）返回 null 过滤 */
export declare function mapWorkersAiLiveModel(raw: unknown): WorkersAiCatalogModel | null;
export declare function buildFallbackWorkersAiCatalog(options?: {
    configured?: boolean;
    error?: string;
    missing?: string[];
}): WorkersAiCatalog;
export interface WorkersAiCatalogOptions {
    accountId?: string;
    apiToken?: string;
    refresh?: boolean;
    fetch?: typeof fetch;
}
/** 拉取 Workers AI 实时目录；凭据缺失或失败回落内置清单，不抛错 */
export declare function fetchWorkersAiCatalog(options?: WorkersAiCatalogOptions): Promise<WorkersAiCatalog>;
