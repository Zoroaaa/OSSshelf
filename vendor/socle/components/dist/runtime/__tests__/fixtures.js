import { ModelCallError, createDefaultPorts, createKernel, } from '@socle/core';
export function fakeClock() {
    let now = 1_000_000;
    return {
        now: () => now,
        async sleep(ms) {
            now += ms;
        },
    };
}
/** 真实内核 + 可编排 driver：字符串作为模型正文，ModelCallError 作为一次性失败 */
export function scriptedKernel(steps, options = {}) {
    let index = 0;
    const providerIds = options.providerIds ?? ['p1'];
    const driver = {
        operation: 'chat',
        providerKind: 'external',
        async invoke(input, ctx) {
            const stepIndex = index;
            index += 1;
            options.onCall?.(input, ctx, stepIndex);
            const step = steps[stepIndex] ?? steps[steps.length - 1];
            if (step === undefined)
                throw new Error('scriptedKernel 没有可用的步骤');
            if (typeof step === 'string') {
                const value = {
                    content: step,
                    model: ctx.model,
                    providerKind: 'external',
                    ...(ctx.provider ? { providerId: ctx.provider.id } : {}),
                };
                return { value, text: step, usage: { inputTokens: 1, outputTokens: 1 } };
            }
            throw step;
        },
    };
    return createKernel({
        drivers: [driver],
        providers: providerIds.map(id => ({
            id,
            baseUrl: 'https://api.example.test',
            apiKey: 'k',
            model: 'model-1',
        })),
        ports: { clock: fakeClock() },
        retry: { baseDelayMs: 0, maxDelayMs: 0, jitterMs: 0 },
    });
}
export function classifyManifest(overrides = {}) {
    return {
        specVersion: '0.1',
        id: 'books.classify',
        version: '1.0.0',
        kind: 'single-shot',
        title: '分类与标签补全',
        description: '根据书名与简介给出分类和标签',
        input: {
            schema: {
                type: 'object',
                required: ['title'],
                properties: {
                    title: { type: 'string', minLength: 1 },
                    synopsis: { type: 'string' },
                },
                additionalProperties: false,
            },
        },
        output: {
            schema: {
                type: 'object',
                required: ['category', 'tags'],
                properties: {
                    category: { type: 'string' },
                    tags: { type: 'array', items: { type: 'string' } },
                    confidence: { type: 'number', minimum: 0, maximum: 1 },
                },
                additionalProperties: false,
            },
        },
        prompt: {
            system: '你是图书分类助手。',
            template: '书名：{{input.title}}\n简介：{{input.synopsis}}\n词表：{{params.vocabulary}}',
        },
        params: {
            schema: {
                type: 'object',
                properties: {
                    vocabulary: { type: 'array', items: { type: 'string' }, default: ['小说', '历史'] },
                    maxTags: { type: 'integer', minimum: 1, maximum: 8, default: 4 },
                },
                additionalProperties: false,
            },
        },
        model: {
            operation: 'chat',
            maxTokens: 1024,
            temperature: 0.2,
            targets: [{ kind: 'external', providerId: 'p1' }],
        },
        limits: { timeoutMs: 60_000, maxRetriesPerLayer: 2 },
        ...overrides,
    };
}
export function executorContext(kernel, options = {}) {
    return {
        kernel,
        logger: createDefaultPorts().logger,
        hooks: new Map((options.hooks ?? []).map(hook => [hook.id, hook])),
        tools: new Map(),
        retrievers: new Map(),
    };
}
export const classifyOutput = '{"category":"玄幻","tags":["蒸汽朋克"],"confidence":0.9}';
//# sourceMappingURL=fixtures.js.map