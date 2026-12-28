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
}
export interface BudgetDecision {
    allowed: boolean;
    reason?: string;
}
/** 预算检查：每次 invoke 开始时调用一次；allowed=false 时不发起任何模型调用 */
export interface BudgetPort {
    check(input: BudgetCheckInput): BudgetDecision | Promise<BudgetDecision>;
}
/** 节流：driver 的每次网络调用都会经此包裹；默认直通 */
export interface ThrottlePort {
    run<T>(key: string, fn: () => Promise<T>): Promise<T>;
}
/** 外部 provider 配置来源（按 id 取，apiKey 需已解密） */
export interface ProviderPort {
    get(id: string): ExternalProviderConfig | undefined | Promise<ExternalProviderConfig | undefined>;
}
/** 宿主能力端口集合；内核每个端口都有 noop/内存默认实现 */
export interface Ports {
    clock: ClockPort;
    logger: LoggerPort;
    usage: UsagePort;
    budget: BudgetPort;
    throttle: ThrottlePort;
}
