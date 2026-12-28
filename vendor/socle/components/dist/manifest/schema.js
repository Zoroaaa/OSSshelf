export function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function isJsonSchema(value) {
    return typeof value === 'boolean' || isPlainObject(value);
}
/** 仅当 schema 是显式声明了 properties 的对象 schema 时返回属性表 */
export function schemaProperties(schema) {
    if (!isPlainObject(schema))
        return undefined;
    const properties = schema.properties;
    return isPlainObject(properties) ? properties : undefined;
}
/** 仅做 JSON 值深拷贝：manifest 的默认参数与调用方覆盖不能共享同一引用 */
export function cloneJsonValue(value) {
    if (Array.isArray(value))
        return value.map(item => cloneJsonValue(item));
    if (isPlainObject(value)) {
        const clone = {};
        for (const [key, item] of Object.entries(value))
            clone[key] = cloneJsonValue(item);
        return clone;
    }
    return value;
}
/** 把 validateJsonSchema 以 `$` 为根的路径接到外部路径上 */
export function prefixIssues(prefix, issues) {
    return issues.map(issue => ({
        path: issue.path === '$' ? prefix : `${prefix}${issue.path.replace(/^\$/, '')}`,
        message: issue.message,
    }));
}
//# sourceMappingURL=schema.js.map