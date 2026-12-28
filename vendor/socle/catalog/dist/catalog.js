/**
 * catalog.ts — models.dev 快照查询、能力派生与运行时快照构建
 *
 * 只做纯函数查询与压缩，不做网络请求与存储（运行时快照由宿主持久化后传入）。
 */
import { MODELS_DEV_SNAPSHOT } from './modelsDevCatalog.js';
import { PROVIDER_PRESETS } from './presets.js';
/**
 * 按模型能力推导默认操作：多模态对话（含 vision）优先走 chat，
 * 其次 embedding / rerank / speech_to_text / image_generation；未标注能力按 chat 处理。
 */
export function resolveModelOperation(capabilities) {
    if (capabilities.includes('chat') || capabilities.includes('completion') || capabilities.includes('vision')) {
        return 'chat';
    }
    if (capabilities.includes('embedding'))
        return 'embed';
    if (capabilities.includes('rerank'))
        return 'rerank';
    if (capabilities.includes('speech_to_text'))
        return 'transcribe';
    if (capabilities.includes('image_generation'))
        return 'image';
    return 'chat';
}
export function getModelsDevProvider(providerId) {
    if (!providerId)
        return undefined;
    return MODELS_DEV_SNAPSHOT.providers[providerId];
}
export function lookupModelMetaInProvider(provider, modelId) {
    if (!provider)
        return undefined;
    const exact = provider.models[modelId];
    if (exact)
        return exact;
    const lower = modelId.toLowerCase();
    const foundKey = Object.keys(provider.models).find(key => key.toLowerCase() === lower);
    return foundKey ? provider.models[foundKey] : undefined;
}
export function lookupModelMeta(metadataProviderId, modelId) {
    return lookupModelMetaInProvider(getModelsDevProvider(metadataProviderId), modelId);
}
function isEmbeddingModel(modelId) {
    const lower = modelId.toLowerCase();
    return lower.includes('embed') || lower.includes('embedding');
}
function isRerankModel(modelId) {
    const lower = modelId.toLowerCase();
    return lower.includes('rerank') || lower.includes('bge-reranker');
}
function isTranscribeModel(modelId) {
    const lower = modelId.toLowerCase();
    return /(^|[/:_-])(whisper|asr|transcribe|stt)([/:_.-]|$)/i.test(lower);
}
export function deriveCapabilities(modelId, hints = {}) {
    if (isRerankModel(modelId))
        return ['rerank'];
    if (isEmbeddingModel(modelId))
        return ['embedding'];
    if (isTranscribeModel(modelId))
        return ['speech_to_text'];
    // 输出不是文本的模型（生图/语音/视频）不能被标成对话模型，否则会被误选为聊天模型
    const output = hints.outputModalities ?? [];
    const hasTextOutput = output.length === 0 || output.includes('text');
    if (!hasTextOutput) {
        const capabilities = [];
        if (output.includes('image'))
            capabilities.push('image_generation');
        if (output.includes('audio'))
            capabilities.push('text_to_speech');
        if (output.includes('video'))
            capabilities.push('video_generation');
        return capabilities;
    }
    const capabilities = ['chat', 'completion'];
    if (hints.hasImage)
        capabilities.push('vision');
    if (hints.hasTools)
        capabilities.push('function_calling');
    return capabilities;
}
export function metadataFromProviderMeta(provider, modelId, fallbackInput) {
    const meta = lookupModelMetaInProvider(provider, modelId);
    if (!meta)
        return null;
    return {
        displayName: meta.name,
        contextWindow: meta.limit?.context,
        maxOutputTokens: meta.limit?.output,
        inputModalities: meta.modalities?.input ?? fallbackInput,
        capabilities: deriveCapabilities(modelId, {
            hasImage: meta.attachment === true || (meta.modalities?.input ?? []).includes('image'),
            hasTools: meta.toolCall === true,
            outputModalities: meta.modalities?.output,
        }),
        pricing: meta.cost
            ? {
                input: meta.cost.input,
                output: meta.cost.output,
                reasoning: meta.cost.reasoning,
                cacheRead: meta.cost.cacheRead,
            }
            : undefined,
        supportsThinking: meta.reasoning === true,
        status: meta.status,
        releaseDate: meta.releaseDate,
        source: 'models.dev',
    };
}
export function metadataFromProviderResponse(modelId, raw, fallbackInput) {
    const input = Array.isArray(raw.modalities)
        ? raw.modalities
        : Array.isArray(raw.input_modalities)
            ? raw.input_modalities
            : fallbackInput;
    const contextValue = typeof raw.context_length === 'number'
        ? raw.context_length
        : typeof raw.context_window === 'number'
            ? raw.context_window
            : typeof raw.max_context_length === 'number'
                ? raw.max_context_length
                : undefined;
    const maxOutputValue = typeof raw.max_output_tokens === 'number'
        ? raw.max_output_tokens
        : typeof raw.max_tokens === 'number'
            ? raw.max_tokens
            : undefined;
    const pricingRaw = raw.pricing;
    const pricing = pricingRaw && (typeof pricingRaw.input === 'number' || typeof pricingRaw.output === 'number')
        ? {
            input: typeof pricingRaw.input === 'number' ? pricingRaw.input : undefined,
            output: typeof pricingRaw.output === 'number' ? pricingRaw.output : undefined,
        }
        : undefined;
    const output = Array.isArray(raw.output_modalities)
        ? raw.output_modalities
        : Array.isArray(raw.architecture?.output_modalities)
            ? raw.architecture.output_modalities
            : undefined;
    const capabilities = deriveCapabilities(modelId, {
        hasImage: raw.attachment === true || input.includes('image'),
        hasTools: raw.tool_call === true || raw.supported_tools === true,
        outputModalities: output,
    });
    return {
        displayName: typeof raw.name === 'string' ? raw.name : undefined,
        contextWindow: contextValue,
        maxOutputTokens: maxOutputValue,
        inputModalities: input,
        capabilities,
        pricing,
        supportsThinking: raw.reasoning === true || raw.supports_reasoning === true,
        source: 'provider',
    };
}
export function manualMetadata(modelId, fallbackInput) {
    return {
        inputModalities: fallbackInput,
        capabilities: deriveCapabilities(modelId),
        supportsThinking: false,
        source: 'manual',
    };
}
/** 合并策略：models.dev 快照优先，供应商实时响应补齐缺失字段，最后回落手工元数据 */
export function resolveModelMetadataFromProvider(provider, modelId, fallbackInput, providerRaw) {
    const fromCatalog = metadataFromProviderMeta(provider, modelId, fallbackInput);
    if (fromCatalog) {
        if (providerRaw) {
            const fromProvider = metadataFromProviderResponse(modelId, providerRaw, fallbackInput);
            return {
                ...fromCatalog,
                contextWindow: fromCatalog.contextWindow ?? fromProvider.contextWindow,
                maxOutputTokens: fromCatalog.maxOutputTokens ?? fromProvider.maxOutputTokens,
                pricing: fromCatalog.pricing ?? fromProvider.pricing,
                displayName: fromCatalog.displayName ?? fromProvider.displayName,
            };
        }
        return fromCatalog;
    }
    if (providerRaw)
        return metadataFromProviderResponse(modelId, providerRaw, fallbackInput);
    return manualMetadata(modelId, fallbackInput);
}
/** 同步版本：只查代码内置快照 */
export function resolveModelMetadata(metadataProviderId, modelId, fallbackInput, providerRaw) {
    return resolveModelMetadataFromProvider(getModelsDevProvider(metadataProviderId), modelId, fallbackInput, providerRaw);
}
// ── 运行时快照（宿主拉取 models.dev 后压缩存储） ─────────────────────────
/** 保留模型明细的 provider 白名单（预设引用的 metadataProviderId） */
function detailProviderIds(presets) {
    const ids = new Set();
    for (const preset of presets) {
        if (preset.metadataProviderId)
            ids.add(preset.metadataProviderId);
    }
    return ids;
}
function compactModel(raw) {
    const out = {};
    if (typeof raw.name === 'string')
        out.name = raw.name;
    if (typeof raw.attachment === 'boolean')
        out.attachment = raw.attachment;
    if (typeof raw.reasoning === 'boolean')
        out.reasoning = raw.reasoning;
    if (typeof raw.tool_call === 'boolean')
        out.toolCall = raw.tool_call;
    if (typeof raw.status === 'string')
        out.status = raw.status;
    if (typeof raw.release_date === 'string')
        out.releaseDate = raw.release_date;
    if (Array.isArray(raw.reasoning_options)) {
        out.reasoningOptions = raw.reasoning_options
            .filter((option) => typeof option === 'object' && option !== null)
            .map(option => ({
            type: String(option.type ?? ''),
            ...(Array.isArray(option.values) ? { values: option.values.map(String) } : {}),
        }));
    }
    if (raw.modalities && typeof raw.modalities === 'object') {
        const modalities = raw.modalities;
        out.modalities = {
            ...(Array.isArray(modalities.input) ? { input: modalities.input.map(String) } : {}),
            ...(Array.isArray(modalities.output) ? { output: modalities.output.map(String) } : {}),
        };
    }
    if (raw.limit && typeof raw.limit === 'object') {
        const limit = raw.limit;
        out.limit = {
            ...(typeof limit.context === 'number' ? { context: limit.context } : {}),
            ...(typeof limit.input === 'number' ? { input: limit.input } : {}),
            ...(typeof limit.output === 'number' ? { output: limit.output } : {}),
        };
    }
    if (raw.cost && typeof raw.cost === 'object') {
        const cost = raw.cost;
        out.cost = {
            ...(typeof cost.input === 'number' ? { input: cost.input } : {}),
            ...(typeof cost.output === 'number' ? { output: cost.output } : {}),
            ...(typeof cost.reasoning === 'number' ? { reasoning: cost.reasoning } : {}),
            ...(typeof cost.cache_read === 'number' ? { cacheRead: cost.cache_read } : {}),
        };
    }
    return out;
}
/** 从 models.dev 原始 api.json 构建精简快照（纯函数，供同步与测试） */
export function buildSnapshotFromRaw(source, options = {}) {
    const generatedAt = options.generatedAt ?? new Date().toISOString();
    const detailIds = detailProviderIds(options.presets ?? PROVIDER_PRESETS);
    const providers = {};
    // 全量 provider 保留元数据供新建连接选取；模型明细仅白名单保留（约 0.6MB vs 全量 3.6MB）
    for (const providerId of Object.keys(source).sort()) {
        const rawProvider = source[providerId];
        if (!rawProvider || typeof rawProvider !== 'object')
            continue;
        const provider = rawProvider;
        const rawModels = provider.models && typeof provider.models === 'object' ? provider.models : {};
        const modelCount = Object.keys(rawModels).length;
        const models = {};
        if (detailIds.has(providerId)) {
            for (const modelId of Object.keys(rawModels).sort()) {
                const rawModel = rawModels[modelId];
                if (!rawModel || typeof rawModel !== 'object')
                    continue;
                models[modelId] = compactModel(rawModel);
            }
        }
        providers[providerId] = {
            name: String(provider.name ?? providerId),
            ...(typeof provider.api === 'string' ? { api: provider.api } : {}),
            ...(typeof provider.doc === 'string' ? { doc: provider.doc } : {}),
            ...(typeof provider.npm === 'string' ? { npm: provider.npm } : {}),
            ...(Array.isArray(provider.env) ? { env: provider.env.map(String) } : {}),
            modelCount,
            models,
        };
    }
    return { generatedAt, providers };
}
export function countSnapshot(snapshot) {
    const providers = Object.values(snapshot.providers);
    return {
        providerCount: providers.length,
        modelCount: providers.reduce((sum, provider) => sum + (provider.modelCount ?? Object.keys(provider.models).length), 0),
    };
}
/**
 * 生成新建连接可选的 models.dev provider 目录。
 * 过滤规则：必须有可直连的 https 地址；排除含 ${} 占位符的模板 URL（如 Workers AI 的 accounts/${ID}）。
 */
export function listCatalogProviders(snapshot, presets = PROVIDER_PRESETS) {
    const presetIds = new Set();
    for (const preset of presets) {
        if (preset.metadataProviderId)
            presetIds.add(preset.metadataProviderId);
    }
    const items = [];
    for (const [id, provider] of Object.entries(snapshot.providers)) {
        if (!provider.api || provider.api.includes('${'))
            continue;
        items.push({
            id,
            name: provider.name,
            ...(provider.api ? { api: provider.api } : {}),
            ...(provider.doc ? { doc: provider.doc } : {}),
            ...(provider.npm ? { npm: provider.npm } : {}),
            env: provider.env ?? [],
            modelCount: provider.modelCount ?? Object.keys(provider.models).length,
            logoUrl: `https://models.dev/logos/${encodeURIComponent(id)}.svg`,
            hasPreset: presetIds.has(id),
        });
    }
    return items.sort((a, b) => a.name.localeCompare(b.name));
}
export { MODELS_DEV_SNAPSHOT };
//# sourceMappingURL=catalog.js.map