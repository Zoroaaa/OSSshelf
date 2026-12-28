import { DEFAULT_OPERATION, resolveModelPolicy, validateJsonSchema, } from '@socle/core';
import { describeIssues, makeFailure, messageOf } from './errors.js';
import { readDefaultParams, resolveOutputFormat, } from '../manifest/manifest.js';
import { cloneJsonValue, isPlainObject, schemaProperties } from '../manifest/schema.js';
import { validatePromptTemplate } from '../manifest/template.js';
const LAYER_NAMES = ['host', 'user', 'call'];
const OVERRIDE_KEYS = ['params', 'prompt', 'model'];
const PROMPT_KEYS = ['template', 'system'];
const MODEL_OVERRIDE_KEYS = [
    'targets',
    'maxTokens',
    'temperature',
    'json',
    'timeoutMs',
    'maxRetriesPerTarget',
    'systemPrompt',
    'thinking',
];
function sanitizeLayers(layers, issues) {
    if (layers === undefined)
        return {};
    if (!isPlainObject(layers)) {
        issues.push({ path: '$.layers', message: 'layers 必须是对象' });
        return {};
    }
    for (const key of Object.keys(layers)) {
        if (!LAYER_NAMES.includes(key)) {
            issues.push({ path: '$.layers', message: `不支持的覆盖层「${key}」` });
        }
    }
    const clean = {};
    for (const layerName of LAYER_NAMES) {
        const raw = layers[layerName];
        if (raw === undefined)
            continue;
        if (!isPlainObject(raw)) {
            issues.push({ path: `$.${layerName}`, message: '覆盖层必须是对象' });
            continue;
        }
        for (const key of Object.keys(raw)) {
            if (!OVERRIDE_KEYS.includes(key)) {
                issues.push({ path: `$.${layerName}`, message: `不支持的覆盖字段「${key}」` });
            }
        }
        const override = {};
        if (raw.params !== undefined) {
            if (!isPlainObject(raw.params)) {
                issues.push({ path: `$.${layerName}.params`, message: 'params 必须是对象' });
            }
            else {
                override.params = { ...raw.params };
            }
        }
        if (raw.prompt !== undefined) {
            if (!isPlainObject(raw.prompt)) {
                issues.push({ path: `$.${layerName}.prompt`, message: 'prompt 必须是对象' });
            }
            else {
                for (const key of Object.keys(raw.prompt)) {
                    if (!PROMPT_KEYS.includes(key)) {
                        issues.push({ path: `$.${layerName}.prompt`, message: `不支持的提示词覆盖字段「${key}」` });
                    }
                }
                const prompt = {};
                if (raw.prompt.template !== undefined) {
                    if (typeof raw.prompt.template !== 'string') {
                        issues.push({ path: `$.${layerName}.prompt.template`, message: 'template 必须是字符串' });
                    }
                    else {
                        prompt.template = raw.prompt.template;
                    }
                }
                if (raw.prompt.system !== undefined) {
                    if (typeof raw.prompt.system !== 'string') {
                        issues.push({ path: `$.${layerName}.prompt.system`, message: 'system 必须是字符串' });
                    }
                    else {
                        prompt.system = raw.prompt.system;
                    }
                }
                override.prompt = prompt;
            }
        }
        if (raw.model !== undefined) {
            if (!isPlainObject(raw.model)) {
                issues.push({ path: `$.${layerName}.model`, message: 'model 必须是对象' });
            }
            else {
                for (const key of Object.keys(raw.model)) {
                    if (key === 'operation' || key === 'output') {
                        issues.push({ path: `$.${layerName}.model.${key}`, message: `不允许在覆盖层修改「${key}」` });
                        continue;
                    }
                    if (!MODEL_OVERRIDE_KEYS.includes(key)) {
                        issues.push({ path: `$.${layerName}.model`, message: `不支持的模型策略字段「${key}」` });
                    }
                }
                if (raw.model.json !== undefined && typeof raw.model.json !== 'boolean') {
                    issues.push({ path: `$.${layerName}.model.json`, message: 'json 必须是布尔值' });
                }
                const model = {};
                for (const key of MODEL_OVERRIDE_KEYS) {
                    if (raw.model[key] !== undefined)
                        model[key] = raw.model[key];
                }
                override.model = model;
            }
        }
        clean[layerName] = override;
    }
    return clean;
}
/**
 * 解析组件调用配置：component（manifest）< host < user < call。
 * - params：manifest schema 默认值起步，逐层按键覆盖，未声明参数与类型不合法都直接拒绝
 * - prompt：逐字段覆盖后校验模板与变量引用
 * - model：交给内核固定四层合并；output 恒为 manifest.output.schema
 */
export function resolveComponentConfig(manifest, layers) {
    const shapeIssues = [];
    const clean = sanitizeLayers(layers, shapeIssues);
    if (shapeIssues.length > 0) {
        return {
            ok: false,
            failure: makeFailure('INVALID_OVERRIDES', `组件覆盖层无效：${describeIssues(shapeIssues)}`, {
                issues: shapeIssues,
            }),
        };
    }
    // ── params ──
    const declared = schemaProperties(manifest.params?.schema) ?? {};
    const params = readDefaultParams(manifest);
    const undeclaredIssues = [];
    for (const layerName of LAYER_NAMES) {
        const layerParams = clean[layerName]?.params;
        if (!layerParams)
            continue;
        for (const [key, value] of Object.entries(layerParams)) {
            if (value === undefined)
                continue;
            if (!Object.prototype.hasOwnProperty.call(declared, key)) {
                undeclaredIssues.push({
                    path: `$.${layerName}.params.${key}`,
                    message: `参数「${key}」未在组件「${manifest.id}」的 params 中声明`,
                });
                continue;
            }
            params[key] = cloneJsonValue(value);
        }
    }
    if (undeclaredIssues.length > 0) {
        return {
            ok: false,
            failure: makeFailure('INVALID_OVERRIDES', `参数覆盖无效：${describeIssues(undeclaredIssues)}`, {
                issues: undeclaredIssues,
            }),
        };
    }
    if (manifest.params !== undefined) {
        const paramIssues = validateJsonSchema(manifest.params.schema, params);
        if (paramIssues.length > 0) {
            return {
                ok: false,
                failure: makeFailure('INVALID_PARAMS', `参数不满足组件「${manifest.id}」的 params schema：${describeIssues(paramIssues)}`, { issues: paramIssues }),
            };
        }
    }
    // ── prompt ──
    const prompt = {
        template: manifest.prompt.template,
        ...(manifest.prompt.system !== undefined ? { system: manifest.prompt.system } : {}),
        ...(manifest.prompt.images !== undefined ? { images: [...manifest.prompt.images] } : {}),
    };
    for (const layerName of LAYER_NAMES) {
        const layerPrompt = clean[layerName]?.prompt;
        if (!layerPrompt)
            continue;
        if (layerPrompt.template !== undefined)
            prompt.template = layerPrompt.template;
        if (layerPrompt.system !== undefined)
            prompt.system = layerPrompt.system;
    }
    const promptIssues = [];
    for (const field of ['template', 'system']) {
        const value = prompt[field];
        if (typeof value !== 'string')
            continue;
        if (field === 'template' && !value.trim()) {
            promptIssues.push({ path: `$.prompt.${field}`, message: 'prompt.template 必须是非空字符串' });
            continue;
        }
        const templateIssues = validatePromptTemplate(value, {
            inputSchema: manifest.input.schema,
            paramsSchema: manifest.params?.schema,
        });
        for (const issue of templateIssues) {
            promptIssues.push({ path: `$.prompt.${field}`, message: issue.message });
        }
    }
    if (promptIssues.length > 0) {
        return {
            ok: false,
            failure: makeFailure('INVALID_OVERRIDES', `提示词模板无效：${describeIssues(promptIssues)}`, {
                issues: promptIssues,
            }),
        };
    }
    // ── model policy ──
    const operation = manifest.model?.operation ?? DEFAULT_OPERATION;
    const componentPolicy = { operation };
    if (manifest.model !== undefined) {
        const model = manifest.model;
        if (model.targets !== undefined)
            componentPolicy.targets = model.targets;
        if (model.maxTokens !== undefined)
            componentPolicy.maxTokens = model.maxTokens;
        if (model.temperature !== undefined)
            componentPolicy.temperature = model.temperature;
        if (model.json !== undefined)
            componentPolicy.json = model.json;
        if (model.timeoutMs !== undefined)
            componentPolicy.timeoutMs = model.timeoutMs;
        if (model.maxRetriesPerTarget !== undefined)
            componentPolicy.maxRetriesPerTarget = model.maxRetriesPerTarget;
        if (model.systemPrompt !== undefined)
            componentPolicy.systemPrompt = model.systemPrompt;
        if (model.thinking !== undefined)
            componentPolicy.thinking = model.thinking;
    }
    if (componentPolicy.timeoutMs === undefined && manifest.limits?.timeoutMs !== undefined) {
        componentPolicy.timeoutMs = manifest.limits.timeoutMs;
    }
    if (componentPolicy.maxRetriesPerTarget === undefined && manifest.limits?.maxRetriesPerLayer !== undefined) {
        componentPolicy.maxRetriesPerTarget = manifest.limits.maxRetriesPerLayer;
    }
    const policyLayers = { component: componentPolicy };
    if (clean.host?.model !== undefined)
        policyLayers.host = clean.host.model;
    if (clean.user?.model !== undefined)
        policyLayers.user = clean.user.model;
    const outputFormat = resolveOutputFormat(manifest);
    // text 输出与 non-chat 操作不把 output schema 交给内核 JSON 校验：
    // 纯文本/非文本结果由执行器校验，否则会被内核当成非法 JSON 触发降级
    const kernelValidatesOutput = operation === 'chat' && outputFormat === 'json';
    policyLayers.call = {
        ...(clean.call?.model ?? {}),
        ...(kernelValidatesOutput ? { output: { schema: manifest.output.schema } } : {}),
    };
    let policy;
    try {
        policy = resolveModelPolicy(policyLayers, operation);
    }
    catch (error) {
        return { ok: false, failure: makeFailure('INVALID_OVERRIDES', `模型策略无效：${messageOf(error)}`) };
    }
    return {
        ok: true,
        config: {
            operation,
            outputFormat,
            params,
            prompt,
            policyLayers,
            policy,
        },
    };
}
//# sourceMappingURL=overrides.js.map