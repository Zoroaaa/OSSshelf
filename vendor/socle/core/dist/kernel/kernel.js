import { DEFAULT_PROVIDER_PROTOCOL } from '@socle/spec';
import { AsyncEventQueue } from '../ports/async-queue.js';
import { ModelCallError, isModelCallError } from '../shared/errors.js';
import { resolveModelPolicy, resolvePolicyForTarget } from '../policy/policy.js';
import { createDefaultPorts } from '../ports/ports.js';
import { extractJson, validateJsonSchema } from './validation.js';
const DEFAULT_RETRY = { baseDelayMs: 1000, maxDelayMs: 6000, jitterMs: 300 };
function normalizeProviders(source) {
    if (!source)
        return { get: () => undefined };
    if (Array.isArray(source)) {
        const map = new Map(source.map(provider => [provider.id, provider]));
        return { get: id => map.get(id) };
    }
    return source;
}
function messageOf(error) {
    if (error instanceof Error)
        return error.message;
    if (typeof error === 'string')
        return error;
    if (error && typeof error === 'object' && 'message' in error) {
        const message = error.message;
        if (typeof message === 'string')
            return message;
    }
    return String(error);
}
function addUsage(target, usage) {
    target.inputTokens += usage.inputTokens;
    target.outputTokens += usage.outputTokens;
    if (usage.cachedInputTokens !== undefined) {
        target.cachedInputTokens = (target.cachedInputTokens ?? 0) + usage.cachedInputTokens;
    }
    if (usage.cacheCreationTokens !== undefined) {
        target.cacheCreationTokens = (target.cacheCreationTokens ?? 0) + usage.cacheCreationTokens;
    }
    if (usage.reasoningTokens !== undefined) {
        target.reasoningTokens = (target.reasoningTokens ?? 0) + usage.reasoningTokens;
    }
    if (usage.totalTokens !== undefined) {
        target.totalTokens = (target.totalTokens ?? 0) + usage.totalTokens;
    }
    if (usage.estimatedCostUsd !== undefined) {
        target.estimatedCostUsd = (target.estimatedCostUsd ?? 0) + usage.estimatedCostUsd;
    }
}
function targetHealthKey(operation, target, model) {
    return target.kind === 'external'
        ? `${operation}:external:${target.providerId}:${model}`
        : `${operation}:workers:${model}`;
}
function isChatLikeInput(value) {
    return (value !== null &&
        typeof value === 'object' &&
        Array.isArray(value.messages));
}
function hasOutputExpectation(output) {
    return output !== undefined && (output.schema !== undefined || output.validate !== undefined || output.json === true);
}
/** 结构化输出校验：JSON 提取 → JSON Schema → 自定义校验函数 */
function checkOutput(output, text) {
    const parsed = extractJson(text);
    if (!parsed.ok)
        return { ok: false, message: '输出不是有效 JSON' };
    if (output.schema !== undefined) {
        const issues = validateJsonSchema(output.schema, parsed.value);
        const first = issues[0];
        if (first) {
            return {
                ok: false,
                message: `输出不满足 schema：${first.path} ${first.message}${issues.length > 1 ? `（共 ${issues.length} 处）` : ''}`,
            };
        }
    }
    if (output.validate) {
        let passed = false;
        try {
            passed = output.validate(parsed.value);
        }
        catch (error) {
            return { ok: false, message: `输出校验抛错：${messageOf(error)}` };
        }
        if (!passed)
            return { ok: false, message: '输出未通过校验' };
    }
    return { ok: true };
}
export function createKernel(options) {
    const driverMap = new Map();
    const registeredOperations = new Set();
    const externalDriverOperations = new Set();
    for (const driver of options.drivers) {
        const key = `${driver.operation}:${driver.providerKind}${driver.providerProtocol ? `:${driver.providerProtocol}` : ''}`;
        if (driverMap.has(key))
            throw new Error(`重复注册的 driver：${key}`);
        driverMap.set(key, driver);
        registeredOperations.add(driver.operation);
        if (driver.providerKind === 'external')
            externalDriverOperations.add(driver.operation);
    }
    /** external 目标先按协议找专用 driver，再回落到该家族的通用 driver */
    const selectDriver = (operation, target, provider) => {
        if (target.kind === 'external') {
            const protocol = provider?.protocol ?? DEFAULT_PROVIDER_PROTOCOL;
            return driverMap.get(`${operation}:external:${protocol}`) ?? driverMap.get(`${operation}:external`);
        }
        return driverMap.get(`${operation}:${target.kind}`);
    };
    const ports = createDefaultPorts(options.ports);
    const health = options.ports?.health;
    const capabilityCache = options.ports?.capabilityCache;
    const telemetry = options.ports?.telemetry;
    const providers = normalizeProviders(options.providers);
    const retry = { ...DEFAULT_RETRY, ...options.retry };
    const rng = options.rng ?? Math.random;
    return {
        invoke(operation, input, policyInput, ctx = {}) {
            const events = new AsyncEventQueue();
            const state = {
                attempts: [],
                skipped: [],
                usage: { inputTokens: 0, outputTokens: 0 },
            };
            const startedAt = ports.clock.now();
            const cancelController = new AbortController();
            let traceOperation = operation;
            let cancelled = false;
            let cancelReason;
            let settled = false;
            const markCancelled = (reason) => {
                if (cancelled)
                    return;
                cancelled = true;
                cancelReason = reason;
                cancelController.abort();
            };
            const onExternalAbort = () => markCancelled('调用已取消');
            if (ctx.signal) {
                if (ctx.signal.aborted)
                    markCancelled('调用已取消');
                else
                    ctx.signal.addEventListener('abort', onExternalAbort, { once: true });
            }
            const deadlinePassed = () => ctx.deadlineAt !== undefined && ports.clock.now() >= ctx.deadlineAt;
            const buildTrace = () => ({
                operation: traceOperation,
                attempts: [...state.attempts],
                skipped: [...state.skipped],
                usage: { ...state.usage },
                startedAt,
                durationMs: Math.max(0, ports.clock.now() - startedAt),
                ...(ctx.traceId !== undefined ? { traceId: ctx.traceId } : {}),
                ...(ctx.spanId !== undefined ? { spanId: ctx.spanId } : {}),
            });
            let reservation;
            let reservationFinalized = false;
            const finalizeReservation = (ok) => {
                if (!reservation || reservationFinalized)
                    return;
                reservationFinalized = true;
                const total = state.usage.totalTokens ?? state.usage.inputTokens + state.usage.outputTokens;
                if (ok || total > 0) {
                    void Promise.resolve(reservation.settle(total)).catch(error => ports.logger.warn('AI 预算结算失败', { operation: traceOperation }, error));
                }
                else if (reservation.release) {
                    void Promise.resolve(reservation.release()).catch(error => ports.logger.warn('AI 预算释放失败', { operation: traceOperation }, error));
                }
            };
            const finish = (ok, extra = {}) => {
                finalizeReservation(ok);
                const trace = buildTrace();
                const result = { ok, trace };
                if (ok && 'value' in extra)
                    result.value = extra.value;
                if (!ok && extra.error)
                    result.error = extra.error;
                if (!settled) {
                    settled = true;
                    telemetry?.emit({
                        type: 'invocation_end',
                        operation: traceOperation,
                        timestampMs: ports.clock.now(),
                        ...(ctx.traceId !== undefined ? { traceId: ctx.traceId } : {}),
                        ...(ctx.spanId !== undefined ? { spanId: ctx.spanId } : {}),
                        meta: { ok, durationMs: trace.durationMs, attempts: trace.attempts.length },
                    });
                    events.push({ type: 'final', ok, ...(extra.error ? { error: extra.error } : {}), trace });
                    events.close();
                    ctx.signal?.removeEventListener('abort', onExternalAbort);
                }
                return result;
            };
            const abortedFailure = (target) => ({
                code: 'ABORTED',
                message: cancelReason ?? '调用已取消',
                ...(target ? { target } : {}),
            });
            const deadlineFailure = (target) => ({
                code: 'DEADLINE_EXCEEDED',
                message: 'AI 调用超出请求时间预算',
                ...(target ? { target } : {}),
            });
            const retryDelay = (attemptNumber, retryAfterMs) => {
                const backoff = retry.baseDelayMs * 2 ** (attemptNumber - 1);
                const base = Math.max(retryAfterMs ?? 0, backoff);
                const jitter = retry.jitterMs > 0 ? rng() * retry.jitterMs : 0;
                return Math.min(retry.maxDelayMs, base + jitter);
            };
            const execute = async () => {
                let policy;
                try {
                    policy = resolveModelPolicy(policyInput, operation);
                }
                catch (error) {
                    return finish(false, { error: { code: 'INVALID_POLICY', message: messageOf(error) } });
                }
                traceOperation = policy.operation;
                telemetry?.emit({
                    type: 'invocation_start',
                    operation: policy.operation,
                    timestampMs: startedAt,
                    ...(ctx.traceId !== undefined ? { traceId: ctx.traceId } : {}),
                    ...(ctx.spanId !== undefined ? { spanId: ctx.spanId } : {}),
                });
                if (policy.targets.length === 0) {
                    return finish(false, { error: { code: 'AI_DISABLED', message: 'AI 已关闭或策略 targets 为空，未发起模型调用' } });
                }
                if (cancelled)
                    return finish(false, { error: abortedFailure() });
                if (deadlinePassed())
                    return finish(false, { error: { code: 'DEADLINE_EXCEEDED', message: '已超出调用截止时间' } });
                if (!registeredOperations.has(policy.operation)) {
                    return finish(false, {
                        error: { code: 'UNSUPPORTED_OPERATION', message: `没有为操作「${policy.operation}」注册 driver` },
                    });
                }
                const scopeValue = ctx.scope ?? ctx.principal;
                // 预算检查：支持可选两阶段预留（reserve → settle / release），否则回落单次 check
                const budgetInput = {
                    operation: policy.operation,
                    principal: ctx.principal,
                    scope: scopeValue,
                };
                const budgetDecision = typeof ports.budget.reserve === 'function'
                    ? await ports.budget.reserve(budgetInput)
                    : await ports.budget.check(budgetInput);
                if (!budgetDecision.allowed) {
                    return finish(false, {
                        error: { code: 'BUDGET_EXCEEDED', message: budgetDecision.reason ?? 'AI 预算已用尽，已跳过本次模型调用' },
                    });
                }
                reservation = budgetDecision.reservation;
                if (cancelled)
                    return finish(false, { error: abortedFailure() });
                if (deadlinePassed())
                    return finish(false, { error: { code: 'DEADLINE_EXCEEDED', message: '已超出调用截止时间' } });
                const buildUsageRecord = (settlement, usage) => ({
                    operation: policy.operation,
                    ...(ctx.principal !== undefined ? { principal: ctx.principal } : {}),
                    ...(scopeValue !== undefined ? { scope: scopeValue } : {}),
                    target: settlement.record.target,
                    model: settlement.record.model,
                    attempt: settlement.record.attempt,
                    outcome: settlement.record.outcome,
                    usage,
                    latencyMs: settlement.record.latencyMs,
                    ...(settlement.record.error !== undefined ? { error: settlement.record.error } : {}),
                });
                const recordUsage = async (record, late) => {
                    try {
                        await ports.usage.record(late ? { ...record, late: true } : record);
                    }
                    catch (error) {
                        ports.logger.warn('AI 用量记录失败', { operation: policy.operation }, error);
                    }
                };
                const commitSettlement = (settlement) => {
                    state.attempts.push(settlement.record);
                    events.push({ type: 'attempt', attempt: settlement.record });
                    if (settlement.usage) {
                        addUsage(state.usage, settlement.usage);
                        const record = buildUsageRecord(settlement, settlement.usage);
                        events.push({ type: 'usage', record });
                        void recordUsage(record, false);
                    }
                };
                const resolveTarget = async (target) => {
                    if (target.kind === 'workers') {
                        if (!target.model)
                            return { skip: 'model_missing' };
                        return { model: target.model };
                    }
                    const provider = await providers.get(target.providerId);
                    if (!provider)
                        return { skip: 'provider_missing' };
                    if (provider.requiresApiKey !== false && !provider.apiKey)
                        return { skip: 'provider_unconfigured' };
                    if (!provider.baseUrl)
                        return { skip: 'provider_unconfigured' };
                    const model = target.model || provider.model || '';
                    if (!model)
                        return { skip: 'model_missing' };
                    return { model, provider };
                };
                const runAttempt = async (params) => {
                    const { driver, target, targetIndex, model, provider, attempt, targetPolicy, attemptInput } = params;
                    const attemptController = new AbortController();
                    // 超时/取消/截止后立即关闭片段转发，不等驱动在途 Promise 结算
                    let streamOpen = false;
                    const onCancel = () => {
                        streamOpen = false;
                        attemptController.abort();
                    };
                    if (cancelController.signal.aborted)
                        attemptController.abort();
                    else
                        cancelController.signal.addEventListener('abort', onCancel, { once: true });
                    let attemptTimedOut = false;
                    let timeoutTimer;
                    if (targetPolicy.timeoutMs !== undefined) {
                        timeoutTimer = setTimeout(() => {
                            attemptTimedOut = true;
                            streamOpen = false;
                            attemptController.abort();
                        }, targetPolicy.timeoutMs);
                    }
                    const cleanupAttempt = () => {
                        if (timeoutTimer !== undefined) {
                            clearTimeout(timeoutTimer);
                            timeoutTimer = undefined;
                        }
                        cancelController.signal.removeEventListener('abort', onCancel);
                        streamOpen = false;
                    };
                    const attemptStartedAt = ports.clock.now();
                    const throttleKey = `${targetPolicy.operation}:${target.kind}${target.kind === 'external' ? `:${target.providerId}` : ''}`;
                    const driverContext = {
                        target,
                        model,
                        provider,
                        policy: targetPolicy,
                        attempt,
                        signal: attemptController.signal,
                        throttle: (fn) => ports.throttle.run(throttleKey, fn),
                        clock: ports.clock,
                        logger: ports.logger,
                        ...(capabilityCache ? { capabilityCache } : {}),
                    };
                    // 流式：内核持有完整文本缓冲（供输出校验）与事件归属；超时/取消/截止后不再转发迟到片段
                    const streaming = ctx.stream === true && typeof driver.invokeStream === 'function';
                    streamOpen = streaming;
                    let streamedText = '';
                    let streamedReasoning = '';
                    let streamedAny = false;
                    const onChunk = chunk => {
                        if (!streamOpen || cancelled)
                            return;
                        if (chunk.reset) {
                            streamedText = '';
                            streamedReasoning = '';
                            streamedAny = false;
                        }
                        if (chunk.text !== undefined) {
                            streamedText += chunk.text;
                            streamedAny = true;
                        }
                        if (chunk.reasoning !== undefined) {
                            streamedReasoning += chunk.reasoning;
                            streamedAny = true;
                        }
                        if (chunk.reset === true || chunk.text !== undefined || chunk.reasoning !== undefined) {
                            events.push({
                                type: 'chunk',
                                targetIndex,
                                attempt,
                                ...(chunk.text !== undefined ? { text: chunk.text } : {}),
                                ...(chunk.reasoning !== undefined ? { reasoning: chunk.reasoning } : {}),
                                ...(chunk.reset === true ? { reset: true } : {}),
                            });
                        }
                    };
                    const rawPromise = Promise.resolve()
                        .then(() => streaming && driver.invokeStream
                        ? driver.invokeStream(attemptInput, driverContext, onChunk)
                        : driver.invoke(attemptInput, driverContext))
                        .then(result => ({ ok: true, result }), error => ({ ok: false, error }));
                    const evaluate = (raw) => {
                        const streamComplete = streamOpen;
                        cleanupAttempt();
                        const latencyMs = Math.max(0, ports.clock.now() - attemptStartedAt);
                        const base = { targetIndex, target, model, attempt, latencyMs };
                        if (raw.ok) {
                            const usage = raw.result.usage;
                            if (hasOutputExpectation(targetPolicy.output)) {
                                // 仅当正文含非空白字符时优先用正文，否则按 promoteReasoningToContent 决定是否回落 reasoning
                                const streamed = streamComplete && streamedAny
                                    ? streamedText.trim().length > 0
                                        ? streamedText
                                        : targetPolicy.promoteReasoningToContent
                                            ? streamedReasoning
                                            : ''
                                    : '';
                                const candidateText = streamed || raw.result.text;
                                const checked = checkOutput(targetPolicy.output, candidateText);
                                if (!checked.ok) {
                                    const record = {
                                        ...base,
                                        outcome: 'invalid_output',
                                        error: checked.message,
                                        errorCode: 'INVALID_OUTPUT',
                                        ...(usage ? { usage } : {}),
                                    };
                                    return {
                                        status: 'invalid_output',
                                        message: checked.message,
                                        value: candidateText,
                                        record,
                                        ...(usage ? { usage } : {}),
                                    };
                                }
                            }
                            const record = { ...base, outcome: 'success', ...(usage ? { usage } : {}) };
                            return { status: 'success', value: raw.result.value, record, ...(usage ? { usage } : {}) };
                        }
                        const error = isModelCallError(raw.error)
                            ? raw.error
                            : new ModelCallError('UNKNOWN', messageOf(raw.error), { retryable: false, cause: raw.error });
                        const errorUsage = error.usage;
                        if (attemptTimedOut) {
                            const message = `模型调用超时（${targetPolicy.timeoutMs}ms）`;
                            const record = {
                                ...base,
                                outcome: 'timeout',
                                error: message,
                                errorCode: 'TIMEOUT',
                                ...(errorUsage ? { usage: errorUsage } : {}),
                            };
                            return {
                                status: 'timeout',
                                message,
                                retryable: true,
                                errorCode: 'TIMEOUT',
                                record,
                                ...(errorUsage ? { usage: errorUsage } : {}),
                            };
                        }
                        if (cancelled && (error.code === 'ABORTED' || attemptController.signal.aborted)) {
                            const message = cancelReason ?? '调用已取消';
                            const record = {
                                ...base,
                                outcome: 'aborted',
                                error: message,
                                errorCode: 'ABORTED',
                                ...(errorUsage ? { usage: errorUsage } : {}),
                            };
                            return { status: 'aborted', message, record, ...(errorUsage ? { usage: errorUsage } : {}) };
                        }
                        const message = error.message.slice(0, 500);
                        const record = {
                            ...base,
                            outcome: 'error',
                            error: message,
                            errorCode: error.code,
                            ...(errorUsage ? { usage: errorUsage } : {}),
                        };
                        return {
                            status: 'error',
                            message,
                            retryable: error.retryable,
                            ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
                            errorCode: error.code,
                            record,
                            ...(errorUsage ? { usage: errorUsage } : {}),
                        };
                    };
                    let settlement;
                    let deadlineWon = false;
                    if (ctx.deadlineAt === undefined) {
                        settlement = evaluate(await rawPromise);
                        commitSettlement(settlement);
                    }
                    else {
                        const remaining = ctx.deadlineAt - ports.clock.now();
                        if (remaining <= 0) {
                            deadlineWon = true;
                        }
                        else {
                            const sleepAbort = new AbortController();
                            const timer = ports.clock
                                .sleep(remaining, sleepAbort.signal)
                                .then(() => 'deadline', () => 'sleep_cancelled');
                            const first = await Promise.race([
                                rawPromise.then(raw => ({ kind: 'raw', raw })),
                                timer.then(kind => ({ kind })),
                            ]);
                            sleepAbort.abort();
                            if (first.kind === 'raw') {
                                settlement = evaluate(first.raw);
                                commitSettlement(settlement);
                            }
                            else {
                                deadlineWon = true;
                            }
                        }
                    }
                    if (deadlineWon) {
                        streamOpen = false;
                        if (!ctx.onLateAttempts) {
                            // 宿主未注册迟到结算回收时立即中止上游请求并清理计时器；
                            // 若上游已计费并返回，仍异步补记 late 用量以防全局预算漏记
                            attemptController.abort();
                            cleanupAttempt();
                            void rawPromise
                                .then(async (raw) => {
                                const lateSettlement = evaluate(raw);
                                if (lateSettlement.usage) {
                                    await recordUsage(buildUsageRecord(lateSettlement, lateSettlement.usage), true);
                                }
                            })
                                .catch(error => ports.logger.warn('AI 迟到用量补记失败', {}, error));
                            return { kind: 'deadline' };
                        }
                        // 超时不等在途调用：把迟到结算拼成 Promise 交给宿主保活，结算时补记迟到用量
                        const latePromise = rawPromise.then(async (raw) => {
                            const lateSettlement = evaluate(raw);
                            if (lateSettlement.usage) {
                                await recordUsage(buildUsageRecord(lateSettlement, lateSettlement.usage), true);
                            }
                            return [lateSettlement.record];
                        });
                        void latePromise.catch(error => ports.logger.warn('AI 迟到调用结算失败', {}, error));
                        try {
                            const maybe = ctx.onLateAttempts(latePromise);
                            if (maybe && typeof maybe.then === 'function') {
                                void Promise.resolve(maybe).catch(() => undefined);
                            }
                        }
                        catch (error) {
                            ports.logger.warn('onLateAttempts 回调抛错', {}, error);
                        }
                        return { kind: 'deadline' };
                    }
                    if (!settlement)
                        return { kind: 'deadline' };
                    const hKey = targetHealthKey(targetPolicy.operation, target, model);
                    if (health) {
                        if (settlement.status === 'success') {
                            health.recordSuccess(hKey, settlement.record.latencyMs, ports.clock.now());
                        }
                        else if (settlement.status === 'error' || settlement.status === 'timeout') {
                            health.recordFailure(hKey, {
                                latencyMs: settlement.record.latencyMs,
                                ...(settlement.errorCode !== undefined ? { errorCode: settlement.errorCode } : {}),
                                ...(settlement.retryAfterMs !== undefined ? { retryAfterMs: settlement.retryAfterMs } : {}),
                                retryable: settlement.retryable === true,
                            }, ports.clock.now());
                        }
                    }
                    telemetry?.emit({
                        type: 'attempt',
                        operation: targetPolicy.operation,
                        timestampMs: ports.clock.now(),
                        ...(ctx.traceId !== undefined ? { traceId: ctx.traceId } : {}),
                        ...(ctx.spanId !== undefined ? { spanId: ctx.spanId } : {}),
                        meta: {
                            targetIndex,
                            model,
                            attempt,
                            outcome: settlement.status,
                            latencyMs: settlement.record.latencyMs,
                            ...(settlement.errorCode ? { errorCode: settlement.errorCode } : {}),
                        },
                    });
                    switch (settlement.status) {
                        case 'success':
                            return { kind: 'success', value: settlement.value };
                        case 'invalid_output':
                            return {
                                kind: 'invalid_output',
                                message: settlement.message ?? '输出不符合预期',
                                ...(typeof settlement.value === 'string' ? { rawText: settlement.value } : {}),
                            };
                        case 'aborted':
                            return { kind: 'aborted', message: settlement.message ?? '调用已取消' };
                        case 'timeout':
                            return {
                                kind: 'error',
                                message: settlement.message ?? '模型调用超时',
                                retryable: true,
                                errorCode: 'TIMEOUT',
                            };
                        case 'error':
                        default:
                            return {
                                kind: 'error',
                                message: settlement.message ?? '模型调用失败',
                                retryable: settlement.retryable === true,
                                ...(settlement.retryAfterMs !== undefined ? { retryAfterMs: settlement.retryAfterMs } : {}),
                                errorCode: settlement.errorCode ?? 'UNKNOWN',
                            };
                    }
                };
                let previous;
                let lastFailure;
                const total = policy.targets.length;
                for (let index = 0; index < total; index += 1) {
                    const target = policy.targets[index];
                    if (!target)
                        continue;
                    if (previous) {
                        telemetry?.emit({
                            type: 'fallback',
                            operation: policy.operation,
                            timestampMs: ports.clock.now(),
                            ...(ctx.traceId !== undefined ? { traceId: ctx.traceId } : {}),
                            meta: { from: previous.target, to: target, reason: previous.reason },
                        });
                        events.push({ type: 'fallback', from: previous.target, to: target, reason: previous.reason });
                        previous = undefined;
                    }
                    if (cancelled)
                        return finish(false, { error: abortedFailure(target) });
                    if (deadlinePassed())
                        return finish(false, { error: deadlineFailure(target) });
                    // provider 缺失时无法确定协议，先确认该家族至少注册了 driver，避免把未注册驱动误报成跳过
                    if (target.kind === 'external' && !externalDriverOperations.has(policy.operation)) {
                        return finish(false, {
                            error: { code: 'DRIVER_NOT_FOUND', message: `未注册 ${policy.operation}:external 的 driver`, target },
                        });
                    }
                    const resolvedTarget = await resolveTarget(target);
                    if ('skip' in resolvedTarget) {
                        state.skipped.push({ targetIndex: index, target, reason: resolvedTarget.skip });
                        events.push({ type: 'skip', targetIndex: index, target, reason: resolvedTarget.skip });
                        previous = { target, reason: `目标不可用：${resolvedTarget.skip}` };
                        continue;
                    }
                    const { model, provider } = resolvedTarget;
                    if (health && !health.canRequest(targetHealthKey(policy.operation, target, model), ports.clock.now())) {
                        state.skipped.push({ targetIndex: index, target, reason: 'circuit_open' });
                        events.push({ type: 'skip', targetIndex: index, target, reason: 'circuit_open' });
                        previous = { target, reason: '目标熔断打开：circuit_open' };
                        continue;
                    }
                    const driver = selectDriver(policy.operation, target, provider);
                    if (!driver) {
                        return finish(false, {
                            error: { code: 'DRIVER_NOT_FOUND', message: `未注册 ${policy.operation}:${target.kind} 的 driver`, target },
                        });
                    }
                    let targetPolicy;
                    try {
                        targetPolicy = resolvePolicyForTarget(policyInput, operation, target.settings);
                    }
                    catch (error) {
                        return finish(false, { error: { code: 'INVALID_POLICY', message: messageOf(error), target } });
                    }
                    const maxAttempts = 1 + targetPolicy.maxRetriesPerTarget;
                    const repairConfig = targetPolicy.output?.repair;
                    const maxRepairAttempts = repairConfig?.enabled === true && targetPolicy.operation === 'chat' && isChatLikeInput(input)
                        ? Math.min(2, Math.max(1, repairConfig.maxAttempts ?? 1))
                        : 0;
                    let targetFailure;
                    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
                        if (cancelled)
                            return finish(false, { error: abortedFailure(target) });
                        if (deadlinePassed())
                            return finish(false, { error: deadlineFailure(target) });
                        const outcome = await runAttempt({
                            driver,
                            target,
                            targetIndex: index,
                            model,
                            provider,
                            attempt,
                            targetPolicy,
                            attemptInput: input,
                        });
                        if (outcome.kind === 'success') {
                            return finish(true, { value: outcome.value });
                        }
                        if (outcome.kind === 'deadline') {
                            return finish(false, { error: deadlineFailure(target) });
                        }
                        if (outcome.kind === 'aborted') {
                            return finish(false, { error: { code: 'ABORTED', message: outcome.message, target } });
                        }
                        if (outcome.kind === 'invalid_output') {
                            if (maxRepairAttempts > 0 && isChatLikeInput(input)) {
                                let lastBadText = outcome.rawText ?? '';
                                let lastIssues = outcome.message;
                                let repaired = false;
                                for (let repairAttempt = 1; repairAttempt <= maxRepairAttempts; repairAttempt += 1) {
                                    if (cancelled)
                                        return finish(false, { error: abortedFailure(target) });
                                    if (deadlinePassed())
                                        return finish(false, { error: deadlineFailure(target) });
                                    events.push({ type: 'repair', targetIndex: index, attempt, repairAttempt, issues: lastIssues });
                                    const repairInput = {
                                        ...input,
                                        messages: [
                                            ...input.messages,
                                            ...(lastBadText ? [{ role: 'assistant', content: lastBadText }] : []),
                                            {
                                                role: 'user',
                                                content: `你上一条输出未通过校验：${lastIssues}。请仅输出修正后的严格合法 JSON，不要附加任何解释或代码块标记。`,
                                            },
                                        ],
                                    };
                                    const repairOutcome = await runAttempt({
                                        driver,
                                        target,
                                        targetIndex: index,
                                        model,
                                        provider,
                                        attempt: attempt + repairAttempt,
                                        targetPolicy,
                                        attemptInput: repairInput,
                                    });
                                    if (repairOutcome.kind === 'success') {
                                        return finish(true, { value: repairOutcome.value });
                                    }
                                    if (repairOutcome.kind === 'deadline')
                                        return finish(false, { error: deadlineFailure(target) });
                                    if (repairOutcome.kind === 'aborted') {
                                        return finish(false, { error: { code: 'ABORTED', message: repairOutcome.message, target } });
                                    }
                                    if (repairOutcome.kind === 'invalid_output') {
                                        lastBadText = repairOutcome.rawText ?? '';
                                        lastIssues = repairOutcome.message;
                                        continue;
                                    }
                                    repaired = true;
                                    targetFailure = {
                                        code: 'MODEL_ERROR',
                                        message: repairOutcome.message,
                                        target,
                                        cause: repairOutcome.errorCode,
                                    };
                                    previous = { target, reason: repairOutcome.message };
                                    break;
                                }
                                if (repaired)
                                    break;
                            }
                            // 输出不满足校验（且未开启/耗尽修复）：不重试同一目标，直接进入下一层
                            targetFailure = { code: 'INVALID_OUTPUT', message: outcome.message, target, cause: 'INVALID_OUTPUT' };
                            previous = { target, reason: outcome.message };
                            break;
                        }
                        targetFailure = { code: 'MODEL_ERROR', message: outcome.message, target, cause: outcome.errorCode };
                        previous = { target, reason: outcome.message };
                        if (outcome.retryable && attempt < maxAttempts) {
                            const delay = retryDelay(attempt, outcome.retryAfterMs);
                            const remaining = ctx.deadlineAt !== undefined ? ctx.deadlineAt - ports.clock.now() : undefined;
                            if (remaining !== undefined && remaining <= 0)
                                return finish(false, { error: deadlineFailure(target) });
                            const wait = remaining !== undefined ? Math.min(delay, remaining) : delay;
                            try {
                                await ports.clock.sleep(wait, cancelController.signal);
                            }
                            catch {
                                if (cancelled)
                                    return finish(false, { error: abortedFailure(target) });
                                return finish(false, { error: deadlineFailure(target) });
                            }
                            continue;
                        }
                        break;
                    }
                    lastFailure = targetFailure ?? { code: 'MODEL_ERROR', message: '模型调用失败', target };
                }
                if (!lastFailure) {
                    if (state.attempts.length === 0) {
                        return finish(false, {
                            error: { code: 'NO_PROVIDER_CONFIGURED', message: '没有可用的模型目标：外部 provider 未配置或缺少密钥/模型' },
                        });
                    }
                    return finish(false, { error: { code: 'MODEL_ERROR', message: '所有模型目标均失败' } });
                }
                return finish(false, { error: lastFailure });
            };
            const run = async () => {
                try {
                    return await execute();
                }
                catch (error) {
                    ports.logger.error('socle invoke 未预期异常', { operation: traceOperation }, error);
                    return finish(false, { error: { code: 'MODEL_ERROR', message: messageOf(error) } });
                }
            };
            const result = run();
            return {
                events,
                result,
                cancel(reason) {
                    markCancelled(reason ?? '调用已取消');
                },
            };
        },
    };
}
//# sourceMappingURL=kernel.js.map