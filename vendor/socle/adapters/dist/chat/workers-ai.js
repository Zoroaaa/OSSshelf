import { ModelCallError, isModelCallError, withModelCallErrorUsage, } from '@socle/core';
import { applySystemPrompt, applyThinkingParam, assertChatInput, classifyTransportError, collectUsage, extractProviderErrorDetail, extractTextContent, firstNonEmptyString, mergeErrorUsage, messageOf, normalizeUsage, raceWithSignal, readOpenAiToolCalls, toOpenAiMessages, toOpenAiToolChoice, toOpenAiTools, } from './chat-helpers.js';
import { readSseMessages } from './sse.js';
function rawDeltaString(...values) {
    for (const value of values) {
        if (typeof value === 'string' && value.length > 0)
            return value;
    }
    return undefined;
}
function readWorkersAiPayload(response) {
    if (typeof response === 'string')
        return { content: response };
    if (!response || typeof response !== 'object')
        return { content: '' };
    const record = response;
    const container = record.result && typeof record.result === 'object' ? record.result : record;
    let content = '';
    let reasoning;
    let finishReason;
    if (Array.isArray(container.choices)) {
        const firstChoice = container.choices[0];
        const choice = firstChoice && typeof firstChoice === 'object' ? firstChoice : undefined;
        const message = choice && choice.message && typeof choice.message === 'object'
            ? choice.message
            : undefined;
        if (message) {
            content = extractTextContent(message.content);
            reasoning = firstNonEmptyString(message.reasoning_content, message.reasoning);
            if (!content.trim() && reasoning)
                content = reasoning;
        }
        if (typeof choice?.finish_reason === 'string')
            finishReason = choice.finish_reason;
    }
    const messageRecord = Array.isArray(container.choices) &&
        container.choices[0] &&
        typeof container.choices[0] === 'object' &&
        container.choices[0].message &&
        typeof container.choices[0].message === 'object'
        ? container.choices[0].message
        : undefined;
    const toolCalls = readOpenAiToolCalls(messageRecord?.tool_calls);
    if (!content.trim()) {
        const fallback = firstNonEmptyString(container.response, record.response, record.reasoning_content, record.reasoning, record.text, record.output);
        if (fallback)
            content = fallback;
    }
    const usage = normalizeUsage(container.usage ?? record.usage);
    return {
        content,
        ...(reasoning !== undefined ? { reasoning } : {}),
        ...(finishReason !== undefined ? { finishReason } : {}),
        ...(usage !== undefined ? { usage } : {}),
        ...(toolCalls !== undefined ? { toolCalls } : {}),
    };
}
function readWorkersAiStreamChunk(payload) {
    if (!payload || typeof payload !== 'object')
        return {};
    const record = payload;
    if (record.error !== undefined) {
        const error = record.error;
        const message = typeof error === 'string'
            ? error
            : error && typeof error === 'object' && typeof error.message === 'string'
                ? String(error.message)
                : 'Workers AI 流式响应错误';
        return { error: message };
    }
    const container = record.result && typeof record.result === 'object' ? record.result : record;
    let text;
    let reasoning;
    let finishReason;
    let toolCallDeltas;
    if (Array.isArray(container.choices)) {
        const firstChoice = container.choices[0];
        const choice = firstChoice && typeof firstChoice === 'object' ? firstChoice : undefined;
        const delta = choice && choice.delta && typeof choice.delta === 'object'
            ? choice.delta
            : choice && choice.message && typeof choice.message === 'object'
                ? choice.message
                : {};
        const textPiece = extractTextContent(delta.content);
        if (textPiece.length > 0)
            text = textPiece;
        const reasoningPiece = rawDeltaString(delta.reasoning_content, delta.reasoning);
        if (reasoningPiece !== undefined)
            reasoning = reasoningPiece;
        if (typeof choice?.finish_reason === 'string')
            finishReason = choice.finish_reason;
        const rawToolCalls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
        const collected = [];
        rawToolCalls.forEach((item, position) => {
            if (!item || typeof item !== 'object')
                return;
            const call = item;
            const fn = call.function && typeof call.function === 'object' ? call.function : call;
            const index = typeof call.index === 'number' ? call.index : position;
            const id = typeof call.id === 'string' && call.id ? call.id : undefined;
            const name = typeof fn.name === 'string' && fn.name ? fn.name : undefined;
            const args = typeof fn.arguments === 'string' ? fn.arguments : undefined;
            if (id !== undefined || name !== undefined || args !== undefined) {
                collected.push({
                    index,
                    ...(id !== undefined ? { id } : {}),
                    ...(name !== undefined ? { name } : {}),
                    ...(args !== undefined ? { arguments: args } : {}),
                });
            }
        });
        if (collected.length > 0)
            toolCallDeltas = collected;
    }
    if (text === undefined) {
        const responsePiece = rawDeltaString(container.response, record.response);
        if (responsePiece !== undefined)
            text = responsePiece;
    }
    if (reasoning === undefined) {
        const reasoningPiece = rawDeltaString(container.reasoning_content, container.reasoning, record.reasoning_content, record.reasoning);
        if (reasoningPiece !== undefined)
            reasoning = reasoningPiece;
    }
    const usage = normalizeUsage(container.usage ?? record.usage);
    return {
        ...(text !== undefined ? { text } : {}),
        ...(reasoning !== undefined ? { reasoning } : {}),
        ...(finishReason !== undefined ? { finishReason } : {}),
        ...(usage !== undefined ? { usage } : {}),
        ...(toolCallDeltas !== undefined ? { toolCallDeltas } : {}),
    };
}
export function createWorkersHttpError(status, body) {
    const detail = extractProviderErrorDetail(body);
    const message = `Workers AI HTTP ${status}${detail ? `: ${detail}` : ''}`;
    if (status === 429)
        return new ModelCallError('RATE_LIMIT', message, { httpStatus: status, retryable: true });
    if (status >= 500)
        return new ModelCallError('SERVER', message, { httpStatus: status, retryable: true });
    if (status === 401 || status === 403)
        return new ModelCallError('AUTH', message, { httpStatus: status, retryable: false });
    return new ModelCallError('HTTP', message, { httpStatus: status, retryable: false });
}
function isReadableStream(value) {
    return (Boolean(value) &&
        typeof value === 'object' &&
        typeof value.getReader === 'function');
}
function stringToStream(text) {
    return new ReadableStream({
        start(controller) {
            controller.enqueue(new TextEncoder().encode(text));
            controller.close();
        },
    });
}
/**
 * Workers AI 的 chat driver。
 * - Workers AI 无内置超时：用 ctx.signal 竞速及时响应内核的取消/单次超时
 * - 支持 policy.thinking.param（如 chat_template_kwargs 嵌套开关），未配置时沿用 Qwen3 自动关闭思考
 * - 部分模型不支持 response_format / chat_template_kwargs：失败后去掉扩展参数重试一次
 * - 空正文且给了 maxTokens 时扩到 8192 再试一次
 * - 绑定调用错误按可重试处理（由内核在同层重试后再降级）
 * - invokeStream 通过 binding.run(..., { stream: true }) 读取 SSE 增量；兼容 response 与 choices 两种片段形状
 */
export function createWorkersAiChatDriver(options) {
    const prepare = (input, ctx) => {
        const chatInput = assertChatInput(input);
        const binding = typeof options.binding === 'function' ? options.binding() : options.binding;
        if (!binding)
            throw new ModelCallError('CONFIG', 'Workers AI 绑定未配置', { retryable: false });
        const model = ctx.model;
        if (!model)
            throw new ModelCallError('CONFIG', '未指定 Workers AI 模型', { retryable: false });
        const jsonMode = ctx.policy.json;
        const temperature = ctx.policy.temperature ?? 0.2;
        const maxTokens = ctx.policy.maxTokens;
        const messages = toOpenAiMessages(applySystemPrompt(chatInput.messages, ctx.policy.systemPrompt));
        const thinkingPolicy = ctx.policy.thinking;
        const explicitThinking = thinkingPolicy?.param !== undefined
            ? { param: thinkingPolicy.param, enabled: thinkingPolicy.enabled ?? true }
            : undefined;
        // Qwen3 默认开启思考，JSON 任务需要关闭，否则可能只返回推理内容甚至为空
        const disableThinking = explicitThinking ? false : /qwen3/i.test(model);
        return {
            binding,
            model,
            jsonMode,
            temperature,
            maxTokens,
            messages,
            explicitThinking,
            disableThinking,
            tools: chatInput.tools,
            toolChoice: chatInput.toolChoice,
        };
    };
    const buildBody = (prepared, tokenLimit, plain) => {
        const body = { messages: prepared.messages, temperature: prepared.temperature };
        if (tokenLimit !== undefined)
            body.max_tokens = tokenLimit;
        if (prepared.jsonMode && !plain)
            body.response_format = { type: 'json_object' };
        if (!plain) {
            if (prepared.explicitThinking) {
                applyThinkingParam(body, prepared.explicitThinking.param, prepared.explicitThinking.enabled);
            }
            else if (prepared.disableThinking) {
                body.chat_template_kwargs = { enable_thinking: false };
            }
        }
        if (prepared.tools && prepared.tools.length > 0) {
            body.tools = toOpenAiTools(prepared.tools);
            const choice = toOpenAiToolChoice(prepared.toolChoice);
            if (choice)
                body.tool_choice = choice;
        }
        return body;
    };
    const runBinding = async (prepared, ctx, body, bindingOptions) => {
        try {
            return await raceWithSignal(ctx.throttle(() => prepared.binding.run(prepared.model, body, bindingOptions)), ctx.signal);
        }
        catch (error) {
            if (isModelCallError(error))
                throw error;
            if (ctx.signal.aborted) {
                throw new ModelCallError('ABORTED', 'Workers AI 请求已中止', { retryable: false, cause: error });
            }
            throw new ModelCallError('UNKNOWN', `Workers AI 调用失败：${messageOf(error)}`, {
                retryable: true,
                cause: error,
            });
        }
    };
    return {
        operation: 'chat',
        providerKind: 'workers',
        async invoke(input, ctx) {
            const prepared = prepare(input, ctx);
            const { model, maxTokens } = prepared;
            let usageAcc;
            const callOnce = async (tokenLimit, plain) => {
                const response = await runBinding(prepared, ctx, buildBody(prepared, tokenLimit, plain));
                const payload = readWorkersAiPayload(response);
                usageAcc = collectUsage(usageAcc, payload.usage);
                return payload;
            };
            const callWithPlainFallback = async (tokenLimit) => {
                try {
                    return await callOnce(tokenLimit, false);
                }
                catch (error) {
                    const message = messageOf(error);
                    const aborted = isModelCallError(error) && error.code === 'ABORTED';
                    if (!aborted && /response_format|chat_template|json mode|unsupported|invalid|HTTP 400|HTTP 422/i.test(message)) {
                        try {
                            return await callOnce(tokenLimit, true);
                        }
                        catch (fallbackError) {
                            throw withModelCallErrorUsage(fallbackError, usageAcc);
                        }
                    }
                    throw withModelCallErrorUsage(error, usageAcc);
                }
            };
            let payload = await callWithPlainFallback(maxTokens);
            if (!payload.content.trim() && !payload.toolCalls?.length && maxTokens !== undefined && maxTokens < 8192) {
                payload = await callWithPlainFallback(8192);
            }
            if (!payload.content.trim() && !payload.toolCalls?.length) {
                throw new ModelCallError('EMPTY_RESPONSE', `Workers AI 模型「${model}」返回为空`, {
                    retryable: true,
                    usage: usageAcc,
                });
            }
            const value = {
                content: payload.content,
                ...(payload.reasoning !== undefined ? { reasoning: payload.reasoning } : {}),
                ...(payload.finishReason !== undefined ? { finishReason: payload.finishReason } : {}),
                ...(payload.toolCalls !== undefined ? { toolCalls: payload.toolCalls } : {}),
                model,
                providerKind: 'workers',
            };
            const result = { value, text: payload.content };
            if (usageAcc)
                result.usage = usageAcc;
            return result;
        },
        async invokeStream(input, ctx, onChunk) {
            const prepared = prepare(input, ctx);
            const { model, maxTokens } = prepared;
            let usageAcc;
            const streamOnce = async (tokenLimit, plain, sink) => {
                const response = await runBinding(prepared, ctx, buildBody(prepared, tokenLimit, plain), { stream: true });
                let content = '';
                let reasoning = '';
                let finishReason;
                let usage;
                const toolCallAcc = new Map();
                const handleChunk = (payload) => {
                    const delta = readWorkersAiStreamChunk(payload);
                    if (delta.error !== undefined) {
                        throw new ModelCallError('SERVER', `Workers AI 流式错误：${delta.error}`, { retryable: true });
                    }
                    if (delta.usage)
                        usage = collectUsage(usage, delta.usage);
                    if (delta.finishReason !== undefined)
                        finishReason = delta.finishReason;
                    if (delta.toolCallDeltas) {
                        for (const item of delta.toolCallDeltas) {
                            const current = toolCallAcc.get(item.index) ?? { id: '', name: '', arguments: '' };
                            if (item.id)
                                current.id = item.id;
                            if (item.name)
                                current.name += item.name;
                            if (item.arguments)
                                current.arguments += item.arguments;
                            toolCallAcc.set(item.index, current);
                        }
                    }
                    if (delta.text !== undefined || delta.reasoning !== undefined) {
                        if (delta.text !== undefined)
                            content += delta.text;
                        if (delta.reasoning !== undefined)
                            reasoning += delta.reasoning;
                        sink({
                            ...(delta.text !== undefined ? { text: delta.text } : {}),
                            ...(delta.reasoning !== undefined ? { reasoning: delta.reasoning } : {}),
                        });
                    }
                };
                let stream = null;
                if (response instanceof Response) {
                    if (!response.ok) {
                        let text = '';
                        try {
                            text = await response.text();
                        }
                        catch (error) {
                            throw classifyTransportError(error, ctx.signal);
                        }
                        throw createWorkersHttpError(response.status, text);
                    }
                    stream = response.body;
                }
                else if (isReadableStream(response)) {
                    stream = response;
                }
                else if (typeof response === 'string') {
                    if (response.includes('data:'))
                        stream = stringToStream(response);
                    else
                        handleChunk({ response });
                }
                else if (response && typeof response === 'object') {
                    const record = response;
                    if (typeof record.status === 'number' && isReadableStream(record.body)) {
                        if (record.status >= 400)
                            throw createWorkersHttpError(record.status, '');
                        stream = record.body;
                    }
                    else {
                        // 绑定忽略 stream 选项直接返回完整结果时按单片段处理
                        handleChunk(response);
                    }
                }
                else {
                    handleChunk(response);
                }
                if (stream) {
                    try {
                        for await (const message of readSseMessages(stream, ctx.signal)) {
                            const data = message.data.trim();
                            if (!data || data === '[DONE]')
                                continue;
                            let parsed;
                            try {
                                parsed = JSON.parse(data);
                            }
                            catch (error) {
                                throw new ModelCallError('INVALID_RESPONSE', 'Workers AI 流式片段不是有效 JSON', {
                                    retryable: true,
                                    cause: error,
                                });
                            }
                            handleChunk(parsed);
                        }
                    }
                    catch (error) {
                        const failure = error instanceof ModelCallError
                            ? error
                            : classifyTransportError(error, ctx.signal);
                        throw withModelCallErrorUsage(failure, usage);
                    }
                }
                const effectiveContent = content.trim() ? content : (reasoning || content);
                const toolCalls = [];
                for (const [index, item] of [...toolCallAcc.entries()].sort((a, b) => a[0] - b[0])) {
                    if (item.name)
                        toolCalls.push({ id: item.id || `call_${index}`, name: item.name, arguments: item.arguments });
                }
                return {
                    content: effectiveContent,
                    ...(reasoning ? { reasoning } : {}),
                    ...(finishReason !== undefined ? { finishReason } : {}),
                    ...(usage ? { usage } : {}),
                    ...(toolCalls.length > 0 ? { toolCalls } : {}),
                };
            };
            const streamWithPlainFallback = async (tokenLimit, sink) => {
                let emitted = false;
                const trackingSink = chunk => {
                    emitted = true;
                    sink(chunk);
                };
                try {
                    return await streamOnce(tokenLimit, false, trackingSink);
                }
                catch (error) {
                    const message = messageOf(error);
                    const aborted = isModelCallError(error) && error.code === 'ABORTED';
                    if (!aborted &&
                        /response_format|chat_template|json mode|unsupported|invalid|HTTP 400|HTTP 422/i.test(message)) {
                        if (emitted)
                            sink({ reset: true });
                        return await streamOnce(tokenLimit, true, sink);
                    }
                    throw error;
                }
            };
            let payload;
            try {
                payload = await streamWithPlainFallback(maxTokens, onChunk);
                usageAcc = collectUsage(usageAcc, payload.usage);
                if (!payload.content.trim() && !payload.toolCalls?.length && maxTokens !== undefined && maxTokens < 8192) {
                    onChunk({ reset: true });
                    payload = await streamWithPlainFallback(8192, onChunk);
                    usageAcc = collectUsage(usageAcc, payload.usage);
                }
            }
            catch (error) {
                throw mergeErrorUsage(error, usageAcc);
            }
            if (!payload.content.trim() && !payload.toolCalls?.length) {
                throw new ModelCallError('EMPTY_RESPONSE', `Workers AI 模型「${model}」返回为空`, {
                    retryable: true,
                    usage: usageAcc,
                });
            }
            const value = {
                content: payload.content,
                ...(payload.reasoning !== undefined ? { reasoning: payload.reasoning } : {}),
                ...(payload.finishReason !== undefined ? { finishReason: payload.finishReason } : {}),
                ...(payload.toolCalls !== undefined ? { toolCalls: payload.toolCalls } : {}),
                model,
                providerKind: 'workers',
            };
            const result = { value, text: payload.content };
            if (usageAcc)
                result.usage = usageAcc;
            return result;
        },
    };
}
//# sourceMappingURL=workers-ai.js.map