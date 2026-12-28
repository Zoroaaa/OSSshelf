import type { ClockPort, ThrottlePort } from '@socle/spec';
export interface MemoryThrottleOptions {
    /** 同一 key 同时在途的请求上限（默认 2） */
    maxConcurrent?: number;
    /** 同一 key 两次请求启动之间的最小间隔（ms，默认 0） */
    minIntervalMs?: number;
    /** 排队上限（超出立即拒绝，默认不限） */
    maxQueueSize?: number;
    /** 等待槽位的最大排队时长 ms（超出拒绝，默认不限） */
    queueTimeoutMs?: number;
    /** 可注入时钟（默认系统时钟，便于确定性测试） */
    clock?: ClockPort;
}
/**
 * 进程内节流：按 key 维护并发槽、最小间隔与可选队列上限/超时。
 * 只对单实例有效；跨实例（多 isolate / 多副本）由宿主实现 ThrottlePort（如 D1/DO 分布式租约）。
 */
export declare function createMemoryThrottle(options?: MemoryThrottleOptions): ThrottlePort;
