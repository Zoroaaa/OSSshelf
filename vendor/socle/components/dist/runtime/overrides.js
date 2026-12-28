import { DEFAULT_OPERATION, resolveModelPolicy, validateJsonSchema, } from '@socle/core';
import { describeIssues, makeFailure, messageOf } from './errors.js';
import { BUILTIN_EXECUTOR_OPERATIONS, readDefaultParams, resolveOutputFormat, } from '../manifest/manifest.js';
import { cloneJsonValue, isPlainObject, schemaProperties } from '../manifest/schema.js';
import { validatePromptTemplate } from '../manifest/template.js';
const LAYER_NAMES = ['host', 'user', 'call'];
const OVERRIDE_KEYS = ['params', 'prompt', 'model', 'agent'];
const PROMPT_KEYS = ['template', 'system', 'images'];
const AGENT_KEYS = [
    'maxSteps',
    'toolChoice',
    'parallelTools',
    'maxToolConcurrency',
    'toolTimeoutMs',
    'maxToolOutputBytes',
    'onMaxSteps',
];
const MODEL_OVERRIDE_KEYS = [
    'targets',
    'maxTokens',
    'temperature',
    'json',
    'timeoutMs',
    'maxRetriesPerTarget',
    'systemPrompt',
    'thinking',
    'promoteReasoningToContent',
    'hedgeAfterMs',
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
                if (raw.prompt.images !== undefined) {
                    if (!Array.isArray(raw.prompt.images)) {
                        issues.push({ path: `$.${layerName}.prompt.images`, message: 'images 必须是字符串数组' });
                    }
                    else {
                        const images = [];
                        raw.prompt.images.forEach((item, index) => {
                            if (typeof item !== 'string' || !item.trim()) {
                                issues.push({ path: `$.${layerName}.prompt.images[${index}]`, message: '图片模板必须是非空字符串' });
                                return;
                            }
                            images.push(item);
                        });
                        prompt.images = images;
                    }
                }
                override.prompt = prompt;
            }
        }
        if (raw.agent !== undefined) {
            if (!isPlainObject(raw.agent)) {
                issues.push({ path: `$.${layerName}.agent`, message: 'agent 必须是对象' });
            }
            else {
                for (const key of Object.keys(raw.agent)) {
                    if (!AGENT_KEYS.includes(key)) {
                        issues.push({ path: `$.${layerName}.agent`, message: `不支持的 agent 覆盖字段「${key}」` });
                    }
                }
                const agent = {};
                if (raw.agent.maxSteps !== undefined) {
                    if (typeof raw.agent.maxSteps !== 'number' ||
                        !Number.isInteger(raw.agent.maxSteps) ||
                        raw.agent.maxSteps < 1 ||
                        raw.agent.maxSteps > 32) {
                        issues.push({ path: `$.${layerName}.agent.maxSteps`, message: 'maxSteps 必须是 1-32 的整数' });
                    }
                    else {
                        agent.maxSteps = raw.agent.maxSteps;
                    }
                }
                if (raw.agent.toolChoice !== undefined) {
                    if (raw.agent.toolChoice !== 'auto' && raw.agent.toolChoice !== 'none' && raw.agent.toolChoice !== 'required') {
                        issues.push({ path: `$.${layerName}.agent.toolChoice`, message: 'toolChoice 仅支持 auto / none / required' });
                    }
                    else {
                        agent.toolChoice = raw.agent.toolChoice;
                    }
                }
                if (raw.agent.parallelTools !== undefined) {
                    if (typeof raw.agent.parallelTools !== 'boolean') {
                        issues.push({ path: `$.${layerName}.agent.parallelTools`, message: 'parallelTools 必须是布尔值' });
                    }
                    else
                        agent.parallelTools = raw.agent.parallelTools;
                }
                if (raw.agent.maxToolConcurrency !== undefined) {
                    if (typeof raw.agent.maxToolConcurrency !== 'number' ||
                        !Number.isInteger(raw.agent.maxToolConcurrency) ||
                        raw.agent.maxToolConcurrency < 1 ||
                        raw.agent.maxToolConcurrency > 16) {
                        issues.push({ path: `$.${layerName}.agent.maxToolConcurrency`, message: 'maxToolConcurrency 必须是 1-16 的整数' });
                    }
                    else
                        agent.maxToolConcurrency = raw.agent.maxToolConcurrency;
                }
                if (raw.agent.toolTimeoutMs !== undefined) {
                    if (typeof raw.agent.toolTimeoutMs !== 'number' || !Number.isFinite(raw.agent.toolTimeoutMs) || raw.agent.toolTimeoutMs <= 0) {
                        issues.push({ path: `$.${layerName}.agent.toolTimeoutMs`, message: 'toolTimeoutMs 必须是正数' });
                    }
                    else
                        agent.toolTimeoutMs = raw.agent.toolTimeoutMs;
                }
                if (raw.agent.maxToolOutputBytes !== undefined) {
                    if (typeof raw.agent.maxToolOutputBytes !== 'number' ||
                        !Number.isInteger(raw.agent.maxToolOutputBytes) ||
                        raw.agent.maxToolOutputBytes < 64) {
                        issues.push({ path: `$.${layerName}.agent.maxToolOutputBytes`, message: 'maxToolOutputBytes 必须是 >=64 的整数' });
                    }
                    else
                        agent.maxToolOutputBytes = raw.agent.maxToolOutputBytes;
                }
                if (raw.agent.onMaxSteps !== undefined) {
                    if (raw.agent.onMaxSteps !== 'fail' && raw.agent.onMaxSteps !== 'summarize') {
                        issues.push({ path: `$.${layerName}.agent.onMaxSteps`, message: 'onMaxSteps 仅支持 fail / summarize' });
                    }
                    else
                        agent.onMaxSteps = raw.agent.onMaxSteps;
                }
                override.agent = agent;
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
    const effectiveExecutor = manifest.requires?.executor ?? manifest.kind;
    const expectedOperation = BUILTIN_EXECUTOR_OPERATIONS[effectiveExecutor];
    const executorIssues = [];
    if (expectedOperation !== undefined) {
        for (const layerName of LAYER_NAMES) {
            const layer = clean[layerName];
            if (!layer)
                continue;
            if (effectiveExecutor !== 'agent' && layer.agent !== undefined) {
                executorIssues.push({
                    path: `$.${layerName}.agent`,
                    message: `agent 覆盖仅适用于 agent 执行器，当前执行器为「${effectiveExecutor}」`,
                });
            }
            if (expectedOperation !== 'chat' && layer.prompt?.images && layer.prompt.images.length > 0) {
                executorIssues.push({
                    path: `$.${layerName}.prompt.images`,
                    message: `内置执行器「${effectiveExecutor}」不支持 prompt.images 图片附件覆盖`,
                });
            }
        }
    }
    if (executorIssues.length > 0) {
        return {
            ok: false,
            failure: makeFailure('INVALID_OVERRIDES', `组件覆盖层无效：${describeIssues(executorIssues)}`, {
                issues: executorIssues,
            }),
        };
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
        if (layerPrompt.images !== undefined) {
            if (layerPrompt.images.length === 0)
                delete prompt.images;
            else
                prompt.images = [...layerPrompt.images];
        }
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
    for (let index = 0; index < (prompt.images?.length ?? 0); index += 1) {
        const imageTemplate = prompt.images?.[index];
        if (typeof imageTemplate !== 'string')
            continue;
        const templateIssues = validatePromptTemplate(imageTemplate, {
            inputSchema: manifest.input.schema,
            paramsSchema: manifest.params?.schema,
        });
        for (const issue of templateIssues) {
            promptIssues.push({ path: `$.prompt.images[${index}]`, message: issue.message });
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
    // ── agent ──
    const agentMerged = { ...(manifest.agent ?? {}) };
    let hasAgent = manifest.agent !== undefined;
    for (const layerName of LAYER_NAMES) {
        const layerAgent = clean[layerName]?.agent;
        if (!layerAgent)
            continue;
        hasAgent = true;
        if (layerAgent.maxSteps !== undefined)
            agentMerged.maxSteps = layerAgent.maxSteps;
        if (layerAgent.toolChoice !== undefined)
            agentMerged.toolChoice = layerAgent.toolChoice;
        if (layerAgent.parallelTools !== undefined)
            agentMerged.parallelTools = layerAgent.parallelTools;
        if (layerAgent.maxToolConcurrency !== undefined)
            agentMerged.maxToolConcurrency = layerAgent.maxToolConcurrency;
        if (layerAgent.toolTimeoutMs !== undefined)
            agentMerged.toolTimeoutMs = layerAgent.toolTimeoutMs;
        if (layerAgent.maxToolOutputBytes !== undefined)
            agentMerged.maxToolOutputBytes = layerAgent.maxToolOutputBytes;
        if (layerAgent.onMaxSteps !== undefined)
            agentMerged.onMaxSteps = layerAgent.onMaxSteps;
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
        if (model.promoteReasoningToContent !== undefined) {
            componentPolicy.promoteReasoningToContent = model.promoteReasoningToContent;
        }
        if (model.hedgeAfterMs !== undefined)
            componentPolicy.hedgeAfterMs = model.hedgeAfterMs;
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
            ...(hasAgent ? { agent: agentMerged } : {}),
            policyLayers,
            policy,
        },
    };
}
//# sourceMappingURL=overrides.js.map