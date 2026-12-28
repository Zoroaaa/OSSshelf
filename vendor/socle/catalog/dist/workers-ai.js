/**
 * workers-ai.ts — Workers AI 内置兜底模型清单与实时目录抓取（纯 fetch，无 CF 绑定）
 *
 * 宿主注入 CF_ACCOUNT_ID / CF_API_TOKEN 后调用 Cloudflare 官方模型搜索接口（权限 Workers AI Read），
 * 缓存 6 小时；未配置或失败时回落内置清单并标记 source=fallback。
 */
import { pickSupportedModelId } from './modelIds.js';
export const WORKERS_AI_FALLBACK_MODELS = [
    {
        id: '@cf/moonshotai/kimi-k2.5',
        name: 'Kimi K2.5',
        capabilities: ['chat', 'vision', 'function_calling'],
        description: 'Moonshot AI 前沿开源模型，256K 超长上下文，支持多轮工具调用、视觉输入和结构化输出',
    },
    {
        id: '@cf/openai/gpt-oss-120b',
        name: 'GPT-OSS 120B (OpenAI)',
        capabilities: ['chat', 'function_calling'],
        description: 'OpenAI 开源权重模型，面向推理和 Agent 任务',
    },
    {
        id: '@cf/meta/llama-4-scout-17b-16e-instruct',
        name: 'Llama 4 Scout 17B MoE (Meta)',
        capabilities: ['chat', 'vision', 'function_calling'],
        description: 'Meta 多模态 MoE 架构，文本 + 图像理解',
    },
    {
        id: '@cf/nvidia/nemotron-3-120b-a12b',
        name: 'Nemotron 3 Super 120B (NVIDIA)',
        capabilities: ['chat', 'function_calling'],
        description: 'NVIDIA 混合 MoE 架构，面向多 Agent 系统',
    },
    {
        id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
        name: 'Llama 3.3 70B Instruct FP8 (Meta)',
        capabilities: ['chat', 'function_calling'],
        description: 'Meta Llama 3.3 70B FP8 量化加速版',
    },
    {
        id: '@cf/google/gemma-4-26b-a4b-it',
        name: 'Gemma 4 26B MoE (Google)',
        capabilities: ['chat', 'vision', 'function_calling'],
        description: 'Google 开源模型家族，256K 上下文，内置思考模式 + 视觉 + 函数调用',
    },
    {
        id: '@cf/zai-org/glm-4.7-flash',
        name: 'GLM-4.7 Flash (智谱AI)',
        capabilities: ['chat', 'function_calling'],
        description: '智谱 AI 高效多语言模型，131K 上下文',
    },
    {
        id: '@cf/qwen/qwen3-30b-a3b-fp8',
        name: 'Qwen3 30B MoE (通义千问)',
        capabilities: ['chat', 'function_calling'],
        description: '阿里 Qwen3 MoE 模型，推理 + 指令遵循 + Agent 能力',
    },
    {
        id: '@cf/mistralai/mistral-small-3.1-24b-instruct',
        name: 'Mistral Small 3.1 24B (Mistral AI)',
        capabilities: ['chat', 'vision', 'function_calling'],
        description: 'Mistral AI 文本 + 视觉模型，128K 上下文',
    },
    {
        id: '@cf/deepseek/deepseek-r1-distill-qwen-32b',
        name: 'DeepSeek R1 Distill Qwen 32B',
        capabilities: ['chat'],
        description: 'DeepSeek R1 蒸馏推理模型，数学 / 代码 / 逻辑推理',
    },
    {
        id: '@cf/qwq-32b',
        name: 'QwQ 32B (通义千问推理)',
        capabilities: ['chat'],
        description: 'Qwen 系列专用推理模型',
    },
    {
        id: '@cf/meta/llama-3.1-8b-instruct',
        name: 'Llama 3.1 8B Instruct (Meta)',
        capabilities: ['chat'],
        description: 'Meta 经典 8B 指令微调模型，多语言对话通用',
    },
    {
        id: '@cf/meta/llama-3.1-8b-instruct-fast',
        name: 'Llama 3.1 8B Fast (Meta)',
        capabilities: ['chat'],
        description: 'Llama 3.1 8B 极速版，60K 上下文',
    },
    {
        id: '@cf/meta/llama-3.2-3b-instruct',
        name: 'Llama 3.2 3B Instruct (Meta)',
        capabilities: ['chat'],
        description: '轻量 3B 模型',
    },
    {
        id: '@cf/ibm/granite-4.0-h-micro',
        name: 'Granite 4.0 Micro (IBM)',
        capabilities: ['chat', 'function_calling'],
        description: 'IBM 指令遵循和函数调用模型',
    },
    {
        id: '@cf/meta/llama-3.2-11b-vision-instruct',
        name: 'Llama 3.2 11B Vision (Meta)',
        capabilities: ['vision'],
        description: 'Meta 原生视觉指令模型',
    },
    {
        id: '@cf/baai/bge-m3',
        name: 'BGE-M3 Embedding',
        capabilities: ['embedding'],
        description: '多语言多粒度嵌入模型（1024 维）',
    },
    {
        id: '@cf/baai/bge-large-en-v1.5',
        name: 'BGE-Large EN Embedding',
        capabilities: ['embedding'],
        description: '英文专用嵌入模型（1024 维）',
    },
    {
        id: '@cf/qwen/qwen3-embedding-0.6b',
        name: 'Qwen3 Embedding 0.6B',
        capabilities: ['embedding'],
        description: '通义千问嵌入模型（1024 维），中英双语',
    },
    {
        id: '@cf/google/embeddinggemma-300m',
        name: 'EmbeddingGemma 300M (Google)',
        capabilities: ['embedding'],
        description: 'Google 轻量嵌入模型（768 维）',
    },
];
const CACHE_TTL_MS = 6 * 60 * 60_000;
const MAX_PAGES = 20;
const PER_PAGE = 50;
const cache = new Map();
/** Cloudflare 任务文案经常变化：只做展示能力分组，未命中规则的任务仍保留 */
const CAPABILITY_RULES = [
    { pattern: /text generation|text-to-text|chat|completion|instruct/i, capability: 'chat' },
    { pattern: /text embeddings|embeddings|feature extraction|sentence similarity/i, capability: 'embedding' },
    { pattern: /image-to-text|image understanding|vision|visual question/i, capability: 'vision' },
    { pattern: /text-to-image|image generation|image-to-image/i, capability: 'image_generation' },
    { pattern: /text-to-speech|speech synthesis|\btts\b/i, capability: 'text_to_speech' },
    { pattern: /speech-to-text|automatic speech recognition|\basr\b|transcri/i, capability: 'speech_to_text' },
    { pattern: /translation/i, capability: 'translation' },
    { pattern: /rerank/i, capability: 'rerank' },
    { pattern: /summar/i, capability: 'summarization' },
    { pattern: /classification/i, capability: 'classification' },
    { pattern: /object detection|segmentation|image classification/i, capability: 'image_analysis' },
    { pattern: /text-to-video|image-to-video|video generation/i, capability: 'video_generation' },
];
function deriveCapabilities(task, id, properties) {
    const capabilities = new Set();
    for (const rule of CAPABILITY_RULES) {
        if (rule.pattern.test(task))
            capabilities.add(rule.capability);
    }
    const hasVisionFlag = properties.some(property => property.key === 'vision' && property.value !== 'false');
    if (hasVisionFlag || /llava|vision|gemma-3-12b/i.test(id))
        capabilities.add('vision');
    return Array.from(capabilities);
}
function normalizeProperty(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const record = raw;
    const key = String(record.property_id ?? record.key ?? '').trim();
    if (!key)
        return null;
    const value = record.value;
    return { key, value: typeof value === 'string' ? value : JSON.stringify(value) };
}
/** 规范化 Cloudflare 实时目录条目；非可调用模型 ID（UUID 等）返回 null 过滤 */
export function mapWorkersAiLiveModel(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const record = raw;
    const nameAsId = typeof record.name === 'string' && (record.name.startsWith('@cf/') || record.name.startsWith('dynamic/'))
        ? record.name
        : undefined;
    const id = pickSupportedModelId(record.id, record.model_id, record.catalog_id, record.route, record.slug, nameAsId);
    if (!id)
        return null;
    const taskRecord = record.task;
    const task = typeof taskRecord === 'string'
        ? taskRecord
        : String(taskRecord?.name ?? taskRecord?.id ?? record.task_id ?? '未知任务');
    const properties = Array.isArray(record.properties)
        ? record.properties.map(normalizeProperty).filter((item) => item !== null)
        : [];
    const capabilities = deriveCapabilities(task, id, properties);
    const priceProperty = properties.find(property => /price|pricing|cost/i.test(property.key));
    const betaProperty = properties.find(property => property.key === 'beta');
    return {
        id,
        name: String(record.name ?? id),
        description: String(record.description ?? ''),
        task,
        capabilities,
        properties,
        pricing: priceProperty ? priceProperty.value : null,
        beta: Boolean(record.beta) || betaProperty?.value === 'true',
        deprecated: Boolean(record.deprecated),
    };
}
export function buildFallbackWorkersAiCatalog(options = {}) {
    return {
        source: 'fallback',
        configured: options.configured ?? false,
        fetchedAt: null,
        ...(options.error ? { error: options.error } : {}),
        missing: options.missing ?? [],
        models: WORKERS_AI_FALLBACK_MODELS.map(model => ({
            id: model.id,
            name: model.name,
            description: model.description,
            task: '内置兜底清单',
            capabilities: model.capabilities,
            properties: [],
            pricing: null,
            beta: false,
            deprecated: false,
        })),
    };
}
/** 拉取 Workers AI 实时目录；凭据缺失或失败回落内置清单，不抛错 */
export async function fetchWorkersAiCatalog(options = {}) {
    const accountId = options.accountId?.trim();
    const apiToken = options.apiToken?.trim();
    const missing = [!accountId ? 'CF_ACCOUNT_ID' : '', !apiToken ? 'CF_API_TOKEN' : ''].filter(Boolean);
    if (!accountId || !apiToken)
        return buildFallbackWorkersAiCatalog({ configured: false, missing });
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const cacheKey = `${accountId}:${apiToken.slice(-8)}`;
    const cached = cache.get(cacheKey);
    if (!options.refresh && cached && Date.now() - cached.timestamp < CACHE_TTL_MS)
        return cached.data;
    try {
        const modelsById = new Map();
        for (let page = 1; page <= MAX_PAGES; page += 1) {
            const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/models/search` +
                `?per_page=${PER_PAGE}&page=${page}`;
            const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${apiToken}` } });
            if (!response.ok) {
                const text = await response.text();
                throw new Error(`Cloudflare API ${response.status}: ${text.slice(0, 160)}`);
            }
            const payload = (await response.json());
            if (payload.success === false) {
                throw new Error(`Cloudflare API 返回失败: ${JSON.stringify(payload.errors).slice(0, 160)}`);
            }
            const result = Array.isArray(payload.result) ? payload.result : [];
            for (const raw of result) {
                const mapped = mapWorkersAiLiveModel(raw);
                if (mapped)
                    modelsById.set(mapped.id, mapped);
            }
            if (result.length === 0)
                break;
            const totalPages = Number(payload.result_info?.total_pages) || 0;
            if (totalPages > 0) {
                if (page >= totalPages)
                    break;
                continue;
            }
            const effectivePerPage = Number(payload.result_info?.per_page) || PER_PAGE;
            if (result.length < effectivePerPage)
                break;
        }
        const models = Array.from(modelsById.values()).sort((a, b) => a.id.localeCompare(b.id));
        const data = {
            source: 'live',
            configured: true,
            fetchedAt: new Date().toISOString(),
            missing: [],
            models,
        };
        cache.set(cacheKey, { data, timestamp: Date.now() });
        return data;
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (cached)
            return { ...cached.data, error: `同步失败：${message}` };
        return buildFallbackWorkersAiCatalog({ configured: true, error: `同步失败：${message}` });
    }
}
//# sourceMappingURL=workers-ai.js.map