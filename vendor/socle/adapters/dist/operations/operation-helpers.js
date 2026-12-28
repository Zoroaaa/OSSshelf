import { ModelCallError, isModelCallError, } from '@socle/core';
import { classifyTransportError, createOpenAiHttpError, parseRetryAfterMs, } from '../chat/chat-helpers.js';
/** 校验并解析 external 目标（provider 配置、地址、Key、模型），失败抛不可重试 CONFIG */
export function resolveOpenAiTarget(ctx) {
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
    return {
        provider,
        ...(apiKey !== undefined ? { apiKey } : {}),
        baseUrl: provider.baseUrl.replace(/\/+$/, ''),
        model,
    };
}
/** 组装请求头：自定义头 + Authorization；未传 contentType 时忽略自定义 Content-Type（FormData 由 fetch 生成 boundary） */
export function openAiHeaders(target, options = {}) {
    const headers = {};
    for (const [key, value] of Object.entries(target.provider.headers ?? {})) {
        if (options.contentType === undefined && key.toLowerCase() === 'content-type')
            continue;
        headers[key] = value;
    }
    if (options.contentType !== undefined)
        headers['Content-Type'] = options.contentType;
    if (target.apiKey)
        headers.Authorization = `Bearer ${target.apiKey}`;
    return headers;
}
/** 经节流器发起 POST；网络 / 中止错误按统一口径分类 */
export async function postOpenAi(fetchImpl, target, url, init, ctx) {
    try {
        return await ctx.throttle(() => fetchImpl(url, {
            method: 'POST',
            headers: init.headers,
            body: init.body,
            redirect: 'manual',
            signal: ctx.signal,
        }));
    }
    catch (error) {
        throw classifyTransportError(error, ctx.signal);
    }
}
/** 读取并解析 JSON 响应；非 2xx 转受控 HTTP 错误，非法 JSON 视为可重试 INVALID_RESPONSE */
export async function readOpenAiJsonResponse(response, ctx) {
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
    try {
        return JSON.parse(text);
    }
    catch (error) {
        throw new ModelCallError('INVALID_RESPONSE', '外部模型返回的不是有效 JSON', { retryable: true, cause: error });
    }
}
/** baseUrl 只填域名时，404 回退到 `${baseUrl}/v1${suffix}`（与 chat driver 的 /v1 回退一致） */
export async function withV1Fallback(baseUrl, suffix, call) {
    try {
        return await call(`${baseUrl}${suffix}`);
    }
    catch (error) {
        if (isModelCallError(error) && error.httpStatus === 404 && !baseUrl.endsWith('/v1')) {
            return await call(`${baseUrl}/v1${suffix}`);
        }
        throw error;
    }
}
/** 校验 embed 输入：非空字符串或非空字符串数组 */
export function normalizeEmbedInput(input) {
    const record = input && typeof input === 'object' ? input : undefined;
    const raw = record?.input;
    if (typeof raw === 'string') {
        if (!raw.trim())
            throw new ModelCallError('INVALID_INPUT', 'embed 输入的 input 不能为空字符串', { retryable: false });
        return raw;
    }
    if (Array.isArray(raw) && raw.length > 0 && raw.every(item => typeof item === 'string' && item.trim().length > 0)) {
        return raw;
    }
    throw new ModelCallError('INVALID_INPUT', 'embed 输入需要非空字符串或非空字符串数组 input', { retryable: false });
}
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
/** 解析 base64 data URL；mimePrefix 限定媒体类型（如 audio/） */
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
    if (options.mimePrefix && !mimeType.startsWith(options.mimePrefix)) {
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
export function sniffImageMime(base64) {
    if (base64.startsWith('/9j/'))
        return 'image/jpeg';
    if (base64.startsWith('iVBOR'))
        return 'image/png';
    if (base64.startsWith('UklGR'))
        return 'image/webp';
    if (base64.startsWith('R0lGOD'))
        return 'image/gif';
    return 'image/png';
}
/** base64 / data URL → data URL；嗅探常见图片魔数，非 base64 原样视作 data URL */
export function toImageDataUrl(base64, mimeType) {
    const clean = base64.trim();
    if (clean.startsWith('data:'))
        return clean;
    return `data:${mimeType ?? sniffImageMime(clean)};base64,${clean}`;
}
//# sourceMappingURL=operation-helpers.js.map