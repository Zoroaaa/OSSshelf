import { DEFAULT_OPERATION, SPEC_VERSION, resolveModelPolicy, validateJsonSchema, } from '@socle/core';
import { ComponentError, describeIssues, messageOf } from '../runtime/errors.js';
import { cloneJsonValue, isJsonSchema, isPlainObject, prefixIssues, schemaProperties } from './schema.js';
import { validatePromptTemplate } from './template.js';
export const SUPPORTED_SPEC_MAJOR = Number(SPEC_VERSION.split('.')[0] ?? 0);
const TOP_LEVEL_KEYS = [
    'specVersion',
    'id',
    'version',
    'kind',
    'title',
    'description',
    'input',
    'output',
    'prompt',
    'params',
    'model',
    'limits',
    'requires',
    'agent',
    'pipeline',
    'tests',
];
const MODEL_CONFIG_KEYS = [
    'operation',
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
const LIMIT_KEYS = ['timeoutMs', 'maxRetriesPerLayer'];
const REQUIRES_KEYS = ['executor', 'hooks', 'tools', 'retrievers', 'ports'];
const OUTPUT_KEYS = ['schema', 'format'];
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
const TEST_SAMPLE_KEYS = ['name', 'input', 'params', 'modelOutput', 'expected'];
/** 内置执行器各自绑定的操作契约：声明错操作在 manifest 校验期拒绝 */
export const BUILTIN_EXECUTOR_OPERATIONS = {
    'single-shot': 'chat',
    agent: 'chat',
    embed: 'embed',
    rerank: 'rerank',
    transcribe: 'transcribe',
    image: 'image',
};
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SPEC_VERSION_RE = /^(\d+)\.(\d+)(?:\.\d+)*$/;
/** 仅识别「格式合法但主版本不受支持」的情况；格式错误留给通用校验报错 */
export function unsupportedSpecVersionMessage(value) {
    if (typeof value !== 'string')
        return undefined;
    const match = SPEC_VERSION_RE.exec(value.trim());
    if (!match)
        return undefined;
    const major = Number(match[1]);
    if (major === SUPPORTED_SPEC_MAJOR)
        return undefined;
    return `不支持的 specVersion「${value}」：当前只支持 ${SUPPORTED_SPEC_MAJOR}.x`;
}
function checkUnknownKeys(record, allowed, basePath, issues) {
    for (const key of Object.keys(record)) {
        if (!allowed.includes(key))
            issues.push({ path: basePath, message: `不支持的字段「${key}」` });
    }
}
function checkNonEmptyString(value, path, label, issues) {
    if (typeof value !== 'string' || !value.trim()) {
        issues.push({ path, message: `${label} 必须是非空字符串` });
        return false;
    }
    return true;
}
function checkStringArray(value, path, label, issues) {
    if (value === undefined)
        return undefined;
    if (!Array.isArray(value)) {
        issues.push({ path, message: `${label} 必须是字符串数组` });
        return undefined;
    }
    const out = [];
    value.forEach((item, index) => {
        if (typeof item !== 'string' || !item.trim()) {
            issues.push({ path: `${path}[${index}]`, message: `${label} 的元素必须是非空字符串` });
            return;
        }
        out.push(item.trim());
    });
    return out;
}
function pickModelConfig(record) {
    const picked = {};
    for (const key of MODEL_CONFIG_KEYS) {
        if (record[key] !== undefined)
            picked[key] = record[key];
    }
    return picked;
}
function validateParamsSchema(params, issues) {
    if (params === undefined)
        return undefined;
    if (!isPlainObject(params)) {
        issues.push({ path: '$.params', message: 'params 必须是对象' });
        return undefined;
    }
    checkUnknownKeys(params, ['schema'], '$.params', issues);
    const schema = params.schema;
    if (!isPlainObject(schema)) {
        issues.push({ path: '$.params.schema', message: 'params.schema 必须是对象 schema' });
        return undefined;
    }
    if (schema.type !== undefined && schema.type !== 'object') {
        issues.push({ path: '$.params.schema.type', message: 'params.schema 的 type 必须为 "object"' });
    }
    if (schema.properties !== undefined) {
        if (!isPlainObject(schema.properties)) {
            issues.push({ path: '$.params.schema.properties', message: 'properties 必须是对象' });
        }
        else {
            for (const [key, propSchema] of Object.entries(schema.properties)) {
                if (!isJsonSchema(propSchema)) {
                    issues.push({ path: `$.params.schema.properties.${key}`, message: '属性 schema 必须是对象或布尔值' });
                    continue;
                }
                if (isPlainObject(propSchema) && Object.prototype.hasOwnProperty.call(propSchema, 'default')) {
                    const defaultIssues = validateJsonSchema(propSchema, propSchema.default);
                    issues.push(...prefixIssues(`$.params.schema.properties.${key}.default`, defaultIssues));
                }
            }
        }
    }
    return schema;
}
function validateModelConfig(model, issues) {
    if (model === undefined)
        return undefined;
    if (!isPlainObject(model)) {
        issues.push({ path: '$.model', message: 'model 必须是对象' });
        return undefined;
    }
    checkUnknownKeys(model, MODEL_CONFIG_KEYS, '$.model', issues);
    if (model.json !== undefined && typeof model.json !== 'boolean') {
        issues.push({ path: '$.model.json', message: 'json 必须是布尔值' });
    }
    const config = pickModelConfig(model);
    try {
        // 复用内核策略校验，避免 manifest 校验与真实调用口径漂移
        resolveModelPolicy(config, config.operation ?? DEFAULT_OPERATION);
        return config;
    }
    catch (error) {
        issues.push({ path: '$.model', message: messageOf(error) });
        return undefined;
    }
}
function validateLimits(limits, issues) {
    if (limits === undefined)
        return undefined;
    if (!isPlainObject(limits)) {
        issues.push({ path: '$.limits', message: 'limits 必须是对象' });
        return undefined;
    }
    checkUnknownKeys(limits, LIMIT_KEYS, '$.limits', issues);
    const result = {};
    if (limits.timeoutMs !== undefined) {
        if (typeof limits.timeoutMs !== 'number' || !Number.isFinite(limits.timeoutMs) || limits.timeoutMs <= 0) {
            issues.push({ path: '$.limits.timeoutMs', message: 'timeoutMs 必须是正数' });
        }
        else {
            result.timeoutMs = limits.timeoutMs;
        }
    }
    if (limits.maxRetriesPerLayer !== undefined) {
        if (typeof limits.maxRetriesPerLayer !== 'number' ||
            !Number.isInteger(limits.maxRetriesPerLayer) ||
            limits.maxRetriesPerLayer < 0) {
            issues.push({ path: '$.limits.maxRetriesPerLayer', message: 'maxRetriesPerLayer 必须是大于等于 0 的整数' });
        }
        else {
            result.maxRetriesPerLayer = limits.maxRetriesPerLayer;
        }
    }
    return result;
}
function validateRequires(requires, issues) {
    if (requires === undefined)
        return undefined;
    if (!isPlainObject(requires)) {
        issues.push({ path: '$.requires', message: 'requires 必须是对象' });
        return undefined;
    }
    checkUnknownKeys(requires, REQUIRES_KEYS, '$.requires', issues);
    const result = {};
    if (requires.executor !== undefined) {
        if (checkNonEmptyString(requires.executor, '$.requires.executor', 'executor', issues)) {
            result.executor = requires.executor.trim();
        }
    }
    const hooks = checkStringArray(requires.hooks, '$.requires.hooks', 'hooks', issues);
    if (hooks !== undefined)
        result.hooks = hooks;
    const tools = checkStringArray(requires.tools, '$.requires.tools', 'tools', issues);
    if (tools !== undefined)
        result.tools = tools;
    const retrievers = checkStringArray(requires.retrievers, '$.requires.retrievers', 'retrievers', issues);
    if (retrievers !== undefined)
        result.retrievers = retrievers;
    const ports = checkStringArray(requires.ports, '$.requires.ports', 'ports', issues);
    if (ports !== undefined)
        result.ports = ports;
    return result;
}
function isStringSchema(schema) {
    if (schema === true)
        return true;
    if (!isPlainObject(schema))
        return false;
    const typeValue = schema.type;
    if (typeof typeValue === 'string')
        return typeValue === 'string';
    if (Array.isArray(typeValue))
        return typeValue.includes('string');
    return false;
}
/** 自动推断 text 输出仅针对显式 type: "string"，避免 schema: true 或联合类型被误判为纯文本 */
function isExactStringSchema(schema) {
    return isPlainObject(schema) && schema.type === 'string';
}
function validateOutputConfig(output, issues) {
    if (!isPlainObject(output)) {
        issues.push({ path: '$.output', message: 'output 必须是对象' });
        return undefined;
    }
    checkUnknownKeys(output, OUTPUT_KEYS, '$.output', issues);
    let schema;
    if (!isJsonSchema(output.schema)) {
        issues.push({ path: '$.output.schema', message: 'output.schema 必须是 JSON Schema 对象或布尔值' });
    }
    else {
        schema = output.schema;
    }
    let format;
    if (output.format !== undefined) {
        if (output.format !== 'json' && output.format !== 'text') {
            issues.push({ path: '$.output.format', message: 'output.format 仅支持 "json" 或 "text"' });
        }
        else {
            format = output.format;
        }
    }
    if (schema !== undefined) {
        const effectiveFormat = format ?? (isExactStringSchema(schema) ? 'text' : 'json');
        if (effectiveFormat === 'text' && !isStringSchema(schema)) {
            issues.push({ path: '$.output.schema', message: 'text 输出要求 output.schema 为 string 类型' });
        }
    }
    if (schema === undefined)
        return undefined;
    return { schema, ...(format !== undefined ? { format } : {}) };
}
function validateAgentConfig(agent, issues) {
    if (agent === undefined)
        return undefined;
    if (!isPlainObject(agent)) {
        issues.push({ path: '$.agent', message: 'agent 必须是对象' });
        return undefined;
    }
    checkUnknownKeys(agent, AGENT_KEYS, '$.agent', issues);
    const result = {};
    if (agent.maxSteps !== undefined) {
        if (typeof agent.maxSteps !== 'number' ||
            !Number.isInteger(agent.maxSteps) ||
            agent.maxSteps < 1 ||
            agent.maxSteps > 32) {
            issues.push({ path: '$.agent.maxSteps', message: 'agent.maxSteps 必须是 1-32 的整数' });
        }
        else {
            result.maxSteps = agent.maxSteps;
        }
    }
    if (agent.toolChoice !== undefined) {
        if (agent.toolChoice !== 'auto' && agent.toolChoice !== 'none' && agent.toolChoice !== 'required') {
            issues.push({ path: '$.agent.toolChoice', message: 'agent.toolChoice 仅支持 auto / none / required' });
        }
        else {
            result.toolChoice = agent.toolChoice;
        }
    }
    if (agent.parallelTools !== undefined) {
        if (typeof agent.parallelTools !== 'boolean') {
            issues.push({ path: '$.agent.parallelTools', message: 'agent.parallelTools 必须是布尔值' });
        }
        else
            result.parallelTools = agent.parallelTools;
    }
    if (agent.maxToolConcurrency !== undefined) {
        if (typeof agent.maxToolConcurrency !== 'number' ||
            !Number.isInteger(agent.maxToolConcurrency) ||
            agent.maxToolConcurrency < 1 ||
            agent.maxToolConcurrency > 16) {
            issues.push({ path: '$.agent.maxToolConcurrency', message: 'agent.maxToolConcurrency 必须是 1-16 的整数' });
        }
        else
            result.maxToolConcurrency = agent.maxToolConcurrency;
    }
    if (agent.toolTimeoutMs !== undefined) {
        if (typeof agent.toolTimeoutMs !== 'number' || !Number.isFinite(agent.toolTimeoutMs) || agent.toolTimeoutMs <= 0) {
            issues.push({ path: '$.agent.toolTimeoutMs', message: 'agent.toolTimeoutMs 必须是正数' });
        }
        else
            result.toolTimeoutMs = agent.toolTimeoutMs;
    }
    if (agent.maxToolOutputBytes !== undefined) {
        if (typeof agent.maxToolOutputBytes !== 'number' ||
            !Number.isInteger(agent.maxToolOutputBytes) ||
            agent.maxToolOutputBytes < 64) {
            issues.push({ path: '$.agent.maxToolOutputBytes', message: 'agent.maxToolOutputBytes 必须是 >=64 的整数' });
        }
        else
            result.maxToolOutputBytes = agent.maxToolOutputBytes;
    }
    if (agent.onMaxSteps !== undefined) {
        if (agent.onMaxSteps !== 'fail' && agent.onMaxSteps !== 'summarize') {
            issues.push({ path: '$.agent.onMaxSteps', message: 'agent.onMaxSteps 仅支持 fail / summarize' });
        }
        else
            result.onMaxSteps = agent.onMaxSteps;
    }
    return result;
}
function validatePipelineConfig(raw, issues) {
    if (raw === undefined)
        return undefined;
    if (!isPlainObject(raw)) {
        issues.push({ path: '$.pipeline', message: 'pipeline 必须是对象' });
        return undefined;
    }
    checkUnknownKeys(raw, ['steps'], '$.pipeline', issues);
    if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
        issues.push({ path: '$.pipeline.steps', message: 'pipeline.steps 必须是非空数组' });
        return undefined;
    }
    if (raw.steps.length > 32) {
        issues.push({ path: '$.pipeline.steps', message: 'pipeline.steps 不能超过 32 步' });
        return undefined;
    }
    const seen = new Set();
    const steps = [];
    raw.steps.forEach((entry, index) => {
        const base = `$.pipeline.steps[${index}]`;
        if (!isPlainObject(entry)) {
            issues.push({ path: base, message: '步骤必须是对象' });
            return;
        }
        checkUnknownKeys(entry, ['id', 'componentId', 'inputMap', 'optional'], base, issues);
        if (typeof entry.id !== 'string' || !ID_RE.test(entry.id)) {
            issues.push({ path: `${base}.id`, message: '步骤 id 无效' });
            return;
        }
        if (seen.has(entry.id)) {
            issues.push({ path: `${base}.id`, message: `步骤 id 重复：${entry.id}` });
            return;
        }
        seen.add(entry.id);
        if (typeof entry.componentId !== 'string' || !entry.componentId.trim()) {
            issues.push({ path: `${base}.componentId`, message: 'componentId 必须是非空字符串' });
            return;
        }
        if (entry.inputMap !== undefined && !isPlainObject(entry.inputMap)) {
            issues.push({ path: `${base}.inputMap`, message: 'inputMap 必须是对象' });
            return;
        }
        if (entry.optional !== undefined && typeof entry.optional !== 'boolean') {
            issues.push({ path: `${base}.optional`, message: 'optional 必须是布尔值' });
            return;
        }
        steps.push({
            id: entry.id,
            componentId: entry.componentId.trim(),
            ...(entry.inputMap !== undefined ? { inputMap: { ...entry.inputMap } } : {}),
            ...(entry.optional !== undefined ? { optional: entry.optional } : {}),
        });
    });
    return { steps };
}
function validateTests(tests, issues) {
    if (tests === undefined)
        return undefined;
    if (!Array.isArray(tests)) {
        issues.push({ path: '$.tests', message: 'tests 必须是数组' });
        return undefined;
    }
    const normalized = [];
    const seenNames = new Set();
    tests.forEach((sample, index) => {
        const basePath = `$.tests[${index}]`;
        if (!isPlainObject(sample)) {
            issues.push({ path: basePath, message: '测试样例必须是对象' });
            return;
        }
        checkUnknownKeys(sample, TEST_SAMPLE_KEYS, basePath, issues);
        let valid = true;
        if (typeof sample.name !== 'string' || !sample.name.trim()) {
            issues.push({ path: `${basePath}.name`, message: 'name 必须是非空字符串' });
            valid = false;
        }
        else if (seenNames.has(sample.name)) {
            issues.push({ path: `${basePath}.name`, message: `测试样例名重复：${sample.name}` });
            valid = false;
        }
        else {
            seenNames.add(sample.name);
        }
        if (!Object.prototype.hasOwnProperty.call(sample, 'input')) {
            issues.push({ path: `${basePath}.input`, message: '测试样例缺少 input' });
            valid = false;
        }
        if (sample.params !== undefined && !isPlainObject(sample.params)) {
            issues.push({ path: `${basePath}.params`, message: 'params 必须是对象' });
            valid = false;
        }
        if (sample.modelOutput !== undefined && typeof sample.modelOutput !== 'string') {
            issues.push({ path: `${basePath}.modelOutput`, message: 'modelOutput 必须是字符串' });
            valid = false;
        }
        if (!valid)
            return;
        normalized.push({
            name: sample.name,
            input: sample.input,
            ...(isPlainObject(sample.params) ? { params: { ...sample.params } } : {}),
            ...(typeof sample.modelOutput === 'string' ? { modelOutput: sample.modelOutput } : {}),
            ...(Object.prototype.hasOwnProperty.call(sample, 'expected') ? { expected: sample.expected } : {}),
        });
    });
    return normalized;
}
/**
 * 校验组件 manifest：未知字段直接拒绝，specVersion 主版本必须匹配，
 * prompt 仅允许 input/params 变量替换，params 默认值必须满足自身 schema。
 */
export function validateComponentManifest(value) {
    const issues = [];
    if (!isPlainObject(value)) {
        return { ok: false, issues: [{ path: '$', message: 'manifest 必须是对象' }] };
    }
    const record = value;
    checkUnknownKeys(record, TOP_LEVEL_KEYS, '$', issues);
    // ── 版本与标识 ──
    const specVersionError = unsupportedSpecVersionMessage(record.specVersion);
    if (specVersionError) {
        issues.push({ path: '$.specVersion', message: specVersionError });
    }
    else if (typeof record.specVersion !== 'string' || !record.specVersion.trim()) {
        issues.push({ path: '$.specVersion', message: 'specVersion 必须是非空字符串' });
    }
    else if (!SPEC_VERSION_RE.test(record.specVersion.trim())) {
        issues.push({
            path: '$.specVersion',
            message: `specVersion「${record.specVersion}」格式无效，应为「主版本.次版本」（如 ${SPEC_VERSION}）`,
        });
    }
    const rawId = record.id;
    if (typeof rawId !== 'string' || !rawId.trim()) {
        issues.push({ path: '$.id', message: 'id 必须是非空字符串' });
    }
    else if (!ID_RE.test(rawId)) {
        issues.push({ path: '$.id', message: 'id 只能由小写字母、数字、点、下划线或连字符组成，且以字母或数字开头' });
    }
    const rawVersion = record.version;
    if (typeof rawVersion !== 'string' || !rawVersion.trim()) {
        issues.push({ path: '$.version', message: 'version 必须是非空字符串' });
    }
    else if (!SEMVER_RE.test(rawVersion)) {
        issues.push({ path: '$.version', message: 'version 必须是 semver（如 1.0.0）' });
    }
    checkNonEmptyString(record.kind, '$.kind', 'kind', issues);
    checkNonEmptyString(record.title, '$.title', 'title', issues);
    if (record.description !== undefined && typeof record.description !== 'string') {
        issues.push({ path: '$.description', message: 'description 必须是字符串' });
    }
    // ── 输入 / 输出 schema ──
    let inputSchemaForTemplate;
    if (!isPlainObject(record.input)) {
        issues.push({ path: '$.input', message: 'input 必须是对象' });
    }
    else {
        checkUnknownKeys(record.input, ['schema'], '$.input', issues);
        if (!isJsonSchema(record.input.schema)) {
            issues.push({ path: '$.input.schema', message: 'input.schema 必须是 JSON Schema 对象或布尔值' });
        }
        else {
            inputSchemaForTemplate = record.input.schema;
        }
    }
    const outputConfig = validateOutputConfig(record.output, issues);
    const paramsSchema = validateParamsSchema(record.params, issues);
    // ── prompt 与模板变量 ──
    let promptConfig;
    if (!isPlainObject(record.prompt)) {
        issues.push({ path: '$.prompt', message: 'prompt 必须是对象' });
    }
    else {
        const promptRecord = record.prompt;
        checkUnknownKeys(promptRecord, PROMPT_KEYS, '$.prompt', issues);
        const template = promptRecord.template;
        const system = promptRecord.system;
        if (typeof template !== 'string' || !template.trim()) {
            issues.push({ path: '$.prompt.template', message: 'prompt.template 必须是非空字符串' });
        }
        if (system !== undefined && typeof system !== 'string') {
            issues.push({ path: '$.prompt.system', message: 'prompt.system 必须是字符串' });
        }
        for (const [field, text] of [
            ['template', template],
            ['system', system],
        ]) {
            if (typeof text !== 'string' || (field === 'system' && text.length === 0))
                continue;
            const templateIssues = validatePromptTemplate(text, {
                inputSchema: inputSchemaForTemplate,
                paramsSchema,
            });
            for (const issue of templateIssues) {
                issues.push({ path: `$.prompt.${field}`, message: issue.message });
            }
        }
        let images;
        if (promptRecord.images !== undefined) {
            if (!Array.isArray(promptRecord.images)) {
                issues.push({ path: '$.prompt.images', message: 'prompt.images 必须是字符串数组' });
            }
            else {
                const validatedImages = [];
                promptRecord.images.forEach((item, index) => {
                    if (typeof item !== 'string' || !item.trim()) {
                        issues.push({ path: `$.prompt.images[${index}]`, message: '图片模板必须是非空字符串' });
                        return;
                    }
                    const templateIssues = validatePromptTemplate(item, {
                        inputSchema: inputSchemaForTemplate,
                        paramsSchema,
                    });
                    for (const issue of templateIssues) {
                        issues.push({ path: `$.prompt.images[${index}]`, message: issue.message });
                    }
                    validatedImages.push(item);
                });
                if (validatedImages.length > 0)
                    images = validatedImages;
            }
        }
        if (typeof template === 'string') {
            promptConfig = {
                template,
                ...(typeof system === 'string' ? { system } : {}),
                ...(images !== undefined ? { images } : {}),
            };
        }
    }
    const modelConfig = validateModelConfig(record.model, issues);
    const limits = validateLimits(record.limits, issues);
    const requires = validateRequires(record.requires, issues);
    const agentConfig = validateAgentConfig(record.agent, issues);
    const pipelineConfig = validatePipelineConfig(record.pipeline, issues);
    const tests = validateTests(record.tests, issues);
    // 内置执行器绑定各自的操作契约：声明错误操作在加载期拒绝
    const effectiveExecutor = requires?.executor ?? (typeof record.kind === 'string' ? record.kind.trim() : undefined);
    const expectedOperation = effectiveExecutor !== undefined ? BUILTIN_EXECUTOR_OPERATIONS[effectiveExecutor] : undefined;
    if (expectedOperation !== undefined) {
        const operation = modelConfig?.operation ?? DEFAULT_OPERATION;
        if (operation !== expectedOperation) {
            const message = effectiveExecutor === 'single-shot'
                ? `single-shot 执行器仅支持 chat 操作；「${operation}」需要声明专用执行器（kind 或 requires.executor）`
                : `内置执行器「${effectiveExecutor}」需要 operation 为「${expectedOperation}」，当前为「${operation}」`;
            issues.push({ path: '$.model.operation', message });
        }
        if (expectedOperation !== 'chat' && promptConfig?.images && promptConfig.images.length > 0) {
            issues.push({
                path: '$.prompt.images',
                message: `内置执行器「${effectiveExecutor}」不支持 prompt.images 图片附件`,
            });
        }
        if (effectiveExecutor !== 'agent' && agentConfig !== undefined) {
            issues.push({
                path: '$.agent',
                message: `agent 配置仅适用于 agent 执行器，当前执行器为「${effectiveExecutor}」`,
            });
        }
    }
    if (issues.length > 0 || outputConfig === undefined || promptConfig === undefined) {
        return { ok: false, issues };
    }
    const manifest = {
        specVersion: record.specVersion.trim(),
        id: record.id,
        version: record.version,
        kind: record.kind,
        title: record.title,
        ...(typeof record.description === 'string' ? { description: record.description } : {}),
        input: { schema: inputSchemaForTemplate },
        output: outputConfig,
        prompt: promptConfig,
        ...(paramsSchema !== undefined ? { params: { schema: paramsSchema } } : {}),
        ...(modelConfig !== undefined ? { model: modelConfig } : {}),
        ...(limits !== undefined ? { limits } : {}),
        ...(requires !== undefined ? { requires } : {}),
        ...(agentConfig !== undefined ? { agent: agentConfig } : {}),
        ...(pipelineConfig !== undefined ? { pipeline: pipelineConfig } : {}),
        ...(tests !== undefined ? { tests } : {}),
    };
    return { ok: true, manifest };
}
/** 输出格式：显式声明优先，否则仅显式 type: "string" 视为 text，其余为 json */
export function resolveOutputFormat(manifest) {
    if (manifest.output.format !== undefined)
        return manifest.output.format;
    return isExactStringSchema(manifest.output.schema) ? 'text' : 'json';
}
/** 解析 manifest，校验失败或 specVersion 主版本不受支持时抛 ComponentError */
export function parseComponentManifest(value) {
    const unsupported = isPlainObject(value) ? unsupportedSpecVersionMessage(value.specVersion) : undefined;
    if (unsupported)
        throw new ComponentError('UNSUPPORTED_SPEC_VERSION', unsupported);
    const result = validateComponentManifest(value);
    if (!result.ok) {
        throw new ComponentError('INVALID_MANIFEST', `组件 manifest 校验失败：${describeIssues(result.issues)}`, {
            issues: result.issues,
        });
    }
    return result.manifest;
}
/** 读取 params schema 声明的默认值（深拷贝，避免调用间共享引用） */
export function readDefaultParams(manifest) {
    const result = {};
    const properties = schemaProperties(manifest.params?.schema);
    if (!properties)
        return result;
    for (const [key, propSchema] of Object.entries(properties)) {
        if (!isPlainObject(propSchema) || !Object.prototype.hasOwnProperty.call(propSchema, 'default'))
            continue;
        result[key] = cloneJsonValue(propSchema.default);
    }
    return result;
}
//# sourceMappingURL=manifest.js.map