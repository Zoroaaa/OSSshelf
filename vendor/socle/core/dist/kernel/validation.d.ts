import type { JsonSchema } from '@socle/spec';
export interface ValidationIssue {
    path: string;
    message: string;
}
export type JsonParseResult = {
    ok: true;
    value: unknown;
} | {
    ok: false;
};
/** 从模型输出文本中提取 JSON：裸 JSON、任意 ```json/``` 代码块、或夹带说明文字的首个合法对象/数组。 */
export declare function extractJson(text: string): JsonParseResult;
export declare function deepEqual(a: unknown, b: unknown): boolean;
/**
 * JSON Schema 子集校验：type / enum / const / properties / required / additionalProperties / dependentRequired /
 * items（单 schema 与元组）/ prefixItems / uniqueItems (O(n)) / minItems / maxItems / minLength / maxLength /
 * pattern / minimum / maximum / exclusiveMinimum / exclusiveMaximum / multipleOf /
 * allOf / anyOf / oneOf / not / if-then-else / boolean schema。
 * 未知关键字忽略；不依赖 eval，可在 Workers 与 Node 下运行。
 */
export declare function validateJsonSchema(schema: JsonSchema, value: unknown, path?: string): ValidationIssue[];
