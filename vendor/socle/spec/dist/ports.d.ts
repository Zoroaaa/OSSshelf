import type { ExternalProviderConfig, OperationId } from './model.js';
import type { UsageRecord } from './invocation.js';
/** 时钟：可注入以便测试与确定性重试；sleep 在 signal 中止时 reject（name = AbortError） */
export interface ClockPort {
    now(): number;
    sleep(ms: number, signal?: AbortSignal): Promise<void>;
}
export interface LoggerPort {
    debug(message: string, meta?: Record<string, unknown>): void;
    info(message: string, meta?: Record<string, unknown>): void;
    warn(message: string, meta?: Record<string, unknown>, error?: unknown): void;
    error(message: string, meta?: Record<string, unknown>, error?: unknown): void;
}
/** 用量落账；每次尝试拿到模型响应（含内容无效）都会上报 */
export interface UsagePort {
    record(record: UsageRecord): void | Promise<void>;
}
export interface BudgetCheckInput {
    operation: OperationId;
    principal?: string;
    scope?: string;
    estimatedTokens?: number;
}
export interface BudgetReservation {
    id?: string;
    settle(actualTokens: number): void | Promise<void>;
    release?(): void | Promise<void>;
}
export interface BudgetDecision {
    allowed: boolean;
    reason?: string;
    reservation?: BudgetReservation;
}
/** 预算检查：每次 invoke 开始时调用一次；allowed=false 时不发起任何模型调用 */
export interface BudgetPort {
    check(input: BudgetCheckInput): BudgetDecision | Promise<BudgetDecision>;
    /** 可选两阶段预留：并发请求下先预扣估算 token，调用结算时多退少补 */
    reserve?(input: BudgetCheckInput): BudgetDecision | Promise<BudgetDecision>;
}
export type CircuitState = 'closed' | 'open' | 'half_open';
export interface TargetHealthSnapshot {
    key: string;
    state: CircuitState;
    consecutiveFailures: number;
    recentFailures: number;
    recentTotal: number;
    ewmaLatencyMs: number | null;
    openUntil: number | null;
    lastErrorCode?: string;
    lastUpdatedAt: number;
}
/** 跨请求健康度与熔断器端口 */
export interface HealthPort {
    canRequest(key: string, nowMs: number): boolean;
    recordSuccess(key: string, latencyMs: number, nowMs: number): void;
    recordFailure(key: string, info: {
        latencyMs: number;
        errorCode?: string;
        retryAfterMs?: number;
        retryable: boolean;
    }, nowMs: number): void;
    getSnapshot(key?: string): TargetHealthSnapshot[];
    reset(key?: string): void;
}
/** 协议能力缓存：按 provider+model 记住已探测的参数兼容性，避免重复试错 400 */
export interface ModelProtocolCapabilities {
    supportsJsonObject?: boolean;
    supportsJsonSchema?: boolean;
    supportsStreamOptions?: boolean;
    supportsThinkingParam?: boolean;
    needsV1Prefix?: boolean;
    updatedAt?: number;
}
export interface CapabilityCachePort {
    get(key: string): ModelProtocolCapabilities | undefined;
    set(key: string, patch: Partial<ModelProtocolCapabilities>): void;
    clear(key?: string): void;
}
export interface TelemetryEvent {
    type: 'invocation_start' | 'invocation_end' | 'attempt' | 'fallback' | 'circuit_change';
    traceId?: string;
    spanId?: string;
    operation: OperationId;
    timestampMs: number;
    meta?: Record<string, unknown>;
}
/** 可插拔遥测 / Tracing 端口（用于对接 OpenTelemetry / Cloudflare Observability） */
export interface TelemetryPort {
    emit(event: TelemetryEvent): void;
}
/** 节流：driver 的每次网络调用都会经此包裹；默认直通 */
export interface ThrottlePort {
    run<T>(key: string, fn: () => Promise<T>): Promise<T>;
}
/** 外部 provider 配置来源（按 id 取，apiKey 需已解密） */
export interface ProviderPort {
    get(id: string): ExternalProviderConfig | undefined | Promise<ExternalProviderConfig | undefined>;
}
/** 宿主能力端口集合；内核核心 5 个端口都有默认实现，扩展端口可选 */
export interface Ports {
    clock: ClockPort;
    logger: LoggerPort;
    usage: UsagePort;
    budget: BudgetPort;
    throttle: ThrottlePort;
    health?: HealthPort;
    capabilityCache?: CapabilityCachePort;
    telemetry?: TelemetryPort;
}
