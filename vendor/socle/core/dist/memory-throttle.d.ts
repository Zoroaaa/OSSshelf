import type { ThrottlePort } from '@socle/spec';
export interface MemoryThrottleOptions {
    /** 同一 key 同时在途的请求上限（默认 2） */
    maxConcurrent?: number;
    /** 同一 key 两次请求启动之间的最小间隔（ms，默认 0） */
    minIntervalMs?: number;
}
/**
 * 进程内节流：按 key 维护并发槽与最小间隔，超出排队。
 * 只对单实例有效；跨实例（多 isolate / 多副本）由宿主实现 ThrottlePort（如 D1 分布式租约）。
 */
export declare function createMemoryThrottle(options?: MemoryThrottleOptions): ThrottlePort;
