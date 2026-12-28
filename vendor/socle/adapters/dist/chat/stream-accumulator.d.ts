/** stream-accumulator.ts — 跨 chat 驱动共享的流式 tool_calls 增量聚合与字符串切片工具 */
import type { ChatToolCall } from '@socle/core';
export interface RawToolCallDelta {
    index: number;
    id?: string;
    name?: string;
    arguments?: string;
}
export type ToolCallAccumulator = Map<number, {
    id: string;
    name: string;
    arguments: string;
}>;
export declare function createToolCallAccumulator(): ToolCallAccumulator;
export declare function mergeToolCallDeltas(accumulator: ToolCallAccumulator, deltas: readonly RawToolCallDelta[]): void;
export declare function collectToolCalls(accumulator: ToolCallAccumulator): ChatToolCall[] | undefined;
export declare function rawDeltaString(...values: unknown[]): string | undefined;
/** 从 OpenAI 兼容 / Workers AI 流式 delta.tool_calls 中提取规范化增量 */
export declare function extractOpenAiToolCallDeltas(rawToolCalls: unknown): RawToolCallDelta[];
