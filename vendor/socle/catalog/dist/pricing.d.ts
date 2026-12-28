/**
 * pricing.ts — 跨宿主统一的精确模型费用估算引擎（美元）
 *
 * 支持 input / output / cacheRead / cacheWrite / reasoning / 分阶梯价格 / perRequest（生图等），
 * 缺失所需单价时返回 priced: false，避免把未知价格静默算成 0。
 */
import type { ChatUsage } from '@socle/spec';
import type { ModelPricing } from './types.js';
export interface CallCostEstimate {
    priced: boolean;
    costUsd: number;
    /** 相比全量按普通输入单价计费，缓存命中节省的金额 */
    cacheSavingsUsd: number;
}
export declare function estimateCallCost(usage: ChatUsage, pricing: ModelPricing | null | undefined, operation?: string): CallCostEstimate;
