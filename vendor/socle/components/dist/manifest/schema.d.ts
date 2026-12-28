import type { JsonSchema } from '@socle/core';
import type { ComponentIssue } from '../runtime/errors.js';
export declare function isPlainObject(value: unknown): value is Record<string, unknown>;
export declare function isJsonSchema(value: unknown): value is JsonSchema;
/** 仅当 schema 是显式声明了 properties 的对象 schema 时返回属性表 */
export declare function schemaProperties(schema: JsonSchema | undefined): Record<string, JsonSchema> | undefined;
/** 仅做 JSON 值深拷贝：manifest 的默认参数与调用方覆盖不能共享同一引用 */
export declare function cloneJsonValue<T>(value: T): T;
/** 把 validateJsonSchema 以 `$` 为根的路径接到外部路径上 */
export declare function prefixIssues(prefix: string, issues: readonly ComponentIssue[]): ComponentIssue[];
