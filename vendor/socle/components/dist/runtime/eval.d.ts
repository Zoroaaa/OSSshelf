/**
 * eval.ts — LLM 组件评估（Eval）框架与回归矩阵比较
 *
 * 超越单一 deepEqual 测试：支持 exact / schema_only / contains / regex / numeric_range / json_path / custom 断言，
 * 以及多版本 / 多模型评估结果对比（通过率、P50/P95 延迟、平均 Token 与样例级回归 Diff）。
 */
import { type InvocationContext, type JsonSchema, type Kernel } from '@socle/core';
import type { ComponentOverrideLayers } from './overrides.js';
import type { ComponentRuntime } from './runtime.js';
export type EvalAssertion = {
    type: 'exact';
    expected: unknown;
} | {
    type: 'schema_only';
    schema?: JsonSchema;
} | {
    type: 'contains';
    value: string;
    caseSensitive?: boolean;
} | {
    type: 'not_contains';
    value: string;
    caseSensitive?: boolean;
} | {
    type: 'regex';
    pattern: string;
    flags?: string;
} | {
    type: 'json_path_equals';
    path: string;
    expected: unknown;
} | {
    type: 'numeric_range';
    path?: string;
    min?: number;
    max?: number;
} | {
    type: 'custom';
    name?: string;
    check: (value: unknown, context: {
        input: unknown;
        rawText?: string;
    }) => boolean | string;
};
export interface EvalDatasetItem {
    id: string;
    input: unknown;
    params?: Record<string, unknown>;
    /** 提供时离线走固定输出内核；省略时走实时内核 */
    modelOutput?: string;
    assertions: EvalAssertion[];
    tags?: string[];
}
export interface EvalAssertionResult {
    type: EvalAssertion['type'];
    ok: boolean;
    message?: string;
}
export interface EvalItemResult {
    id: string;
    ok: boolean;
    latencyMs: number;
    inputTokens: number;
    outputTokens: number;
    value?: unknown;
    rawText?: string;
    error?: string;
    assertions: EvalAssertionResult[];
}
export interface EvalSummary {
    total: number;
    passed: number;
    failed: number;
    passRate: number;
    latencyP50: number | null;
    latencyP95: number | null;
    avgInputTokens: number;
    avgOutputTokens: number;
    totalTokens: number;
}
export interface EvalReport {
    label: string;
    componentId: string;
    componentVersion: string;
    summary: EvalSummary;
    items: EvalItemResult[];
}
export interface RunComponentEvalOptions {
    label?: string;
    dataset: readonly EvalDatasetItem[];
    layers?: ComponentOverrideLayers;
    kernel?: Kernel;
    ctx?: InvocationContext;
    /** 并发度（默认 1，避免触发上游限流） */
    concurrency?: number;
}
export interface EvalComparisonDiff {
    id: string;
    baselineOk: boolean;
    candidateOk: boolean;
    status: 'improved' | 'regressed' | 'unchanged_pass' | 'unchanged_fail';
}
export interface EvalComparisonReport {
    baselineLabel: string;
    candidateLabel: string;
    passRateDelta: number;
    latencyP50Delta: number | null;
    avgTokensDelta: number;
    improved: number;
    regressed: number;
    diffs: EvalComparisonDiff[];
}
export declare function evaluateAssertion(assertion: EvalAssertion, value: unknown, outputSchema: JsonSchema, context: {
    input: unknown;
    rawText?: string;
}): EvalAssertionResult;
export declare function runComponentEval(runtime: ComponentRuntime, componentId: string, options: RunComponentEvalOptions): Promise<EvalReport>;
export declare function compareEvalReports(baseline: EvalReport, candidate: EvalReport): EvalComparisonReport;
