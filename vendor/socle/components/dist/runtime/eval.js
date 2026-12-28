/**
 * eval.ts — LLM 组件评估（Eval）框架与回归矩阵比较
 *
 * 超越单一 deepEqual 测试：支持 exact / schema_only / contains / regex / numeric_range / json_path / custom 断言，
 * 以及多版本 / 多模型评估结果对比（通过率、P50/P95 延迟、平均 Token 与样例级回归 Diff）。
 */
import { deepEqual, validateJsonSchema } from '@socle/core';
function readPath(value, path) {
    const clean = path.replace(/^\$\.?/, '').trim();
    if (!clean)
        return value;
    const parts = clean.split('.').filter(Boolean);
    let current = value;
    for (const part of parts) {
        if (current === null || current === undefined || typeof current !== 'object')
            return undefined;
        current = current[part];
    }
    return current;
}
function stringifyTarget(value) {
    if (typeof value === 'string')
        return value;
    try {
        return JSON.stringify(value) ?? String(value);
    }
    catch {
        return String(value);
    }
}
export function evaluateAssertion(assertion, value, outputSchema, context) {
    switch (assertion.type) {
        case 'exact': {
            const ok = deepEqual(value, assertion.expected);
            return ok ? { type: 'exact', ok: true } : { type: 'exact', ok: false, message: '输出与期望值不完全一致' };
        }
        case 'schema_only': {
            const issues = validateJsonSchema(assertion.schema ?? outputSchema, value);
            return issues.length === 0
                ? { type: 'schema_only', ok: true }
                : { type: 'schema_only', ok: false, message: `schema 校验失败：${issues[0]?.path} ${issues[0]?.message}` };
        }
        case 'contains': {
            const haystack = stringifyTarget(value);
            const ok = assertion.caseSensitive
                ? haystack.includes(assertion.value)
                : haystack.toLowerCase().includes(assertion.value.toLowerCase());
            return ok
                ? { type: 'contains', ok: true }
                : { type: 'contains', ok: false, message: `输出未包含「${assertion.value}」` };
        }
        case 'not_contains': {
            const haystack = stringifyTarget(value);
            const found = assertion.caseSensitive
                ? haystack.includes(assertion.value)
                : haystack.toLowerCase().includes(assertion.value.toLowerCase());
            return !found
                ? { type: 'not_contains', ok: true }
                : { type: 'not_contains', ok: false, message: `输出不应包含「${assertion.value}」` };
        }
        case 'regex': {
            const haystack = stringifyTarget(value);
            try {
                const ok = new RegExp(assertion.pattern, assertion.flags).test(haystack);
                return ok
                    ? { type: 'regex', ok: true }
                    : { type: 'regex', ok: false, message: `输出未匹配正则 /${assertion.pattern}/` };
            }
            catch (error) {
                return {
                    type: 'regex',
                    ok: false,
                    message: `无效正则：${error instanceof Error ? error.message : String(error)}`,
                };
            }
        }
        case 'json_path_equals': {
            const actual = readPath(value, assertion.path);
            const ok = deepEqual(actual, assertion.expected);
            return ok
                ? { type: 'json_path_equals', ok: true }
                : { type: 'json_path_equals', ok: false, message: `路径 ${assertion.path} 值与期望不一致` };
        }
        case 'numeric_range': {
            const actual = assertion.path ? readPath(value, assertion.path) : value;
            if (typeof actual !== 'number' || !Number.isFinite(actual)) {
                return { type: 'numeric_range', ok: false, message: '目标值不是有限数字' };
            }
            if (assertion.min !== undefined && actual < assertion.min) {
                return { type: 'numeric_range', ok: false, message: `${actual} 小于最小值 ${assertion.min}` };
            }
            if (assertion.max !== undefined && actual > assertion.max) {
                return { type: 'numeric_range', ok: false, message: `${actual} 大于最大值 ${assertion.max}` };
            }
            return { type: 'numeric_range', ok: true };
        }
        case 'custom': {
            try {
                const res = assertion.check(value, context);
                if (res === true)
                    return { type: 'custom', ok: true };
                return {
                    type: 'custom',
                    ok: false,
                    message: typeof res === 'string' ? res : `自定义断言「${assertion.name ?? 'custom'}」未通过`,
                };
            }
            catch (error) {
                return {
                    type: 'custom',
                    ok: false,
                    message: `自定义断言抛错：${error instanceof Error ? error.message : String(error)}`,
                };
            }
        }
    }
}
function percentile(values, ratio) {
    if (values.length === 0)
        return null;
    const sorted = [...values].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1));
    return sorted[index] ?? null;
}
export async function runComponentEval(runtime, componentId, options) {
    const registration = runtime.get(componentId);
    if (!registration)
        throw new Error(`未注册组件「${componentId}」`);
    const concurrency = Math.max(1, Math.min(16, options.concurrency ?? 1));
    const results = new Array(options.dataset.length);
    let cursor = 0;
    const worker = async () => {
        for (;;) {
            const index = cursor;
            cursor += 1;
            const item = options.dataset[index];
            if (!item)
                return;
            const report = await runtime.test(componentId, {
                input: item.input,
                ...(item.params !== undefined ? { params: item.params } : {}),
                ...(item.modelOutput !== undefined ? { modelOutput: item.modelOutput } : {}),
                ...(options.layers !== undefined ? { layers: options.layers } : {}),
                ...(options.kernel !== undefined ? { kernel: options.kernel } : {}),
                ...(options.ctx !== undefined ? { ctx: options.ctx } : {}),
            });
            const testCase = report.cases[0];
            const trace = testCase?.trace;
            const inputTokens = trace?.usage.inputTokens ?? 0;
            const outputTokens = trace?.usage.outputTokens ?? 0;
            const latencyMs = trace?.durationMs ?? 0;
            if (!testCase || !testCase.ok) {
                results[index] = {
                    id: item.id,
                    ok: false,
                    latencyMs,
                    inputTokens,
                    outputTokens,
                    error: testCase?.error?.message ?? testCase?.message ?? report.message ?? '组件执行失败',
                    assertions: [],
                };
                continue;
            }
            const assertions = item.assertions.map(assertion => evaluateAssertion(assertion, testCase.value, registration.manifest.output.schema, {
                input: item.input,
            }));
            results[index] = {
                id: item.id,
                ok: assertions.every(a => a.ok),
                latencyMs,
                inputTokens,
                outputTokens,
                value: testCase.value,
                assertions,
            };
        }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, options.dataset.length)) }, () => worker()));
    const total = results.length;
    const passed = results.filter(r => r.ok).length;
    const latencies = results.map(r => r.latencyMs).filter(ms => ms > 0);
    const sumIn = results.reduce((sum, r) => sum + r.inputTokens, 0);
    const sumOut = results.reduce((sum, r) => sum + r.outputTokens, 0);
    return {
        label: options.label ?? `${registration.manifest.id}@${registration.manifest.version}`,
        componentId: registration.manifest.id,
        componentVersion: registration.manifest.version,
        summary: {
            total,
            passed,
            failed: total - passed,
            passRate: total === 0 ? 0 : passed / total,
            latencyP50: percentile(latencies, 0.5),
            latencyP95: percentile(latencies, 0.95),
            avgInputTokens: total === 0 ? 0 : Math.round(sumIn / total),
            avgOutputTokens: total === 0 ? 0 : Math.round(sumOut / total),
            totalTokens: sumIn + sumOut,
        },
        items: results,
    };
}
export function compareEvalReports(baseline, candidate) {
    const baseById = new Map(baseline.items.map(item => [item.id, item]));
    const candById = new Map(candidate.items.map(item => [item.id, item]));
    const ids = [...new Set([...baseById.keys(), ...candById.keys()])];
    const diffs = [];
    let improved = 0;
    let regressed = 0;
    for (const id of ids) {
        const b = baseById.get(id)?.ok === true;
        const c = candById.get(id)?.ok === true;
        let status;
        if (!b && c) {
            status = 'improved';
            improved += 1;
        }
        else if (b && !c) {
            status = 'regressed';
            regressed += 1;
        }
        else if (b && c) {
            status = 'unchanged_pass';
        }
        else {
            status = 'unchanged_fail';
        }
        diffs.push({ id, baselineOk: b, candidateOk: c, status });
    }
    const baseAvg = baseline.summary.avgInputTokens + baseline.summary.avgOutputTokens;
    const candAvg = candidate.summary.avgInputTokens + candidate.summary.avgOutputTokens;
    return {
        baselineLabel: baseline.label,
        candidateLabel: candidate.label,
        passRateDelta: candidate.summary.passRate - baseline.summary.passRate,
        latencyP50Delta: baseline.summary.latencyP50 !== null && candidate.summary.latencyP50 !== null
            ? candidate.summary.latencyP50 - baseline.summary.latencyP50
            : null,
        avgTokensDelta: candAvg - baseAvg,
        improved,
        regressed,
        diffs,
    };
}
//# sourceMappingURL=eval.js.map