import { DEFAULT_MAX_RETRIES_PER_TARGET, DEFAULT_OPERATION, } from '@socle/spec';
import { PolicyError } from '../shared/errors.js';
const LAYER_NAMES = ['component', 'host', 'user', 'call'];
const LAYER_PRECEDENCE = ['call', 'user', 'host', 'component'];
export function isPolicyLayers(input) {
    if (!input || typeof input !== 'object')
        return false;
    return LAYER_NAMES.some(name => Object.prototype.hasOwnProperty.call(input, name));
}
/**
 * 固定四层合并：call > user > host > component，逐键取最高优先级的已定义值。
 * 不硬编码字段清单——新增策略字段无需修改解析逻辑。
 * 例外：thinking 的子字段按层合并，上层只改 enabled/budgetTokens 时仍继承下层的 param。
 */
export function mergePolicyLayers(layers) {
    const merged = {};
    for (const name of LAYER_PRECEDENCE) {
        const layer = layers[name];
        if (!layer)
            continue;
        for (const [key, value] of Object.entries(layer)) {
            if (value === undefined)
                continue;
            if (key === 'thinking' && merged.thinking !== undefined) {
                // 先出现的层优先级更高：以它为准，低层只补缺
                merged.thinking = {
                    ...value,
                    ...merged.thinking,
                };
                continue;
            }
            if (merged[key] === undefined)
                merged[key] = value;
        }
    }
    return merged;
}
/** 相同来源与模型自动去重，保留首次出现的顺序 */
export function dedupeTargets(targets) {
    const seen = new Set();
    const out = [];
    for (const target of targets) {
        const key = target.kind === 'external' ? `external:${target.providerId}:${target.model ?? ''}` : `workers:${target.model}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        out.push(target);
    }
    return out;
}
function assertThinkingParam(value, path) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new PolicyError(`${path} 必须是对象`);
    }
    const record = value;
    if (record.format !== 'object' && record.format !== 'boolean' && record.format !== 'string') {
        throw new PolicyError(`${path}.format 仅支持 object / boolean / string`);
    }
    if (typeof record.paramName !== 'string' || !record.paramName.trim()) {
        throw new PolicyError(`${path}.paramName 不能为空`);
    }
    if (record.nestedKey !== undefined && typeof record.nestedKey !== 'string') {
        throw new PolicyError(`${path}.nestedKey 必须是字符串`);
    }
    for (const key of ['enabledValue', 'disabledValue']) {
        const candidate = record[key];
        if (candidate !== undefined && typeof candidate !== 'string' && typeof candidate !== 'boolean') {
            throw new PolicyError(`${path}.${key} 必须是字符串或布尔值`);
        }
    }
    const param = {
        format: record.format,
        paramName: record.paramName.trim(),
    };
    if (typeof record.nestedKey === 'string' && record.nestedKey.trim())
        param.nestedKey = record.nestedKey.trim();
    if (typeof record.enabledValue === 'string' || typeof record.enabledValue === 'boolean') {
        param.enabledValue = record.enabledValue;
    }
    if (typeof record.disabledValue === 'string' || typeof record.disabledValue === 'boolean') {
        param.disabledValue = record.disabledValue;
    }
    return param;
}
function assertThinking(value, path) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new PolicyError(`${path} 必须是对象`);
    }
    const record = value;
    if (record.enabled !== undefined && typeof record.enabled !== 'boolean') {
        throw new PolicyError(`${path}.enabled 必须是布尔值`);
    }
    if (record.budgetTokens !== undefined &&
        (typeof record.budgetTokens !== 'number' || !Number.isInteger(record.budgetTokens) || record.budgetTokens <= 0)) {
        throw new PolicyError(`${path}.budgetTokens 必须是正整数`);
    }
    const thinking = {};
    if (typeof record.enabled === 'boolean')
        thinking.enabled = record.enabled;
    if (record.param !== undefined)
        thinking.param = assertThinkingParam(record.param, `${path}.param`);
    if (typeof record.budgetTokens === 'number')
        thinking.budgetTokens = record.budgetTokens;
    return thinking;
}
/** 校验模型级默认设置；字段名与策略覆盖一致，便于作为 host 与 target 之间的默认层 */
export function assertTargetSettings(value, path) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new PolicyError(`${path} 必须是对象`);
    }
    const record = value;
    const settings = {};
    if (record.temperature !== undefined) {
        if (typeof record.temperature !== 'number' ||
            !Number.isFinite(record.temperature) ||
            record.temperature < 0 ||
            record.temperature > 2) {
            throw new PolicyError(`${path}.temperature 必须在 0 到 2 之间`);
        }
        settings.temperature = record.temperature;
    }
    if (record.maxTokens !== undefined) {
        if (typeof record.maxTokens !== 'number' || !Number.isInteger(record.maxTokens) || record.maxTokens <= 0) {
            throw new PolicyError(`${path}.maxTokens 必须是正整数`);
        }
        settings.maxTokens = record.maxTokens;
    }
    if (record.timeoutMs !== undefined) {
        if (typeof record.timeoutMs !== 'number' || !Number.isFinite(record.timeoutMs) || record.timeoutMs <= 0) {
            throw new PolicyError(`${path}.timeoutMs 必须是正数`);
        }
        settings.timeoutMs = record.timeoutMs;
    }
    if (record.systemPrompt !== undefined) {
        if (typeof record.systemPrompt !== 'string') {
            throw new PolicyError(`${path}.systemPrompt 必须是字符串`);
        }
        settings.systemPrompt = record.systemPrompt;
    }
    if (record.thinking !== undefined) {
        settings.thinking = assertThinking(record.thinking, `${path}.thinking`);
    }
    return settings;
}
function assertTarget(target, index) {
    if (!target || typeof target !== 'object')
        throw new PolicyError(`targets[${index}] 必须是对象`);
    const record = target;
    if (record.settings !== undefined) {
        assertTargetSettings(record.settings, `targets[${index}].settings`);
    }
    if (record.kind === 'external') {
        if (typeof record.providerId !== 'string' || !record.providerId) {
            throw new PolicyError(`targets[${index}].providerId 不能为空`);
        }
        if (record.model !== undefined && typeof record.model !== 'string') {
            throw new PolicyError(`targets[${index}].model 必须是字符串`);
        }
        return;
    }
    if (record.kind === 'workers') {
        if (typeof record.model !== 'string' || !record.model) {
            throw new PolicyError(`targets[${index}].model 不能为空`);
        }
        return;
    }
    throw new PolicyError(`targets[${index}].kind 仅支持 external 或 workers`);
}
export function resolveModelPolicy(input, fallbackOperation = DEFAULT_OPERATION) {
    const layers = isPolicyLayers(input) ? input : input ? { call: input } : {};
    const merged = mergePolicyLayers(layers);
    const operation = merged.operation ?? fallbackOperation;
    if (typeof operation !== 'string' || !operation.trim())
        throw new PolicyError('operation 不能为空');
    let targets = [];
    if (merged.targets !== undefined) {
        if (!Array.isArray(merged.targets))
            throw new PolicyError('targets 必须是数组');
        merged.targets.forEach((target, index) => assertTarget(target, index));
        targets = dedupeTargets(merged.targets);
    }
    const maxRetriesPerTarget = merged.maxRetriesPerTarget ?? DEFAULT_MAX_RETRIES_PER_TARGET;
    if (!Number.isInteger(maxRetriesPerTarget) || maxRetriesPerTarget < 0) {
        throw new PolicyError('maxRetriesPerTarget 必须是大于等于 0 的整数');
    }
    const maxTokens = merged.maxTokens;
    if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens <= 0)) {
        throw new PolicyError('maxTokens 必须是正整数');
    }
    const temperature = merged.temperature;
    if (temperature !== undefined &&
        (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature < 0 || temperature > 2)) {
        throw new PolicyError('temperature 必须在 0 到 2 之间');
    }
    const timeoutMs = merged.timeoutMs;
    if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
        throw new PolicyError('timeoutMs 必须是正数');
    }
    let systemPrompt;
    if (merged.systemPrompt !== undefined) {
        if (typeof merged.systemPrompt !== 'string')
            throw new PolicyError('systemPrompt 必须是字符串');
        systemPrompt = merged.systemPrompt;
    }
    let thinking;
    if (merged.thinking !== undefined)
        thinking = assertThinking(merged.thinking, 'thinking');
    const output = merged.output;
    const json = merged.json ?? Boolean(output && (output.schema !== undefined || output.validate !== undefined));
    const resolved = { operation, targets, json, maxRetriesPerTarget };
    if (maxTokens !== undefined)
        resolved.maxTokens = maxTokens;
    if (temperature !== undefined)
        resolved.temperature = temperature;
    if (timeoutMs !== undefined)
        resolved.timeoutMs = timeoutMs;
    if (systemPrompt !== undefined)
        resolved.systemPrompt = systemPrompt;
    if (thinking !== undefined)
        resolved.thinking = thinking;
    if (output !== undefined)
        resolved.output = output;
    return resolved;
}
/**
 * 计算单个目标的生效策略：target.settings 覆盖 host/component 默认，但 user/call 覆盖仍优先。
 * 这样「模型默认参数」可以压过全局默认值，而调试台等单次调用覆盖不会被模型默认吃掉。
 */
export function resolvePolicyForTarget(input, fallbackOperation, settings) {
    if (!settings || Object.keys(settings).length === 0)
        return resolveModelPolicy(input, fallbackOperation);
    const layers = isPolicyLayers(input) ? input : input ? { call: input } : {};
    const host = layers.host;
    const hostMerged = { ...(host ?? {}) };
    // 跳过 undefined 键，避免 { temperature: undefined } 把 host 默认值冲掉
    for (const [key, value] of Object.entries(settings)) {
        if (value === undefined)
            continue;
        if (key === 'thinking') {
            const thinkingMerged = { ...(host?.thinking ?? {}) };
            for (const [tKey, tValue] of Object.entries(value)) {
                if (tValue !== undefined)
                    thinkingMerged[tKey] = tValue;
            }
            hostMerged.thinking = thinkingMerged;
            continue;
        }
        hostMerged[key] = value;
    }
    return resolveModelPolicy({ ...layers, host: hostMerged }, fallbackOperation);
}
//# sourceMappingURL=policy.js.map