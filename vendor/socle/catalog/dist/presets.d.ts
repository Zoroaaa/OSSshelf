/**
 * presets.ts — 供应商预设目录（代码单一事实来源）
 *
 * 约定：
 * - 预设只提供默认值（协议 / BaseURL / 文档 / logo / 元数据 id / 默认思考参数），
 *   用户的供应商连接可覆盖 BaseURL 与思考配置。
 * - 运行时零外网依赖；模型元数据来自同包 modelsDevCatalog 快照。
 * - 新增预设若带 models.dev 元数据，需同步 scripts/sync-models-dev.mjs 白名单。
 */
import type { ProviderProtocol, ThinkingParamConfig } from '@socle/spec';
export type AiProtocol = 'openai_compatible' | 'anthropic';
export type AiProviderKind = AiProtocol | 'workers_ai';
export type ProviderThinkingConfig = ThinkingParamConfig;
export interface ProviderPreset {
    /** 代码内稳定 id，写入 ai_providers.preset_id */
    id: string;
    name: string;
    kind: AiProviderKind;
    protocol: AiProtocol | null;
    baseUrl: string;
    docsUrl: string;
    logoUrl?: string;
    /** 是否必须填 API Key；本地自定义端点可为 false */
    requiresApiKey: boolean;
    /** models.dev provider id，用于查模型元数据 */
    metadataProviderId?: string;
    defaultInput: string[];
    description: string;
    thinkingConfig?: ProviderThinkingConfig;
}
export declare function isPresetProtocol(value: unknown): value is AiProtocol;
export declare function asProviderProtocol(value: unknown): ProviderProtocol;
export declare const WORKERS_AI_PRESET: ProviderPreset;
/**
 * 第三方供应商预设。
 * 顺序即 UI 展示顺序：国内常用在前，其后为新增国内原厂，再为国际原厂与聚合/推理平台。
 */
export declare const PROVIDER_PRESETS: ProviderPreset[];
export declare function getProviderPreset(id: string | null | undefined): ProviderPreset | undefined;
export declare function getReferenceProviderPresets(): ProviderPreset[];
export declare function presetLogoUrl(preset: ProviderPreset | undefined): string | undefined;
export declare function presetThinkingConfigJson(preset: ProviderPreset | undefined): string | undefined;
