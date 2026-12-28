import { ComponentError } from '../runtime/errors.js';
import { isPlainObject, schemaProperties } from './schema.js';
const RESERVED_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);
const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const INDEX_RE = /^\d+$/;
/**
 * 解析组件提示词模板：只支持 `{{input.x}}` / `{{params.x}}` 变量替换，不做任何逻辑或表达式求值。
 * 未闭合的 `{{` 视为错误；裸 `}}` 保留为普通文本，避免 JSON 示例里的 `}}` 被误判。
 */
export function parsePromptTemplate(template) {
    if (typeof template !== 'string')
        return { ok: false, issues: [{ message: '模板必须是字符串' }] };
    const parts = [];
    const issues = [];
    let cursor = 0;
    while (cursor < template.length) {
        const open = template.indexOf('{{', cursor);
        if (open === -1) {
            parts.push({ kind: 'text', value: template.slice(cursor) });
            break;
        }
        if (open > cursor)
            parts.push({ kind: 'text', value: template.slice(cursor, open) });
        const close = template.indexOf('}}', open + 2);
        if (close === -1) {
            issues.push({ message: '模板变量缺少结束的 }}' });
            break;
        }
        const raw = template.slice(open + 2, close).trim();
        cursor = close + 2;
        if (!raw) {
            issues.push({ message: '模板变量不能为空' });
            continue;
        }
        const parsed = parseVariable(raw);
        if (!parsed.ok) {
            issues.push({ message: parsed.message });
            continue;
        }
        parts.push(parsed.part);
    }
    return issues.length > 0 ? { ok: false, issues } : { ok: true, parts };
}
function parseVariable(raw) {
    const segments = raw.split('.').map(segment => segment.trim());
    const root = segments[0];
    if (root !== 'input' && root !== 'params') {
        return {
            ok: false,
            message: `不支持的模板变量「${raw}」：只允许 {{input.xxx}} 或 {{params.xxx}}`,
        };
    }
    const path = [];
    for (const segment of segments.slice(1)) {
        if (!segment || (!IDENTIFIER_RE.test(segment) && !INDEX_RE.test(segment))) {
            return { ok: false, message: `模板变量「${raw}」的路径无效` };
        }
        if (RESERVED_SEGMENTS.has(segment)) {
            return { ok: false, message: `模板变量「${raw}」包含非法字段「${segment}」` };
        }
        path.push(segment);
    }
    return { ok: true, part: { kind: 'variable', root, path, raw } };
}
/**
 * 校验模板语法与变量引用：变量必须来自 input/params 命名空间，
 * 且当对应 schema 声明了 properties 时，引用字段必须存在。
 */
export function validatePromptTemplate(template, options) {
    const parsed = parsePromptTemplate(template);
    if (!parsed.ok)
        return parsed.issues;
    const issues = [];
    for (const part of parsed.parts) {
        if (part.kind !== 'variable')
            continue;
        if (part.root === 'params' && options.paramsSchema === undefined) {
            issues.push({ message: `模板引用了 ${part.raw}，但组件未声明 params schema` });
            continue;
        }
        const schema = part.root === 'input' ? options.inputSchema : options.paramsSchema;
        const fieldIssue = checkVariablePath(part, schema);
        if (fieldIssue)
            issues.push({ message: fieldIssue });
    }
    return issues;
}
function checkVariablePath(part, schema) {
    let current = schema;
    for (const segment of part.path) {
        if (current === undefined || typeof current === 'boolean' || !isPlainObject(current))
            return undefined;
        const typeValue = current.type;
        const types = Array.isArray(typeValue)
            ? typeValue.filter((item) => typeof item === 'string')
            : typeof typeValue === 'string'
                ? [typeValue]
                : [];
        const isArraySchema = types.includes('array');
        if (INDEX_RE.test(segment) && isArraySchema) {
            const items = current.items;
            // tuple schema（items 为数组）与未声明 items 的数组无法静态判断，交由运行期取值
            if (items === undefined || Array.isArray(items))
                return undefined;
            current = items;
            continue;
        }
        const properties = schemaProperties(current);
        if (properties) {
            if (!Object.prototype.hasOwnProperty.call(properties, segment)) {
                return `模板变量 ${part.raw} 中的字段「${segment}」未在 ${part.root} schema 中声明`;
            }
            current = properties[segment];
            continue;
        }
        if (types.length === 1 && isArraySchema) {
            return `模板变量 ${part.raw} 中的字段「${segment}」位于数组上，请使用数字下标`;
        }
        if (types.length === 1 && ['string', 'number', 'integer', 'boolean', 'null'].includes(types[0] ?? '')) {
            return `模板变量 ${part.raw} 中的字段「${segment}」无法在 ${types[0]} 类型上访问`;
        }
        return undefined;
    }
    return undefined;
}
/** 渲染模板：缺失的可选值渲染为空字符串，对象与数组渲染为 JSON 文本 */
export function renderPromptTemplate(template, scope) {
    const parsed = parsePromptTemplate(template);
    if (!parsed.ok) {
        throw new ComponentError('TEMPLATE_ERROR', `提示词模板无效：${parsed.issues.map(issue => issue.message).join('；')}`);
    }
    let output = '';
    for (const part of parsed.parts) {
        if (part.kind === 'text') {
            output += part.value;
            continue;
        }
        const rootValue = part.root === 'input' ? scope.input : scope.params;
        const value = resolvePath(rootValue, part.path);
        if (value === undefined || value === null)
            continue;
        output += renderValue(value, part.raw);
    }
    return output;
}
function resolvePath(root, path) {
    let current = root;
    for (const segment of path) {
        if (current === null || current === undefined || typeof current !== 'object')
            return undefined;
        if (!Object.prototype.hasOwnProperty.call(current, segment))
            return undefined;
        current = current[segment];
    }
    return current;
}
function renderValue(value, raw) {
    if (typeof value === 'string')
        return value;
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint')
        return String(value);
    try {
        const serialized = JSON.stringify(value);
        return serialized === undefined ? '' : serialized;
    }
    catch (error) {
        throw new ComponentError('TEMPLATE_ERROR', `模板变量「${raw}」无法序列化为文本`, { cause: error });
    }
}
//# sourceMappingURL=template.js.map