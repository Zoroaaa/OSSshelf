import type { ChatUsage } from './chat.js';
import type { ModelTarget, OperationId } from './model.js';
/** driver 抛出的受控错误码（由 ModelCallError 携带） */
export type DriverErrorCode = 'INVALID_INPUT' | 'CONFIG' | 'HTTP' | 'NETWORK' | 'TIMEOUT' | 'ABORTED' | 'RATE_LIMIT' | 'AUTH' | 'SERVER' | 'EMPTY_RESPONSE' | 'INVALID_RESPONSE' | 'UNKNOWN';
/** invoke 失败时返回的错误码 */
export type InvocationErrorCode = 'AI_DISABLED' | 'INVALID_POLICY' | 'INVALID_INPUT' | 'UNSUPPORTED_OPERATION' | 'DRIVER_NOT_FOUND' | 'NO_PROVIDER_CONFIGURED' | 'BUDGET_EXCEEDED' | 'DEADLINE_EXCEEDED' | 'ABORTED' | 'INVALID_OUTPUT' | 'MODEL_ERROR';
export type AttemptOutcome = 'success' | 'error' | 'invalid_output' | 'timeout' | 'aborted';
export interface AttemptRecord {
    /** 目标在降级链中的下标（0-based） */
    targetIndex: number;
    target: ModelTarget;
    model: string;
    /** 该目标内第几次尝试（1-based） */
    attempt: number;
    outcome: AttemptOutcome;
    latencyMs: number;
    usage?: ChatUsage;
    error?: string;
    errorCode?: DriverErrorCode | 'INVALID_OUTPUT';
}
/** 未发起调用的目标（provider 未配置、缺密钥、缺模型、熔断打开等），不算错误 */
export interface SkippedTarget {
    targetIndex: number;
    target: ModelTarget;
    reason: 'provider_missing' | 'provider_unconfigured' | 'model_missing' | 'circuit_open';
}
export interface InvocationTrace {
    operation: OperationId;
    attempts: AttemptRecord[];
    skipped: SkippedTarget[];
    usage: ChatUsage;
    startedAt: number;
    durationMs: number;
    traceId?: string;
    spanId?: string;
}
export interface InvocationFailure {
    code: InvocationErrorCode;
    message: string;
    target?: ModelTarget;
    /** 最后一次尝试的错误码（若有），便于定位失败原因 */
    cause?: string;
}
export interface UsageRecord {
    operation: OperationId;
    principal?: string;
    scope?: string;
    target: ModelTarget;
    model: string;
    /** 该目标内第几次尝试（1-based） */
    attempt: number;
    outcome: AttemptOutcome;
    usage: ChatUsage;
    latencyMs: number;
    /** 超出 deadline 后才结算的迟到用量 */
    late?: boolean;
    error?: string;
}
/** 流式增量片段：text / reasoning 为新增内容；reset 表示丢弃当前尝试已累积的片段再继续 */
export interface InvocationChunk {
    text?: string;
    reasoning?: string;
    reset?: boolean;
}
export type InvocationEvent = ({
    type: 'chunk';
    targetIndex: number;
    attempt: number;
} & InvocationChunk) | {
    type: 'attempt';
    attempt: AttemptRecord;
} | {
    type: 'repair';
    targetIndex: number;
    attempt: number;
    repairAttempt: number;
    issues: string;
} | {
    type: 'skip';
    targetIndex: number;
    target: ModelTarget;
    reason: SkippedTarget['reason'];
} | {
    type: 'fallback';
    from: ModelTarget;
    to: ModelTarget;
    reason: string;
} | {
    type: 'usage';
    record: UsageRecord;
} | {
    type: 'final';
    ok: boolean;
    error?: InvocationFailure;
    trace: InvocationTrace;
};
export interface InvocationResult<TValue = unknown> {
    ok: boolean;
    value?: TValue;
    error?: InvocationFailure;
    trace: InvocationTrace;
}
/** 调用句柄：事件流与终态同时可用；终态一定会 resolve（失败也走 ok:false） */
export interface InvocationHandle<TValue = unknown> {
    events: AsyncIterable<InvocationEvent>;
    result: Promise<InvocationResult<TValue>>;
    cancel(reason?: string): void;
}
export interface InvocationContext {
    /** 身份/计费归属（用户、租户或 API Key） */
    principal?: string;
    /** 用量与预算作用域，省略时等于 principal */
    scope?: string;
    /** 绝对截止时间（epoch ms）；到点立即返回，不等在途调用 */
    deadlineAt?: number;
    signal?: AbortSignal;
    /** 开启流式：driver 支持 invokeStream 时通过 events 推送 chunk；省略保持一次性调用行为不变 */
    stream?: boolean;
    /** 分布式追踪标识（如 W3C traceparent 解析出的 traceId） */
    traceId?: string;
    spanId?: string;
    /** 宿主领域数据，内核不读取、不记录 */
    meta?: Record<string, unknown>;
    /**
     * 超出 deadline 后仍在途的调用结算时的回调：参数 Promise 解析为该目标的迟到尝试记录。
     * 宿主可在此使用 waitUntil 保住结算与用量补记。
     */
    onLateAttempts?: (pending: Promise<AttemptRecord[]>) => void | Promise<void>;
}
