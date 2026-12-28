import type { BudgetPort, ClockPort, LoggerPort, Ports, ThrottlePort, UsagePort } from '@socle/spec';
/** 默认时钟：真实时间 + 可被 signal 取消的 setTimeout */
export declare const systemClock: ClockPort;
export declare const noopLogger: LoggerPort;
export declare const noopUsage: UsagePort;
export declare const allowAllBudget: BudgetPort;
export declare const passThroughThrottle: ThrottlePort;
/** 组装默认 Ports：未传入的端口一律回落到 noop/内存实现 */
export declare function createDefaultPorts(overrides?: Partial<Ports>): Ports;
