import { type JsonSchema, type ModelPolicyOverrides } from '@socle/core';
import { type ComponentIssue } from '../runtime/errors.js';
export declare const SUPPORTED_SPEC_MAJOR: number;
/** 输出解析方式：json 解析并校验结构化输出；text 直接把模型文本作为输出值（schema 须为 string） */
export type ComponentOutputFormat = 'json' | 'text';
export interface ComponentOutputConfig {
    schema: JsonSchema;
    /** 省略时按 schema 推断：string schema 走 text，其余走 json */
    format?: ComponentOutputFormat;
}
export interface ComponentPromptConfig {
    template: string;
    system?: string;
    /** 图片附件模板：渲染结果须为 base64 data URL，按声明顺序附加到用户消息 */
    images?: string[];
}
/** Agent 执行器配置：工具调用循环的最大步数、并行并发、超时截断、收尾策略与工具选择策略 */
export interface ComponentAgentConfig {
    maxSteps?: number;
    toolChoice?: 'auto' | 'none' | 'required';
    /** 同一轮多个工具调用是否并行执行（默认 false，保持严格顺序兼容） */
    parallelTools?: boolean;
    /** 并行工具执行最大并发数（1-16，默认 4） */
    maxToolConcurrency?: number;
    /** 单个工具执行超时毫秒数 */
    toolTimeoutMs?: number;
    /** 单条工具输出最大字节/字符长度（超出自动截断并提示） */
    maxToolOutputBytes?: number;
    /** 达到最大步数后的行为：fail 报错（默认）/ summarize 最后一次禁用工具输出总结 */
    onMaxSteps?: 'fail' | 'summarize';
}
export interface ComponentPipelineStep {
    id: string;
    componentId: string;
    /** 输入字段映射：字符串值为 $input.x / $steps.prev.output.y 引用，其余为常量 */
    inputMap?: Record<string, unknown>;
    optional?: boolean;
}
export interface ComponentPipelineConfig {
    steps: ComponentPipelineStep[];
}
export interface ComponentManifest {
    specVersion: string;
    id: string;
    version: string;
    /** 组件类型；内置 single-shot / embed / rerank / transcribe / image / agent / pipeline，插件可注册自定义 executor */
    kind: string;
    title: string;
    description?: string;
    input: {
        schema: JsonSchema;
    };
    output: ComponentOutputConfig;
    prompt: ComponentPromptConfig;
    params?: {
        schema: JsonSchema;
    };
    model?: ComponentModelConfig;
    limits?: ComponentLimits;
    requires?: ComponentRequires;
    agent?: ComponentAgentConfig;
    pipeline?: ComponentPipelineConfig;
    tests?: ComponentTestSample[];
}
/** 与内核 ModelPolicyOverrides 对齐；output 恒为 manifest.output.schema，不允许在 model 里覆盖 */
export type ComponentModelConfig = Omit<ModelPolicyOverrides, 'output'>;
export interface ComponentLimits {
    timeoutMs?: number;
    maxRetriesPerLayer?: number;
}
export interface ComponentRequires {
    /** 需要指定执行器时声明；省略时使用 manifest.kind 作为执行器 id */
    executor?: string;
    /** 加载期能力协商：全部必须已注册；同时按声明顺序作为后处理 hook 链 */
    hooks?: string[];
    tools?: string[];
    retrievers?: string[];
    ports?: string[];
}
/** 固定样例：modelOutput 存在时离线确定性跑同一执行路径；不存在时由真实内核实时测试 */
export interface ComponentTestSample {
    name: string;
    input: unknown;
    params?: Record<string, unknown>;
    modelOutput?: string;
    expected?: unknown;
}
export interface ManifestValidationIssue extends ComponentIssue {
}
export type ManifestValidationResult = {
    ok: true;
    manifest: ComponentManifest;
} | {
    ok: false;
    issues: ManifestValidationIssue[];
};
/** 内置执行器各自绑定的操作契约：声明错操作在 manifest 校验期拒绝 */
export declare const BUILTIN_EXECUTOR_OPERATIONS: Readonly<Record<string, string>>;
/** 仅识别「格式合法但主版本不受支持」的情况；格式错误留给通用校验报错 */
export declare function unsupportedSpecVersionMessage(value: unknown): string | undefined;
/**
 * 校验组件 manifest：未知字段直接拒绝，specVersion 主版本必须匹配，
 * prompt 仅允许 input/params 变量替换，params 默认值必须满足自身 schema。
 */
export declare function validateComponentManifest(value: unknown): ManifestValidationResult;
/** 输出格式：显式声明优先，否则仅显式 type: "string" 视为 text，其余为 json */
export declare function resolveOutputFormat(manifest: Pick<ComponentManifest, 'output'>): ComponentOutputFormat;
/** 解析 manifest，校验失败或 specVersion 主版本不受支持时抛 ComponentError */
export declare function parseComponentManifest(value: unknown): ComponentManifest;
/** 读取 params schema 声明的默认值（深拷贝，避免调用间共享引用） */
export declare function readDefaultParams(manifest: ComponentManifest): Record<string, unknown>;
