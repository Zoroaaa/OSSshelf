/**
 * gemini.ts — Google Gemini 原生 REST API chat driver
 *
 * 面向 Gemini 协议（providerProtocol: 'gemini'），支持 systemInstruction、
 * 图片 / PDF inlineData、functionDeclarations / functionCall、responseSchema 与 SSE 流式响应。
 */
import { ModelCallError, isModelCallError, parseBase64DataUrl, withModelCallErrorUsage, } from '@socle/core';
import { applySystemPrompt, assertChatInput, classifyTransportError, collectUsage, extractProviderErrorDetail, normalizeUsage, parseRetryAfterMs, } from './chat-helpers.js';
import { readSseMessages } from './sse.js';
function createGeminiHttpError(status, body, retryAfterMs) {
    const detail = extractProviderErrorDetail(body);
    const message = `Gemini HTTP ${status}${detail ? `: ${detail}` : ''}`;
    const common = { httpStatus: status };
    if (status === 429)
        return new ModelCallError('RATE_LIMIT', message, { ...common, retryable: true, retryAfterMs });
    if (status >= 500)
        return new ModelCallError('SERVER', message, { ...common, retryable: true });
    if (status === 401 || status === 403)
        return new ModelCallError('AUTH', message, { ...common, retryable: false });
    return new ModelCallError('HTTP', message, { ...common, retryable: false });
}
function toGeminiParts(message, path) {
    const parts = [];
    if (typeof message.content === 'string') {
        if (message.content)
            parts.push({ text: message.content });
    }
    else {
        for (const part of message.content) {
            if (part.type === 'text') {
                if (part.text)
                    parts.push({ text: part.text });
            }
            else if (part.type === 'image') {
                const parsed = parseBase64DataUrl(part.dataUrl, path, { mimePrefix: 'image/' });
                parts.push({ inlineData: { mimeType: parsed.mimeType, data: parsed.base64 } });
            }
            else if (part.type === 'file') {
                const parsed = parseBase64DataUrl(part.dataUrl, path, { exactMime: 'application/pdf' });
                parts.push({ inlineData: { mimeType: parsed.mimeType, data: parsed.base64 } });
            }
        }
    }
    if (message.role === 'assistant' && message.toolCalls?.length) {
        for (const call of message.toolCalls) {
            let args = {};
            try {
                const parsed = JSON.parse(call.arguments || '{}');
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
                    args = parsed;
            }
            catch {
                // 保留空参数对象
            }
            parts.push({ functionCall: { name: call.name, args } });
        }
    }
    return parts;
}
function parseGeminiCandidate(payload) {
    if (!payload || typeof payload !== 'object')
        return { content: '' };
    const record = payload;
    const candidates = Array.isArray(record.candidates) ? record.candidates : [];
    const first = candidates[0] && typeof candidates[0] === 'object' ? candidates[0] : {};
    const contentObj = first.content && typeof first.content === 'object' ? first.content : {};
    const parts = Array.isArray(contentObj.parts) ? contentObj.parts : [];
    let text = '';
    let thought = '';
    const toolCalls = [];
    for (const raw of parts) {
        if (!raw || typeof raw !== 'object')
            continue;
        const part = raw;
        if (typeof part.text === 'string') {
            if (part.thought === true)
                thought += part.text;
            else
                text += part.text;
        }
        else if (part.functionCall && typeof part.functionCall === 'object') {
            const fn = part.functionCall;
            if (typeof fn.name === 'string' && fn.name) {
                toolCalls.push({
                    id: `call_${toolCalls.length}`,
                    name: fn.name,
                    arguments: JSON.stringify(fn.args && typeof fn.args === 'object' ? fn.args : {}),
                });
            }
        }
    }
    const rawFinish = typeof first.finishReason === 'string' ? first.finishReason : undefined;
    const finishReason = toolCalls.length > 0
        ? 'tool_calls'
        : rawFinish === 'STOP'
            ? 'stop'
            : rawFinish === 'MAX_TOKENS'
                ? 'length'
                : rawFinish;
    const usage = normalizeUsage(record.usageMetadata);
    return {
        content: text,
        ...(thought ? { reasoning: thought } : {}),
        ...(finishReason !== undefined ? { finishReason } : {}),
        ...(usage !== undefined ? { usage } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
    };
}
export function createGeminiChatDriver(options = {}) {
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const prepare = (input, ctx, stream) => {
        const chatInput = assertChatInput(input);
        const provider = ctx.provider;
        if (!provider)
            throw new ModelCallError('CONFIG', 'Gemini 模型缺少 provider 配置', { retryable: false });
        if (!provider.baseUrl) {
            throw new ModelCallError('CONFIG', `Gemini 接口「${provider.name ?? provider.id}」未配置地址`, {
                retryable: false,
            });
        }
        if (!provider.apiKey && provider.requiresApiKey !== false) {
            throw new ModelCallError('CONFIG', `Gemini 接口「${provider.name ?? provider.id}」未配置 API Key`, {
                retryable: false,
            });
        }
        const model = ctx.model;
        if (!model)
            throw new ModelCallError('CONFIG', '未指定 Gemini 模型', { retryable: false });
        const messages = applySystemPrompt(chatInput.messages, ctx.policy.systemPrompt);
        const systemTexts = [];
        const contents = [];
        for (let index = 0; index < messages.length; index += 1) {
            const msg = messages[index];
            if (!msg)
                continue;
            if (msg.role === 'system') {
                const text = typeof msg.content === 'string'
                    ? msg.content
                    : msg.content
                        .filter((p) => p.type === 'text')
                        .map(p => p.text)
                        .join('\n');
                if (text.trim())
                    systemTexts.push(text);
                continue;
            }
            if (msg.role === 'tool') {
                const contentStr = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content);
                let responseObj = { result: contentStr };
                try {
                    const parsed = JSON.parse(contentStr);
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                        responseObj = parsed;
                    }
                }
                catch {
                    // 非 JSON 工具输出包在 { result } 中
                }
                contents.push({
                    role: 'user',
                    parts: [{ functionResponse: { name: msg.name ?? msg.toolCallId ?? 'tool', response: responseObj } }],
                });
                continue;
            }
            const parts = toGeminiParts(msg, `messages[${index}]`);
            if (parts.length > 0) {
                contents.push({ role: msg.role === 'assistant' ? 'model' : 'user', parts });
            }
        }
        const generationConfig = {};
        if (ctx.policy.temperature !== undefined)
            generationConfig.temperature = ctx.policy.temperature;
        if (ctx.policy.maxTokens !== undefined)
            generationConfig.maxOutputTokens = ctx.policy.maxTokens;
        if (ctx.policy.json) {
            generationConfig.responseMimeType = 'application/json';
            if (ctx.policy.output?.strict === true && ctx.policy.output.schema && typeof ctx.policy.output.schema === 'object') {
                generationConfig.responseSchema = ctx.policy.output.schema;
            }
        }
        if (ctx.policy.thinking?.enabled !== undefined) {
            generationConfig.thinkingConfig = {
                thinkingBudget: ctx.policy.thinking.enabled ? (ctx.policy.thinking.budgetTokens ?? 1024) : 0,
            };
        }
        const body = {
            contents,
            ...(systemTexts.length > 0 ? { systemInstruction: { parts: [{ text: systemTexts.join('\n\n') }] } } : {}),
            ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
        };
        if (chatInput.tools && chatInput.tools.length > 0) {
            body.tools = [
                {
                    functionDeclarations: chatInput.tools.map(tool => ({
                        name: tool.name,
                        ...(tool.description !== undefined ? { description: tool.description } : {}),
                        parameters: tool.parameters ?? { type: 'object', properties: {} },
                    })),
                },
            ];
            if (chatInput.toolChoice) {
                body.toolConfig = {
                    functionCallingConfig: {
                        mode: chatInput.toolChoice === 'none'
                            ? 'NONE'
                            : chatInput.toolChoice === 'required'
                                ? 'ANY'
                                : 'AUTO',
                    },
                };
            }
        }
        const baseUrl = provider.baseUrl.replace(/\/+$/, '');
        const modelPath = model.startsWith('models/') ? model : `models/${encodeURIComponent(model)}`;
        const url = stream
            ? `${baseUrl}/${modelPath}:streamGenerateContent?alt=sse`
            : `${baseUrl}/${modelPath}:generateContent`;
        const headers = {
            'Content-Type': 'application/json',
            ...(provider.headers ?? {}),
        };
        if (provider.apiKey)
            headers['x-goog-api-key'] = provider.apiKey;
        return { provider, model, url, headers, body };
    };
    return {
        operation: 'chat',
        providerKind: 'external',
        providerProtocol: 'gemini',
        async invoke(input, ctx) {
            const prepared = prepare(input, ctx, false);
            let response;
            try {
                response = await ctx.throttle(() => fetchImpl(prepared.url, {
                    method: 'POST',
                    headers: prepared.headers,
                    body: JSON.stringify(prepared.body),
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
                throw createGeminiHttpError(response.status, text, retryAfterMs);
            }
            let parsed;
            try {
                parsed = JSON.parse(text);
            }
            catch (error) {
                throw new ModelCallError('INVALID_RESPONSE', 'Gemini 返回的不是有效 JSON', { retryable: true, cause: error });
            }
            const payload = parseGeminiCandidate(parsed);
            if (!payload.content.trim() && !payload.toolCalls?.length) {
                throw new ModelCallError('EMPTY_RESPONSE', `Gemini 模型「${prepared.model}」返回为空`, {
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
            const prepared = prepare(input, ctx, true);
            let response;
            try {
                response = await ctx.throttle(() => fetchImpl(prepared.url, {
                    method: 'POST',
                    headers: prepared.headers,
                    body: JSON.stringify(prepared.body),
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
                throw createGeminiHttpError(response.status, text, retryAfterMs);
            }
            if (!response.body) {
                throw new ModelCallError('INVALID_RESPONSE', 'Gemini 流式响应缺少响应体', { retryable: true });
            }
            let content = '';
            let reasoning = '';
            let finishReason;
            let usage;
            const toolCalls = [];
            try {
                for await (const msg of readSseMessages(response.body, ctx.signal)) {
                    if (!msg.data.trim())
                        continue;
                    let parsed;
                    try {
                        parsed = JSON.parse(msg.data);
                    }
                    catch (error) {
                        throw new ModelCallError('INVALID_RESPONSE', 'Gemini 流式片段不是有效 JSON', {
                            retryable: true,
                            cause: error,
                        });
                    }
                    const delta = parseGeminiCandidate(parsed);
                    if (delta.usage)
                        usage = collectUsage(usage, delta.usage);
                    if (delta.finishReason !== undefined)
                        finishReason = delta.finishReason;
                    if (delta.toolCalls)
                        toolCalls.push(...delta.toolCalls);
                    if (delta.content || delta.reasoning) {
                        if (delta.content)
                            content += delta.content;
                        if (delta.reasoning)
                            reasoning += delta.reasoning;
                        onChunk({
                            ...(delta.content ? { text: delta.content } : {}),
                            ...(delta.reasoning ? { reasoning: delta.reasoning } : {}),
                        });
                    }
                }
            }
            catch (error) {
                if (isModelCallError(error))
                    throw withModelCallErrorUsage(error, usage);
                throw withModelCallErrorUsage(classifyTransportError(error, ctx.signal), usage);
            }
            if (!content.trim() && toolCalls.length === 0) {
                throw new ModelCallError('EMPTY_RESPONSE', `Gemini 模型「${prepared.model}」返回为空`, {
                    retryable: true,
                    usage,
                });
            }
            const value = {
                content,
                ...(reasoning ? { reasoning } : {}),
                ...(finishReason !== undefined ? { finishReason } : {}),
                ...(toolCalls.length > 0 ? { toolCalls } : {}),
                model: prepared.model,
                providerKind: 'external',
                providerId: prepared.provider.id,
            };
            return { value, text: content, ...(usage ? { usage } : {}) };
        },
    };
}
//# sourceMappingURL=gemini.js.map