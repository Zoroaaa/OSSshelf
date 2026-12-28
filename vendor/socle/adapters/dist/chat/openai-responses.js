/**
 * openai-responses.ts — OpenAI Responses API (/responses) chat driver
 *
 * 面向原生 Responses 协议（providerProtocol: 'openai_responses'），支持多模态输入、
 * 工具调用、严格 json_schema 输出、推理 token 统计与 SSE 流式事件。
 */
import { ModelCallError, isModelCallError, withModelCallErrorUsage, } from '@socle/core';
import { applySystemPrompt, assertChatInput, classifyTransportError, collectUsage, createOpenAiHttpError, normalizeUsage, parseRetryAfterMs, } from './chat-helpers.js';
import { readSseMessages } from './sse.js';
function toResponseInputItem(message) {
    if (message.role === 'tool') {
        return [
            {
                type: 'function_call_output',
                call_id: message.toolCallId ?? '',
                output: typeof message.content === 'string' ? message.content : JSON.stringify(message.content),
            },
        ];
    }
    const items = [];
    if (typeof message.content === 'string') {
        if (message.content || !message.toolCalls?.length) {
            items.push({ role: message.role, content: message.content });
        }
    }
    else {
        const content = message.content.map(part => {
            if (part.type === 'text')
                return { type: 'input_text', text: part.text };
            if (part.type === 'file') {
                return { type: 'input_file', filename: part.filename ?? 'document.pdf', file_data: part.dataUrl };
            }
            return {
                type: 'input_image',
                image_url: part.dataUrl,
                ...(part.detail !== undefined ? { detail: part.detail } : {}),
            };
        });
        items.push({ role: message.role, content });
    }
    if (message.role === 'assistant' && message.toolCalls?.length) {
        for (const call of message.toolCalls) {
            items.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: call.arguments });
        }
    }
    return items;
}
function readResponsesOutput(payload) {
    if (!payload || typeof payload !== 'object')
        return { content: '' };
    const record = payload;
    let content = typeof record.output_text === 'string' ? record.output_text : '';
    const reasoningParts = [];
    const toolCalls = [];
    const outputItems = Array.isArray(record.output) ? record.output : [];
    for (const raw of outputItems) {
        if (!raw || typeof raw !== 'object')
            continue;
        const item = raw;
        if (item.type === 'message' && Array.isArray(item.content) && !content) {
            for (const part of item.content) {
                if (!part || typeof part !== 'object')
                    continue;
                const p = part;
                if ((p.type === 'output_text' || p.type === 'text') && typeof p.text === 'string')
                    content += p.text;
            }
        }
        else if (item.type === 'reasoning' && Array.isArray(item.summary)) {
            for (const sum of item.summary) {
                if (sum && typeof sum === 'object' && typeof sum.text === 'string') {
                    reasoningParts.push(String(sum.text));
                }
            }
        }
        else if (item.type === 'function_call' && typeof item.name === 'string' && item.name) {
            toolCalls.push({
                id: typeof item.call_id === 'string' && item.call_id ? item.call_id : `call_${toolCalls.length}`,
                name: item.name,
                arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}),
            });
        }
    }
    const reasoning = reasoningParts.length > 0 ? reasoningParts.join('\n') : undefined;
    const status = typeof record.status === 'string' ? record.status : undefined;
    const finishReason = status === 'completed' ? (toolCalls.length > 0 ? 'tool_calls' : 'stop') : status;
    const usage = normalizeUsage(record.usage);
    return {
        content,
        ...(reasoning !== undefined ? { reasoning } : {}),
        ...(finishReason !== undefined ? { finishReason } : {}),
        ...(usage !== undefined ? { usage } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
    };
}
export function createOpenAiResponsesChatDriver(options = {}) {
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const prepare = (input, ctx) => {
        const chatInput = assertChatInput(input);
        const provider = ctx.provider;
        if (!provider)
            throw new ModelCallError('CONFIG', 'Responses 模型缺少 provider 配置', { retryable: false });
        if (!provider.baseUrl) {
            throw new ModelCallError('CONFIG', `外部 API「${provider.name ?? provider.id}」未配置地址`, { retryable: false });
        }
        if (!provider.apiKey && provider.requiresApiKey !== false) {
            throw new ModelCallError('CONFIG', `外部 API「${provider.name ?? provider.id}」未配置 API Key`, {
                retryable: false,
            });
        }
        const model = ctx.model;
        if (!model)
            throw new ModelCallError('CONFIG', '未指定 Responses 模型', { retryable: false });
        const messages = applySystemPrompt(chatInput.messages, ctx.policy.systemPrompt);
        const inputItems = [];
        for (const msg of messages)
            inputItems.push(...toResponseInputItem(msg));
        const body = {
            model,
            input: inputItems,
        };
        if (ctx.policy.maxTokens !== undefined)
            body.max_output_tokens = ctx.policy.maxTokens;
        if (ctx.policy.temperature !== undefined)
            body.temperature = ctx.policy.temperature;
        if (ctx.policy.output?.strict === true && ctx.policy.output.schema && typeof ctx.policy.output.schema === 'object') {
            body.text = {
                format: {
                    type: 'json_schema',
                    name: ctx.policy.output.schemaName ?? 'socle_output',
                    schema: ctx.policy.output.schema,
                    strict: true,
                },
            };
        }
        else if (ctx.policy.json) {
            body.text = { format: { type: 'json_object' } };
        }
        if (chatInput.tools && chatInput.tools.length > 0) {
            body.tools = chatInput.tools.map(tool => ({
                type: 'function',
                name: tool.name,
                ...(tool.description !== undefined ? { description: tool.description } : {}),
                parameters: tool.parameters ?? { type: 'object', properties: {} },
            }));
            if (chatInput.toolChoice)
                body.tool_choice = chatInput.toolChoice;
        }
        const baseUrl = provider.baseUrl.replace(/\/+$/, '');
        const url = baseUrl.endsWith('/responses') ? baseUrl : `${baseUrl}/responses`;
        const headers = {
            'Content-Type': 'application/json',
            ...(provider.headers ?? {}),
        };
        if (provider.apiKey)
            headers.Authorization = `Bearer ${provider.apiKey}`;
        return { provider, model, url, headers, body };
    };
    return {
        operation: 'chat',
        providerKind: 'external',
        providerProtocol: 'openai_responses',
        async invoke(input, ctx) {
            const prepared = prepare(input, ctx);
            let response;
            try {
                response = await ctx.throttle(() => fetchImpl(prepared.url, {
                    method: 'POST',
                    headers: prepared.headers,
                    body: JSON.stringify({ ...prepared.body, stream: false }),
                    redirect: 'manual',
                    signal: ctx.signal,
                }));
            }
            catch (error) {
                throw classifyTransportError(error, ctx.signal);
            }
            const text = await response.text().catch(error => {
                throw classifyTransportError(error, ctx.signal);
            });
            if (!response.ok) {
                const retryAfterMs = response.status === 429 ? parseRetryAfterMs(response.headers.get('retry-after')) : undefined;
                throw createOpenAiHttpError(response.status, text, retryAfterMs);
            }
            let parsed;
            try {
                parsed = JSON.parse(text);
            }
            catch (error) {
                throw new ModelCallError('INVALID_RESPONSE', 'Responses 返回的不是有效 JSON', { retryable: true, cause: error });
            }
            const payload = readResponsesOutput(parsed);
            if (!payload.content.trim() && !payload.toolCalls?.length) {
                throw new ModelCallError('EMPTY_RESPONSE', `Responses 模型「${prepared.model}」返回为空`, {
                    retryable: true,
                    usage: payload.usage,
                });
            }
            const value = {
                content: payload.content,
                ...(payload.reasoning !== undefined ? { reasoning: payload.reasoning } : {}),
                ...(payload.finishReason !== undefined ? { finishReason: payload.finishReason } : {}),
                ...(payload.toolCalls !== undefined ? { toolCalls: payload.toolCalls } : {}),
                model: prepared.model,
                providerKind: 'external',
                providerId: prepared.provider.id,
            };
            return { value, text: payload.content, ...(payload.usage ? { usage: payload.usage } : {}) };
        },
        async invokeStream(input, ctx, onChunk) {
            const prepared = prepare(input, ctx);
            let response;
            try {
                response = await ctx.throttle(() => fetchImpl(prepared.url, {
                    method: 'POST',
                    headers: prepared.headers,
                    body: JSON.stringify({ ...prepared.body, stream: true }),
                    redirect: 'manual',
                    signal: ctx.signal,
                }));
            }
            catch (error) {
                throw classifyTransportError(error, ctx.signal);
            }
            if (!response.ok) {
                const text = await response.text().catch(error => {
                    throw classifyTransportError(error, ctx.signal);
                });
                const retryAfterMs = response.status === 429 ? parseRetryAfterMs(response.headers.get('retry-after')) : undefined;
                throw createOpenAiHttpError(response.status, text, retryAfterMs);
            }
            if (!response.body) {
                throw new ModelCallError('INVALID_RESPONSE', 'Responses 流式响应缺少响应体', { retryable: true });
            }
            let content = '';
            let reasoning = '';
            let usage;
            let toolCalls;
            let finishReason;
            let sawCompleted = false;
            try {
                for await (const msg of readSseMessages(response.body, ctx.signal)) {
                    if (msg.data === '[DONE]')
                        continue;
                    let parsed;
                    try {
                        parsed = JSON.parse(msg.data);
                    }
                    catch (error) {
                        throw new ModelCallError('INVALID_RESPONSE', 'Responses 流式片段不是有效 JSON', {
                            retryable: true,
                            cause: error,
                        });
                    }
                    if (!parsed || typeof parsed !== 'object')
                        continue;
                    const record = parsed;
                    const type = typeof record.type === 'string' ? record.type : msg.event;
                    if (type === 'response.output_text.delta' && typeof record.delta === 'string' && record.delta) {
                        content += record.delta;
                        onChunk({ text: record.delta });
                    }
                    else if (type === 'response.reasoning_summary_text.delta' &&
                        typeof record.delta === 'string' &&
                        record.delta) {
                        reasoning += record.delta;
                        onChunk({ reasoning: record.delta });
                    }
                    else if (type === 'response.completed' && record.response) {
                        sawCompleted = true;
                        const summary = readResponsesOutput(record.response);
                        if (!content && summary.content)
                            content = summary.content;
                        if (!reasoning && summary.reasoning)
                            reasoning = summary.reasoning;
                        toolCalls = summary.toolCalls;
                        finishReason = summary.finishReason;
                        usage = collectUsage(usage, summary.usage);
                    }
                    else if (type === 'error' || type === 'response.failed') {
                        throw new ModelCallError('SERVER', 'Responses 流式调用失败', { retryable: true });
                    }
                }
            }
            catch (error) {
                if (isModelCallError(error))
                    throw withModelCallErrorUsage(error, usage);
                throw withModelCallErrorUsage(classifyTransportError(error, ctx.signal), usage);
            }
            if (!sawCompleted && !content.trim() && !toolCalls?.length) {
                throw new ModelCallError('NETWORK', 'Responses 流式响应中断', { retryable: true, usage });
            }
            const value = {
                content,
                ...(reasoning ? { reasoning } : {}),
                ...(finishReason !== undefined ? { finishReason } : {}),
                ...(toolCalls !== undefined ? { toolCalls } : {}),
                model: prepared.model,
                providerKind: 'external',
                providerId: prepared.provider.id,
            };
            return { value, text: content, ...(usage ? { usage } : {}) };
        },
    };
}
//# sourceMappingURL=openai-responses.js.map