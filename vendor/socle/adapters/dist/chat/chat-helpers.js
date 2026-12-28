import { ModelCallError, } from '@socle/core';
const VALID_ROLES = new Set(['system', 'user', 'assistant', 'tool']);
const VALID_TOOL_CHOICES = new Set(['auto', 'none', 'required']);
function normalizeMessageContent(content, path) {
    if (typeof content === 'string')
        return content;
    if (!Array.isArray(content)) {
        throw new ModelCallError('INVALID_INPUT', `${path}.content 必须是字符串或内容数组`, { retryable: false });
    }
    const parts = [];
    for (let index = 0; index < content.length; index += 1) {
        const raw = content[index];
        if (!raw || typeof raw !== 'object') {
            throw new ModelCallError('INVALID_INPUT', `${path}.content[${index}] 必须是对象`, { retryable: false });
        }
        const record = raw;
        if (record.type === 'text') {
            if (typeof record.text !== 'string') {
                throw new ModelCallError('INVALID_INPUT', `${path}.content[${index}].text 必须是字符串`, { retryable: false });
            }
            parts.push({ type: 'text', text: record.text });
            continue;
        }
        if (record.type === 'image') {
            if (typeof record.dataUrl !== 'string' || !/^data:[\w.+-]+\/[\w.+-]+;base64,/i.test(record.dataUrl)) {
                throw new ModelCallError('INVALID_INPUT', `${path}.content[${index}].dataUrl 必须是 base64 data URL`, {
                    retryable: false,
                });
            }
            const detail = record.detail;
            if (detail !== undefined && detail !== 'auto' && detail !== 'low' && detail !== 'high') {
                throw new ModelCallError('INVALID_INPUT', `${path}.content[${index}].detail 仅支持 auto / low / high`, {
                    retryable: false,
                });
            }
            parts.push({
                type: 'image',
                dataUrl: record.dataUrl,
                ...(detail !== undefined ? { detail } : {}),
            });
            continue;
        }
        if (record.type === 'file') {
            if (typeof record.dataUrl !== 'string' || !/^data:application\/pdf;base64,/i.test(record.dataUrl)) {
                throw new ModelCallError('INVALID_INPUT', `${path}.content[${index}].dataUrl 必须是 base64 PDF data URL`, {
                    retryable: false,
                });
            }
            if (record.filename !== undefined && (typeof record.filename !== 'string' || !record.filename.trim())) {
                throw new ModelCallError('INVALID_INPUT', `${path}.content[${index}].filename 必须是非空字符串`, {
                    retryable: false,
                });
            }
            parts.push({
                type: 'file',
                dataUrl: record.dataUrl,
                ...(record.filename !== undefined ? { filename: record.filename } : {}),
            });
            continue;
        }
        throw new ModelCallError('INVALID_INPUT', `${path}.content[${index}].type 仅支持 text、image 或 file`, {
            retryable: false,
        });
    }
    return parts;
}
function normalizeToolCalls(raw, path) {
    if (raw === undefined)
        return undefined;
    if (!Array.isArray(raw)) {
        throw new ModelCallError('INVALID_INPUT', `${path}.toolCalls 必须是数组`, { retryable: false });
    }
    const calls = [];
    raw.forEach((item, index) => {
        if (!item || typeof item !== 'object') {
            throw new ModelCallError('INVALID_INPUT', `${path}.toolCalls[${index}] 必须是对象`, { retryable: false });
        }
        const record = item;
        if (typeof record.id !== 'string' || !record.id.trim()) {
            throw new ModelCallError('INVALID_INPUT', `${path}.toolCalls[${index}].id 必须是非空字符串`, {
                retryable: false,
            });
        }
        if (typeof record.name !== 'string' || !record.name.trim()) {
            throw new ModelCallError('INVALID_INPUT', `${path}.toolCalls[${index}].name 必须是非空字符串`, {
                retryable: false,
            });
        }
        if (typeof record.arguments !== 'string') {
            throw new ModelCallError('INVALID_INPUT', `${path}.toolCalls[${index}].arguments 必须是字符串`, {
                retryable: false,
            });
        }
        calls.push({ id: record.id, name: record.name, arguments: record.arguments });
    });
    return calls;
}
function normalizeTools(raw) {
    if (raw === undefined)
        return undefined;
    if (!Array.isArray(raw)) {
        throw new ModelCallError('INVALID_INPUT', 'chat 输入的 tools 必须是数组', { retryable: false });
    }
    const tools = [];
    raw.forEach((item, index) => {
        if (!item || typeof item !== 'object') {
            throw new ModelCallError('INVALID_INPUT', `tools[${index}] 必须是对象`, { retryable: false });
        }
        const record = item;
        if (typeof record.name !== 'string' || !record.name.trim()) {
            throw new ModelCallError('INVALID_INPUT', `tools[${index}].name 必须是非空字符串`, { retryable: false });
        }
        if (record.description !== undefined && typeof record.description !== 'string') {
            throw new ModelCallError('INVALID_INPUT', `tools[${index}].description 必须是字符串`, { retryable: false });
        }
        if (record.parameters !== undefined &&
            typeof record.parameters !== 'boolean' &&
            (record.parameters === null || typeof record.parameters !== 'object' || Array.isArray(record.parameters))) {
            throw new ModelCallError('INVALID_INPUT', `tools[${index}].parameters 必须是 JSON Schema 对象或布尔值`, {
                retryable: false,
            });
        }
        tools.push({
            name: record.name,
            ...(typeof record.description === 'string' ? { description: record.description } : {}),
            ...(record.parameters !== undefined ? { parameters: record.parameters } : {}),
        });
    });
    return tools;
}
/** 校验 chat 输入（非空 messages，role/content/tools 合法）；不合法抛不可重试的 INVALID_INPUT */
export function assertChatInput(input) {
    const record = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const rawMessages = record.messages;
    if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
        throw new ModelCallError('INVALID_INPUT', 'chat 输入需要非空 messages 数组', { retryable: false });
    }
    const messages = [];
    for (let index = 0; index < rawMessages.length; index += 1) {
        const item = rawMessages[index];
        if (!item || typeof item !== 'object') {
            throw new ModelCallError('INVALID_INPUT', `messages[${index}] 必须是对象`, { retryable: false });
        }
        const messageRecord = item;
        if (typeof messageRecord.role !== 'string' || !VALID_ROLES.has(messageRecord.role)) {
            throw new ModelCallError('INVALID_INPUT', `messages[${index}] 需要 { role: system|user|assistant|tool, content: string | 内容数组 }`, { retryable: false });
        }
        const role = messageRecord.role;
        const toolCalls = normalizeToolCalls(messageRecord.toolCalls, `messages[${index}]`);
        if (role === 'tool' && (typeof messageRecord.toolCallId !== 'string' || !messageRecord.toolCallId.trim())) {
            throw new ModelCallError('INVALID_INPUT', `messages[${index}] 是 tool 消息，需要非空 toolCallId`, {
                retryable: false,
            });
        }
        messages.push({
            role,
            content: normalizeMessageContent(messageRecord.content, `messages[${index}]`),
            ...(toolCalls !== undefined ? { toolCalls } : {}),
            ...(typeof messageRecord.toolCallId === 'string' && messageRecord.toolCallId.trim()
                ? { toolCallId: messageRecord.toolCallId }
                : {}),
            ...(typeof messageRecord.name === 'string' && messageRecord.name.trim() ? { name: messageRecord.name } : {}),
        });
    }
    const tools = normalizeTools(record.tools);
    let toolChoice;
    if (record.toolChoice !== undefined) {
        if (typeof record.toolChoice !== 'string' || !VALID_TOOL_CHOICES.has(record.toolChoice)) {
            throw new ModelCallError('INVALID_INPUT', 'toolChoice 仅支持 auto / none / required', { retryable: false });
        }
        toolChoice = record.toolChoice;
    }
    return {
        messages,
        ...(tools !== undefined ? { tools } : {}),
        ...(toolChoice !== undefined ? { toolChoice } : {}),
    };
}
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
export function parseRetryAfterMs(header) {
    if (!header)
        return undefined;
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0)
        return seconds * 1000;
    const at = Date.parse(header);
    if (!Number.isNaN(at))
        return Math.max(0, at - Date.now());
    return undefined;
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
/** 兼容 OpenAI（prompt_tokens/completion_tokens）与自定义（input_tokens/output_tokens）用量字段 */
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
    const input = readNumber('prompt_tokens', 'input_tokens', 'promptTokens', 'inputTokens');
    const output = readNumber('completion_tokens', 'output_tokens', 'completionTokens', 'outputTokens');
    if (input === undefined && output === undefined)
        return undefined;
    return { inputTokens: input ?? 0, outputTokens: output ?? 0 };
}
export function collectUsage(accumulator, usage) {
    if (!usage)
        return accumulator;
    if (!accumulator)
        return { ...usage };
    accumulator.inputTokens += usage.inputTokens;
    accumulator.outputTokens += usage.outputTokens;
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
export function messageOf(error) {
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
const ERROR_MESSAGE_FIELDS = ['title', 'detail', 'message'];
const GENERIC_UPSTREAM_MESSAGE = /^(provider returned error|upstream error|internal server error|unknown error|error)$/i;
function clipText(text, limit) {
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (normalized.length <= limit)
        return normalized;
    return `${normalized.slice(0, Math.max(0, limit - 1))}…`;
}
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