import { type ModelPolicyLayers, type ModelPolicyOverrides, type OperationId, type ResolvedModelPolicy } from '@socle/core';
import { type ComponentFailure } from './errors.js';
import { type ComponentAgentConfig, type ComponentManifest, type ComponentOutputFormat } from '../manifest/manifest.js';
export interface ComponentPromptOverride {
    template?: string;
    system?: string;
    /** 覆盖图片附件模板列表（传 [] 可清空继承的图片附件） */
    images?: string[];
}
/** 覆盖层可以改已声明的模型策略，但不能改 operation（组件操作契约）与 output（组件输出契约） */
export type ComponentModelOverride = Omit<ModelPolicyOverrides, 'operation' | 'output'>;
export interface ComponentLayerOverrides {
    params?: Record<string, unknown>;
    prompt?: ComponentPromptOverride;
    model?: ComponentModelOverride;
    /** 仅 agent 执行器组件可覆盖 maxSteps / toolChoice */
    agent?: ComponentAgentConfig;
}
export interface ComponentOverrideLayers {
    host?: ComponentLayerOverrides;
    user?: ComponentLayerOverrides;
    call?: ComponentLayerOverrides;
}
export interface ResolvedComponentConfig {
    operation: OperationId;
    outputFormat: ComponentOutputFormat;
    params: Record<string, unknown>;
    prompt: {
        template: string;
        system?: string;
        images?: string[];
    };
    agent?: ComponentAgentConfig;
    policyLayers: ModelPolicyLayers;
    policy: ResolvedModelPolicy;
}
export type ResolveComponentConfigResult = {
    ok: true;
    config: ResolvedComponentConfig;
} | {
    ok: false;
    failure: ComponentFailure;
};
/**
 * 解析组件调用配置：component（manifest）< host < user < call。
 * - params：manifest schema 默认值起步，逐层按键覆盖，未声明参数与类型不合法都直接拒绝
 * - prompt：逐字段覆盖后校验模板与变量引用
 * - model：交给内核固定四层合并；output 恒为 manifest.output.schema
 */
export declare function resolveComponentConfig(manifest: ComponentManifest, layers?: ComponentOverrideLayers): ResolveComponentConfigResult;
