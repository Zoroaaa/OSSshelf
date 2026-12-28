function tryParse(text) {
    try {
        return { ok: true, value: JSON.parse(text) };
    }
    catch {
        return { ok: false };
    }
}
/**
 * 寻找从 start 开始的配对 JSON 结束位置（尊重双引号字符串与转义）。
 * 遇到括号不匹配或未闭合时返回 -1。
 */
function findBalancedJsonEnd(text, start) {
    const stack = [];
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
        const char = text[index];
        if (inString) {
            if (escaped)
                escaped = false;
            else if (char === '\\')
                escaped = true;
            else if (char === '"')
                inString = false;
            continue;
        }
        if (char === '"') {
            inString = true;
            continue;
        }
        if (char === '{')
            stack.push('}');
        else if (char === '[')
            stack.push(']');
        else if (char === '}' || char === ']') {
            const expected = stack.pop();
            if (expected !== char)
                return -1;
            if (stack.length === 0)
                return index;
        }
    }
    return -1;
}
/** 从模型输出文本中提取 JSON：裸 JSON、任意 ```json/``` 代码块、或夹带说明文字的首个合法对象/数组。 */
export function extractJson(text) {
    if (typeof text !== 'string')
        return { ok: false };
    const trimmed = text.trim();
    if (!trimmed)
        return { ok: false };
    const direct = tryParse(trimmed);
    if (direct.ok)
        return direct;
    // 优先尝试带 json 语言标记的代码块，其次尝试其他代码块，避免前置说明代码块遮挡真实结果
    const fenceRe = /```([A-Za-z0-9_-]*)\s*([\s\S]*?)```/g;
    const otherFences = [];
    for (let match = fenceRe.exec(trimmed); match !== null; match = fenceRe.exec(trimmed)) {
        const lang = (match[1] ?? '').toLowerCase();
        const body = (match[2] ?? '').trim();
        if (!body)
            continue;
        if (lang === 'json') {
            const parsed = tryParse(body);
            if (parsed.ok)
                return parsed;
        }
        else {
            otherFences.push(body);
        }
    }
    for (const body of otherFences) {
        const parsed = tryParse(body);
        if (parsed.ok)
            return parsed;
    }
    for (let index = 0; index < trimmed.length; index += 1) {
        const char = trimmed[index];
        if (char !== '{' && char !== '[')
            continue;
        const end = findBalancedJsonEnd(trimmed, index);
        if (end === -1)
            continue;
        const parsed = tryParse(trimmed.slice(index, end + 1));
        if (parsed.ok)
            return parsed;
    }
    return { ok: false };
}
function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function describeType(value) {
    if (value === null)
        return 'null';
    if (Array.isArray(value))
        return 'array';
    if (typeof value === 'number')
        return Number.isInteger(value) ? 'integer' : 'number';
    return typeof value;
}
function matchesType(type, value) {
    switch (type) {
        case 'string':
            return typeof value === 'string';
        case 'number':
            return typeof value === 'number' && Number.isFinite(value);
        case 'integer':
            return typeof value === 'number' && Number.isInteger(value);
        case 'boolean':
            return typeof value === 'boolean';
        case 'null':
            return value === null;
        case 'array':
            return Array.isArray(value);
        case 'object':
            return isRecord(value);
        default:
            // 未知 type 关键字不拦截，避免校验器比 schema 更严格
            return true;
    }
}
export function deepEqual(a, b) {
    if (Object.is(a, b))
        return true;
    if (a === b)
        return true;
    if (typeof a !== typeof b)
        return false;
    if (Array.isArray(a) && Array.isArray(b)) {
        return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
    }
    if (isRecord(a) && isRecord(b)) {
        const aKeys = Object.keys(a);
        const bKeys = Object.keys(b);
        if (aKeys.length !== bKeys.length)
            return false;
        return aKeys.every(key => Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]));
    }
    return false;
}
function canonicalKey(value) {
    if (value === null)
        return 'null';
    if (typeof value === 'object') {
        if (Array.isArray(value))
            return `[${value.map(canonicalKey).join(',')}]`;
        const record = value;
        return `{${Object.keys(record)
            .sort()
            .map(key => `${JSON.stringify(key)}:${canonicalKey(record[key])}`)
            .join(',')}}`;
    }
    if (typeof value === 'number' && Object.is(value, -0))
        return 'num:0';
    return `${typeof value}:${JSON.stringify(value)}`;
}
function childPath(path, key) {
    return /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}
/**
 * JSON Schema 子集校验：type / enum / const / properties / required / additionalProperties / dependentRequired /
 * items（单 schema 与元组）/ prefixItems / uniqueItems (O(n)) / minItems / maxItems / minLength / maxLength /
 * pattern / minimum / maximum / exclusiveMinimum / exclusiveMaximum / multipleOf /
 * allOf / anyOf / oneOf / not / if-then-else / boolean schema。
 * 未知关键字忽略；不依赖 eval，可在 Workers 与 Node 下运行。
 */
export function validateJsonSchema(schema, value, path = '$') {
    if (schema === true)
        return [];
    if (schema === false)
        return [{ path, message: 'schema 为 false，不接受任何值' }];
    if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) {
        return [{ path, message: '无效的 JSON Schema' }];
    }
    const s = schema;
    const issues = [];
    if (s.type !== undefined) {
        const types = Array.isArray(s.type)
            ? s.type.filter((item) => typeof item === 'string')
            : typeof s.type === 'string'
                ? [s.type]
                : [];
        if (types.length > 0 && !types.some(type => matchesType(type, value))) {
            issues.push({ path, message: `类型应为 ${types.join(' | ')}，实际为 ${describeType(value)}` });
            return issues;
        }
    }
    if (Array.isArray(s.enum) && !s.enum.some(candidate => deepEqual(candidate, value))) {
        issues.push({ path, message: `取值必须是枚举之一：${JSON.stringify(s.enum)}` });
    }
    if (Object.prototype.hasOwnProperty.call(s, 'const') && !deepEqual(s.const, value)) {
        issues.push({ path, message: `取值必须等于 ${JSON.stringify(s.const)}` });
    }
    if (typeof value === 'string') {
        if (typeof s.minLength === 'number' && value.length < s.minLength) {
            issues.push({ path, message: `长度不能小于 ${s.minLength}` });
        }
        if (typeof s.maxLength === 'number' && value.length > s.maxLength) {
            issues.push({ path, message: `长度不能大于 ${s.maxLength}` });
        }
        if (typeof s.pattern === 'string') {
            try {
                if (!new RegExp(s.pattern).test(value))
                    issues.push({ path, message: `不匹配模式 ${s.pattern}` });
            }
            catch {
                // 无效正则忽略，交由 schema 作者修正
            }
        }
    }
    if (typeof value === 'number') {
        if (typeof s.minimum === 'number' && value < s.minimum) {
            issues.push({ path, message: `不能小于 ${s.minimum}` });
        }
        if (typeof s.maximum === 'number' && value > s.maximum) {
            issues.push({ path, message: `不能大于 ${s.maximum}` });
        }
        if (typeof s.exclusiveMinimum === 'number' && value <= s.exclusiveMinimum) {
            issues.push({ path, message: `必须大于 ${s.exclusiveMinimum}` });
        }
        if (typeof s.exclusiveMaximum === 'number' && value >= s.exclusiveMaximum) {
            issues.push({ path, message: `必须小于 ${s.exclusiveMaximum}` });
        }
        if (typeof s.multipleOf === 'number' && s.multipleOf > 0 && Number.isFinite(s.multipleOf)) {
            const quotient = value / s.multipleOf;
            const epsilon = 1e-10 * Math.max(1, Math.abs(quotient));
            if (Math.abs(quotient - Math.round(quotient)) > epsilon) {
                issues.push({ path, message: `必须是 ${s.multipleOf} 的倍数` });
            }
        }
    }
    if (Array.isArray(value)) {
        if (typeof s.minItems === 'number' && value.length < s.minItems) {
            issues.push({ path, message: `元素个数不能少于 ${s.minItems}` });
        }
        if (typeof s.maxItems === 'number' && value.length > s.maxItems) {
            issues.push({ path, message: `元素个数不能多于 ${s.maxItems}` });
        }
        if (s.uniqueItems === true) {
            const seen = new Map();
            for (let i = 0; i < value.length; i += 1) {
                const key = canonicalKey(value[i]);
                const first = seen.get(key);
                if (first !== undefined) {
                    issues.push({ path: `${path}[${i}]`, message: `数组元素不能重复（与下标 ${first} 相同）` });
                }
                else {
                    seen.set(key, i);
                }
            }
        }
        if (Array.isArray(s.prefixItems)) {
            const prefixSchemas = s.prefixItems;
            value.forEach((item, index) => {
                const itemSchema = prefixSchemas[index];
                if (itemSchema !== undefined) {
                    issues.push(...validateJsonSchema(itemSchema, item, `${path}[${index}]`));
                }
                else if (s.items === false) {
                    issues.push({ path: `${path}[${index}]`, message: '不允许超出 prefixItems 长度的额外元素' });
                }
                else if (typeof s.items === 'object' || s.items === true) {
                    issues.push(...validateJsonSchema(s.items, item, `${path}[${index}]`));
                }
            });
        }
        else if (Array.isArray(s.items)) {
            const tupleSchemas = s.items;
            value.forEach((item, index) => {
                const itemSchema = tupleSchemas[index];
                if (itemSchema !== undefined) {
                    issues.push(...validateJsonSchema(itemSchema, item, `${path}[${index}]`));
                }
                else if (s.additionalItems === false) {
                    issues.push({ path: `${path}[${index}]`, message: '不允许超出元组长度的额外元素' });
                }
                else if (typeof s.additionalItems === 'object' || s.additionalItems === true) {
                    issues.push(...validateJsonSchema(s.additionalItems, item, `${path}[${index}]`));
                }
            });
        }
        else if (s.items !== undefined) {
            const itemSchema = s.items;
            value.forEach((item, index) => {
                issues.push(...validateJsonSchema(itemSchema, item, `${path}[${index}]`));
            });
        }
    }
    if (isRecord(value)) {
        if (Array.isArray(s.required)) {
            for (const key of s.required) {
                if (typeof key === 'string' && !Object.prototype.hasOwnProperty.call(value, key)) {
                    issues.push({ path: childPath(path, key), message: '缺少必填字段' });
                }
            }
        }
        if (isRecord(s.dependentRequired)) {
            for (const [trigger, deps] of Object.entries(s.dependentRequired)) {
                if (!Object.prototype.hasOwnProperty.call(value, trigger) || !Array.isArray(deps))
                    continue;
                for (const dep of deps) {
                    if (typeof dep === 'string' && !Object.prototype.hasOwnProperty.call(value, dep)) {
                        issues.push({ path: childPath(path, dep), message: `存在字段「${trigger}」时必须同时提供「${dep}」` });
                    }
                }
            }
        }
        const properties = isRecord(s.properties) ? s.properties : undefined;
        if (properties) {
            for (const [key, subSchema] of Object.entries(properties)) {
                if (Object.prototype.hasOwnProperty.call(value, key)) {
                    issues.push(...validateJsonSchema(subSchema, value[key], childPath(path, key)));
                }
            }
        }
        if (s.additionalProperties !== undefined) {
            const known = properties ?? {};
            for (const key of Object.keys(value)) {
                if (Object.prototype.hasOwnProperty.call(known, key))
                    continue;
                if (s.additionalProperties === false) {
                    issues.push({ path: childPath(path, key), message: '不允许的额外字段' });
                }
                else if (typeof s.additionalProperties === 'object' || s.additionalProperties === true) {
                    issues.push(...validateJsonSchema(s.additionalProperties, value[key], childPath(path, key)));
                }
            }
        }
    }
    if (Array.isArray(s.allOf)) {
        for (const sub of s.allOf)
            issues.push(...validateJsonSchema(sub, value, path));
    }
    if (Array.isArray(s.anyOf)) {
        const matched = s.anyOf.some(sub => validateJsonSchema(sub, value, path).length === 0);
        if (!matched)
            issues.push({ path, message: '不满足 anyOf 中任一分支' });
    }
    if (Array.isArray(s.oneOf)) {
        const matched = s.oneOf.filter(sub => validateJsonSchema(sub, value, path).length === 0).length;
        if (matched !== 1)
            issues.push({ path, message: `必须恰好满足 oneOf 中的一个分支（当前 ${matched} 个）` });
    }
    if (Object.prototype.hasOwnProperty.call(s, 'not')) {
        if (validateJsonSchema(s.not, value, path).length === 0) {
            issues.push({ path, message: '不得满足 not 描述' });
        }
    }
    if (Object.prototype.hasOwnProperty.call(s, 'if')) {
        const condMatched = validateJsonSchema(s.if, value, path).length === 0;
        if (condMatched && Object.prototype.hasOwnProperty.call(s, 'then')) {
            issues.push(...validateJsonSchema(s.then, value, path));
        }
        else if (!condMatched && Object.prototype.hasOwnProperty.call(s, 'else')) {
            issues.push(...validateJsonSchema(s.else, value, path));
        }
    }
    return issues;
}
//# sourceMappingURL=validation.js.map