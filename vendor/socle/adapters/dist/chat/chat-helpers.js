import { ModelCallError, assertChatInput, clipText, messageOf, parseRetryAfterMs, } from '@socle/core';
export { assertChatInput, messageOf, parseRetryAfterMs };
/** 默认系统提示词注入：仅当输入没有 system 消息时前置，不覆盖调用方显式 system */
export function applySystemPrompt(messages, systemPrompt) {
    if (!systemPrompt || !systemPrompt.trim())
        return messages;
    if (messages.some(message => message.role === 'system'))
        return messages;
    return [{ role: 'system', content: systemPrompt }, ...messages];
}
/** 文本内容抽取：兼容字符串与数组分段（部分 OpenAI 兼容网关返回 content: [{ type, text }]） */
export function extractTextContent(content) {
    if (typeof content === 'string')
        return content;
    if (!Array.isArray(content))
        return '';
    const parts = [];
    for (const part of content) {
        if (typeof part === 'string') {
            parts.push(part);
            continue;
        }
        if (part && typeof part === 'object') {
            const record = part;
            for (const key of ['text', 'content']) {
                const value = record[key];
                if (typeof value === 'string') {
                    parts.push(value);
                    break;
                }
            }
        }
    }
    return parts.join('');
}
/** 抽平消息内容中的文本部分（tool 消息与 OpenAI tool 结果只接受字符串） */
export function flattenMessageText(content) {
    if (typeof content === 'string')
        return content;
    return content
        .filter((part) => part.type === 'text')
        .map(part => part.text)
        .join('\n');
}
/** 内核消息 → OpenAI 兼容 / Workers AI 的 messages 形状（图片转 image_url、PDF 文件转 file part，assistant toolCalls 转 tool_calls） */
export function toOpenAiMessages(messages) {
    return messages.map(message => {
        if (message.role === 'tool') {
            return {
                role: 'tool',
                content: flattenMessageText(message.content),
                ...(message.toolCallId ? { tool_call_id: message.toolCallId } : {}),
                ...(message.name ? { name: message.name } : {}),
            };
        }
        const toolCalls = message.toolCalls?.length
            ? message.toolCalls.map(call => ({
                id: call.id,
                type: 'function',
                function: { name: call.name, arguments: call.arguments },
            }))
            : undefined;
        if (typeof message.content === 'string') {
            return {
                role: message.role,
                content: toolCalls && !message.content ? null : message.content,
                ...(toolCalls ? { tool_calls: toolCalls } : {}),
            };
        }
        const parts = message.content.map(part => {
            if (part.type === 'text')
                return { type: 'text', text: part.text };
            if (part.type === 'file') {
                // OpenAI Chat Completions 的 PDF 原生输入：file_data 为 base64 data URL
                if (!/^data:application\/pdf;base64,/i.test(part.dataUrl)) {
                    throw new ModelCallError('INVALID_INPUT', 'chat 文件附件仅支持 base64 PDF data URL', { retryable: false });
                }
                return {
                    type: 'file',
                    file: {
                        filename: part.filename ?? 'document.pdf',
                        file_data: part.dataUrl,
                    },
                };
            }
            return {
                type: 'image_url',
                image_url: {
                    url: part.dataUrl,
                    ...(part.detail !== undefined ? { detail: part.detail } : {}),
                },
            };
        });
        return {
            role: message.role,
            content: parts,
            ...(toolCalls ? { tool_calls: toolCalls } : {}),
        };
    });
}
/** 内核工具定义 → OpenAI 兼容 / Workers AI 的 tools 数组 */
export function toOpenAiTools(tools) {
    return tools.map(tool => ({
        type: 'function',
        function: {
            name: tool.name,
            ...(tool.description !== undefined ? { description: tool.description } : {}),
            parameters: tool.parameters ?? { type: 'object', properties: {} },
        },
    }));
}
export function toOpenAiToolChoice(choice) {
    if (choice === 'auto')
        return 'auto';
    if (choice === 'none')
        return 'none';
    if (choice === 'required')
        return 'required';
    return undefined;
}
/** 解析 OpenAI 兼容 / Workers AI 响应中的 tool_calls 数组 */
export function readOpenAiToolCalls(raw) {
    if (!Array.isArray(raw))
        return undefined;
    const calls = [];
    raw.forEach((item, index) => {
        if (!item || typeof item !== 'object')
            return;
        const record = item;
        const fn = record.function && typeof record.function === 'object'
            ? record.function
            : record;
        const name = typeof fn.name === 'string' ? fn.name : '';
        if (!name)
            return;
        const rawArgs = fn.arguments;
        const args = typeof rawArgs === 'string'
            ? rawArgs
            : rawArgs === undefined || rawArgs === null
                ? ''
                : JSON.stringify(rawArgs);
        const id = typeof record.id === 'string' && record.id ? record.id : `call_${index}`;
        calls.push({ id, name, arguments: args });
    });
    return calls.length > 0 ? calls : undefined;
}
/**
 * 判断 HTTP 400/422 错误是否源于扩展参数不被支持（而非上下文超长、非法图片、内容拦截等业务错误）。
 * 仅在参数不兼容时降级请求模式，避免无意义的 400 请求风暴。
 */
export function isParameterUnsupportedError(error) {
    if (!(error instanceof ModelCallError))
        return false;
    if (error.httpStatus !== 400 && error.httpStatus !== 422)
        return false;
    const msg = error.message.toLowerCase();
    if (/context.{0,12}(length|window|exceed|limit)|maximum context|too many tokens|prompt is too long|content.?filter|safety|moderation|invalid.{0,10}image/.test(msg)) {
        return false;
    }
    return /unsupported|unknown|unrecognized|not allowed|invalid parameter|extra_forbidden|additional propert|response_format|json_schema|json_object|json mode|stream_options|chat_template|enable_thinking|reasoning_effort|thinking/.test(msg);
}
/** OpenAI 兼容 HTTP 错误分类：429 限流 / 5xx 服务端 / 401·403 鉴权 / 400·422 请求错误 */
export function createOpenAiHttpError(status, body, retryAfterMs) {
    const detail = extractProviderErrorDetail(body);
    const message = `外部 AI HTTP ${status}${detail ? `: ${detail}` : ''}`;
    const common = { httpStatus: status };
    if (status === 429) {
        return new ModelCallError('RATE_LIMIT', message, { ...common, retryable: true, retryAfterMs });
    }
    if (status >= 500)
        return new ModelCallError('SERVER', message, { ...common, retryable: true });
    if (status === 401 || status === 403)
        return new ModelCallError('AUTH', message, { ...common, retryable: false });
    if (status === 400 || status === 422)
        return new ModelCallError('HTTP', message, { ...common, retryable: false });
    return new ModelCallError('HTTP', message, { ...common, retryable: false });
}
/**
 * 把模型/供应商级思考参数注入请求体。
 * 支持三种厂商约定：boolean（enable_thinking: true/false）、string（reasoning_effort: 'medium'）、
 * object（thinking: { type: 'enabled' }，或 nestedKey 指定的嵌套键）。
 */
export function applyThinkingParam(body, param, enabled) {
    const raw = enabled ? (param.enabledValue ?? true) : (param.disabledValue ?? false);
    if (param.format === 'boolean') {
        const flag = typeof raw === 'boolean' ? raw : raw === 'true' || raw === '1';
        body[param.paramName] = flag;
        return;
    }
    if (param.format === 'string') {
        body[param.paramName] = String(raw);
        return;
    }
    const value = typeof raw === 'boolean' ? raw : String(raw);
    body[param.paramName] = param.nestedKey ? { [param.nestedKey]: value } : value;
}
export function firstNonEmptyString(...values) {
    for (const value of values) {
        if (typeof value === 'string' && value.trim())
            return value;
    }
    return undefined;
}
/** 兼容 OpenAI / Anthropic / Gemini 用量字段，保留缓存与推理 token 细分 */
export function normalizeUsage(usage) {
    if (!usage || typeof usage !== 'object')
        return undefined;
    const record = usage;
    const readNumber = (...keys) => {
        for (const key of keys) {
            const value = record[key];
            if (typeof value === 'number' && Number.isFinite(value))
                return value;
        }
        return undefined;
    };
    const readNested = (parentKey, childKey) => {
        const nested = record[parentKey];
        if (!nested || typeof nested !== 'object')
            return undefined;
        const value = nested[childKey];
        return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    };
    const input = readNumber('prompt_tokens', 'input_tokens', 'promptTokens', 'inputTokens', 'promptTokenCount');
    const output = readNumber('completion_tokens', 'output_tokens', 'completionTokens', 'outputTokens', 'candidatesTokenCount');
    const cached = readNested('prompt_tokens_details', 'cached_tokens') ??
        readNumber('cache_read_input_tokens', 'cachedContentTokenCount', 'cachedInputTokens');
    const cacheCreation = readNumber('cache_creation_input_tokens', 'cacheCreationTokens');
    const reasoning = readNested('completion_tokens_details', 'reasoning_tokens') ??
        readNumber('thoughtsTokenCount', 'reasoningTokens');
    const total = readNumber('total_tokens', 'totalTokenCount', 'totalTokens');
    if (input === undefined && output === undefined && total === undefined)
        return undefined;
    return {
        inputTokens: input ?? 0,
        outputTokens: output ?? 0,
        ...(cached !== undefined ? { cachedInputTokens: cached } : {}),
        ...(cacheCreation !== undefined ? { cacheCreationTokens: cacheCreation } : {}),
        ...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}),
        ...(total !== undefined ? { totalTokens: total } : {}),
    };
}
export function collectUsage(accumulator, usage) {
    if (!usage)
        return accumulator;
    if (!accumulator)
        return { ...usage };
    accumulator.inputTokens += usage.inputTokens;
    accumulator.outputTokens += usage.outputTokens;
    if (usage.cachedInputTokens !== undefined) {
        accumulator.cachedInputTokens = (accumulator.cachedInputTokens ?? 0) + usage.cachedInputTokens;
    }
    if (usage.cacheCreationTokens !== undefined) {
        accumulator.cacheCreationTokens = (accumulator.cacheCreationTokens ?? 0) + usage.cacheCreationTokens;
    }
    if (usage.reasoningTokens !== undefined) {
        accumulator.reasoningTokens = (accumulator.reasoningTokens ?? 0) + usage.reasoningTokens;
    }
    if (usage.totalTokens !== undefined) {
        accumulator.totalTokens = (accumulator.totalTokens ?? 0) + usage.totalTokens;
    }
    return accumulator;
}
/** 错误已带本次调用用量时再叠加之前的用量，保证扩容 / 模式重试后的总用量不丢 */
export function mergeErrorUsage(error, extra) {
    if (!extra || !(error instanceof ModelCallError))
        return error;
    const existing = error.usage;
    const merged = existing
        ? {
            inputTokens: existing.inputTokens + extra.inputTokens,
            outputTokens: existing.outputTokens + extra.outputTokens,
        }
        : { ...extra };
    return new ModelCallError(error.code, error.message, {
        retryable: error.retryable,
        httpStatus: error.httpStatus,
        retryAfterMs: error.retryAfterMs,
        usage: merged,
        cause: error,
    });
}
const ERROR_MESSAGE_FIELDS = ['title', 'detail', 'message'];
const GENERIC_UPSTREAM_MESSAGE = /^(provider returned error|upstream error|internal server error|unknown error|error)$/i;
function stripMarkup(text) {
    return text
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ');
}
function parseJsonLoose(text) {
    try {
        return JSON.parse(text);
    }
    catch {
        return undefined;
    }
}
function decodeEscaped(raw) {
    try {
        const parsed = JSON.parse(`"${raw}"`);
        if (typeof parsed === 'string')
            return parsed;
    }
    catch {
        // 非法转义序列按原样保留
    }
    return raw.replace(/\\"/g, '"');
}
/** 上游原文（如 OpenRouter 的 metadata.raw）常被截断或拼接成非严格 JSON，只能按字段名兜底提取 */
function extractLooseFields(text) {
    const values = [];
    for (const field of ERROR_MESSAGE_FIELDS) {
        const match = new RegExp(`"${field}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(text);
        const value = match?.[1];
        if (value)
            values.push(decodeEscaped(value));
    }
    return values;
}
function collectErrorPartsFromValue(value, depth, parts) {
    if (depth > 4 || value === null || value === undefined)
        return;
    if (typeof value === 'string') {
        const text = value.trim();
        if (!text)
            return;
        const parsed = parseJsonLoose(text);
        if (parsed !== undefined && parsed !== null && typeof parsed === 'object') {
            collectErrorPartsFromValue(parsed, depth + 1, parts);
            return;
        }
        const loose = extractLooseFields(text);
        if (loose.length > 0) {
            parts.push(...loose);
            return;
        }
        parts.push(text);
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value.slice(0, 3))
            collectErrorPartsFromValue(item, depth + 1, parts);
        return;
    }
    if (typeof value !== 'object')
        return;
    const record = value;
    const error = record.error;
    if (typeof error === 'string') {
        collectErrorPartsFromValue(error, depth + 1, parts);
    }
    else if (error && typeof error === 'object' && !Array.isArray(error)) {
        const errorRecord = error;
        collectErrorPartsFromValue(errorRecord.message, depth + 1, parts);
        collectErrorPartsFromValue(errorRecord.detail, depth + 1, parts);
        const metadata = errorRecord.metadata;
        if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
            collectErrorPartsFromValue(metadata.raw, depth + 1, parts);
        }
    }
    else if (Array.isArray(error)) {
        for (const item of error.slice(0, 3))
            collectErrorPartsFromValue(item, depth + 1, parts);
    }
    for (const field of ERROR_MESSAGE_FIELDS)
        collectErrorPartsFromValue(record[field], depth + 1, parts);
}
/**
 * 从上游 HTTP 错误正文中提取可读摘要：兼容 OpenAI / OpenRouter / Anthropic 的嵌套 error JSON、
 * 非严格 JSON 的 metadata.raw 与 HTML 网关错误页，避免把整段原始响应塞进错误消息。
 */
export function extractProviderErrorDetail(body, limit = 200) {
    const trimmed = body.trim();
    if (!trimmed)
        return '';
    const parsed = parseJsonLoose(trimmed);
    const parts = [];
    if (parsed !== undefined) {
        collectErrorPartsFromValue(parsed, 0, parts);
    }
    else {
        const loose = extractLooseFields(trimmed);
        if (loose.length > 0)
            parts.push(...loose);
        else
            parts.push(stripMarkup(trimmed.slice(0, 2000)));
    }
    const unique = parts
        .map(part => part.trim())
        .filter((part, index, list) => part.length > 0 && list.indexOf(part) === index);
    const meaningful = unique.length > 1 ? unique.filter(part => !GENERIC_UPSTREAM_MESSAGE.test(part)) : unique;
    if (meaningful.length === 0)
        return clipText(trimmed.slice(0, 2000), limit);
    return clipText(meaningful.join(' · '), limit);
}
/** fetch/底层异常 → ModelCallError：信号中止判 ABORTED，其余按网络瞬时错误（可重试） */
export function classifyTransportError(error, signal) {
    if (error instanceof ModelCallError)
        return error;
    if (signal.aborted)
        return new ModelCallError('ABORTED', '模型请求已中止', { retryable: false, cause: error });
    return new ModelCallError('NETWORK', `模型请求失败：${messageOf(error)}`, { retryable: true, cause: error });
}
/** 与 AbortSignal 竞速：binding 类调用（如 Workers AI）不支持 signal 时靠它及时响应取消/超时 */
export function raceWithSignal(promise, signal) {
    if (signal.aborted) {
        return Promise.reject(new ModelCallError('ABORTED', '模型请求已中止', { retryable: false }));
    }
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(new ModelCallError('ABORTED', '模型请求已中止', { retryable: false }));
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(value => {
            signal.removeEventListener('abort', onAbort);
            resolve(value);
        }, error => {
            signal.removeEventListener('abort', onAbort);
            reject(error);
        });
    });
}
//# sourceMappingURL=chat-helpers.js.map