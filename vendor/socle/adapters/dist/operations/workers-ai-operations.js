import { ModelCallError, isModelCallError, } from '@socle/core';
import { classifyTransportError, messageOf, normalizeUsage, raceWithSignal, } from '../chat/chat-helpers.js';
import { bytesToBase64, normalizeEmbedInput, parseBase64DataUrl, sniffImageMime, toImageDataUrl, } from './operation-helpers.js';
import { createWorkersHttpError } from '../chat/workers-ai.js';
function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function resolveWorkersTarget(options, ctx) {
    const binding = typeof options.binding === 'function' ? options.binding() : options.binding;
    if (!binding)
        throw new ModelCallError('CONFIG', 'Workers AI 绑定未配置', { retryable: false });
    const model = ctx.model;
    if (!model)
        throw new ModelCallError('CONFIG', '未指定 Workers AI 模型', { retryable: false });
    return { binding, model };
}
async function runWorkersBinding(binding, model, inputs, ctx) {
    try {
        return await raceWithSignal(ctx.throttle(() => binding.run(model, inputs)), ctx.signal);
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
}
/** Workers AI binding 可能直接返回 Response（远程绑定 / 部分模型）；统一解析 JSON 或抛 HTTP 错误 */
async function readWorkersJson(response, ctx) {
    if (!(response instanceof Response)) {
        if (typeof response === 'string') {
            const trimmed = response.trim();
            if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
                try {
                    return JSON.parse(trimmed);
                }
                catch {
                    return response;
                }
            }
        }
        return response;
    }
    let text = '';
    try {
        text = await response.text();
    }
    catch (error) {
        throw classifyTransportError(error, ctx.signal);
    }
    if (!response.ok)
        throw createWorkersHttpError(response.status, text);
    try {
        return JSON.parse(text);
    }
    catch (error) {
        throw new ModelCallError('INVALID_RESPONSE', 'Workers AI 返回的不是有效 JSON', {
            retryable: true,
            cause: error,
        });
    }
}
/** Workers AI 嵌入 driver：`{ text }` 输入，兼容 `data` 的二维数组 / 单条扁平向量与 `result` 包裹 */
export function createWorkersAiEmbedDriver(options) {
    return {
        operation: 'embed',
        providerKind: 'workers',
        async invoke(input, ctx) {
            const { binding, model } = resolveWorkersTarget(options, ctx);
            const textInput = normalizeEmbedInput(input);
            const expected = Array.isArray(textInput) ? textInput.length : 1;
            const rawResponse = await runWorkersBinding(binding, model, { text: textInput }, ctx);
            const response = await readWorkersJson(rawResponse, ctx);
            if (!isRecord(response)) {
                throw new ModelCallError('EMPTY_RESPONSE', 'Workers AI 嵌入模型返回空响应', { retryable: true });
            }
            const container = isRecord(response.result) ? response.result : response;
            const raw = container.data ?? container.embeddings;
            if (!Array.isArray(raw) || raw.length === 0) {
                throw new ModelCallError('EMPTY_RESPONSE', 'Workers AI 嵌入模型返回空结果', { retryable: true });
            }
            let embeddings;
            if (raw.every(item => typeof item === 'number' && Number.isFinite(item))) {
                embeddings = [raw];
            }
            else if (raw.every(item => Array.isArray(item))) {
                embeddings = raw.map(item => {
                    if (item.length === 0 ||
                        !item.every(value => typeof value === 'number' && Number.isFinite(value))) {
                        throw new ModelCallError('INVALID_RESPONSE', 'Workers AI 嵌入模型返回的向量结构不合法', {
                            retryable: true,
                        });
                    }
                    return item;
                });
            }
            else {
                throw new ModelCallError('INVALID_RESPONSE', 'Workers AI 嵌入模型返回的向量结构不合法', {
                    retryable: true,
                });
            }
            if (embeddings.length !== expected) {
                throw new ModelCallError('INVALID_RESPONSE', `Workers AI 嵌入模型返回 ${embeddings.length} 条向量，期望 ${expected} 条`, { retryable: true });
            }
            const value = { embeddings, model, providerKind: 'workers' };
            const result = { value, text: JSON.stringify(embeddings) };
            const usage = normalizeUsage(container.usage ?? response.usage);
            if (usage)
                result.usage = usage;
            return result;
        },
    };
}
function readWorkersTranscript(response) {
    if (typeof response === 'string')
        return { text: response };
    if (!isRecord(response)) {
        throw new ModelCallError('EMPTY_RESPONSE', 'Workers AI 转写模型返回空响应', { retryable: true });
    }
    const container = isRecord(response.result) ? response.result : response;
    let text;
    if (typeof container.text === 'string')
        text = container.text;
    else if (isRecord(container.data) && typeof container.data.text === 'string')
        text = container.data.text;
    if (text === undefined) {
        throw new ModelCallError('EMPTY_RESPONSE', 'Workers AI 转写模型未返回 text', { retryable: true });
    }
    const language = typeof container.language === 'string' ? container.language : undefined;
    const duration = typeof container.duration === 'number' && Number.isFinite(container.duration)
        ? container.duration
        : typeof container.duration_seconds === 'number' && Number.isFinite(container.duration_seconds)
            ? container.duration_seconds
            : undefined;
    const usage = normalizeUsage(container.usage ?? response.usage);
    return {
        text,
        ...(language !== undefined ? { language } : {}),
        ...(duration !== undefined ? { durationSeconds: duration } : {}),
        ...(usage ? { usage } : {}),
    };
}
/** Workers AI 音频转写 driver：data URL → base64 音频与可选 language / prompt，空文本视为合法转写结果 */
export function createWorkersAiTranscribeDriver(options) {
    return {
        operation: 'transcribe',
        providerKind: 'workers',
        async invoke(input, ctx) {
            const { binding, model } = resolveWorkersTarget(options, ctx);
            const record = isRecord(input) ? input : undefined;
            if (!record) {
                throw new ModelCallError('INVALID_INPUT', 'transcribe 输入必须是对象', { retryable: false });
            }
            const parsedAudio = parseBase64DataUrl(record.audio, 'audio', { mimePrefix: 'audio/' });
            const body = { audio: parsedAudio.base64 };
            if (record.language !== undefined) {
                if (typeof record.language !== 'string') {
                    throw new ModelCallError('INVALID_INPUT', 'language 必须是字符串', { retryable: false });
                }
                if (record.language.trim())
                    body.language = record.language.trim();
            }
            if (record.prompt !== undefined) {
                if (typeof record.prompt !== 'string') {
                    throw new ModelCallError('INVALID_INPUT', 'prompt 必须是字符串', { retryable: false });
                }
                if (record.prompt.trim())
                    body.prompt = record.prompt.trim();
            }
            const rawResponse = await runWorkersBinding(binding, model, body, ctx);
            const response = await readWorkersJson(rawResponse, ctx);
            const transcription = readWorkersTranscript(response);
            const value = {
                text: transcription.text,
                ...(transcription.language !== undefined ? { language: transcription.language } : {}),
                ...(transcription.durationSeconds !== undefined
                    ? { durationSeconds: transcription.durationSeconds }
                    : {}),
                model,
                providerKind: 'workers',
            };
            const result = { value, text: transcription.text };
            if (transcription.usage)
                result.usage = transcription.usage;
            return result;
        },
    };
}
function optionalPositiveInt(record, key) {
    const value = record[key];
    if (value === undefined || value === null)
        return undefined;
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        throw new ModelCallError('INVALID_INPUT', `image.${key} 必须是正整数`, { retryable: false });
    }
    return value;
}
function prepareWorkersImageInput(input) {
    const record = isRecord(input) ? input : undefined;
    if (!record) {
        throw new ModelCallError('INVALID_INPUT', 'image 输入必须是对象', { retryable: false });
    }
    const prompt = typeof record.prompt === 'string' ? record.prompt.trim() : '';
    if (!prompt) {
        throw new ModelCallError('INVALID_INPUT', 'image 输入需要非空 prompt', { retryable: false });
    }
    const body = { prompt };
    if (record.negativePrompt !== undefined) {
        if (typeof record.negativePrompt !== 'string') {
            throw new ModelCallError('INVALID_INPUT', 'image.negativePrompt 必须是字符串', { retryable: false });
        }
        if (record.negativePrompt.trim())
            body.negative_prompt = record.negativePrompt.trim();
    }
    const width = optionalPositiveInt(record, 'width');
    if (width !== undefined)
        body.width = width;
    const height = optionalPositiveInt(record, 'height');
    if (height !== undefined)
        body.height = height;
    const steps = optionalPositiveInt(record, 'steps');
    if (steps !== undefined)
        body.steps = steps;
    if (record.seed !== undefined && record.seed !== null) {
        if (typeof record.seed !== 'number' || !Number.isInteger(record.seed) || record.seed < 0) {
            throw new ModelCallError('INVALID_INPUT', 'image.seed 必须是非负整数', { retryable: false });
        }
        body.seed = record.seed;
    }
    return body;
}
function isReadableStream(value) {
    return (Boolean(value) &&
        typeof value === 'object' &&
        typeof value.getReader === 'function');
}
async function readStreamBytes(stream, ctx) {
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done)
                break;
            if (value) {
                chunks.push(value);
                total += value.length;
            }
        }
    }
    catch (error) {
        throw classifyTransportError(error, ctx.signal);
    }
    finally {
        reader.releaseLock();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
    }
    return bytes;
}
function createImageCollector() {
    const images = [];
    const pushBase64 = (value, mimeHint) => {
        const clean = value.trim();
        if (!clean)
            return;
        if (clean.startsWith('data:image/')) {
            const semi = clean.indexOf(';');
            const mimeType = semi > 5 ? clean.slice(5, semi) : mimeHint;
            images.push({ dataUrl: clean, ...(mimeType ? { mimeType } : {}) });
            return;
        }
        if (/^https?:\/\//i.test(clean)) {
            images.push({ url: clean });
            return;
        }
        const mimeType = mimeHint ?? sniffImageMime(clean);
        images.push({ dataUrl: toImageDataUrl(clean, mimeType), mimeType });
    };
    const pushBytes = (bytes, mimeHint) => {
        if (bytes.length === 0)
            return;
        const base64 = bytesToBase64(bytes);
        const mimeType = mimeHint ?? sniffImageMime(base64);
        images.push({ dataUrl: `data:${mimeType};base64,${base64}`, mimeType });
    };
    return { images, pushBase64, pushBytes };
}
function collectImageValue(value, mimeHint, collector) {
    if (value === undefined || value === null)
        return;
    if (typeof value === 'string') {
        collector.pushBase64(value, mimeHint);
        return;
    }
    if (value instanceof Uint8Array) {
        collector.pushBytes(value, mimeHint);
        return;
    }
    if (value instanceof ArrayBuffer) {
        collector.pushBytes(new Uint8Array(value), mimeHint);
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value)
            collectImageValue(item, mimeHint, collector);
        return;
    }
    if (!isRecord(value))
        return;
    const mime = typeof value.mime_type === 'string'
        ? value.mime_type
        : typeof value.mimeType === 'string'
            ? value.mimeType
            : mimeHint;
    for (const key of ['dataUrl', 'url', 'b64_json', 'image', 'images']) {
        if (value[key] !== undefined)
            collectImageValue(value[key], mime, collector);
    }
}
/** Workers AI 生图 driver：兼容 `{ image: base64 }`、`{ images: [...] }`、Response / 二进制流与 url 结果 */
export function createWorkersAiImageDriver(options) {
    return {
        operation: 'image',
        providerKind: 'workers',
        async invoke(input, ctx) {
            const { binding, model } = resolveWorkersTarget(options, ctx);
            const body = prepareWorkersImageInput(input);
            const collector = createImageCollector();
            let usage;
            const rawResponse = await runWorkersBinding(binding, model, body, ctx);
            if (rawResponse instanceof Response) {
                if (!rawResponse.ok) {
                    let text = '';
                    try {
                        text = await rawResponse.text();
                    }
                    catch (error) {
                        throw classifyTransportError(error, ctx.signal);
                    }
                    throw createWorkersHttpError(rawResponse.status, text);
                }
                const contentType = (rawResponse.headers.get('content-type') ?? '').split(';')[0]?.trim();
                let bytes;
                try {
                    bytes = new Uint8Array(await rawResponse.arrayBuffer());
                }
                catch (error) {
                    throw classifyTransportError(error, ctx.signal);
                }
                collector.pushBytes(bytes, contentType && contentType.startsWith('image/') ? contentType : undefined);
            }
            else if (isReadableStream(rawResponse)) {
                collector.pushBytes(await readStreamBytes(rawResponse, ctx));
            }
            else if (rawResponse instanceof Uint8Array) {
                collector.pushBytes(rawResponse);
            }
            else if (rawResponse instanceof ArrayBuffer) {
                collector.pushBytes(new Uint8Array(rawResponse));
            }
            else {
                const response = await readWorkersJson(rawResponse, ctx);
                if (typeof response === 'string' || Array.isArray(response)) {
                    collectImageValue(response, undefined, collector);
                }
                else if (isRecord(response)) {
                    const container = isRecord(response.result) ? response.result : response;
                    usage = normalizeUsage(container.usage ?? response.usage);
                    collectImageValue(container, undefined, collector);
                }
            }
            if (collector.images.length === 0) {
                throw new ModelCallError('EMPTY_RESPONSE', `Workers AI 模型「${model}」未返回图片`, { retryable: true });
            }
            const value = {
                images: collector.images,
                model,
                providerKind: 'workers',
            };
            const result = { value, text: '' };
            if (usage)
                result.usage = usage;
            return result;
        },
    };
}
/** Workers AI 重排 driver（兼容 bge-reranker 系列 `{ query, contexts }` 与结果数组） */
export function createWorkersAiRerankDriver(options) {
    return {
        operation: 'rerank',
        providerKind: 'workers',
        async invoke(input, ctx) {
            const { binding, model } = resolveWorkersTarget(options, ctx);
            const record = isRecord(input) ? input : undefined;
            const query = typeof record?.query === 'string' ? record.query.trim() : '';
            const documents = Array.isArray(record?.documents)
                ? record.documents.filter((doc) => typeof doc === 'string')
                : null;
            if (!query || !documents || documents.length === 0) {
                throw new ModelCallError('INVALID_INPUT', 'rerank 输入需要非空 query 与 documents 数组', { retryable: false });
            }
            const rawResponse = await runWorkersBinding(binding, model, {
                query,
                contexts: documents.map(text => ({ text })),
                ...(typeof record?.topN === 'number' && Number.isInteger(record.topN) && record.topN > 0
                    ? { top_k: record.topN }
                    : {}),
            }, ctx);
            const response = await readWorkersJson(rawResponse, ctx);
            const container = isRecord(response) && isRecord(response.result) ? response.result : response;
            const rawList = isRecord(container) ? container.response ?? container.results ?? container.data : container;
            if (!Array.isArray(rawList) || rawList.length === 0) {
                throw new ModelCallError('EMPTY_RESPONSE', 'Workers AI 重排模型返回空结果', { retryable: true });
            }
            const results = rawList
                .map((item, fallbackIndex) => {
                if (!isRecord(item))
                    return null;
                const index = typeof item.id === 'number' && Number.isInteger(item.id)
                    ? item.id
                    : typeof item.index === 'number' && Number.isInteger(item.index)
                        ? item.index
                        : fallbackIndex;
                const score = typeof item.score === 'number'
                    ? item.score
                    : typeof item.relevance_score === 'number'
                        ? item.relevance_score
                        : Number.NaN;
                if (!Number.isFinite(score))
                    return null;
                const docText = documents[index];
                return {
                    index,
                    relevanceScore: score,
                    ...(docText !== undefined ? { document: docText } : {}),
                };
            })
                .filter((item) => item !== null)
                .sort((a, b) => b.relevanceScore - a.relevanceScore);
            const value = { results, model, providerKind: 'workers' };
            const usage = isRecord(response)
                ? normalizeUsage((isRecord(container) ? container.usage : undefined) ?? response.usage)
                : undefined;
            return { value, text: JSON.stringify(results), ...(usage ? { usage } : {}) };
        },
    };
}
//# sourceMappingURL=workers-ai-operations.js.map