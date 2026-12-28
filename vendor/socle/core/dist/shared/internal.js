import { ModelCallError } from './errors.js';
const encoder = new TextEncoder();
export function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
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
export function clipText(text, limit) {
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (normalized.length <= limit)
        return normalized;
    return `${normalized.slice(0, Math.max(0, limit - 1))}…`;
}
// ── 安全比较 ────────────────────────────────────────────
export function timingSafeEqualBytes(a, b) {
    if (a.length !== b.length)
        return false;
    let diff = 0;
    for (let index = 0; index < a.length; index += 1) {
        diff |= (a[index] ?? 0) ^ (b[index] ?? 0);
    }
    return diff === 0;
}
export function timingSafeEqualText(left, right) {
    return timingSafeEqualBytes(encoder.encode(left), encoder.encode(right));
}
export async function readLimitedBytes(request, maxBytes) {
    const declared = Number(request.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > maxBytes) {
        return { ok: false, reason: 'too_large' };
    }
    if (!request.body)
        return { ok: true, bytes: new Uint8Array(0) };
    const reader = request.body.getReader();
    const chunks = [];
    let total = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done)
                break;
            if (!value)
                continue;
            total += value.byteLength;
            if (total > maxBytes) {
                await reader.cancel().catch(() => undefined);
                return { ok: false, reason: 'too_large' };
            }
            chunks.push(value);
        }
    }
    catch {
        return { ok: false, reason: 'read_error' };
    }
    finally {
        reader.releaseLock();
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return { ok: true, bytes: out };
}
export async function readLimitedText(request, maxBytes) {
    const result = await readLimitedBytes(request, maxBytes);
    if (!result.ok)
        return result;
    return { ok: true, text: new TextDecoder().decode(result.bytes) };
}
// ── Base64 与 Data URL ──────────────────────────────────
export const BASE64_DATA_URL_RE = /^data:[\w.+-]+\/[\w.+-]+;base64,/i;
export const PDF_DATA_URL_RE = /^data:application\/pdf;base64,/i;
export function bytesToBase64(bytes) {
    let binary = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize));
        binary += String.fromCharCode(...chunk);
    }
    return btoa(binary);
}
export function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
}
/** 解析 base64 data URL；mimePrefix 可限定媒体类型（如 audio/ 或 application/pdf） */
export function parseBase64DataUrl(value, field, options = {}) {
    if (typeof value !== 'string') {
        throw new ModelCallError('INVALID_INPUT', `${field} 必须是 base64 data URL 字符串`, { retryable: false });
    }
    const compact = value.trim().replace(/\s+/g, '');
    const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(compact);
    const mimeType = match?.[1]?.toLowerCase();
    const base64 = match?.[2];
    if (!mimeType || !base64) {
        throw new ModelCallError('INVALID_INPUT', `${field} 必须是 base64 data URL`, { retryable: false });
    }
    if (options.exactMime && mimeType !== options.exactMime.toLowerCase()) {
        throw new ModelCallError('INVALID_INPUT', `${field} 仅支持 ${options.exactMime}`, { retryable: false });
    }
    if (options.mimePrefix && !mimeType.startsWith(options.mimePrefix.toLowerCase())) {
        throw new ModelCallError('INVALID_INPUT', `${field} 需要 ${options.mimePrefix}* 类型的 data URL`, {
            retryable: false,
        });
    }
    let bytes;
    try {
        bytes = base64ToBytes(base64);
    }
    catch (error) {
        throw new ModelCallError('INVALID_INPUT', `${field} 的 base64 数据无效`, { retryable: false, cause: error });
    }
    if (bytes.length === 0) {
        throw new ModelCallError('INVALID_INPUT', `${field} 不能为空`, { retryable: false });
    }
    return { mimeType, base64, bytes };
}
// ── HTTP 辅助 ───────────────────────────────────────────
export function parseRetryAfterMs(header, nowMs = Date.now()) {
    if (!header)
        return undefined;
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0)
        return seconds * 1000;
    const at = Date.parse(header);
    if (!Number.isNaN(at))
        return Math.max(0, at - nowMs);
    return undefined;
}
export function okEnvelope(data, meta) {
    return meta !== undefined ? { ok: true, data, meta } : { ok: true, data };
}
export function errorEnvelope(error) {
    return { ok: false, error };
}
// ── Chat 输入校验（adapters 与 components 共享） ────────
const VALID_ROLES = new Set(['system', 'user', 'assistant', 'tool']);
const VALID_TOOL_CHOICES = new Set(['auto', 'none', 'required']);
export function normalizeChatMessageContent(content, path, options = {}) {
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
            const cacheHint = options.allowCacheHint !== false && record.cacheHint === 'ephemeral' ? 'ephemeral' : undefined;
            parts.push({ type: 'text', text: record.text, ...(cacheHint ? { cacheHint } : {}) });
            continue;
        }
        if (record.type === 'image') {
            if (typeof record.dataUrl !== 'string' || !BASE64_DATA_URL_RE.test(record.dataUrl)) {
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
            if (typeof record.dataUrl !== 'string' || !PDF_DATA_URL_RE.test(record.dataUrl)) {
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
                ...(typeof record.mimeType === 'string' && record.mimeType.trim() ? { mimeType: record.mimeType } : {}),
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
    const record = isPlainObject(input) ? input : {};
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
            content: normalizeChatMessageContent(messageRecord.content, `messages[${index}]`),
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
//# sourceMappingURL=internal.js.map