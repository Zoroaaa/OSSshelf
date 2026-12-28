/**
 * capability-cache.ts — 内存协议能力缓存实现（CapabilityCachePort）
 *
 * 缓存 (providerId:model) 的参数支持性（如 response_format / stream_options / thinking），
 * 避免对不支持扩展参数的网关每次调用都触发 400 降级探测。
 */
import type { CapabilityCachePort } from '@socle/spec';
export interface MemoryCapabilityCacheOptions {
    /** 最大缓存条目数（默认 500，超出按插入顺序淘汰最旧项） */
    maxEntries?: number;
    /** TTL（毫秒，默认 6 小时） */
    ttlMs?: number;
    now?: () => number;
}
export declare function createMemoryCapabilityCache(options?: MemoryCapabilityCacheOptions): CapabilityCachePort;
