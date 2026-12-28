import { makeFailure, messageOf } from './errors.js';
import { isPlainObject } from '../manifest/schema.js';
function lookupRef(ref, input, stepOutputs) {
    if (ref === '$input')
        return input;
    if (ref.startsWith('$input.')) {
        return followPath(input, ref.slice('$input.'.length));
    }
    if (ref.startsWith('$steps.')) {
        const rest = ref.slice('$steps.'.length);
        const dot = rest.indexOf('.');
        const stepId = dot === -1 ? rest : rest.slice(0, dot);
        const stepOut = stepOutputs.get(stepId);
        if (dot === -1)
            return stepOut;
        const tail = rest.slice(dot + 1);
        if (tail === 'output')
            return stepOut;
        if (tail.startsWith('output.'))
            return followPath(stepOut, tail.slice('output.'.length));
        return followPath(stepOut, tail);
    }
    return ref;
}
function followPath(root, path) {
    let current = root;
    for (const seg of path.split('.').filter(Boolean)) {
        if (current === null || current === undefined || typeof current !== 'object')
            return undefined;
        current = current[seg];
    }
    return current;
}
function resolveInputValue(raw, input, stepOutputs) {
    if (typeof raw === 'string' && (raw === '$input' || raw.startsWith('$input.') || raw.startsWith('$steps.'))) {
        return lookupRef(raw, input, stepOutputs);
    }
    if (Array.isArray(raw))
        return raw.map(item => resolveInputValue(item, input, stepOutputs));
    if (isPlainObject(raw)) {
        const out = {};
        for (const [k, v] of Object.entries(raw))
            out[k] = resolveInputValue(v, input, stepOutputs);
        return out;
    }
    return raw;
}
function mergeTraces(prev, next) {
    if (!next)
        return prev;
    if (!prev) {
        return {
            operation: next.operation,
            attempts: [...next.attempts],
            skipped: [...next.skipped],
            usage: { ...next.usage },
            startedAt: next.startedAt,
            durationMs: next.durationMs,
        };
    }
    return {
        operation: prev.operation,
        attempts: [...prev.attempts, ...next.attempts],
        skipped: [...prev.skipped, ...next.skipped],
        usage: {
            inputTokens: prev.usage.inputTokens + next.usage.inputTokens,
            outputTokens: prev.usage.outputTokens + next.usage.outputTokens,
        },
        startedAt: Math.min(prev.startedAt, next.startedAt),
        durationMs: prev.durationMs + next.durationMs,
    };
}
export function createPipelineExecutor(runSubComponent) {
    return {
        id: 'pipeline',
        description: '声明式顺序工作流编排：串联多个已注册组件并合并 trace 与用量',
        async run(request, _context) {
            const { manifest, input } = request;
            const base = { componentId: manifest.id, componentVersion: manifest.version };
            const steps = manifest.pipeline?.steps;
            if (!steps || steps.length === 0) {
                return {
                    ok: false,
                    ...base,
                    error: makeFailure('PIPELINE_FAILED', `pipeline 组件「${manifest.id}」未声明 pipeline.steps`),
                };
            }
            const stepOutputs = new Map();
            let lastOutput;
            let mergedTrace;
            for (const step of steps) {
                if (step.componentId === manifest.id) {
                    return {
                        ok: false,
                        ...base,
                        error: makeFailure('PIPELINE_FAILED', `pipeline 步骤「${step.id}」不允许递归引用自身`),
                        ...(mergedTrace ? { trace: mergedTrace } : {}),
                    };
                }
                const stepInput = step.inputMap
                    ? resolveInputValue(step.inputMap, input, stepOutputs)
                    : lastOutput !== undefined
                        ? lastOutput
                        : input;
                let stepResult;
                try {
                    stepResult = await runSubComponent(step.componentId, {
                        input: stepInput,
                        ...(request.ctx !== undefined ? { ctx: request.ctx } : {}),
                        ...(request.layers !== undefined ? { layers: request.layers } : {}),
                    });
                }
                catch (error) {
                    stepResult = {
                        ok: false,
                        componentId: step.componentId,
                        componentVersion: '',
                        error: makeFailure('PIPELINE_FAILED', messageOf(error)),
                    };
                }
                mergedTrace = mergeTraces(mergedTrace, stepResult.trace);
                if (!stepResult.ok) {
                    if (step.optional)
                        continue;
                    return {
                        ok: false,
                        ...base,
                        error: makeFailure('PIPELINE_FAILED', `pipeline 步骤「${step.id}」（${step.componentId}）失败：${stepResult.error?.message ?? '未知错误'}`, { cause: stepResult.error?.code }),
                        ...(mergedTrace ? { trace: mergedTrace } : {}),
                    };
                }
                stepOutputs.set(step.id, stepResult.value);
                lastOutput = stepResult.value;
            }
            const finalOutput = Object.fromEntries(stepOutputs.entries());
            return {
                ok: true,
                ...base,
                value: steps.length === 1 ? lastOutput : finalOutput,
                ...(mergedTrace ? { trace: mergedTrace } : {}),
            };
        },
    };
}
//# sourceMappingURL=pipeline.js.map