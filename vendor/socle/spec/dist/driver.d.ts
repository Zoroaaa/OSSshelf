import type { ChatUsage } from './chat.js';
import type { InvocationChunk } from './invocation.js';
import type { ExternalProviderConfig, ModelTarget, OperationId, ProviderProtocol, ResolvedModelPolicy } from './model.js';
import type { CapabilityCachePort, ClockPort, LoggerPort } from './ports.js';
/** provider 家族：与 ModelTarget.kind 对应；扩展新家族时与新 ModelTarget 一起增量加入 */
export type ModelProviderKind = 'external' | 'workers' | (string & {});
export interface DriverContext {
    target: ModelTarget;
    /** 已解析的模型（external 目标：target.model ?? provider.model） */
    model: string;
    /** external 目标对应的宿主 provider 配置（apiKey 已解密）；workers 目标为空 */
    provider?: ExternalProviderConfig;
    /** 本次调用的完整解析策略（maxTokens / temperature / json 等） */
    policy: ResolvedModelPolicy;
    /** 该目标内第几次尝试（1-based） */
    attempt: number;
    signal: AbortSignal;
    /** 每次网络调用必须经它包裹，以便宿主做并发/间隔节流 */
    throttle<T>(fn: () => Promise<T>): Promise<T>;
    clock: ClockPort;
    logger: LoggerPort;
    /** 可选协议能力缓存（按 providerId:model 持久化参数支持性） */
    capabilityCache?: CapabilityCachePort;
}
export interface DriverResult<TValue = unknown> {
    /** 操作输出（chat 为 ChatOperationOutput，embed / transcribe / image 为各自 Output 类型） */
    value: TValue;
    /** 用于结构化输出校验的文本（chat 为模型正文、transcribe 为转写文本；非文本操作为空字符串） */
    text: string;
    usage?: ChatUsage;
}
/** 流式增量上报回调：driver 只上报增量，事件归属与入队由内核统一处理 */
export type ChunkSink = (chunk: InvocationChunk) => void;
/** 操作 driver：由适配器包实现（如 OpenAI 兼容、Workers AI），内核按 (operation, providerKind) 选择 */
export interface OperationDriver<TInput = unknown, TValue = unknown> {
    readonly operation: OperationId;
    /** 处理的 provider 家族，与 ModelTarget.kind 对应 */
    readonly providerKind: ModelProviderKind;
    /** 仅 external 家族使用：限定处理的供应商协议；省略表示该家族的兜底 driver */
    readonly providerProtocol?: ProviderProtocol;
    invoke(input: TInput, ctx: DriverContext): Promise<DriverResult<TValue>>;
    /** 可选流式调用：仅 InvocationContext.stream 为 true 时内核优先调用；缺失时回落 invoke */
    invokeStream?(input: TInput, ctx: DriverContext, onChunk: ChunkSink): Promise<DriverResult<TValue>>;
}
