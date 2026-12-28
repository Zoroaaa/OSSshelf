import { ModelCallError, extractJson, isModelCallError, withModelCallErrorUsage, } from '@socle/core';
import { applySystemPrompt, applyThinkingParam, assertChatInput, classifyTransportError, collectUsage, createOpenAiHttpError, extractProviderErrorDetail, extractTextContent, firstNonEmptyString, isParameterUnsupportedError, mergeErrorUsage, normalizeUsage, parseRetryAfterMs, readOpenAiToolCalls, toOpenAiMessages, toOpenAiToolChoice, toOpenAiTools, } from './chat-helpers.js';
import { collectToolCalls, createToolCallAccumulator, extractOpenAiToolCallDeltas, mergeToolCallDeltas, rawDeltaString, } from './stream-accumulator.js';
import { readSseMessages } from './sse.js';
function buildRequestModes(json, withThinkingParam, useStrictSchema, cached) {
    const allowThinking = withThinkingParam && cached?.supportsThinkingParam !== false;
    const allowSchema = json && useStrictSchema && cached?.supportsJsonSchema !== false;
    const allowJson = json && cached?.supportsJsonObject !== false;
    const modes = [];
    if (allowThinking) {
        if (allowSchema)
            modes.push('full_schema');
        if (allowJson)
            modes.push('full');
        if (!allowSchema && !allowJson)
            modes.push('thinking');
    }
    if (allowSchema)
        modes.push('json_schema');
    if (allowJson)
        modes.push('json');
    modes.push('plain');
    return modes;
}
function createStreamPayloadError(payload) {
    const detail = extractProviderErrorDetail(JSON.stringify(payload));
    const message = `外部 AI 流式响应错误${detail ? `: ${detail}` : ''}`;
    const record = payload && typeof payload === 'object' ? payload : {};
    const errorRecord = record.error && typeof record.error === 'object' ? record.error : {};
    const code = String(errorRecord.type ?? errorRecord.code ?? record.code ?? '').toLowerCase();
    const status = typeof errorRecord.status === 'number'
        ? errorRecord.status
        : typeof errorRecord.code === 'number'
            ? errorRecord.code
            : undefined;
    const common = status !== undefined ? { httpStatus: status } : {};
    if (status === 429 || code.includes('rate_limit')) {
        return new ModelCallError('RATE_LIMIT', message, { ...common, retryable: true });
    }
    if (status === 401 || status === 403 || code.includes('auth') || code.includes('api_key')) {
        return new ModelCallError('AUTH', message, { ...common, retryable: false });
    }
    if (status === 400 || status === 422 || code.includes('invalid_request')) {
        return new ModelCallError('HTTP', message, { ...common, retryable: false });
    }
    return new ModelCallError('SERVER', message, { ...common, retryable: true });
}
function readChatCompletionPayload(payload, promoteReasoningToContent = false) {
    if (!payload || typeof payload !== 'object')
        return { content: '' };
    const record = payload;
    const choices = Array.isArray(record.choices) ? record.choices : [];
    const firstChoice = choices[0];
    const choice = firstChoice && typeof firstChoice === 'object' ? firstChoice : undefined;
    const message = choice && choice.message && typeof choice.message === 'object'
        ? choice.message
        : {};
    const reasoning = firstNonEmptyString(message.reasoning_content, message.reasoning);
    let content = extractTextContent(message.content);
    // 默认不把 reasoning 静默冒充为正文；仅调用方显式启用 promoteReasoningToContent 时回落
    if (!content.trim() && reasoning && promoteReasoningToContent)
        content = reasoning;
    const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : undefined;
    const usage = normalizeUsage(record.usage);
    const toolCalls = readOpenAiToolCalls(message.tool_calls);
    return {
        content,
        ...(reasoning !== undefined ? { reasoning } : {}),
        ...(finishReason !== undefined ? { finishReason } : {}),
        ...(usage !== undefined ? { usage } : {}),
        ...(toolCalls !== undefined ? { toolCalls } : {}),
    };
}
function readOpenAiStreamDelta(payload) {
    if (!payload || typeof payload !== 'object')
        return {};
    const record = payload;
    const choices = Array.isArray(record.choices) ? record.choices : [];
    const firstChoice = choices[0];
    const choice = firstChoice && typeof firstChoice === 'object' ? firstChoice : undefined;
    const delta = choice && choice.delta && typeof choice.delta === 'object'
        ? choice.delta
        : choice && choice.message && typeof choice.message === 'object'
            ? choice.message
            : {};
    const text = extractTextContent(delta.content);
    const reasoning = rawDeltaString(delta.reasoning_content, delta.reasoning);
    const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : undefined;
    const usage = normalizeUsage(record.usage);
    const toolCallDeltas = extractOpenAiToolCallDeltas(delta.tool_calls);
    return {
        ...(text.length > 0 ? { text } : {}),
        ...(reasoning !== undefined ? { reasoning } : {}),
        ...(finishReason !== undefined ? { finishReason } : {}),
        ...(usage !== undefined ? { usage } : {}),
        ...(toolCallDeltas.length > 0 ? { toolCallDeltas } : {}),
    };
}
/**
 * OpenAI 兼容的外部 chat driver。
 * - 请求体降级：优先按 policy.thinking.param 注入思考开关；未配置时推理模型（nemotron/qwen）自动关闭思考；
 *   400/422 时逐级去掉扩展参数重试
 * - policy.systemPrompt 仅在输入没有 system 消息时前置；图片内容转 image_url part
 * - baseUrl 只填域名时，404 回退到 `${baseUrl}/v1/chat/completions`
 * - 空正文 / JSON 被截断且 finish_reason=length 时扩容重试一次（上限 8192）
 * - 瞬时错误（429/5xx/网络）抛可重试 ModelCallError，由内核按层重试与降级
 * - invokeStream 走 SSE：增量上报正文 / reasoning 片段，流内扩容重试前发 reset 让消费方清空前序片段
 */
export function createOpenAiCompatibleChatDriver(options = {}) {
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const prepare = (input, ctx) => {
        const chatInput = assertChatInput(input);
        const provider = ctx.provider;
        if (!provider)
            throw new ModelCallError('CONFIG', '外部模型缺少 provider 配置', { retryable: false });
        if (!provider.baseUrl) {
            throw new ModelCallError('CONFIG', `外部 API「${provider.name ?? provider.id}」未配置地址`, { retryable: false });
        }
        const apiKey = provider.apiKey;
        if (!apiKey && provider.requiresApiKey !== false) {
            throw new ModelCallError('CONFIG', `外部 API「${provider.name ?? provider.id}」未配置 API Key`, {
                retryable: false,
            });
        }
        const model = ctx.model;
        if (!model)
            throw new ModelCallError('CONFIG', '未指定外部模型', { retryable: false });
        const baseUrl = provider.baseUrl.replace(/\/+$/, '');
        const jsonMode = ctx.policy.json;
        const temperature = ctx.policy.temperature ?? 0.2;
        const maxTokens = ctx.policy.maxTokens;
        const messages = toOpenAiMessages(applySystemPrompt(chatInput.messages, ctx.policy.systemPrompt));
        const thinkingPolicy = ctx.policy.thinking;
        const explicitThinking = thinkingPolicy?.param !== undefined
            ? { param: thinkingPolicy.param, enabled: thinkingPolicy.enabled ?? true }
            : undefined;
        // 优先使用显式 thinking.param；仅在未配置且命中已知推理系列前缀时兼容关闭思考
        const autoDisableThinking = explicitThinking ? false : /nemotron|qwen/i.test(model);
        const cacheKey = `${provider.id}:${model}`;
        const cachedCaps = ctx.capabilityCache?.get(cacheKey);
        const outputStrict = ctx.policy.output?.strict === true &&
            ctx.policy.output.schema !== undefined &&
            typeof ctx.policy.output.schema === 'object';
        const promoteReasoning = ctx.policy.promoteReasoningToContent === true;
        const modes = buildRequestModes(jsonMode, autoDisableThinking || Boolean(explicitThinking), outputStrict, cachedCaps);
        const tools = chatInput.tools;
        const toolChoice = chatInput.toolChoice;
        return {
            provider,
            apiKey,
            model,
            baseUrl,
            jsonMode,
            temperature,
            maxTokens,
            messages,
            explicitThinking,
            modes,
            tools,
            toolChoice,
            cacheKey,
            cachedCaps,
            outputSchema: outputStrict ? ctx.policy.output?.schema : undefined,
            outputSchemaName: ctx.policy.output?.schemaName ?? 'socle_output',
            promoteReasoning,
        };
    };
    const buildHeaders = (prepared) => {
        const headers = {
            'Content-Type': 'application/json',
            ...(prepared.provider.headers ?? {}),
        };
        if (prepared.apiKey)
            headers.Authorization = `Bearer ${prepared.apiKey}`;
        return headers;
    };
    const buildBody = (prepared, mode, tokenLimit, stream, includeStreamOptions) => {
        const body = {
            model: prepared.model,
            messages: prepared.messages,
            temperature: prepared.temperature,
            stream,
        };
        if (tokenLimit !== undefined)
            body.max_tokens = tokenLimit;
        if (stream && includeStreamOptions)
            body.stream_options = { include_usage: true };
        if (mode === 'full_schema' || mode === 'json_schema') {
            body.response_format = {
                type: 'json_schema',
                json_schema: {
                    name: prepared.outputSchemaName,
                    schema: prepared.outputSchema,
                    strict: true,
                },
            };
        }
        else if (mode === 'full' || mode === 'json') {
            body.response_format = { type: 'json_object' };
        }
        if (mode === 'full' || mode === 'full_schema' || mode === 'thinking') {
            if (prepared.explicitThinking) {
                applyThinkingParam(body, prepared.explicitThinking.param, prepared.explicitThinking.enabled);
            }
            else {
                body.chat_template_kwargs = { enable_thinking: false };
                // Nemotron Super 支持用 reasoning_effort=none 彻底关闭推理
                if (/super/i.test(prepared.model))
                    body.reasoning_effort = 'none';
            }
        }
        const toolDefs = prepared.tools;
        if (toolDefs && toolDefs.length > 0) {
            body.tools = toOpenAiTools(toolDefs);
            const choice = toOpenAiToolChoice(prepared.toolChoice);
            if (choice)
                body.tool_choice = choice;
        }
        return body;
    };
    const post = async (prepared, ctx, url, body) => {
        try {
            return await ctx.throttle(() => fetchImpl(url, {
                method: 'POST',
                headers: buildHeaders(prepared),
                body: JSON.stringify(body),
                redirect: 'manual',
                signal: ctx.signal,
            }));
        }
        catch (error) {
            throw classifyTransportError(error, ctx.signal);
        }
    };
    const primaryUrlOf = (baseUrl) => `${baseUrl}/chat/completions`;
    const fallbackUrlOf = (baseUrl) => baseUrl.endsWith('/v1') ? undefined : `${baseUrl}/v1/chat/completions`;
    return {
        operation: 'chat',
        providerKind: 'external',
        async invoke(input, ctx) {
            const prepared = prepare(input, ctx);
            const { provider, model, baseUrl, jsonMode, maxTokens, modes } = prepared;
            let usageAcc;
            const callOnce = async (url, mode, tokenLimit) => {
                const response = await post(prepared, ctx, url, buildBody(prepared, mode, tokenLimit, false, false));
                let text = '';
                try {
                    text = await response.text();
                }
                catch (error) {
                    throw classifyTransportError(error, ctx.signal);
                }
                if (!response.ok) {
                    const retryAfterMs = response.status === 429 ? parseRetryAfterMs(response.headers.get('retry-after')) : undefined;
                    throw createOpenAiHttpError(response.status, text, retryAfterMs);
                }
                let parsedBody;
                try {
                    parsedBody = JSON.parse(text);
                }
                catch (error) {
                    throw new ModelCallError('INVALID_RESPONSE', '外部模型返回的不是有效 JSON', {
                        retryable: true,
                        cause: error,
                    });
                }
                const payload = readChatCompletionPayload(parsedBody, prepared.promoteReasoning);
                usageAcc = collectUsage(usageAcc, payload.usage);
                return payload;
            };
            const recordModeMiss = (mode) => {
                if (!ctx.capabilityCache)
                    return;
                if (mode === 'full_schema' || mode === 'json_schema') {
                    ctx.capabilityCache.set(prepared.cacheKey, { supportsJsonSchema: false });
                }
                else if (mode === 'full' || mode === 'json') {
                    ctx.capabilityCache.set(prepared.cacheKey, { supportsJsonObject: false });
                }
                else if (mode === 'thinking') {
                    ctx.capabilityCache.set(prepared.cacheKey, { supportsThinkingParam: false });
                }
            };
            const requestWithModes = async (url, tokenLimit) => {
                let lastError;
                for (const mode of modes) {
                    try {
                        return await callOnce(url, mode, tokenLimit);
                    }
                    catch (error) {
                        // 仅在错误详情明确指向扩展参数不被支持时降级并写入能力缓存，避免上下文超长等 400 打出请求风暴
                        if (isParameterUnsupportedError(error)) {
                            lastError = error;
                            recordModeMiss(mode);
                            continue;
                        }
                        throw withModelCallErrorUsage(error, usageAcc);
                    }
                }
                throw withModelCallErrorUsage(lastError, usageAcc);
            };
            const primaryUrl = prepared.cachedCaps?.needsV1Prefix && fallbackUrlOf(baseUrl) ? fallbackUrlOf(baseUrl) : primaryUrlOf(baseUrl);
            const fallbackUrl = primaryUrl === primaryUrlOf(baseUrl) ? fallbackUrlOf(baseUrl) : undefined;
            const requestWithUrlFallback = async (tokenLimit) => {
                try {
                    return { payload: await requestWithModes(primaryUrl, tokenLimit), usedUrl: primaryUrl };
                }
                catch (error) {
                    if (isModelCallError(error) && error.httpStatus === 404 && fallbackUrl) {
                        ctx.capabilityCache?.set(prepared.cacheKey, { needsV1Prefix: true });
                        return { payload: await requestWithModes(fallbackUrl, tokenLimit), usedUrl: fallbackUrl };
                    }
                    throw error;
                }
            };
            let { payload, usedUrl } = await requestWithUrlFallback(maxTokens);
            // 推理模型可能把 token 全耗在 reasoning 上（正文为空），或 JSON 被截断；给一次扩容机会
            const canExpand = maxTokens !== undefined && maxTokens < 8192;
            if (canExpand && !payload.toolCalls) {
                if (!payload.content.trim() && payload.finishReason === 'length') {
                    payload = await requestWithModes(usedUrl, Math.min(8192, maxTokens * 4));
                }
                else if (jsonMode &&
                    payload.content.trim().length > 0 &&
                    payload.finishReason === 'length' &&
                    !extractJson(payload.content).ok) {
                    payload = await requestWithModes(usedUrl, Math.min(8192, maxTokens * 2));
                }
            }
            if (!payload.content.trim() && !payload.toolCalls?.length) {
                throw new ModelCallError('EMPTY_RESPONSE', `外部模型「${provider.name ?? provider.id}」返回为空（${model}）`, {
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
            const { provider, model, baseUrl, jsonMode, maxTokens, modes } = prepared;
            let usageAcc;
            const allowStreamOptions = prepared.cachedCaps?.supportsStreamOptions !== false;
            const streamSpecs = [
                ...(allowStreamOptions ? modes.map(mode => ({ mode, includeStreamOptions: true })) : []),
                { mode: 'plain', includeStreamOptions: false },
            ];
            const streamOnce = async (url, spec, tokenLimit, sink) => {
                const response = await post(prepared, ctx, url, buildBody(prepared, spec.mode, tokenLimit, true, spec.includeStreamOptions));
                if (!response.ok) {
                    let text = '';
                    try {
                        text = await response.text();
                    }
                    catch (error) {
                        throw classifyTransportError(error, ctx.signal);
                    }
                    const retryAfterMs = response.status === 429 ? parseRetryAfterMs(response.headers.get('retry-after')) : undefined;
                    throw createOpenAiHttpError(response.status, text, retryAfterMs);
                }
                const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
                if (contentType.includes('application/json')) {
                    // 部分兼容网关忽略 stream:true 直接返回完整 JSON，按一次性响应解析并作为单片段上报
                    let text = '';
                    try {
                        text = await response.text();
                    }
                    catch (error) {
                        throw classifyTransportError(error, ctx.signal);
                    }
                    let parsedBody;
                    try {
                        parsedBody = JSON.parse(text);
                    }
                    catch (error) {
                        throw new ModelCallError('INVALID_RESPONSE', '外部模型返回的不是有效 JSON', {
                            retryable: true,
                            cause: error,
                        });
                    }
                    const payload = readChatCompletionPayload(parsedBody, prepared.promoteReasoning);
                    if (payload.content)
                        sink({ text: payload.content });
                    if (payload.reasoning)
                        sink({ reasoning: payload.reasoning });
                    return payload;
                }
                if (!response.body) {
                    throw new ModelCallError('INVALID_RESPONSE', '外部模型流式响应缺少响应体', { retryable: true });
                }
                let content = '';
                let reasoning = '';
                let finishReason;
                let usage;
                let sawDone = false;
                const toolCallAcc = createToolCallAccumulator();
                try {
                    for await (const message of readSseMessages(response.body, ctx.signal)) {
                        if (message.data === '[DONE]') {
                            sawDone = true;
                            continue;
                        }
                        let parsed;
                        try {
                            parsed = JSON.parse(message.data);
                        }
                        catch (error) {
                            throw new ModelCallError('INVALID_RESPONSE', '外部模型流式片段不是有效 JSON', {
                                retryable: true,
                                cause: error,
                            });
                        }
                        if (parsed && typeof parsed === 'object' && parsed.error) {
                            throw createStreamPayloadError(parsed);
                        }
                        const delta = readOpenAiStreamDelta(parsed);
                        if (delta.usage)
                            usage = collectUsage(usage, delta.usage);
                        if (delta.finishReason !== undefined)
                            finishReason = delta.finishReason;
                        if (delta.toolCallDeltas)
                            mergeToolCallDeltas(toolCallAcc, delta.toolCallDeltas);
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
                    }
                }
                catch (error) {
                    if (isModelCallError(error))
                        throw withModelCallErrorUsage(error, usage);
                    throw withModelCallErrorUsage(classifyTransportError(error, ctx.signal), usage);
                }
                if (!sawDone && finishReason === undefined) {
                    throw new ModelCallError('NETWORK', '外部模型流式响应中断', {
                        retryable: true,
                        ...(usage ? { usage } : {}),
                    });
                }
                const effectiveContent = content.trim()
                    ? content
                    : prepared.promoteReasoning
                        ? (reasoning || content)
                        : content;
                const toolCalls = collectToolCalls(toolCallAcc);
                return {
                    content: effectiveContent,
                    ...(reasoning ? { reasoning } : {}),
                    ...(finishReason !== undefined ? { finishReason } : {}),
                    ...(usage ? { usage } : {}),
                    ...(toolCalls !== undefined ? { toolCalls } : {}),
                };
            };
            const requestStreamWithModes = async (url, tokenLimit, sink) => {
                let lastError;
                for (const spec of streamSpecs) {
                    let emitted = false;
                    const trackingSink = chunk => {
                        emitted = true;
                        sink(chunk);
                    };
                    try {
                        const payload = await streamOnce(url, spec, tokenLimit, trackingSink);
                        usageAcc = collectUsage(usageAcc, payload.usage);
                        return payload;
                    }
                    catch (error) {
                        // 仅在错误明确指向 stream_options / response_format / 思考参数不被支持时降级并缓存
                        if (isParameterUnsupportedError(error)) {
                            lastError = error;
                            if (ctx.capabilityCache) {
                                if (spec.includeStreamOptions && /stream_options/i.test(error instanceof Error ? error.message : '')) {
                                    ctx.capabilityCache.set(prepared.cacheKey, { supportsStreamOptions: false });
                                }
                                else if (spec.mode === 'full_schema' || spec.mode === 'json_schema') {
                                    ctx.capabilityCache.set(prepared.cacheKey, { supportsJsonSchema: false });
                                }
                                else if (spec.mode === 'full' || spec.mode === 'json') {
                                    ctx.capabilityCache.set(prepared.cacheKey, { supportsJsonObject: false });
                                }
                                else if (spec.mode === 'thinking') {
                                    ctx.capabilityCache.set(prepared.cacheKey, { supportsThinkingParam: false });
                                }
                            }
                            if (emitted)
                                sink({ reset: true });
                            continue;
                        }
                        throw mergeErrorUsage(error, usageAcc);
                    }
                }
                throw mergeErrorUsage(lastError, usageAcc);
            };
            const primaryUrl = primaryUrlOf(baseUrl);
            const fallbackUrl = fallbackUrlOf(baseUrl);
            let payload;
            let usedUrl = primaryUrl;
            try {
                payload = await requestStreamWithModes(primaryUrl, maxTokens, onChunk);
            }
            catch (error) {
                if (isModelCallError(error) && error.httpStatus === 404 && fallbackUrl) {
                    usedUrl = fallbackUrl;
                    payload = await requestStreamWithModes(fallbackUrl, maxTokens, onChunk);
                }
                else {
                    throw error;
                }
            }
            const canExpand = maxTokens !== undefined && maxTokens < 8192;
            if (canExpand && !payload.toolCalls) {
                const emptyTruncated = !payload.content.trim() && payload.finishReason === 'length';
                const jsonTruncated = jsonMode &&
                    payload.content.trim().length > 0 &&
                    payload.finishReason === 'length' &&
                    !extractJson(payload.content).ok;
                if (emptyTruncated || jsonTruncated) {
                    onChunk({ reset: true });
                    payload = await requestStreamWithModes(usedUrl, emptyTruncated ? Math.min(8192, maxTokens * 4) : Math.min(8192, maxTokens * 2), onChunk);
                }
            }
            if (!payload.content.trim() && !payload.toolCalls?.length) {
                throw new ModelCallError('EMPTY_RESPONSE', `外部模型「${provider.name ?? provider.id}」返回为空（${model}）`, {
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
//# sourceMappingURL=openai-compatible.js.map