import { extractJson, normalizeChatMessageContent, systemClock, validateJsonSchema, } from '@socle/core';
import { describeIssues, makeFailure, messageOf, } from './errors.js';
import { runHookChain } from './hooks.js';
import { resolveComponentConfig } from './overrides.js';
import { isPlainObject } from '../manifest/schema.js';
import { renderPromptTemplate } from '../manifest/template.js';
const DATA_URL_RE = /^data:[\w.+-]+\/[\w.+-]+;base64,/i;
function extractOutputText(value) {
    if (typeof value === 'string')
        return value;
    if (isPlainObject(value) && typeof value.content === 'string')
        return value.content;
    return undefined;
}
function extractOperationText(operation, value) {
    if (operation === 'transcribe' && isPlainObject(value) && typeof value.text === 'string')
        return value.text;
    return undefined;
}
function renderPromptContent(config, input) {
    const userContent = renderPromptTemplate(config.prompt.template, { input, params: config.params });
    const systemContent = config.prompt.system === undefined
        ? undefined
        : renderPromptTemplate(config.prompt.system, { input, params: config.params });
    const imageUrls = [];
    for (const template of config.prompt.images ?? []) {
        const rendered = renderPromptTemplate(template, { input, params: config.params }).trim();
        if (!DATA_URL_RE.test(rendered)) {
            throw new Error(`图片附件模板渲染结果必须是 base64 data URL（实际：${rendered.slice(0, 40)}）`);
        }
        imageUrls.push(rendered);
    }
    return {
        ...(systemContent !== undefined ? { systemContent } : {}),
        userContent,
        imageUrls,
    };
}
function buildChatMessages(rendered) {
    const messages = [];
    if (rendered.systemContent !== undefined && rendered.systemContent.trim()) {
        messages.push({ role: 'system', content: rendered.systemContent });
    }
    if (rendered.imageUrls.length === 0) {
        messages.push({ role: 'user', content: rendered.userContent });
    }
    else {
        const parts = [];
        if (rendered.userContent)
            parts.push({ type: 'text', text: rendered.userContent });
        for (const dataUrl of rendered.imageUrls)
            parts.push({ type: 'image', dataUrl });
        messages.push({ role: 'user', content: parts });
    }
    return messages;
}
function baseResult(manifest) {
    return { componentId: manifest.id, componentVersion: manifest.version };
}
function failResult(base, failure, extra = {}) {
    return { ok: false, ...base, error: failure, ...extra };
}
function validateInputSchema(manifest, input) {
    return validateJsonSchema(manifest.input.schema, input);
}
function invocationFailure(manifest, result, extra = {}) {
    const base = baseResult(manifest);
    const kernelError = result.error ?? { code: 'MODEL_ERROR', message: '模型调用失败' };
    const code = kernelError.code === 'INVALID_OUTPUT' ? 'INVALID_OUTPUT' : 'INVOCATION_FAILED';
    const message = kernelError.code === 'INVALID_OUTPUT'
        ? `模型输出未通过组件「${manifest.id}」的 output schema 校验：${kernelError.message}`
        : kernelError.message;
    // 内核所有目标失败时返回 MODEL_ERROR，真正的失败原因在 cause（如 AUTH / SERVER）
    const cause = kernelError.code === 'MODEL_ERROR' && kernelError.cause ? kernelError.cause : kernelError.code;
    return failResult(base, {
        code,
        message,
        cause,
        ...(kernelError.target !== undefined ? { target: kernelError.target } : {}),
    }, { ...extra, trace: result.trace });
}
async function validateAndHookValue(params) {
    const { manifest, config, input, rawText, trace, context, ctx, validator } = params;
    const base = baseResult(manifest);
    const extra = {
        params: config.params,
        ...(rawText !== undefined ? { rawText } : {}),
        ...(params.extra ?? {}),
        ...trace ? { trace } : {},
    };
    const preHookIssues = validateJsonSchema(manifest.output.schema, params.value);
    if (preHookIssues.length > 0) {
        return failResult(base, {
            code: 'INVALID_OUTPUT',
            message: `模型输出不满足组件「${manifest.id}」的 output schema：${describeIssues(preHookIssues)}`,
            issues: preHookIssues,
        }, extra);
    }
    if (validator && !safeValidate(validator, params.value)) {
        return failResult(base, makeFailure('INVALID_OUTPUT', '模型输出未通过宿主校验'), extra);
    }
    let value = params.value;
    const hookIds = manifest.requires?.hooks ?? [];
    if (hookIds.length > 0) {
        const hookCtx = {
            componentId: manifest.id,
            componentVersion: manifest.version,
            manifest,
            input,
            params: config.params,
            modelText: rawText ?? '',
            trace,
            logger: context.logger,
            ...(ctx?.signal !== undefined ? { signal: ctx.signal } : {}),
            ...(ctx?.meta !== undefined ? { meta: ctx.meta } : {}),
        };
        const hookResult = await runHookChain(hookIds, context.hooks, value, hookCtx);
        if (!hookResult.ok) {
            return failResult(base, hookResult.failure, extra);
        }
        value = hookResult.value;
    }
    const postHookIssues = validateJsonSchema(manifest.output.schema, value);
    if (postHookIssues.length > 0) {
        return failResult(base, {
            code: 'INVALID_OUTPUT',
            message: `后处理输出不满足组件「${manifest.id}」的 output schema：${describeIssues(postHookIssues)}`,
            issues: postHookIssues,
        }, extra);
    }
    if (validator && !safeValidate(validator, value)) {
        return failResult(base, makeFailure('INVALID_OUTPUT', '后处理输出未通过宿主校验'), extra);
    }
    return {
        ok: true,
        ...base,
        value,
        ...extra,
    };
}
function safeValidate(validator, value) {
    try {
        return validator(value);
    }
    catch {
        return false;
    }
}
function withHostValidator(layers, validator) {
    if (!validator)
        return layers;
    const callLayer = layers.call ?? {};
    return {
        ...layers,
        call: {
            ...callLayer,
            output: { ...(callLayer.output ?? {}), validate: validator },
        },
    };
}
function resolveFailure(base, failure) {
    return failResult(base, failure);
}
function prepareExecution(request) {
    const { manifest, input } = request;
    const base = baseResult(manifest);
    const inputIssues = validateInputSchema(manifest, input);
    if (inputIssues.length > 0) {
        return {
            ok: false,
            result: failResult(base, {
                code: 'INVALID_INPUT',
                message: `输入不满足组件「${manifest.id}」的 input schema：${describeIssues(inputIssues)}`,
                issues: inputIssues,
            }),
        };
    }
    const resolved = resolveComponentConfig(manifest, request.layers);
    if (!resolved.ok)
        return { ok: false, result: resolveFailure(base, resolved.failure) };
    return { ok: true, config: resolved.config };
}
/**
 * 内置 single-shot 执行器：
 * 校验输入 → 解析四层覆盖（params / prompt / model）→ 渲染 prompt（可选图片附件）
 * → 内核调用（json 输出由内核按 schema 预校验，text 输出交给执行器）→ 解析校验
 * → 按声明顺序运行后处理 hooks → 最终输出校验。
 */
export async function runSingleShot(request, context) {
    const { manifest, input } = request;
    const base = baseResult(manifest);
    const prepared = prepareExecution(request);
    if (!prepared.ok)
        return prepared.result;
    const { config } = prepared;
    if (config.operation !== 'chat') {
        return failResult(base, makeFailure('EXECUTOR_FAILED', `single-shot 执行器仅支持 chat 操作，实际为「${config.operation}」`));
    }
    let messages;
    try {
        messages = buildChatMessages(renderPromptContent(config, input));
    }
    catch (error) {
        return failResult(base, makeFailure('TEMPLATE_ERROR', messageOf(error)), { params: config.params });
    }
    const kernelLayers = request.outputValidator && config.outputFormat === 'json'
        ? withHostValidator(config.policyLayers, request.outputValidator)
        : config.policyLayers;
    const handle = context.kernel.invoke(config.operation, { messages }, kernelLayers, request.onEvent ? { ...(request.ctx ?? {}), stream: true } : (request.ctx ?? {}));
    if (request.onEvent) {
        void (async () => {
            for await (const event of handle.events) {
                if (event.type === 'chunk') {
                    if (event.text !== undefined || event.reset) {
                        request.onEvent?.({
                            type: 'text_delta',
                            text: event.text ?? '',
                            targetIndex: event.targetIndex,
                            attempt: event.attempt,
                            ...(event.reset ? { reset: true } : {}),
                        });
                    }
                    if (event.reasoning !== undefined) {
                        request.onEvent?.({
                            type: 'reasoning_delta',
                            reasoning: event.reasoning,
                            targetIndex: event.targetIndex,
                            attempt: event.attempt,
                            ...(event.reset ? { reset: true } : {}),
                        });
                    }
                }
                else if (event.type === 'fallback') {
                    request.onEvent?.({ type: 'fallback', reason: event.reason });
                }
                else if (event.type === 'repair') {
                    request.onEvent?.({ type: 'repair', repairAttempt: event.repairAttempt, issues: event.issues });
                }
            }
        })();
    }
    const result = await handle.result;
    if (!result.ok)
        return invocationFailure(manifest, result, { params: config.params });
    const rawText = extractOutputText(result.value);
    if (rawText === undefined) {
        return failResult(base, makeFailure('INVALID_OUTPUT', '模型调用成功但未返回可用文本'), { params: config.params, trace: result.trace });
    }
    if (config.outputFormat === 'text') {
        return validateAndHookValue({
            manifest,
            config,
            input,
            rawText,
            value: rawText,
            trace: result.trace,
            context,
            ctx: request.ctx,
            validator: request.outputValidator,
        });
    }
    const parsed = extractJson(rawText);
    if (!parsed.ok) {
        return failResult(base, makeFailure('INVALID_OUTPUT', '模型输出不是有效 JSON'), { params: config.params, trace: result.trace, rawText });
    }
    return validateAndHookValue({
        manifest,
        config,
        input,
        rawText,
        value: parsed.value,
        trace: result.trace,
        context,
        ctx: request.ctx,
        validator: request.outputValidator,
    });
}
async function runOperationExecutor(request, context, expectedOperation) {
    const { manifest, input } = request;
    const base = baseResult(manifest);
    const prepared = prepareExecution(request);
    if (!prepared.ok)
        return prepared.result;
    const { config } = prepared;
    if (config.operation !== expectedOperation) {
        return failResult(base, makeFailure('EXECUTOR_FAILED', `执行器「${expectedOperation}」需要 operation 为「${expectedOperation}」，实际为「${config.operation}」`));
    }
    const handle = context.kernel.invoke(config.operation, input, config.policyLayers, request.ctx ?? {});
    const result = await handle.result;
    if (!result.ok)
        return invocationFailure(manifest, result, { params: config.params });
    const rawText = extractOperationText(config.operation, result.value);
    return validateAndHookValue({
        manifest,
        config,
        input,
        rawText,
        value: result.value,
        trace: result.trace,
        context,
        ctx: request.ctx,
        validator: request.outputValidator,
    });
}
export async function runEmbed(request, context) {
    return runOperationExecutor(request, context, 'embed');
}
export async function runRerank(request, context) {
    return runOperationExecutor(request, context, 'rerank');
}
export async function runTranscribe(request, context) {
    return runOperationExecutor(request, context, 'transcribe');
}
export async function runImage(request, context) {
    return runOperationExecutor(request, context, 'image');
}
/**
 * 组件无副作用预览：校验输入、合并四层覆盖、渲染 prompt（含图片附件模板）并返回生效策略，
 * 不发起任何模型调用，适合调试台与控制台在运行前确认最终提示词与参数。
 */
export function previewComponent(manifest, request) {
    const base = baseResult(manifest);
    const executorId = manifest.requires?.executor ?? manifest.kind;
    const prepared = prepareExecution({ manifest, input: request.input, ...(request.layers !== undefined ? { layers: request.layers } : {}) });
    if (!prepared.ok) {
        return {
            ok: false,
            ...base,
            executorId,
            ...(prepared.result.error !== undefined ? { error: prepared.result.error } : {}),
        };
    }
    const { config } = prepared;
    let rendered;
    try {
        rendered = renderPromptContent(config, request.input);
    }
    catch (error) {
        return {
            ok: false,
            ...base,
            executorId,
            operation: config.operation,
            outputFormat: config.outputFormat,
            params: config.params,
            error: makeFailure('TEMPLATE_ERROR', messageOf(error)),
        };
    }
    return {
        ok: true,
        ...base,
        executorId,
        operation: config.operation,
        outputFormat: config.outputFormat,
        params: config.params,
        prompt: {
            ...(rendered.systemContent !== undefined ? { system: rendered.systemContent } : {}),
            user: rendered.userContent,
            images: rendered.imageUrls,
        },
        policy: config.policy,
        ...(config.agent !== undefined ? { agent: config.agent } : {}),
    };
}
function normalizeAgentInputMessages(raw, issues) {
    if (!Array.isArray(raw)) {
        issues.push({ path: '$.messages', message: 'messages 必须是数组' });
        return [];
    }
    const messages = [];
    raw.forEach((item, index) => {
        if (!isPlainObject(item)) {
            issues.push({ path: `$.messages[${index}]`, message: '消息必须是对象' });
            return;
        }
        const role = item.role;
        if (role !== 'system' && role !== 'user' && role !== 'assistant') {
            issues.push({ path: `$.messages[${index}].role`, message: 'role 仅支持 system / user / assistant' });
            return;
        }
        const content = item.content;
        if (typeof content === 'string') {
            messages.push({ role, content });
            return;
        }
        // 复用 @socle/core 的统一消息内容校验，避免与 adapter 规则漂移
        try {
            const normalized = normalizeChatMessageContent(content, `$.messages[${index}]`);
            messages.push({ role, content: normalized });
        }
        catch (error) {
            issues.push({ path: `$.messages[${index}].content`, message: messageOf(error) });
        }
    });
    return messages;
}
function mergeInvocationTrace(previous, current) {
    if (!previous) {
        return {
            operation: current.operation,
            attempts: [...current.attempts],
            skipped: [...current.skipped],
            usage: { ...current.usage },
            startedAt: current.startedAt,
            durationMs: current.durationMs,
        };
    }
    return {
        operation: current.operation,
        attempts: [...previous.attempts, ...current.attempts],
        skipped: [...previous.skipped, ...current.skipped],
        usage: {
            inputTokens: previous.usage.inputTokens + current.usage.inputTokens,
            outputTokens: previous.usage.outputTokens + current.usage.outputTokens,
        },
        startedAt: Math.min(previous.startedAt, current.startedAt),
        durationMs: previous.durationMs + current.durationMs,
    };
}
function serializeToolResult(value) {
    if (typeof value === 'string')
        return value;
    try {
        const serialized = JSON.stringify(value);
        return serialized === undefined ? 'null' : serialized;
    }
    catch {
        return String(value);
    }
}
async function executeSingleToolCall(params) {
    const { call, manifest, requiredToolNames, allowedToolMap, context, request, clock } = params;
    const tool = allowedToolMap.get(call.name);
    const toolStartedAt = clock.now();
    let resultText;
    let toolOk = false;
    let toolError;
    if (!tool) {
        toolError =
            requiredToolNames.length > 0 && context.tools.has(call.name)
                ? `工具「${call.name}」未在组件 requires.tools 授权`
                : `未注册工具「${call.name}」`;
        resultText = JSON.stringify({ error: toolError });
    }
    else {
        let parsedArgs;
        let argsValid = true;
        try {
            parsedArgs = call.arguments.trim() ? JSON.parse(call.arguments) : {};
        }
        catch {
            argsValid = false;
            parsedArgs = undefined;
        }
        if (!argsValid) {
            toolError = '工具参数不是合法 JSON';
            resultText = JSON.stringify({ error: toolError });
        }
        else {
            const argIssues = tool.inputSchema !== undefined ? validateJsonSchema(tool.inputSchema, parsedArgs) : [];
            if (argIssues.length > 0) {
                toolError = `工具参数不满足 schema：${describeIssues(argIssues)}`;
                resultText = JSON.stringify({ error: toolError, issues: argIssues });
            }
            else {
                const timeoutMs = tool.timeoutMs ?? params.defaultToolTimeoutMs;
                try {
                    const execPromise = Promise.resolve().then(() => tool.execute(parsedArgs, {
                        componentId: manifest.id,
                        logger: context.logger,
                        ...(request.ctx?.signal !== undefined ? { signal: request.ctx.signal } : {}),
                        ...(request.ctx?.meta !== undefined ? { meta: request.ctx.meta } : {}),
                    }));
                    const output = timeoutMs !== undefined && timeoutMs > 0
                        ? await new Promise((resolve, reject) => {
                            const timer = setTimeout(() => reject(new Error(`工具执行超时（${timeoutMs}ms）`)), timeoutMs);
                            execPromise.then(val => {
                                clearTimeout(timer);
                                resolve(val);
                            }, err => {
                                clearTimeout(timer);
                                reject(err);
                            });
                        })
                        : await execPromise;
                    resultText = serializeToolResult(output);
                    toolOk = true;
                }
                catch (error) {
                    toolError = `工具执行失败：${messageOf(error)}`;
                    resultText = JSON.stringify({ error: toolError });
                }
            }
        }
    }
    if (params.maxOutputBytes !== undefined && resultText.length > params.maxOutputBytes) {
        resultText = `${resultText.slice(0, params.maxOutputBytes)}\n...[输出已截断，原始长度 ${resultText.length}]`;
    }
    const durationMs = Math.max(0, clock.now() - toolStartedAt);
    const record = {
        id: call.id,
        name: call.name,
        arguments: call.arguments,
        result: resultText,
        ok: toolOk,
        durationMs,
        ...(toolError !== undefined ? { error: toolError } : {}),
    };
    request.onEvent?.({
        type: 'tool_result',
        id: call.id,
        name: call.name,
        ok: toolOk,
        durationMs,
        ...(toolError !== undefined ? { error: toolError } : {}),
    });
    return record;
}
async function runWithConcurrency(items, concurrency, fn) {
    const results = new Array(items.length);
    let cursor = 0;
    const worker = async () => {
        for (;;) {
            const idx = cursor;
            cursor += 1;
            const item = items[idx];
            if (item === undefined)
                return;
            results[idx] = await fn(item, idx);
        }
    };
    await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, () => worker()));
    return results;
}
/**
 * 内置 agent 执行器：
 * 渲染系统提示词与输入消息 → 把宿主注册的工具转成 chat tools → 循环调用内核 chat
 * → 支持并行工具执行、单工具超时、输出截断、HITL 审批暂停/恢复、onMaxSteps 总结收尾与流式事件。
 * 全部时间读取统一走 context.clock（消除裸 Date.now() 不可测问题）。
 */
export async function runAgent(request, context, resumeState) {
    const { manifest, input } = request;
    const base = baseResult(manifest);
    const clock = context.clock ?? systemClock;
    const prepared = prepareExecution(request);
    if (!prepared.ok)
        return prepared.result;
    const { config } = prepared;
    if (config.operation !== 'chat') {
        return failResult(base, makeFailure('EXECUTOR_FAILED', `agent 执行器仅支持 chat 操作，实际为「${config.operation}」`));
    }
    let messages;
    if (resumeState) {
        messages = [...resumeState.checkpoint.messages];
    }
    else {
        let rendered;
        try {
            rendered = renderPromptContent(config, input);
        }
        catch (error) {
            return failResult(base, makeFailure('TEMPLATE_ERROR', messageOf(error)), { params: config.params });
        }
        const inputRecord = isPlainObject(input) ? input : {};
        const inputMessages = inputRecord.messages;
        if (Array.isArray(inputMessages) && inputMessages.length > 0) {
            const messageIssues = [];
            const normalized = normalizeAgentInputMessages(inputMessages, messageIssues);
            if (messageIssues.length > 0) {
                return failResult(base, makeFailure('INVALID_INPUT', `agent 输入消息无效：${describeIssues(messageIssues)}`, { issues: messageIssues }), { params: config.params });
            }
            messages = normalized;
            if (rendered.systemContent !== undefined &&
                rendered.systemContent.trim() &&
                !messages.some(message => message.role === 'system')) {
                messages = [{ role: 'system', content: rendered.systemContent }, ...messages];
            }
        }
        else {
            messages = buildChatMessages(rendered);
        }
    }
    const requiredToolNames = manifest.requires?.tools ?? [];
    const selectedTools = [];
    if (requiredToolNames.length > 0) {
        for (const name of requiredToolNames) {
            const tool = context.tools.get(name);
            if (!tool) {
                return failResult(base, makeFailure('EXECUTOR_FAILED', `缺少工具：${name}`), { params: config.params });
            }
            selectedTools.push(tool);
        }
    }
    else {
        selectedTools.push(...context.tools.values());
    }
    const allowedToolMap = new Map(selectedTools.map(tool => [tool.name, tool]));
    const toolDefinitions = selectedTools.map(tool => ({
        name: tool.name,
        ...(tool.description !== undefined ? { description: tool.description } : {}),
        parameters: tool.inputSchema ?? { type: 'object', properties: {} },
    }));
    const maxSteps = config.agent?.maxSteps ?? manifest.agent?.maxSteps ?? 8;
    const toolChoice = config.agent?.toolChoice ?? manifest.agent?.toolChoice ?? 'auto';
    const parallelTools = config.agent?.parallelTools ?? manifest.agent?.parallelTools ?? false;
    const maxToolConcurrency = config.agent?.maxToolConcurrency ?? manifest.agent?.maxToolConcurrency ?? 4;
    const toolTimeoutMs = config.agent?.toolTimeoutMs ?? manifest.agent?.toolTimeoutMs;
    const maxToolOutputBytes = config.agent?.maxToolOutputBytes ?? manifest.agent?.maxToolOutputBytes;
    const onMaxSteps = config.agent?.onMaxSteps ?? manifest.agent?.onMaxSteps ?? 'fail';
    const callLayer = { ...(config.policyLayers.call ?? {}) };
    delete callLayer.output;
    const layers = { ...config.policyLayers, call: callLayer };
    const toolCallRecords = resumeState ? [...resumeState.checkpoint.toolCallRecords] : [];
    let steps = resumeState ? resumeState.checkpoint.step : 0;
    let finalText = '';
    let totalTrace = resumeState?.checkpoint.trace;
    // 若从 HITL checkpoint 恢复，先执行被批准的挂起工具（或回填拒绝原因），再继续主循环
    if (resumeState) {
        const approvedSet = new Set(resumeState.decision.approvedIds ?? []);
        for (const pending of resumeState.checkpoint.pendingToolCalls) {
            const allowed = resumeState.decision.approveAll === true || approvedSet.has(pending.id);
            if (!allowed) {
                const denyMsg = resumeState.decision.deniedReasons?.[pending.id] ?? '人工审批拒绝执行该工具';
                const deniedRecord = {
                    id: pending.id,
                    name: pending.name,
                    arguments: pending.arguments,
                    result: JSON.stringify({ error: denyMsg }),
                    ok: false,
                    durationMs: 0,
                    error: denyMsg,
                };
                toolCallRecords.push(deniedRecord);
                messages.push({ role: 'tool', toolCallId: pending.id, name: pending.name, content: deniedRecord.result ?? '' });
                continue;
            }
            const record = await executeSingleToolCall({
                call: { id: pending.id, name: pending.name, arguments: pending.arguments },
                manifest,
                requiredToolNames,
                allowedToolMap,
                context,
                request,
                clock,
                ...(maxToolOutputBytes !== undefined ? { maxOutputBytes: maxToolOutputBytes } : {}),
                ...(toolTimeoutMs !== undefined ? { defaultToolTimeoutMs: toolTimeoutMs } : {}),
            });
            toolCallRecords.push(record);
            messages.push({ role: 'tool', toolCallId: pending.id, name: pending.name, content: record.result ?? '' });
        }
    }
    while (steps < maxSteps) {
        steps += 1;
        request.onEvent?.({ type: 'step_start', step: steps });
        const isFinalSummaryTurn = steps === maxSteps && onMaxSteps === 'summarize' && toolCallRecords.length > 0;
        const payload = {
            messages,
            ...(toolDefinitions.length > 0
                ? { tools: toolDefinitions, toolChoice: isFinalSummaryTurn ? 'none' : toolChoice }
                : {}),
        };
        const handle = context.kernel.invoke('chat', payload, layers, request.onEvent ? { ...(request.ctx ?? {}), stream: true } : (request.ctx ?? {}));
        if (request.onEvent) {
            void (async () => {
                for await (const event of handle.events) {
                    if (event.type === 'chunk') {
                        if (event.text !== undefined || event.reset) {
                            request.onEvent?.({
                                type: 'text_delta',
                                text: event.text ?? '',
                                targetIndex: event.targetIndex,
                                attempt: event.attempt,
                                ...(event.reset ? { reset: true } : {}),
                            });
                        }
                        if (event.reasoning !== undefined) {
                            request.onEvent?.({
                                type: 'reasoning_delta',
                                reasoning: event.reasoning,
                                targetIndex: event.targetIndex,
                                attempt: event.attempt,
                                ...(event.reset ? { reset: true } : {}),
                            });
                        }
                    }
                    else if (event.type === 'fallback') {
                        request.onEvent?.({ type: 'fallback', reason: event.reason });
                    }
                }
            })();
        }
        const result = await handle.result;
        totalTrace = mergeInvocationTrace(totalTrace, result.trace);
        if (!result.ok) {
            return invocationFailure(manifest, { ...result, trace: totalTrace }, {
                status: 'failed',
                params: config.params,
                agent: { steps, toolCalls: toolCallRecords },
            });
        }
        const value = result.value;
        if (!value || typeof value.content !== 'string') {
            return failResult(base, makeFailure('INVALID_OUTPUT', '模型调用成功但未返回可用文本'), {
                status: 'failed',
                params: config.params,
                trace: totalTrace,
                agent: { steps, toolCalls: toolCallRecords },
            });
        }
        const content = value.content;
        const toolCalls = value.toolCalls ?? [];
        if (toolCalls.length === 0) {
            finalText = content;
            request.onEvent?.({ type: 'step_end', step: steps });
            break;
        }
        if (steps >= maxSteps) {
            if (onMaxSteps === 'summarize') {
                // 最后一次强制禁用工具产出总结，不挂起死循环
                const summaryHandle = context.kernel.invoke('chat', {
                    messages: [
                        ...messages,
                        { role: 'user', content: '已达到最大工具调用步数，请立即基于已有信息给出最终答复。' },
                    ],
                    ...(toolDefinitions.length > 0 ? { tools: toolDefinitions, toolChoice: 'none' } : {}),
                }, layers, request.ctx ?? {});
                const summaryRes = await summaryHandle.result;
                totalTrace = mergeInvocationTrace(totalTrace, summaryRes.trace);
                if (summaryRes.ok && summaryRes.value && typeof summaryRes.value.content === 'string') {
                    finalText = summaryRes.value.content;
                    request.onEvent?.({ type: 'step_end', step: steps });
                    break;
                }
            }
            return failResult(base, makeFailure('AGENT_MAX_STEPS', `agent 达到最大步数 ${maxSteps} 时仍在请求工具调用`, {
                cause: 'AGENT_MAX_STEPS',
            }), {
                status: 'failed',
                params: config.params,
                trace: totalTrace,
                ...(content ? { rawText: content } : {}),
                agent: { steps, toolCalls: toolCallRecords },
            });
        }
        messages = [...messages, { role: 'assistant', content, toolCalls }];
        // 先检查 HITL 审批暂停 / 拒绝
        const pendingApprovals = [];
        const runnableCalls = [];
        const deniedCalls = [];
        for (const call of toolCalls) {
            request.onEvent?.({ type: 'tool_call', id: call.id, name: call.name, arguments: call.arguments });
            const tool = allowedToolMap.get(call.name);
            let decision = tool?.requiresApproval ? { decision: 'pause', reason: '工具需要人工确认' } : { decision: 'allow' };
            if (tool && request.beforeToolCall) {
                let parsedArgs = {};
                try {
                    parsedArgs = call.arguments.trim() ? JSON.parse(call.arguments) : {};
                }
                catch {
                    parsedArgs = {};
                }
                decision = await request.beforeToolCall({
                    componentId: manifest.id,
                    toolName: call.name,
                    args: parsedArgs,
                    callId: call.id,
                    step: steps,
                    ...(request.ctx?.meta !== undefined ? { meta: request.ctx.meta } : {}),
                });
            }
            if (decision.decision === 'pause') {
                pendingApprovals.push({
                    id: call.id,
                    name: call.name,
                    arguments: call.arguments,
                    ...(decision.reason !== undefined ? { reason: decision.reason } : {}),
                });
            }
            else if (decision.decision === 'deny') {
                deniedCalls.push({ call, reason: decision.reason ?? '调用被拒绝' });
            }
            else {
                runnableCalls.push(call);
            }
        }
        for (const denied of deniedCalls) {
            const resultText = JSON.stringify({ error: denied.reason });
            toolCallRecords.push({
                id: denied.call.id,
                name: denied.call.name,
                arguments: denied.call.arguments,
                result: resultText,
                ok: false,
                durationMs: 0,
                error: denied.reason,
            });
            messages.push({ role: 'tool', toolCallId: denied.call.id, name: denied.call.name, content: resultText });
        }
        if (request.ctx?.signal?.aborted) {
            return failResult(base, makeFailure('INVOCATION_FAILED', '调用已取消', { cause: 'ABORTED' }), {
                status: 'failed',
                params: config.params,
                trace: totalTrace,
                agent: { steps, toolCalls: toolCallRecords },
            });
        }
        if (request.ctx?.deadlineAt !== undefined && clock.now() >= request.ctx.deadlineAt) {
            return failResult(base, makeFailure('INVOCATION_FAILED', 'AI 调用超出请求时间预算', { cause: 'DEADLINE_EXCEEDED' }), {
                status: 'failed',
                params: config.params,
                trace: totalTrace,
                agent: { steps, toolCalls: toolCallRecords },
            });
        }
        if (parallelTools && runnableCalls.length > 1) {
            const batchRecords = await runWithConcurrency(runnableCalls, maxToolConcurrency, call => executeSingleToolCall({
                call,
                manifest,
                requiredToolNames,
                allowedToolMap,
                context,
                request,
                clock,
                ...(maxToolOutputBytes !== undefined ? { maxOutputBytes: maxToolOutputBytes } : {}),
                ...(toolTimeoutMs !== undefined ? { defaultToolTimeoutMs: toolTimeoutMs } : {}),
            }));
            for (const record of batchRecords) {
                toolCallRecords.push(record);
                messages.push({ role: 'tool', toolCallId: record.id, name: record.name, content: record.result ?? '' });
            }
        }
        else {
            for (const call of runnableCalls) {
                if (request.ctx?.signal?.aborted) {
                    return failResult(base, makeFailure('INVOCATION_FAILED', '调用已取消', { cause: 'ABORTED' }), {
                        status: 'failed',
                        params: config.params,
                        trace: totalTrace,
                        agent: { steps, toolCalls: toolCallRecords },
                    });
                }
                if (request.ctx?.deadlineAt !== undefined && clock.now() >= request.ctx.deadlineAt) {
                    return failResult(base, makeFailure('INVOCATION_FAILED', 'AI 调用超出请求时间预算', { cause: 'DEADLINE_EXCEEDED' }), {
                        status: 'failed',
                        params: config.params,
                        trace: totalTrace,
                        agent: { steps, toolCalls: toolCallRecords },
                    });
                }
                const record = await executeSingleToolCall({
                    call,
                    manifest,
                    requiredToolNames,
                    allowedToolMap,
                    context,
                    request,
                    clock,
                    ...(maxToolOutputBytes !== undefined ? { maxOutputBytes: maxToolOutputBytes } : {}),
                    ...(toolTimeoutMs !== undefined ? { defaultToolTimeoutMs: toolTimeoutMs } : {}),
                });
                toolCallRecords.push(record);
                messages.push({ role: 'tool', toolCallId: record.id, name: record.name, content: record.result ?? '' });
            }
        }
        if (pendingApprovals.length > 0) {
            const checkpoint = {
                version: 1,
                componentId: manifest.id,
                componentVersion: manifest.version,
                step: steps,
                messages,
                pendingToolCalls: pendingApprovals,
                toolCallRecords,
                input,
                params: config.params,
                ...(totalTrace ? { trace: totalTrace } : {}),
                createdAt: clock.now(),
            };
            request.onEvent?.({ type: 'approval_required', checkpoint });
            return failResult(base, makeFailure('COMPONENT_PAUSED', '工具调用等待人工审批'), {
                status: 'paused',
                params: config.params,
                trace: totalTrace,
                agent: { steps, toolCalls: toolCallRecords },
                checkpoint,
            });
        }
        request.onEvent?.({ type: 'step_end', step: steps });
    }
    if (totalTrace === undefined) {
        return failResult(base, makeFailure('EXECUTOR_FAILED', 'agent 未执行任何模型调用'), {
            params: config.params,
            agent: { steps, toolCalls: toolCallRecords },
        });
    }
    const agentSummary = { steps, toolCalls: toolCallRecords };
    if (config.outputFormat === 'text') {
        return validateAndHookValue({
            manifest,
            config,
            input,
            rawText: finalText,
            value: finalText,
            trace: totalTrace,
            context,
            ctx: request.ctx,
            extra: { agent: agentSummary },
            validator: request.outputValidator,
        });
    }
    const parsed = extractJson(finalText);
    if (!parsed.ok) {
        return failResult(base, makeFailure('INVALID_OUTPUT', '模型输出不是有效 JSON'), {
            params: config.params,
            trace: totalTrace,
            rawText: finalText,
            agent: agentSummary,
        });
    }
    return validateAndHookValue({
        manifest,
        config,
        input,
        rawText: finalText,
        value: parsed.value,
        trace: totalTrace,
        context,
        ctx: request.ctx,
        extra: { agent: agentSummary },
        validator: request.outputValidator,
    });
}
export function createSingleShotExecutor() {
    return {
        id: 'single-shot',
        description: '校验输入 → 渲染 prompt（支持图片附件与文本输出）→ 内核调用并校验输出 → 运行后处理 hooks',
        run: runSingleShot,
    };
}
export function createEmbedExecutor() {
    return {
        id: 'embed',
        description: '声明式向量化：输入经 schema 校验后调用内核 embed 操作并校验输出',
        run: runEmbed,
    };
}
export function createRerankExecutor() {
    return {
        id: 'rerank',
        description: '声明式重排：输入经 schema 校验后调用内核 rerank 操作并校验输出',
        run: runRerank,
    };
}
export function createTranscribeExecutor() {
    return {
        id: 'transcribe',
        description: '声明式音频转写：输入经 schema 校验后调用内核 transcribe 操作并校验输出',
        run: runTranscribe,
    };
}
export function createImageExecutor() {
    return {
        id: 'image',
        description: '声明式图片生成：输入经 schema 校验后调用内核 image 操作并校验输出',
        run: runImage,
    };
}
export function createAgentExecutor() {
    return {
        id: 'agent',
        description: 'Agent 工具调用循环：把宿主注册的工具暴露给模型，执行工具并回填结果，直到产出最终输出',
        run: runAgent,
    };
}
//# sourceMappingURL=executor.js.map