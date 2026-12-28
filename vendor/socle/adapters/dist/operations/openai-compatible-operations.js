import { ModelCallError, } from '@socle/core';
import { collectUsage, normalizeUsage } from '../chat/chat-helpers.js';
import { normalizeEmbedInput, openAiHeaders, parseBase64DataUrl, postOpenAi, readOpenAiJsonResponse, resolveOpenAiTarget, sniffImageMime, toImageDataUrl, withV1Fallback, } from './operation-helpers.js';
function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
/** OpenAI 兼容 `/embeddings` driver：支持自动分批、向量顺序还原与用量累计 */
export function createOpenAiCompatibleEmbedDriver(options = {}) {
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const maxBatchSize = Math.max(1, options.maxBatchSize ?? 64);
    return {
        operation: 'embed',
        providerKind: 'external',
        async invoke(input, ctx) {
            const target = resolveOpenAiTarget(ctx);
            const textInput = normalizeEmbedInput(input);
            const headers = openAiHeaders(target, { contentType: 'application/json' });
            const items = Array.isArray(textInput) ? textInput : [textInput];
            const allEmbeddings = [];
            let usageAcc;
            for (let start = 0; start < items.length; start += maxBatchSize) {
                const slice = items.slice(start, start + maxBatchSize);
                const batchInput = Array.isArray(textInput) ? slice : slice[0];
                const body = JSON.stringify({ model: target.model, input: batchInput });
                const payload = await withV1Fallback(target.baseUrl, '/embeddings', async (url) => {
                    const response = await postOpenAi(fetchImpl, target, url, { headers, body }, ctx);
                    return readOpenAiJsonResponse(response, ctx);
                });
                if (!isRecord(payload)) {
                    throw new ModelCallError('EMPTY_RESPONSE', '外部嵌入模型返回空响应', { retryable: true });
                }
                const rawData = payload.data;
                if (!Array.isArray(rawData) || rawData.length === 0) {
                    throw new ModelCallError('EMPTY_RESPONSE', '外部嵌入模型返回空结果', { retryable: true });
                }
                const indexed = rawData.map((item, position) => {
                    const record = isRecord(item) ? item : undefined;
                    const embedding = record?.embedding;
                    if (!Array.isArray(embedding) ||
                        embedding.length === 0 ||
                        !embedding.every(value => typeof value === 'number' && Number.isFinite(value))) {
                        throw new ModelCallError('INVALID_RESPONSE', '外部嵌入模型返回的 embedding 结构不合法', {
                            retryable: true,
                        });
                    }
                    const index = typeof record?.index === 'number' && Number.isInteger(record.index) ? record.index : position;
                    return { index, embedding: embedding };
                });
                indexed.sort((a, b) => a.index - b.index);
                for (const item of indexed)
                    allEmbeddings.push(item.embedding);
                usageAcc = collectUsage(usageAcc, normalizeUsage(payload.usage));
            }
            const value = {
                embeddings: allEmbeddings,
                model: target.model,
                providerKind: 'external',
                providerId: target.provider.id,
            };
            const result = { value, text: JSON.stringify(allEmbeddings) };
            if (usageAcc)
                result.usage = usageAcc;
            return result;
        },
    };
}
const AUDIO_EXTENSIONS = {
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/wave': 'wav',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mpga': 'mp3',
    'audio/mp4': 'm4a',
    'audio/m4a': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/ogg': 'ogg',
    'audio/webm': 'webm',
    'audio/flac': 'flac',
    'audio/x-flac': 'flac',
};
function audioFilename(mimeType, provided) {
    if (typeof provided === 'string' && provided.trim())
        return provided.trim();
    const subtype = mimeType.split('/')[1]?.replace(/[^a-z0-9]/gi, '').toLowerCase();
    return `audio.${AUDIO_EXTENSIONS[mimeType] ?? (subtype || 'wav')}`;
}
function optionalInputString(value, field) {
    if (value === undefined || value === null)
        return undefined;
    if (typeof value !== 'string') {
        throw new ModelCallError('INVALID_INPUT', `${field} 必须是字符串`, { retryable: false });
    }
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
}
function readTranscription(payload) {
    if (!isRecord(payload)) {
        throw new ModelCallError('EMPTY_RESPONSE', '外部转写模型返回空响应', { retryable: true });
    }
    const container = isRecord(payload.result) ? payload.result : payload;
    const text = container.text;
    if (typeof text !== 'string') {
        throw new ModelCallError('EMPTY_RESPONSE', '外部转写模型未返回 text', { retryable: true });
    }
    const language = typeof container.language === 'string' ? container.language : undefined;
    const duration = typeof container.duration === 'number' && Number.isFinite(container.duration)
        ? container.duration
        : typeof container.duration_seconds === 'number' && Number.isFinite(container.duration_seconds)
            ? container.duration_seconds
            : undefined;
    const usage = normalizeUsage(container.usage ?? payload.usage);
    return {
        text,
        ...(language !== undefined ? { language } : {}),
        ...(duration !== undefined ? { durationSeconds: duration } : {}),
        ...(usage ? { usage } : {}),
    };
}
/** OpenAI 兼容 multipart `/audio/transcriptions` driver：data URL → Blob 上传，空转写文本仍视为有效响应 */
export function createOpenAiCompatibleTranscribeDriver(options = {}) {
    const fetchImpl = options.fetch ?? globalThis.fetch;
    return {
        operation: 'transcribe',
        providerKind: 'external',
        async invoke(input, ctx) {
            const target = resolveOpenAiTarget(ctx);
            const record = isRecord(input) ? input : undefined;
            if (!record) {
                throw new ModelCallError('INVALID_INPUT', 'transcribe 输入必须是对象', { retryable: false });
            }
            const parsedAudio = parseBase64DataUrl(record.audio, 'audio', { mimePrefix: 'audio/' });
            const filename = audioFilename(parsedAudio.mimeType, record.filename);
            const language = optionalInputString(record.language, 'language');
            const prompt = optionalInputString(record.prompt, 'prompt');
            // 自定义头由 openAiHeaders 合并；不传 Content-Type，让 fetch 生成 multipart boundary
            const headers = openAiHeaders(target);
            const payload = await withV1Fallback(target.baseUrl, '/audio/transcriptions', async (url) => {
                const form = new FormData();
                // 复制到独立的 ArrayBuffer 视图，满足 BlobPart 类型（SharedArrayBuffer 不兼容）
                const fileBytes = new Uint8Array(parsedAudio.bytes.length);
                fileBytes.set(parsedAudio.bytes);
                form.append('file', new Blob([fileBytes], { type: parsedAudio.mimeType }), filename);
                form.append('model', target.model);
                if (language !== undefined)
                    form.append('language', language);
                if (prompt !== undefined)
                    form.append('prompt', prompt);
                const response = await postOpenAi(fetchImpl, target, url, { headers, body: form }, ctx);
                return readOpenAiJsonResponse(response, ctx);
            });
            const transcription = readTranscription(payload);
            const value = {
                text: transcription.text,
                ...(transcription.language !== undefined ? { language: transcription.language } : {}),
                ...(transcription.durationSeconds !== undefined
                    ? { durationSeconds: transcription.durationSeconds }
                    : {}),
                model: target.model,
                providerKind: 'external',
                providerId: target.provider.id,
            };
            const result = { value, text: transcription.text };
            if (transcription.usage)
                result.usage = transcription.usage;
            return result;
        },
    };
}
function prepareImageInput(input) {
    const record = isRecord(input) ? input : undefined;
    if (!record) {
        throw new ModelCallError('INVALID_INPUT', 'image 输入必须是对象', { retryable: false });
    }
    const prompt = typeof record.prompt === 'string' ? record.prompt.trim() : '';
    if (!prompt) {
        throw new ModelCallError('INVALID_INPUT', 'image 输入需要非空 prompt', { retryable: false });
    }
    let size;
    if (record.size !== undefined) {
        if (typeof record.size !== 'string' || !/^\d+x\d+$/.test(record.size.trim())) {
            throw new ModelCallError('INVALID_INPUT', 'image.size 应为「宽x高」（如 1024x1024）', { retryable: false });
        }
        size = record.size.trim();
    }
    else if (typeof record.width === 'number' &&
        typeof record.height === 'number' &&
        Number.isInteger(record.width) &&
        Number.isInteger(record.height) &&
        record.width > 0 &&
        record.height > 0) {
        size = `${record.width}x${record.height}`;
    }
    return { prompt, ...(size !== undefined ? { size } : {}) };
}
function readGeneratedImages(payload) {
    if (!isRecord(payload)) {
        throw new ModelCallError('EMPTY_RESPONSE', '外部生图模型返回空响应', { retryable: true });
    }
    const raw = payload.data;
    if (!Array.isArray(raw) || raw.length === 0) {
        throw new ModelCallError('EMPTY_RESPONSE', '外部生图模型返回空结果', { retryable: true });
    }
    const images = [];
    for (const item of raw) {
        if (!isRecord(item)) {
            throw new ModelCallError('INVALID_RESPONSE', '外部生图模型返回的图片结构不合法', { retryable: true });
        }
        const url = typeof item.url === 'string' && item.url.trim() ? item.url.trim() : undefined;
        const b64 = typeof item.b64_json === 'string' && item.b64_json.trim() ? item.b64_json.trim() : undefined;
        if (!url && !b64) {
            throw new ModelCallError('INVALID_RESPONSE', '外部生图模型返回的图片缺少 url / b64_json', {
                retryable: true,
            });
        }
        const revisedPrompt = typeof item.revised_prompt === 'string' ? item.revised_prompt : undefined;
        images.push({
            ...(b64 !== undefined ? { dataUrl: toImageDataUrl(b64), mimeType: sniffImageMime(b64) } : {}),
            ...(url !== undefined ? { url } : {}),
            ...(revisedPrompt !== undefined ? { revisedPrompt } : {}),
        });
    }
    const usage = normalizeUsage(payload.usage);
    return { images, ...(usage ? { usage } : {}) };
}
/** OpenAI 兼容 `/images/generations` driver：url / b64_json 归一化为 GeneratedImage */
export function createOpenAiCompatibleImageDriver(options = {}) {
    const fetchImpl = options.fetch ?? globalThis.fetch;
    return {
        operation: 'image',
        providerKind: 'external',
        async invoke(input, ctx) {
            const target = resolveOpenAiTarget(ctx);
            const prepared = prepareImageInput(input);
            const headers = openAiHeaders(target, { contentType: 'application/json' });
            const body = JSON.stringify({
                model: target.model,
                prompt: prepared.prompt,
                ...(prepared.size !== undefined ? { size: prepared.size } : {}),
            });
            const payload = await withV1Fallback(target.baseUrl, '/images/generations', async (url) => {
                const response = await postOpenAi(fetchImpl, target, url, { headers, body }, ctx);
                return readOpenAiJsonResponse(response, ctx);
            });
            const generated = readGeneratedImages(payload);
            const value = {
                images: generated.images,
                model: target.model,
                providerKind: 'external',
                providerId: target.provider.id,
            };
            // 图片可能很大，DriverResult.text 不携带 base64；结构化校验交给专用执行器
            const result = { value, text: '' };
            if (generated.usage)
                result.usage = generated.usage;
            return result;
        },
    };
}
/** OpenAI 兼容 / Cohere / Jina / SiliconFlow `/rerank` driver */
export function createOpenAiCompatibleRerankDriver(options = {}) {
    const fetchImpl = options.fetch ?? globalThis.fetch;
    return {
        operation: 'rerank',
        providerKind: 'external',
        async invoke(input, ctx) {
            const target = resolveOpenAiTarget(ctx);
            const record = isRecord(input) ? input : undefined;
            const query = typeof record?.query === 'string' ? record.query.trim() : '';
            const documents = Array.isArray(record?.documents)
                ? record.documents.filter((doc) => typeof doc === 'string')
                : null;
            if (!query || !documents || documents.length === 0) {
                throw new ModelCallError('INVALID_INPUT', 'rerank 输入需要非空 query 与 documents 数组', { retryable: false });
            }
            const topN = typeof record?.topN === 'number' && Number.isInteger(record.topN) && record.topN > 0
                ? record.topN
                : undefined;
            const headers = openAiHeaders(target, { contentType: 'application/json' });
            const body = JSON.stringify({
                model: target.model,
                query,
                documents,
                ...(topN !== undefined ? { top_n: topN } : {}),
            });
            const payload = await withV1Fallback(target.baseUrl, '/rerank', async (url) => {
                const response = await postOpenAi(fetchImpl, target, url, { headers, body }, ctx);
                return readOpenAiJsonResponse(response, ctx);
            });
            if (!isRecord(payload)) {
                throw new ModelCallError('EMPTY_RESPONSE', '外部重排模型返回空响应', { retryable: true });
            }
            const rawResults = payload.results ?? payload.data;
            if (!Array.isArray(rawResults) || rawResults.length === 0) {
                throw new ModelCallError('EMPTY_RESPONSE', '外部重排模型返回空结果', { retryable: true });
            }
            const results = rawResults
                .map((item, fallbackIndex) => {
                if (!isRecord(item))
                    return null;
                const index = typeof item.index === 'number' && Number.isInteger(item.index) ? item.index : fallbackIndex;
                const score = typeof item.relevance_score === 'number'
                    ? item.relevance_score
                    : typeof item.score === 'number'
                        ? item.score
                        : Number.NaN;
                if (!Number.isFinite(score))
                    return null;
                const docText = typeof item.document === 'string'
                    ? item.document
                    : isRecord(item.document) && typeof item.document.text === 'string'
                        ? item.document.text
                        : documents[index];
                return {
                    index,
                    relevanceScore: score,
                    ...(docText !== undefined ? { document: docText } : {}),
                };
            })
                .filter((item) => item !== null)
                .sort((a, b) => b.relevanceScore - a.relevanceScore);
            const value = {
                results,
                model: target.model,
                providerKind: 'external',
                providerId: target.provider.id,
            };
            const result = { value, text: JSON.stringify(results) };
            const rawUsage = normalizeUsage(payload.usage ?? payload.meta);
            if (rawUsage) {
                // 部分 rerank 网关仅返回 total_tokens，归一化为 inputTokens 供统一计费引擎计算
                result.usage =
                    rawUsage.inputTokens === 0 && (rawUsage.totalTokens ?? 0) > 0
                        ? { ...rawUsage, inputTokens: rawUsage.totalTokens ?? 0 }
                        : rawUsage;
            }
            return result;
        },
    };
}
//# sourceMappingURL=openai-compatible-operations.js.map