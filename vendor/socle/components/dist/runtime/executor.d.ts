import { type ClockPort, type InvocationContext, type InvocationTrace, type JsonSchema, type Kernel, type LoggerPort, type OperationId, type ResolvedModelPolicy } from '@socle/core';
import { type ComponentFailure } from './errors.js';
import { type HookDefinition } from './hooks.js';
import type { ComponentAgentConfig, ComponentManifest, ComponentOutputFormat } from '../manifest/manifest.js';
import { type ComponentOverrideLayers } from './overrides.js';
import type { AgentCheckpoint, BeforeToolCallInfo, ComponentStreamEvent, ResumeDecision, ToolApprovalDecision } from './streaming.js';
export interface ToolContext {
    componentId?: string;
    logger: LoggerPort;
    signal?: AbortSignal;
    meta?: Record<string, unknown>;
}
/** 插件工具接口 v1：name / description / inputSchema / execute（支持可选超时与审批标记） */
export interface ToolDefinition {
    name: string;
    description?: string;
    inputSchema?: JsonSchema;
    /** 单工具执行超时毫秒数（优先于 agent.toolTimeoutMs） */
    timeoutMs?: number;
    /** 为 true 时触发 HITL 审批暂停（需配合 resume 续跑） */
    requiresApproval?: boolean;
    execute(input: unknown, ctx: ToolContext): unknown | Promise<unknown>;
}
/** 检索器 v1 只固定能力标识，具体检索协议随真实消费者进入 */
export interface RetrieverDefinition {
    id: string;
    description?: string;
}
export interface ComponentRunRequest {
    input: unknown;
    layers?: ComponentOverrideLayers;
    ctx?: InvocationContext;
    /** 宿主附加的输出校验：json 输出会并入内核 output.validate（失败可触发降级），text / 非 chat 由执行器校验 */
    outputValidator?: (value: unknown) => boolean;
    /** 可选：Agent 工具调用前审批钩子（返回 pause 即产生可序列化 checkpoint） */
    beforeToolCall?: (info: BeforeToolCallInfo) => ToolApprovalDecision | Promise<ToolApprovalDecision>;
    /** 可选：流式事件回调（runtime.stream 自动注入） */
    onEvent?: (event: ComponentStreamEvent) => void;
}
export interface ExecutorRequest extends ComponentRunRequest {
    manifest: ComponentManifest;
}
/** 执行器可从宿主获得的能力集合；插件 executor 也实现同一个 run 协议 */
export interface ExecutorContext {
    kernel: Kernel;
    logger: LoggerPort;
    clock?: ClockPort;
    hooks: ReadonlyMap<string, HookDefinition>;
    tools: ReadonlyMap<string, ToolDefinition>;
    retrievers: ReadonlyMap<string, RetrieverDefinition>;
}
export interface ExecutorDefinition {
    id: string;
    description?: string;
    run(request: ExecutorRequest, context: ExecutorContext): Promise<ComponentRunResult>;
}
export interface AgentToolCallRecord {
    id: string;
    name: string;
    arguments: string;
    result?: string;
    ok?: boolean;
    durationMs?: number;
    error?: string;
}
export interface ComponentAgentSummary {
    steps: number;
    toolCalls: AgentToolCallRecord[];
}
export interface ComponentPreviewResult {
    ok: boolean;
    componentId: string;
    componentVersion: string;
    executorId: string;
    enabled?: boolean;
    reasons?: string[];
    operation?: OperationId;
    outputFormat?: ComponentOutputFormat;
    params?: Record<string, unknown>;
    prompt?: {
        system?: string;
        user: string;
        images: string[];
    };
    policy?: ResolvedModelPolicy;
    agent?: ComponentAgentConfig;
    error?: ComponentFailure;
}
export interface ComponentRunResult<TValue = unknown> {
    ok: boolean;
    componentId: string;
    componentVersion: string;
    /** 执行终态：completed（正常结束）/ paused（HITL 审批暂停）/ failed */
    status?: 'completed' | 'paused' | 'failed';
    value?: TValue;
    error?: ComponentFailure;
    trace?: InvocationTrace;
    /** 生效参数（含 schema 默认值与各覆盖层） */
    params?: Record<string, unknown>;
    /** 模型返回的原始文本 */
    rawText?: string;
    /** agent 执行器的步数与工具调用记录 */
    agent?: ComponentAgentSummary;
    /** HITL 审批暂停时的可序列化快照，传给 runtime.resume() 续跑 */
    checkpoint?: AgentCheckpoint;
}
/**
 * 内置 single-shot 执行器：
 * 校验输入 → 解析四层覆盖（params / prompt / model）→ 渲染 prompt（可选图片附件）
 * → 内核调用（json 输出由内核按 schema 预校验，text 输出交给执行器）→ 解析校验
 * → 按声明顺序运行后处理 hooks → 最终输出校验。
 */
export declare function runSingleShot(request: ExecutorRequest, context: ExecutorContext): Promise<ComponentRunResult>;
export declare function runEmbed(request: ExecutorRequest, context: ExecutorContext): Promise<ComponentRunResult>;
export declare function runRerank(request: ExecutorRequest, context: ExecutorContext): Promise<ComponentRunResult>;
export declare function runTranscribe(request: ExecutorRequest, context: ExecutorContext): Promise<ComponentRunResult>;
export declare function runImage(request: ExecutorRequest, context: ExecutorContext): Promise<ComponentRunResult>;
/**
 * 组件无副作用预览：校验输入、合并四层覆盖、渲染 prompt（含图片附件模板）并返回生效策略，
 * 不发起任何模型调用，适合调试台与控制台在运行前确认最终提示词与参数。
 */
export declare function previewComponent(manifest: ComponentManifest, request: Pick<ComponentRunRequest, 'input' | 'layers'>): ComponentPreviewResult;
/**
 * 内置 agent 执行器：
 * 渲染系统提示词与输入消息 → 把宿主注册的工具转成 chat tools → 循环调用内核 chat
 * → 支持并行工具执行、单工具超时、输出截断、HITL 审批暂停/恢复、onMaxSteps 总结收尾与流式事件。
 * 全部时间读取统一走 context.clock（消除裸 Date.now() 不可测问题）。
 */
export declare function runAgent(request: ExecutorRequest, context: ExecutorContext, resumeState?: {
    checkpoint: AgentCheckpoint;
    decision: ResumeDecision;
}): Promise<ComponentRunResult>;
export declare function createSingleShotExecutor(): ExecutorDefinition;
export declare function createEmbedExecutor(): ExecutorDefinition;
export declare function createRerankExecutor(): ExecutorDefinition;
export declare function createTranscribeExecutor(): ExecutorDefinition;
export declare function createImageExecutor(): ExecutorDefinition;
export declare function createAgentExecutor(): ExecutorDefinition;
