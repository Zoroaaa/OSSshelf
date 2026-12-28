/**
 * health.ts — 内存跨请求熔断器与健康度跟踪实现（HealthPort）
 *
 * 状态机：closed →（连续失败达到阈值或窗口失败率超限）→ open（冷却期）→ half_open（放行 1 次探测）→ closed / open。
 * 单实例有效；跨 isolate 共享可在宿主侧用 Durable Object 实现同一 HealthPort。
 */
import type { CircuitState, HealthPort } from '@socle/spec';
export interface MemoryHealthOptions {
    /** 连续可重试/上游失败多少次后熔断（默认 3） */
    failureThreshold?: number;
    /** 滑动窗口大小（默认 20 次请求） */
    windowSize?: number;
    /** 窗口失败率触发阈值（默认 0.6；至少积累 minSamples 次后生效） */
    failureRateThreshold?: number;
    minSamples?: number;
    /** 熔断冷却时长 ms（默认 30_000；若上游带 Retry-After 则取更大值） */
    cooldownMs?: number;
    /** EWMA 延迟平滑因子 (0, 1]，默认 0.2 */
    ewmaAlpha?: number;
    /** 状态变更回调（供 TelemetryPort / 日志使用） */
    onStateChange?: (event: {
        key: string;
        from: CircuitState;
        to: CircuitState;
        errorCode?: string;
    }) => void;
}
export declare function createMemoryHealthTracker(options?: MemoryHealthOptions): HealthPort;
