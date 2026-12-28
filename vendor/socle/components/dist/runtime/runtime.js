import { AsyncEventQueue, DEFAULT_OPERATION, createDefaultPorts, createKernel, deepEqual, } from '@socle/core';
import { ComponentError, describeIssues, makeFailure, messageOf, } from './errors.js';
import { createAgentExecutor, createEmbedExecutor, createImageExecutor, createRerankExecutor, createSingleShotExecutor, createTranscribeExecutor, previewComponent, runAgent, } from './executor.js';
import { createPipelineExecutor } from './pipeline.js';
import { unsupportedSpecVersionMessage, validateComponentManifest, } from '../manifest/manifest.js';
import { isPlainObject } from '../manifest/schema.js';
const KERNEL_PORT_KEYS = Object.keys(createDefaultPorts());
const FIXTURE_PROVIDER_ID = '__component_test__';
const FIXTURE_MODEL = 'fixture';
function definitionIdError(id, label) {
    if (typeof id !== 'string' || !id.trim())
        return `${label}定义缺少 id`;
    return undefined;
}
function validateDefinitions(raw, label, idOf, extraCheck, reasons) {
    if (raw === undefined)
        return [];
    if (!Array.isArray(raw)) {
        reasons.push(`${label} 必须是数组`);
        return [];
    }
    const out = [];
    raw.forEach((item, index) => {
        if (!isPlainObject(item)) {
            reasons.push(`${label}[${index}] 必须是对象`);
            return;
        }
        const def = item;
        const id = idOf(def);
        const idError = definitionIdError(id, label);
        if (idError) {
            reasons.push(`${label}[${index}]：${idError}`);
            return;
        }
        const extra = extraCheck(def);
        if (extra) {
            reasons.push(`${label}「${id}」${extra}`);
            return;
        }
        out.push(def);
    });
    return out;
}
function checkConflicts(defs, idOf, existing, label, conflicts) {
    const seen = new Set();
    for (const def of defs) {
        const id = idOf(def);
        if (existing.has(id))
            conflicts.push(`${label}已存在：${id}`);
        if (seen.has(id))
            conflicts.push(`${label}重复：${id}`);
        seen.add(id);
    }
}
const REQUIRES_KEYS = ['executor', 'hooks', 'tools', 'retrievers', 'ports'];
function readRequires(raw, reasons) {
    if (raw === undefined)
        return undefined;
    if (!isPlainObject(raw)) {
        reasons.push('requires 必须是对象');
        return undefined;
    }
    for (const key of Object.keys(raw)) {
        if (!REQUIRES_KEYS.includes(key))
            reasons.push(`requires 不支持的字段「${key}」`);
    }
    const result = {};
    if (raw.executor !== undefined) {
        if (typeof raw.executor !== 'string' || !raw.executor.trim()) {
            reasons.push('requires.executor 必须是非空字符串');
        }
        else {
            result.executor = raw.executor.trim();
        }
    }
    for (const key of ['hooks', 'tools', 'retrievers', 'ports']) {
        const value = raw[key];
        if (value === undefined)
            continue;
        if (!Array.isArray(value)) {
            reasons.push(`requires.${key} 必须是字符串数组`);
            continue;
        }
        const list = [];
        for (const item of value) {
            if (typeof item !== 'string' || !item.trim()) {
                reasons.push(`requires.${key} 的元素必须是非空字符串`);
                continue;
            }
            list.push(item.trim());
        }
        result[key] = list;
    }
    return result;
}
function fixtureOperationValue(operation, text, model) {
    if (operation === 'embed') {
        let embeddings = [];
        try {
            const parsed = JSON.parse(text);
            const rawList = Array.isArray(parsed)
                ? parsed
                : isPlainObject(parsed) && Array.isArray(parsed.embeddings)
                    ? parsed.embeddings
                    : [];
            embeddings = rawList.filter((item) => Array.isArray(item) && item.every(value => typeof value === 'number'));
        }
        catch {
            // 非 JSON 文本按空向量处理，交由组件 output schema 判定
        }
        return { embeddings, model, providerKind: 'external', providerId: FIXTURE_PROVIDER_ID };
    }
    if (operation === 'transcribe') {
        return { text, model, providerKind: 'external', providerId: FIXTURE_PROVIDER_ID };
    }
    if (operation === 'image') {
        const trimmed = text.trim();
        let images = [];
        try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed))
                images = parsed;
            else if (isPlainObject(parsed) && Array.isArray(parsed.images)) {
                images = parsed.images;
            }
            else if (isPlainObject(parsed))
                images = [parsed];
        }
        catch {
            images = trimmed.startsWith('data:')
                ? [{ dataUrl: trimmed }]
                : trimmed.startsWith('http')
                    ? [{ url: trimmed }]
                    : [{ revisedPrompt: trimmed }];
        }
        return { images, model, providerKind: 'external', providerId: FIXTURE_PROVIDER_ID };
    }
    return {
        content: text,
        model,
        providerKind: 'external',
        providerId: FIXTURE_PROVIDER_ID,
    };
}
function createFixtureKernel(operation, text) {
    const driver = {
        operation,
        providerKind: 'external',
        async invoke(_input, ctx) {
            const value = fixtureOperationValue(operation, text, ctx.model);
            return { value, text, usage: { inputTokens: 0, outputTokens: 0 } };
        },
    };
    return createKernel({
        drivers: [driver],
        providers: [
            {
                id: FIXTURE_PROVIDER_ID,
                name: 'component-test',
                baseUrl: 'https://fixture.socle.test',
                apiKey: 'fixture',
                model: FIXTURE_MODEL,
            },
        ],
    });
}
function previewValue(value) {
    try {
        const text = JSON.stringify(value);
        if (text === undefined)
            return String(value);
        return text.length > 160 ? `${text.slice(0, 157)}...` : text;
    }
    catch {
        return String(value);
    }
}
export function createComponentRuntime(options) {
    const kernel = options.kernel;
    if (!kernel || typeof kernel.invoke !== 'function') {
        throw new ComponentError('INVALID_DEFINITION', 'createComponentRuntime 需要传入内核');
    }
    const defaultPorts = createDefaultPorts(options.ports ?? {});
    const logger = defaultPorts.logger;
    const clock = defaultPorts.clock;
    const executors = new Map();
    const hooks = new Map();
    const tools = new Map();
    const retrievers = new Map();
    const registrations = new Map();
    const versionStore = new Map();
    const aliasTargets = new Map();
    const middlewares = [];
    const availablePorts = new Set([...KERNEL_PORT_KEYS, ...(options.providedPorts ?? [])]);
    const addHostDefinition = (map, id, def, label) => {
        const idError = definitionIdError(id, label);
        if (idError)
            throw new ComponentError('INVALID_DEFINITION', idError);
        if (map.has(id))
            throw new ComponentError('DUPLICATE_CAPABILITY', `${label}已存在：${id}`);
        map.set(id, def);
    };
    addHostDefinition(executors, 'single-shot', createSingleShotExecutor(), '执行器');
    addHostDefinition(executors, 'embed', createEmbedExecutor(), '执行器');
    addHostDefinition(executors, 'rerank', createRerankExecutor(), '执行器');
    addHostDefinition(executors, 'transcribe', createTranscribeExecutor(), '执行器');
    addHostDefinition(executors, 'image', createImageExecutor(), '执行器');
    addHostDefinition(executors, 'agent', createAgentExecutor(), '执行器');
    addHostDefinition(executors, 'pipeline', createPipelineExecutor((subId, req) => runtime.run(subId, req)), '执行器');
    for (const executor of options.executors ?? []) {
        addHostDefinition(executors, executor.id, executor, '执行器');
    }
    for (const hook of options.hooks ?? [])
        addHostDefinition(hooks, hook.id, hook, 'Hook');
    for (const tool of options.tools ?? [])
        addHostDefinition(tools, tool.name, tool, '工具');
    for (const retriever of options.retrievers ?? [])
        addHostDefinition(retrievers, retriever.id, retriever, '检索器');
    const checkRequirements = (requires, executorId) => {
        const missing = [];
        if (executorId !== undefined && !executors.has(executorId)) {
            missing.push(`缺少执行器：${executorId}`);
        }
        for (const id of requires?.hooks ?? []) {
            if (!hooks.has(id))
                missing.push(`缺少 Hook：${id}`);
        }
        for (const name of requires?.tools ?? []) {
            if (!tools.has(name))
                missing.push(`缺少工具：${name}`);
        }
        for (const id of requires?.retrievers ?? []) {
            if (!retrievers.has(id))
                missing.push(`缺少检索器：${id}`);
        }
        for (const port of requires?.ports ?? []) {
            if (!availablePorts.has(port))
                missing.push(`缺少 Port：${port}`);
        }
        return [...new Set(missing)];
    };
    const buildRegistration = (manifest) => {
        // requires.executor 可显式指定执行器能力，省略时 kind 即执行器 id
        const executorId = manifest.requires?.executor ?? manifest.kind;
        const reasons = checkRequirements(manifest.requires, executorId);
        return {
            manifest,
            enabled: reasons.length === 0,
            reasons,
            executorId,
        };
    };
    const recheckRegistrations = () => {
        for (const [id, registration] of registrations) {
            registrations.set(id, buildRegistration(registration.manifest));
        }
    };
    const applyPlugin = (plugin) => {
        const pluginId = isPlainObject(plugin) && typeof plugin.id === 'string' ? plugin.id : '';
        const reasons = [];
        if (!isPlainObject(plugin)) {
            return { pluginId: '', ok: false, reasons: ['插件必须是对象'] };
        }
        if (!pluginId.trim())
            reasons.push('插件缺少 id');
        const providesRaw = plugin.provides;
        if (providesRaw !== undefined && !isPlainObject(providesRaw))
            reasons.push('provides 必须是对象');
        const provides = isPlainObject(providesRaw) ? providesRaw : {};
        const pluginHooks = validateDefinitions(provides.hooks, 'Hook', def => def.id, def => (typeof def.run === 'function' ? undefined : '缺少 run 函数'), reasons);
        const pluginTools = validateDefinitions(provides.tools, '工具', def => def.name, def => (typeof def.execute === 'function' ? undefined : '缺少 execute 函数'), reasons);
        const pluginExecutors = validateDefinitions(provides.executors, '执行器', def => def.id, def => (typeof def.run === 'function' ? undefined : '缺少 run 函数'), reasons);
        const pluginRetrievers = validateDefinitions(provides.retrievers, '检索器', def => def.id, () => undefined, reasons);
        const conflicts = [];
        checkConflicts(pluginHooks, def => def.id, hooks, 'Hook ', conflicts);
        checkConflicts(pluginTools, def => def.name, tools, '工具', conflicts);
        checkConflicts(pluginExecutors, def => def.id, executors, '执行器', conflicts);
        checkConflicts(pluginRetrievers, def => def.id, retrievers, '检索器', conflicts);
        reasons.push(...conflicts);
        const pluginRequires = readRequires(plugin.requires, reasons);
        if (reasons.length === 0) {
            reasons.push(...checkRequirements(pluginRequires, pluginRequires?.executor));
        }
        if (reasons.length > 0) {
            return { pluginId, ok: false, reasons: [...new Set(reasons)] };
        }
        for (const hook of pluginHooks)
            hooks.set(hook.id, hook);
        for (const tool of pluginTools)
            tools.set(tool.name, tool);
        for (const executor of pluginExecutors)
            executors.set(executor.id, executor);
        for (const retriever of pluginRetrievers)
            retrievers.set(retriever.id, retriever);
        recheckRegistrations();
        return { pluginId, ok: true, reasons: [] };
    };
    for (const plugin of options.plugins ?? []) {
        const result = applyPlugin(plugin);
        if (!result.ok) {
            throw new ComponentError('PLUGIN_REJECTED', `插件「${result.pluginId || '未知'}」加载失败：${result.reasons.join('；')}`);
        }
    }
    const executeRequest = async (registration, request, kernelOverride) => {
        const { manifest } = registration;
        const base = { componentId: manifest.id, componentVersion: manifest.version };
        if (!registration.enabled) {
            return {
                ok: false,
                ...base,
                error: makeFailure('COMPONENT_DISABLED', `组件「${manifest.id}」已被禁用：${registration.reasons.join('；')}`),
            };
        }
        const executor = executors.get(registration.executorId);
        if (!executor) {
            return {
                ok: false,
                ...base,
                error: makeFailure('COMPONENT_DISABLED', `缺少执行器：${registration.executorId}`),
            };
        }
        const execContext = {
            kernel: kernelOverride ?? kernel,
            logger,
            clock,
            hooks,
            tools,
            retrievers,
        };
        const invokeExecutor = async () => {
            try {
                return await executor.run({ manifest, ...request }, execContext);
            }
            catch (error) {
                return {
                    ok: false,
                    ...base,
                    error: makeFailure('EXECUTOR_FAILED', `执行器「${executor.id}」异常：${messageOf(error)}`),
                };
            }
        };
        if (middlewares.length === 0)
            return invokeExecutor();
        let index = -1;
        const dispatch = async (cursor) => {
            if (cursor <= index)
                throw new Error('middleware next() 只能调用一次');
            index = cursor;
            const mw = middlewares[cursor];
            if (!mw)
                return invokeExecutor();
            return mw({
                componentId: manifest.id,
                componentVersion: manifest.version,
                manifest,
                request,
                ...(request.ctx !== undefined ? { ctx: request.ctx } : {}),
            }, () => dispatch(cursor + 1));
        };
        return dispatch(0);
    };
    const pickRegistration = (id, version, principal) => {
        const versions = versionStore.get(id);
        if (version !== undefined)
            return versions?.get(version);
        const aliases = aliasTargets.get(id);
        if (aliases && aliases.length > 0 && versions) {
            if (aliases.length === 1)
                return versions.get(aliases[0].version);
            const totalWeight = aliases.reduce((sum, item) => sum + Math.max(0, item.weight ?? 1), 0);
            if (totalWeight > 0) {
                // 按 principal 稳定哈希分流（同一用户命中一致灰度桶），未传 principal 时随机分流
                let bucket;
                if (principal) {
                    let hash = 0;
                    for (let i = 0; i < principal.length; i += 1)
                        hash = (hash * 31 + principal.charCodeAt(i)) >>> 0;
                    bucket = hash % totalWeight;
                }
                else {
                    bucket = Math.floor(Math.random() * totalWeight);
                }
                let acc = 0;
                for (const item of aliases) {
                    acc += Math.max(0, item.weight ?? 1);
                    if (bucket < acc)
                        return versions.get(item.version) ?? registrations.get(id);
                }
            }
        }
        return registrations.get(id);
    };
    const applySampleOverrides = (sample, testOptions) => {
        if (testOptions.params === undefined && testOptions.modelOutput === undefined)
            return sample;
        const mergedParams = sample.params !== undefined && testOptions.params !== undefined
            ? { ...sample.params, ...testOptions.params }
            : (testOptions.params ?? sample.params);
        return {
            ...sample,
            ...(mergedParams !== undefined ? { params: mergedParams } : {}),
            ...(testOptions.modelOutput !== undefined ? { modelOutput: testOptions.modelOutput } : {}),
        };
    };
    const runTestCase = async (registration, sample, testOptions) => {
        const outerLayers = testOptions.layers;
        const callParams = sample.params;
        const layers = outerLayers || callParams !== undefined
            ? {
                ...(outerLayers?.host ? { host: outerLayers.host } : {}),
                ...(outerLayers?.user ? { user: outerLayers.user } : {}),
                ...(outerLayers?.call || callParams !== undefined
                    ? {
                        call: {
                            ...(outerLayers?.call ?? {}),
                            ...(callParams !== undefined ? { params: callParams } : {}),
                        },
                    }
                    : {}),
            }
            : undefined;
        let kernelOverride = testOptions.kernel;
        let finalLayers = layers;
        if (sample.modelOutput !== undefined) {
            kernelOverride = createFixtureKernel(registration.manifest.model?.operation ?? DEFAULT_OPERATION, sample.modelOutput);
            const fixtureModel = {
                targets: [{ kind: 'external', providerId: FIXTURE_PROVIDER_ID, model: FIXTURE_MODEL }],
            };
            finalLayers = {
                ...(layers ?? {}),
                call: {
                    ...(layers?.call ?? {}),
                    model: fixtureModel,
                },
            };
        }
        const request = {
            input: sample.input,
            ...(finalLayers !== undefined ? { layers: finalLayers } : {}),
            ...(testOptions.ctx !== undefined ? { ctx: testOptions.ctx } : {}),
            ...(testOptions.outputValidator !== undefined ? { outputValidator: testOptions.outputValidator } : {}),
        };
        const result = await executeRequest(registration, request, kernelOverride);
        if (!result.ok) {
            return {
                name: sample.name,
                ok: false,
                ...(result.error !== undefined ? { error: result.error } : {}),
                ...(result.trace !== undefined ? { trace: result.trace } : {}),
                ...(result.agent !== undefined ? { agent: result.agent } : {}),
            };
        }
        if (Object.prototype.hasOwnProperty.call(sample, 'expected') && !deepEqual(result.value, sample.expected)) {
            return {
                name: sample.name,
                ok: false,
                value: result.value,
                ...(result.trace !== undefined ? { trace: result.trace } : {}),
                ...(result.agent !== undefined ? { agent: result.agent } : {}),
                message: `输出与 expected 不一致：期望 ${previewValue(sample.expected)}，实际 ${previewValue(result.value)}`,
            };
        }
        return {
            name: sample.name,
            ok: true,
            value: result.value,
            ...(result.trace !== undefined ? { trace: result.trace } : {}),
            ...(result.agent !== undefined ? { agent: result.agent } : {}),
        };
    };
    const validateManifestForRegistration = (manifestInput) => {
        if (isPlainObject(manifestInput)) {
            const unsupported = unsupportedSpecVersionMessage(manifestInput.specVersion);
            if (unsupported)
                throw new ComponentError('UNSUPPORTED_SPEC_VERSION', unsupported);
        }
        const validation = validateComponentManifest(manifestInput);
        if (!validation.ok) {
            throw new ComponentError('INVALID_MANIFEST', `组件 manifest 校验失败：${describeIssues(validation.issues)}`, { issues: validation.issues });
        }
        return validation.manifest;
    };
    const runtime = {
        register(manifestInput) {
            const manifest = validateManifestForRegistration(manifestInput);
            if (registrations.has(manifest.id)) {
                throw new ComponentError('DUPLICATE_COMPONENT', `组件「${manifest.id}」已注册`);
            }
            const registration = buildRegistration(manifest);
            registrations.set(manifest.id, registration);
            const versions = versionStore.get(manifest.id) ?? new Map();
            versions.set(manifest.version, registration);
            versionStore.set(manifest.id, versions);
            return registration;
        },
        replace(manifestInput) {
            const manifest = validateManifestForRegistration(manifestInput);
            const registration = buildRegistration(manifest);
            registrations.set(manifest.id, registration);
            const versions = versionStore.get(manifest.id) ?? new Map();
            versions.set(manifest.version, registration);
            versionStore.set(manifest.id, versions);
            return registration;
        },
        registerVersion(manifestInput) {
            const manifest = validateManifestForRegistration(manifestInput);
            const registration = buildRegistration(manifest);
            const versions = versionStore.get(manifest.id) ?? new Map();
            versions.set(manifest.version, registration);
            versionStore.set(manifest.id, versions);
            if (!registrations.has(manifest.id))
                registrations.set(manifest.id, registration);
            return registration;
        },
        setAlias(id, versionOrTargets) {
            const versions = versionStore.get(id);
            if (!versions || versions.size === 0) {
                throw new ComponentError('COMPONENT_NOT_FOUND', `未注册组件「${id}」`);
            }
            const list = typeof versionOrTargets === 'string' ? [{ version: versionOrTargets, weight: 1 }] : versionOrTargets;
            if (list.length === 0)
                throw new ComponentError('INVALID_DEFINITION', 'alias 目标不能为空');
            for (const item of list) {
                if (!versions.has(item.version)) {
                    throw new ComponentError('COMPONENT_NOT_FOUND', `组件「${id}」未注册版本 ${item.version}`);
                }
            }
            aliasTargets.set(id, list.map(item => ({ ...item })));
            const primary = versions.get(list[0].version);
            if (primary)
                registrations.set(id, primary);
        },
        listVersions(id) {
            const versions = versionStore.get(id);
            return versions ? Array.from(versions.values()) : [];
        },
        use(middleware) {
            middlewares.push(middleware);
        },
        preview(id, request) {
            const registration = registrations.get(id);
            if (!registration) {
                return {
                    ok: false,
                    componentId: id,
                    componentVersion: '',
                    executorId: '',
                    error: makeFailure('COMPONENT_NOT_FOUND', `未注册组件「${id}」`),
                };
            }
            const preview = previewComponent(registration.manifest, request);
            return {
                ...preview,
                enabled: registration.enabled,
                reasons: [...registration.reasons],
            };
        },
        unregister(id) {
            versionStore.delete(id);
            aliasTargets.delete(id);
            return registrations.delete(id);
        },
        get(id, version) {
            return pickRegistration(id, version);
        },
        list() {
            return Array.from(registrations.values());
        },
        registerPlugin(plugin) {
            return applyPlugin(plugin);
        },
        listCapabilities() {
            return {
                executors: Array.from(executors.keys()).sort(),
                hooks: Array.from(hooks.keys()).sort(),
                tools: Array.from(tools.keys()).sort(),
                retrievers: Array.from(retrievers.keys()).sort(),
                ports: Array.from(availablePorts).sort(),
            };
        },
        async run(id, request) {
            const registration = pickRegistration(id, undefined, request.ctx?.principal);
            if (!registration) {
                return {
                    ok: false,
                    componentId: id,
                    componentVersion: '',
                    error: makeFailure('COMPONENT_NOT_FOUND', `未注册组件「${id}」`),
                };
            }
            return executeRequest(registration, request);
        },
        stream(id, request) {
            const events = new AsyncEventQueue();
            const controller = new AbortController();
            if (request.ctx?.signal) {
                if (request.ctx.signal.aborted)
                    controller.abort();
                else
                    request.ctx.signal.addEventListener('abort', () => controller.abort(), { once: true });
            }
            const registration = pickRegistration(id, undefined, request.ctx?.principal);
            const resultPromise = (async () => {
                if (!registration) {
                    const failure = {
                        ok: false,
                        componentId: id,
                        componentVersion: '',
                        error: makeFailure('COMPONENT_NOT_FOUND', `未注册组件「${id}」`),
                    };
                    events.push({ type: 'final', result: failure });
                    events.close();
                    return failure;
                }
                events.push({
                    type: 'start',
                    componentId: registration.manifest.id,
                    componentVersion: registration.manifest.version,
                    operation: registration.manifest.model?.operation ?? DEFAULT_OPERATION,
                });
                const mergedCtx = { ...(request.ctx ?? {}), signal: controller.signal };
                const result = await executeRequest(registration, {
                    ...request,
                    ctx: mergedCtx,
                    onEvent: event => {
                        request.onEvent?.(event);
                        events.push(event);
                    },
                });
                events.push({ type: 'final', result });
                events.close();
                return result;
            })();
            return {
                events,
                result: resultPromise,
                cancel() {
                    controller.abort();
                },
            };
        },
        async resume(checkpoint, decision, requestOptions = {}) {
            const registration = pickRegistration(checkpoint.componentId, checkpoint.componentVersion);
            if (!registration) {
                return {
                    ok: false,
                    componentId: checkpoint.componentId,
                    componentVersion: checkpoint.componentVersion,
                    error: makeFailure('COMPONENT_NOT_FOUND', `未注册组件「${checkpoint.componentId}」`),
                };
            }
            if (!registration.enabled) {
                return {
                    ok: false,
                    componentId: checkpoint.componentId,
                    componentVersion: checkpoint.componentVersion,
                    error: makeFailure('COMPONENT_DISABLED', `组件「${checkpoint.componentId}」已被禁用`),
                };
            }
            return runAgent({ manifest: registration.manifest, input: checkpoint.input, ...requestOptions }, { kernel, logger, clock, hooks, tools, retrievers }, { checkpoint, decision });
        },
        async test(id, testOptions = {}) {
            const registration = registrations.get(id);
            if (!registration) {
                return { ok: false, componentId: id, cases: [], message: `未注册组件「${id}」` };
            }
            if (!registration.enabled) {
                return {
                    ok: false,
                    componentId: id,
                    componentVersion: registration.manifest.version,
                    cases: [],
                    message: `组件「${id}」已被禁用：${registration.reasons.join('；')}`,
                };
            }
            let samples;
            if (testOptions.input !== undefined) {
                samples = [
                    {
                        name: typeof testOptions.sample === 'string' ? testOptions.sample : 'inline',
                        input: testOptions.input,
                        ...(testOptions.params !== undefined ? { params: testOptions.params } : {}),
                        ...(testOptions.modelOutput !== undefined ? { modelOutput: testOptions.modelOutput } : {}),
                    },
                ];
            }
            else {
                const declared = registration.manifest.tests ?? [];
                if (testOptions.sample !== undefined) {
                    const found = typeof testOptions.sample === 'number'
                        ? declared[testOptions.sample]
                        : declared.find(sample => sample.name === testOptions.sample);
                    if (!found) {
                        return {
                            ok: false,
                            componentId: id,
                            componentVersion: registration.manifest.version,
                            cases: [],
                            message: `未找到测试样例：${String(testOptions.sample)}`,
                        };
                    }
                    samples = [applySampleOverrides(found, testOptions)];
                }
                else {
                    if (declared.length === 0) {
                        return {
                            ok: false,
                            componentId: id,
                            componentVersion: registration.manifest.version,
                            cases: [],
                            message: '组件未声明测试样例，请提供 input 或在 manifest.tests 中补充固定样例',
                        };
                    }
                    samples = declared.map(sample => applySampleOverrides(sample, testOptions));
                }
            }
            const cases = [];
            for (const sample of samples) {
                cases.push(await runTestCase(registration, sample, testOptions));
            }
            return {
                ok: cases.length > 0 && cases.every(item => item.ok),
                componentId: id,
                componentVersion: registration.manifest.version,
                cases,
            };
        },
    };
    return runtime;
}
//# sourceMappingURL=runtime.js.map