import type { JsonSchema } from '@socle/core';
export type TemplateVariableRoot = 'input' | 'params';
export type TemplateFilterName = 'default' | 'join' | 'truncate' | 'trim' | 'upper' | 'lower';
export interface TemplateFilter {
    name: TemplateFilterName;
    arg?: string;
}
export type TemplatePart = {
    kind: 'text';
    value: string;
} | {
    kind: 'variable';
    root: TemplateVariableRoot;
    path: string[];
    raw: string;
    filters?: TemplateFilter[];
};
export interface TemplateIssue {
    message: string;
}
export type TemplateParseResult = {
    ok: true;
    parts: TemplatePart[];
} | {
    ok: false;
    issues: TemplateIssue[];
};
/**
 * 解析组件提示词模板：支持 `{{input.x}}` / `{{params.x}}` 变量替换与可选纯展示管道过滤器
 * （default / join / truncate / trim / upper / lower），不做逻辑表达式求值或 eval。
 * 未闭合的 `{{` 视为错误；裸 `}}` 保留为普通文本，避免 JSON 示例里的 `}}` 被误判。
 */
export declare function parsePromptTemplate(template: string): TemplateParseResult;
export interface PromptTemplateValidationOptions {
    inputSchema?: JsonSchema;
    paramsSchema?: JsonSchema;
}
/**
 * 校验模板语法与变量引用：变量必须来自 input/params 命名空间，
 * 且当对应 schema 声明了 properties 时，引用字段必须存在。
 */
export declare function validatePromptTemplate(template: string, options: PromptTemplateValidationOptions): TemplateIssue[];
export interface TemplateScope {
    input: unknown;
    params: Record<string, unknown>;
}
/** 渲染模板：缺失的可选值渲染为空字符串，对象与数组渲染为 JSON 文本 */
export declare function renderPromptTemplate(template: string, scope: TemplateScope): string;
