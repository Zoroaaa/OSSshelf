import { ModelCallError, parseBase64DataUrl as parseCoreBase64DataUrl, parseRetryAfterMs, withModelCallErrorUsage, } from '@socle/core';
import { applySystemPrompt, assertChatInput, classifyTransportError, collectUsage, extractProviderErrorDetail, firstNonEmptyString, flattenMessageText, mergeErrorUsage, normalizeUsage, } from './chat-helpers.js';
import { readSseMessages } from './sse.js';
const DEFAULT_ANTHROPIC_MAX_TOKENS = 4096;
/** Anthropic 扩展思考最小预算（官方要求 ≥1024） */
const MIN_THINKING_BUDGET = 1024;
function parseToolArguments(argumentsText) {
    try {
        const parsed = JSON.parse(argumentsText || '{}');
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? parsed
            : {};
    }
    catch {
        return {};
    }
}
function createHttpError(status, body, retryAfterMs) {
    const detail = extractProviderErrorDetail(body);
    const message = `Anthropic HTTP ${status}${detail ? `: ${detail}` : ''}`;
    const common = { httpStatus: status };
    if (status === 429) {
        return new ModelCallError('RATE_LIMIT', message, { ...common, retryable: true, retryAfterMs });
    }
    // 529 是 Anthropic 的 overloaded 状态，按服务端瞬时错误重试
    if (status >= 500 || status === 529)
        return new ModelCallError('SERVER', message, { ...common, retryable: true });
    if (status === 401 || status === 403)
        return new ModelCallError('AUTH', message, { ...common, retryable: false });
    if (status === 400 || status === 422)
        return new ModelCallError('HTTP', message, { ...common, retryable: false });
    return new ModelCallError('HTTP', message, { ...common, retryable: false });
}
function createStreamEventError(record) {
    const errorRecord = record.error && typeof record.error === 'object' ? record.error : {};
    const type = typeof errorRecord.type === 'string' ? errorRecord.type : 'api_error';
    const detail = typeof errorRecord.message === 'string' ? errorRecord.message : 'Anthropic 流式响应错误';
    const message = `Anthropic 流式错误: ${detail}`;
    if (type === 'rate_limit_error')
        return new ModelCallError('RATE_LIMIT', message, { retryable: true, httpStatus: 429 });
    if (type === 'overloaded_error' || type === 'api_error') {
        return new ModelCallError('SERVER', message, { retryable: true, httpStatus: type === 'overloaded_error' ? 529 : 500 });
    }
    if (type === 'authentication_error' || type === 'permission_error') {
        return new ModelCallError('AUTH', message, { retryable: false, httpStatus: 401 });
    }
    if (type === 'invalid_request_error' || type === 'not_found_error') {
        return new ModelCallError('HTTP', message, { retryable: false, httpStatus: 400 });
    }
    return new ModelCallError('SERVER', message, { retryable: true });
}
function toAnthropicBlocks(message, path) {
    if (typeof message.content === 'string') {
        return message.content ? [{ type: 'text', text: message.content }] : [];
    }
    const blocks = [];
    for (const part of message.content) {
        if (part.type === 'text') {
            if (part.text) {
                blocks.push({
                    type: 'text',
                    text: part.text,
                    ...(part.cacheHint === 'ephemeral' ? { cache_control: { type: 'ephemeral' } } : {}),
                });
            }
            continue;
        }
        if (part.type === 'file') {
            const parsedFile = parseCoreBase64DataUrl(part.dataUrl, path, { exactMime: 'application/pdf' });
            blocks.push({
                type: 'document',
                source: { type: 'base64', media_type: parsedFile.mimeType, data: parsedFile.base64 },
            });
            continue;
        }
        const parsed = parseCoreBase64DataUrl(part.dataUrl, path);
        blocks.push({
            type: 'image',
            source: { type: 'base64', media_type: parsed.mimeType, data: parsed.base64 },
        });
    }
    return blocks;
}
function flattenSystemContent(message) {
    if (typeof message.content === 'string')
        return message.content;
    return message.content
        .filter((part) => part.type === 'text')
        .map(part => part.text)
        .join('\n');
}
function mapStopReason(stopReason) {
    if (!stopReason)
        return undefined;
    if (stopReason === 'end_turn' || stopReason === 'stop_sequence')
        return 'stop';
    if (stopReason === 'max_tokens')
        return 'length';
    if (stopReason === 'tool_use')
        return 'tool_calls';
    return stopReason;
}
function readAnthropicPayload(payload, promoteReasoningToContent = false, structuredToolName) {
    if (!payload || typeof payload !== 'object')
        return { content: '' };
    const record = payload;
    const blocks = Array.isArray(record.content) ? record.content : [];
    let text = '';
    const thinkingParts = [];
    const toolCalls = [];
    for (const block of blocks) {
        if (!block || typeof block !== 'object')
            continue;
        const item = block;
        if (item.type === 'text' && typeof item.text === 'string')
            text += item.text;
        if (item.type === 'thinking' && typeof item.thinking === 'string')
            thinkingParts.push(item.thinking);
        if (item.type === 'tool_use' && typeof item.name === 'string' && item.name) {
            const serialized = JSON.stringify(item.input && typeof item.input === 'object' ? item.input : {});
            if (structuredToolName && item.name === structuredToolName) {
                text = serialized;
            }
            else {
                toolCalls.push({
                    id: typeof item.id === 'string' && item.id ? item.id : `call_${toolCalls.length}`,
                    name: item.name,
                    arguments: serialized,
                });
            }
        }
    }
    const reasoning = firstNonEmptyString(thinkingParts.join(''));
    // 默认不把 thinking 块静默冒充为正文；仅显式启用 promoteReasoningToContent 时回落
    const content = text.trim()
        ? text
        : toolCalls.length > 0
            ? ''
            : promoteReasoningToContent
                ? (reasoning ?? '')
                : '';
    const stopReason = typeof record.stop_reason === 'string' ? record.stop_reason : undefined;
    const finishReason = mapStopReason(stopReason);
    const usage = normalizeUsage(record.usage);
    return {
        content,
        ...(reasoning !== undefined ? { reasoning } : {}),
        ...(finishReason !== undefined ? { finishReason } : {}),
        ...(usage !== undefined ? { usage } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
    };
}
function readUsageParts(usage) {
    if (!usage || typeof usage !== 'object')
        return {};
    const record = usage;
    const input = typeof record.input_tokens === 'number'
        ? record.input_tokens
        : typeof record.prompt_tokens === 'number'
            ? record.prompt_tokens
            : undefined;
    const output = typeof record.output_tokens === 'number'
        ? record.output_tokens
        : typeof record.completion_tokens === 'number'
            ? record.completion_tokens
            : undefined;
    return {
        ...(input !== undefined ? { input } : {}),
        ...(output !== undefined ? { output } : {}),
    };
}
/**
 * Anthropic 原生 Messages 协议的 chat driver。
 * - 鉴权走 x-api-key + anthropic-version；system 消息合并到顶层 system 字段
 * - policy.systemPrompt 仅在输入没有 system 消息时前置；图片转 base64 image block
 * - policy.thinking.enabled 为 true 时启用扩展思考（budget_tokens 默认 1024），并按官方要求省略 temperature
 * - 429/5xx/529 可重试，400/401/403/422 不可重试，交由内核按层降级
 * - invokeStream 走 SSE：解析 content_block_delta 的 text/thinking、
 *   message_start / message_delta 的用量以及 message_stop 结束标记
 */
export function createAnthropicChatDriver(options = {}) {
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const apiVersion = options.apiVersion ?? '2023-06-01';
    const defaultMaxTokens = options.defaultMaxTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS;
    const prepare = (input, ctx) => {
        const chatInput = assertChatInput(input);
        const provider = ctx.provider;
        if (!provider)
            throw new ModelCallError('CONFIG', 'Anthropic 模型缺少 provider 配置', { retryable: false });
        if (!provider.baseUrl) {
            throw new ModelCallError('CONFIG', `Anthropic 接口「${provider.name ?? provider.id}」未配置地址`, {
                retryable: false,
            });
        }
        const apiKey = provider.apiKey;
        if (!apiKey && provider.requiresApiKey !== false) {
            throw new ModelCallError('CONFIG', `Anthropic 接口「${provider.name ?? provider.id}」未配置 API Key`, {
                retryable: false,
            });
        }
        const model = ctx.model;
        if (!model)
            throw new ModelCallError('CONFIG', '未指定 Anthropic 模型', { retryable: false });
        const messagesWithSystem = applySystemPrompt(chatInput.messages, ctx.policy.systemPrompt);
        const systemParts = [];
        const messages = [];
        for (let index = 0; index < messagesWithSystem.length; index += 1) {
            const message = messagesWithSystem[index];
            if (!message)
                continue;
            if (message.role === 'system') {
                const text = flattenSystemContent(message);
                if (text.trim())
                    systemParts.push(text);
                continue;
            }
            let role;
            let blocks;
            if (message.role === 'tool') {
                role = 'user';
                blocks = [
                    {
                        type: 'tool_result',
                        tool_use_id: message.toolCallId ?? '',
                        content: flattenMessageText(message.content),
                    },
                ];
            }
            else {
                role = message.role;
                blocks = toAnthropicBlocks(message, `messages[${index}]`);
                if (message.role === 'assistant' && message.toolCalls) {
                    for (const call of message.toolCalls) {
                        blocks.push({
                            type: 'tool_use',
                            id: call.id,
                            name: call.name,
                            input: parseToolArguments(call.arguments),
                        });
                    }
                }
            }
            if (blocks.length === 0)
                continue;
            const last = messages[messages.length - 1];
            // Anthropic 允许同角色连续消息，但合并后更省 token 且兼容性更好
            if (last && last.role === role)
                last.content.push(...blocks);
            else
                messages.push({ role, content: blocks });
        }
        if (messages.length === 0) {
            throw new ModelCallError('INVALID_INPUT', '至少需要一条 user 或 assistant 消息', { retryable: false });
        }
        const body = { model, messages, max_tokens: ctx.policy.maxTokens ?? defaultMaxTokens };
        if (systemParts.length > 0)
            body.system = systemParts.join('\n\n');
        let structuredToolName;
        if (chatInput.tools && chatInput.tools.length > 0) {
            body.tools = chatInput.tools.map(tool => ({
                name: tool.name,
                ...(tool.description !== undefined ? { description: tool.description } : {}),
                input_schema: tool.parameters !== undefined && typeof tool.parameters === 'object'
                    ? tool.parameters
                    : { type: 'object', properties: {} },
            }));
            if (chatInput.toolChoice === 'auto')
                body.tool_choice = { type: 'auto' };
            else if (chatInput.toolChoice === 'required')
                body.tool_choice = { type: 'any' };
            else if (chatInput.toolChoice === 'none')
                body.tool_choice = { type: 'none' };
        }
        else if (ctx.policy.output?.strict === true &&
            ctx.policy.output.schema &&
            typeof ctx.policy.output.schema === 'object') {
            // 无外部工具且开启严格结构化输出时，使用强制 tool_use 保证 schema 形状稳定
            structuredToolName = ctx.policy.output.schemaName ?? 'socle_structured_output';
            body.tools = [
                {
                    name: structuredToolName,
                    description: 'Return the structured output matching the schema.',
                    input_schema: ctx.policy.output.schema,
                },
            ];
            body.tool_choice = { type: 'tool', name: structuredToolName };
        }
        const thinking = ctx.policy.thinking;
        if (thinking?.enabled === true) {
            const budget = Math.max(MIN_THINKING_BUDGET, thinking.budgetTokens ?? MIN_THINKING_BUDGET);
            body.thinking = { type: 'enabled', budget_tokens: budget };
            body.max_tokens = Math.max(Number(body.max_tokens), budget + MIN_THINKING_BUDGET);
            // 扩展思考开启时 Anthropic 要求 temperature 必须为 1，直接省略避免 400
        }
        else {
            body.temperature = ctx.policy.temperature ?? 0.2;
        }
        const baseUrl = provider.baseUrl.replace(/\/+$/, '');
        const url = baseUrl.endsWith('/messages') ? baseUrl : `${baseUrl}/messages`;
        const headers = {
            'content-type': 'application/json',
            'anthropic-version': apiVersion,
            ...(provider.headers ?? {}),
        };
        if (apiKey)
            headers['x-api-key'] = apiKey;
        return {
            provider,
            model,
            url,
            headers,
            body,
            structuredToolName,
            promoteReasoning: ctx.policy.promoteReasoningToContent === true,
        };
    };
    const post = async (prepared, ctx, requestBody) => {
        try {
            return await ctx.throttle(() => fetchImpl(prepared.url, {
                method: 'POST',
                headers: prepared.headers,
                body: JSON.stringify(requestBody),
                redirect: 'manual',
                signal: ctx.signal,
            }));
        }
        catch (error) {
            throw classifyTransportError(error, ctx.signal);
        }
    };
    return {
        operation: 'chat',
        providerKind: 'external',
        providerProtocol: 'anthropic',
        async invoke(input, ctx) {
            const prepared = prepare(input, ctx);
            const { provider, model, body } = prepared;
            let usageAcc;
            const callOnce = async (tokenLimit) => {
                const requestBody = tokenLimit !== undefined ? { ...body, max_tokens: tokenLimit } : body;
                const response = await post(prepared, ctx, requestBody);
                let text = '';
                try {
                    text = await response.text();
                }
                catch (error) {
                    throw classifyTransportError(error, ctx.signal);
                }
                if (!response.ok) {
                    const retryAfterMs = response.status === 429 ? parseRetryAfterMs(response.headers.get('retry-after')) : undefined;
                    throw createHttpError(response.status, text, retryAfterMs);
                }
                let parsedBody;
                try {
                    parsedBody = JSON.parse(text);
                }
                catch (error) {
                    throw new ModelCallError('INVALID_RESPONSE', 'Anthropic 返回的不是有效 JSON', {
                        retryable: true,
                        cause: error,
                    });
                }
                const payload = readAnthropicPayload(parsedBody, prepared.promoteReasoning, prepared.structuredToolName);
                usageAcc = collectUsage(usageAcc, payload.usage);
                return payload;
            };
            let payload;
            try {
                payload = await callOnce();
                // 与其它驱动一致：被 max_tokens 截断且正文为空时给一次扩容机会
                const maxTokens = ctx.policy.maxTokens;
                if (!payload.content.trim() &&
                    !payload.toolCalls?.length &&
                    payload.finishReason === 'length' &&
                    maxTokens !== undefined &&
                    maxTokens < 8192) {
                    payload = await callOnce(Math.min(8192, maxTokens * 2));
                }
            }
            catch (error) {
                throw withModelCallErrorUsage(error, usageAcc);
            }
            if (!payload.content.trim() && !payload.toolCalls?.length) {
                throw new ModelCallError('EMPTY_RESPONSE', `Anthropic 模型「${model}」返回为空`, {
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
                providerKind: 'external',
                providerId: provider.id,
            };
            const result = { value, text: payload.content };
            if (usageAcc)
                result.usage = usageAcc;
            return result;
        },
        async invokeStream(input, ctx, onChunk) {
            const prepared = prepare(input, ctx);
            const { provider, model, body } = prepared;
            let usageAcc;
            const streamOnce = async (tokenLimit, sink) => {
                const requestBody = {
                    ...body,
                    stream: true,
                    ...(tokenLimit !== undefined ? { max_tokens: tokenLimit } : {}),
                };
                const response = await post(prepared, ctx, requestBody);
                if (!response.ok) {
                    let text = '';
                    try {
                        text = await response.text();
                    }
                    catch (error) {
                        throw classifyTransportError(error, ctx.signal);
                    }
                    const retryAfterMs = response.status === 429 ? parseRetryAfterMs(response.headers.get('retry-after')) : undefined;
                    throw createHttpError(response.status, text, retryAfterMs);
                }
                if (!response.body) {
                    throw new ModelCallError('INVALID_RESPONSE', 'Anthropic 流式响应缺少响应体', { retryable: true });
                }
                let text = '';
                let thinking = '';
                let inputTokens;
                let outputTokens;
                let usageSeen = false;
                let stopReason;
                let sawStop = false;
                const toolUseAcc = new Map();
                const usageSnapshot = () => usageSeen ? { inputTokens: inputTokens ?? 0, outputTokens: outputTokens ?? 0 } : undefined;
                try {
                    for await (const message of readSseMessages(response.body, ctx.signal)) {
                        let parsed;
                        try {
                            parsed = JSON.parse(message.data);
                        }
                        catch (error) {
                            throw new ModelCallError('INVALID_RESPONSE', 'Anthropic 流式片段不是有效 JSON', {
                                retryable: true,
                                cause: error,
                            });
                        }
                        if (!parsed || typeof parsed !== 'object')
                            continue;
                        const record = parsed;
                        const type = typeof record.type === 'string' ? record.type : message.event;
                        if (type === 'error')
                            throw createStreamEventError(record);
                        if (type === 'message_start') {
                            const messageRecord = record.message && typeof record.message === 'object'
                                ? record.message
                                : {};
                            const parts = readUsageParts(messageRecord.usage);
                            if (parts.input !== undefined) {
                                inputTokens = parts.input;
                                usageSeen = true;
                            }
                            if (parts.output !== undefined) {
                                outputTokens = parts.output;
                                usageSeen = true;
                            }
                            continue;
                        }
                        if (type === 'content_block_start') {
                            const block = record.content_block && typeof record.content_block === 'object'
                                ? record.content_block
                                : undefined;
                            if (block?.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
                                text += block.text;
                                sink({ text: block.text });
                            }
                            if (block?.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.length > 0) {
                                thinking += block.thinking;
                                sink({ reasoning: block.thinking });
                            }
                            if (block?.type === 'tool_use') {
                                const blockIndex = typeof record.index === 'number' ? record.index : toolUseAcc.size;
                                toolUseAcc.set(blockIndex, {
                                    id: typeof block.id === 'string' && block.id ? block.id : `call_${blockIndex}`,
                                    name: typeof block.name === 'string' ? block.name : '',
                                    json: '',
                                    initialInput: block.input,
                                });
                            }
                            continue;
                        }
                        if (type === 'content_block_delta') {
                            const delta = record.delta && typeof record.delta === 'object'
                                ? record.delta
                                : {};
                            if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
                                text += delta.text;
                                sink({ text: delta.text });
                            }
                            else if (delta.type === 'thinking_delta' &&
                                typeof delta.thinking === 'string' &&
                                delta.thinking.length > 0) {
                                thinking += delta.thinking;
                                sink({ reasoning: delta.thinking });
                            }
                            else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
                                const blockIndex = typeof record.index === 'number' ? record.index : 0;
                                const current = toolUseAcc.get(blockIndex) ?? {
                                    id: `call_${blockIndex}`,
                                    name: '',
                                    json: '',
                                };
                                current.json += delta.partial_json;
                                toolUseAcc.set(blockIndex, current);
                            }
                            continue;
                        }
                        if (type === 'message_delta') {
                            const delta = record.delta && typeof record.delta === 'object'
                                ? record.delta
                                : {};
                            if (typeof delta.stop_reason === 'string' && delta.stop_reason)
                                stopReason = delta.stop_reason;
                            const parts = readUsageParts(record.usage);
                            if (parts.input !== undefined) {
                                inputTokens = parts.input;
                                usageSeen = true;
                            }
                            if (parts.output !== undefined) {
                                outputTokens = parts.output;
                                usageSeen = true;
                            }
                            continue;
                        }
                        if (type === 'message_stop')
                            sawStop = true;
                    }
                }
                catch (error) {
                    const failure = error instanceof ModelCallError ? error : classifyTransportError(error, ctx.signal);
                    throw withModelCallErrorUsage(failure, usageSnapshot());
                }
                if (!sawStop) {
                    throw new ModelCallError('NETWORK', 'Anthropic 流式响应中断', {
                        retryable: true,
                        ...(usageSnapshot() ? { usage: usageSnapshot() } : {}),
                    });
                }
                const usage = usageSnapshot();
                const reasoning = firstNonEmptyString(thinking);
                const toolCalls = [];
                for (const [index, item] of [...toolUseAcc.entries()].sort((a, b) => a[0] - b[0])) {
                    if (!item.name)
                        continue;
                    const args = item.json.trim() ||
                        (item.initialInput && typeof item.initialInput === 'object' && Object.keys(item.initialInput).length > 0
                            ? JSON.stringify(item.initialInput)
                            : '{}');
                    toolCalls.push({ id: item.id || `call_${index}`, name: item.name, arguments: args });
                }
                // 默认不把 thinking 块静默冒充为正文；仅显式启用 promoteReasoningToContent 时回落
                const content = text.trim()
                    ? text
                    : toolCalls.length > 0
                        ? ''
                        : prepared.promoteReasoning
                            ? (reasoning ?? '')
                            : '';
                const finishReason = mapStopReason(stopReason);
                return {
                    content,
                    ...(reasoning !== undefined ? { reasoning } : {}),
                    ...(finishReason !== undefined ? { finishReason } : {}),
                    ...(usage ? { usage } : {}),
                    ...(toolCalls.length > 0 ? { toolCalls } : {}),
                };
            };
            let payload;
            try {
                payload = await streamOnce(undefined, onChunk);
                usageAcc = collectUsage(usageAcc, payload.usage);
                // 与一次性调用一致：被 max_tokens 截断且正文为空时给一次扩容机会
                const maxTokens = ctx.policy.maxTokens;
                if (!payload.content.trim() &&
                    !payload.toolCalls?.length &&
                    payload.finishReason === 'length' &&
                    maxTokens !== undefined &&
                    maxTokens < 8192) {
                    onChunk({ reset: true });
                    payload = await streamOnce(Math.min(8192, maxTokens * 2), onChunk);
                    usageAcc = collectUsage(usageAcc, payload.usage);
                }
            }
            catch (error) {
                throw mergeErrorUsage(error, usageAcc);
            }
            if (!payload.content.trim() && !payload.toolCalls?.length) {
                throw new ModelCallError('EMPTY_RESPONSE', `Anthropic 模型「${model}」返回为空`, {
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
                providerKind: 'external',
                providerId: provider.id,
            };
            const result = { value, text: payload.content };
            if (usageAcc)
                result.usage = usageAcc;
            return result;
        },
    };
}
//# sourceMappingURL=anthropic.js.map