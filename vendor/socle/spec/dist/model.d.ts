/** JSON Schema（内核校验只支持常用子集，见 @socle/core 的 validateJsonSchema）。 */
export type JsonSchema = boolean | {
    [key: string]: unknown;
};
/** 操作标识：内核按操作分派 driver；内置 chat / embed / transcribe / image / rerank，其余为扩展。 */
export type OperationId = 'chat' | 'embed' | 'transcribe' | 'image' | 'rerank' | (string & {});
export declare const DEFAULT_OPERATION: OperationId;
/** 每个目标首次失败后的默认最大重试次数（2 次重试 = 最多 3 次尝试）。 */
export declare const DEFAULT_MAX_RETRIES_PER_TARGET = 2;
/**
 * 外部供应商协议：决定内核按哪个 driver 处理 external 目标。
 * 新增协议 = 扩展该联合类型并注册带 providerProtocol 的 driver，不改内核管线。
 */
export type ProviderProtocol = 'openai_compatible' | 'openai_responses' | 'anthropic' | 'gemini' | (string & {});
export declare const DEFAULT_PROVIDER_PROTOCOL: ProviderProtocol;
/** 思考参数注入方式：object（可选嵌套键）/ boolean / string 三种厂商约定 */
export type ThinkingParamFormat = 'object' | 'boolean' | 'string';
export interface ThinkingParamConfig {
    format: ThinkingParamFormat;
    paramName: string;
    nestedKey?: string;
    enabledValue?: string | boolean;
    disabledValue?: string | boolean;
}
/**
 * 思考模式控制。子字段按策略层合并（上层只改 enabled 时仍沿用下层的 param），
 * 这样模型 target 声明注入格式后，调用层可以用一个开关覆盖开启/关闭。
 */
export interface ThinkingPolicy {
    enabled?: boolean;
    /** 模型/供应商级注入参数；省略时由 driver 默认行为决定 */
    param?: ThinkingParamConfig;
    /** Anthropic 扩展思考预算 tokens */
    budgetTokens?: number;
}
/**
 * 模型级默认设置，挂在 target 上。
 * 优先级：component < host < target.settings < user < call——
 * 模型默认覆盖宿主默认，显式用户/单次覆盖优先。
 */
export interface TargetSettings {
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
    systemPrompt?: string;
    thinking?: ThinkingPolicy;
    promoteReasoningToContent?: boolean;
}
/**
 * 有序降级链中的一个调用目标。
 * - external：外部 provider（providerId 指向宿主提供的外部 API 配置；model 省略时用 provider 默认模型）
 * - workers：Workers AI 绑定下的模型（如 @cf/...）
 */
export type ModelTarget = {
    kind: 'external';
    providerId: string;
    model?: string;
    settings?: TargetSettings;
} | {
    kind: 'workers';
    model: string;
    settings?: TargetSettings;
};
/** 宿主侧的外部 provider 配置（apiKey 由宿主解密后传入，内核不落盘、不写日志）。 */
export interface ExternalProviderConfig {
    id: string;
    name?: string;
    /** 协议，默认 openai_compatible；内核据此选择 driver */
    protocol?: ProviderProtocol;
    baseUrl: string;
    /** 解密后的 API Key；requiresApiKey 为 false 时可不填 */
    apiKey?: string;
    /** 默认模型（target 未指定 model 时使用） */
    model?: string;
    headers?: Record<string, string>;
    /** 默认 true；为 false 时允许无 Key 调用（如本地 OpenAI 兼容服务） */
    requiresApiKey?: boolean;
}
/** 结构化输出自动修复配置：JSON 解析或 schema 校验失败时携带 issues 反馈尝试轻量修复 */
export interface OutputRepairConfig {
    enabled?: boolean;
    /** 最大修复尝试次数（默认 1，上限 2） */
    maxAttempts?: number;
}
/** 输出期望：内核据此开启 JSON / 结构化模式并在返回前解析、校验。 */
export interface OutputExpectation {
    /** 要求模型输出 JSON（response_format）；提供 schema/validate 且未显式设置时默认 true */
    json?: boolean;
    /** 输出 JSON Schema（内核支持的子集） */
    schema?: JsonSchema;
    /** 结构化输出严格模式（OpenAI json_schema / Anthropic forced tool_use） */
    strict?: boolean;
    /** 结构化输出 schema 名称（部分厂商要求合法标识符） */
    schemaName?: string;
    /** 可选：输出不合法时先用错误信息反馈修复，再决定降级 */
    repair?: OutputRepairConfig;
    /** 额外校验，返回 true 视为有效；抛错视为校验失败 */
    validate?: (value: unknown) => boolean;
}
/**
 * 单层策略覆盖。四层从低到高：component < host < user < call。
 * 同名键按层整体覆盖（不做深合并）；例外是 thinking 的子字段按层合并。
 */
export interface ModelPolicyOverrides {
    operation?: OperationId;
    /** 有序降级链；空数组表示禁用 AI */
    targets?: ModelTarget[];
    maxTokens?: number;
    temperature?: number;
    /** JSON 输出模式（response_format=json_object） */
    json?: boolean;
    /** 单次尝试超时（ms） */
    timeoutMs?: number;
    /** 每个目标首次失败后的最大重试次数（默认 2，即最多 3 次尝试） */
    maxRetriesPerTarget?: number;
    /** 默认系统提示词；输入已含 system 消息时不注入 */
    systemPrompt?: string;
    /** 思考模式控制（优先级同上，子字段按层合并） */
    thinking?: ThinkingPolicy;
    /** 当正文为空且存在 reasoning 时是否将 reasoning 提升为 content（默认 false，防止思考过程污染正文/JSON） */
    promoteReasoningToContent?: boolean;
    /** 可选：首目标超过该毫秒数未产出时并发发起下一备选目标（默认关闭） */
    hedgeAfterMs?: number;
    output?: OutputExpectation;
}
export interface ModelPolicyLayers {
    component?: ModelPolicyOverrides;
    host?: ModelPolicyOverrides;
    user?: ModelPolicyOverrides;
    call?: ModelPolicyOverrides;
}
/** 调用策略入参：单层覆盖（视作 call 层）或四层集合 */
export type ModelPolicyInput = ModelPolicyOverrides | ModelPolicyLayers;
export interface ResolvedModelPolicy {
    operation: OperationId;
    targets: ModelTarget[];
    maxTokens?: number;
    temperature?: number;
    json: boolean;
    timeoutMs?: number;
    maxRetriesPerTarget: number;
    systemPrompt?: string;
    thinking?: ThinkingPolicy;
    promoteReasoningToContent?: boolean;
    hedgeAfterMs?: number;
    output?: OutputExpectation;
}
