import { ModelCallError, type ChatMessage, type ChatMessageContent, type ChatOperationInput, type ChatRole, type ChatToolCall, type ChatToolDefinition, type ChatUsage, type ThinkingParamConfig } from '@socle/core';
/** 校验 chat 输入（非空 messages，role/content/tools 合法）；不合法抛不可重试的 INVALID_INPUT */
export declare function assertChatInput(input: unknown): ChatOperationInput;
/** 默认系统提示词注入：仅当输入没有 system 消息时前置，不覆盖调用方显式 system */
export declare function applySystemPrompt(messages: ChatMessage[], systemPrompt: string | undefined): ChatMessage[];
/** 文本内容抽取：兼容字符串与数组分段（部分 OpenAI 兼容网关返回 content: [{ type, text }]） */
export declare function extractTextContent(content: unknown): string;
/** 抽平消息内容中的文本部分（tool 消息与 OpenAI tool 结果只接受字符串） */
export declare function flattenMessageText(content: ChatMessageContent): string;
export interface OpenAiMessage {
    role: ChatRole;
    content: unknown;
    tool_calls?: Array<{
        id: string;
        type: 'function';
        function: {
            name: string;
            arguments: string;
        };
    }>;
    tool_call_id?: string;
    name?: string;
}
/** 内核消息 → OpenAI 兼容 / Workers AI 的 messages 形状（图片转 image_url、PDF 文件转 file part，assistant toolCalls 转 tool_calls） */
export declare function toOpenAiMessages(messages: ChatMessage[]): OpenAiMessage[];
/** 内核工具定义 → OpenAI 兼容 / Workers AI 的 tools 数组 */
export declare function toOpenAiTools(tools: readonly ChatToolDefinition[]): Array<Record<string, unknown>>;
export declare function toOpenAiToolChoice(choice: ChatOperationInput['toolChoice']): string | undefined;
/** 解析 OpenAI 兼容 / Workers AI 响应中的 tool_calls 数组 */
export declare function readOpenAiToolCalls(raw: unknown): ChatToolCall[] | undefined;
export declare function parseRetryAfterMs(header: string | null): number | undefined;
/** OpenAI 兼容 HTTP 错误分类：429 限流 / 5xx 服务端 / 401·403 鉴权 / 400·422 请求错误 */
export declare function createOpenAiHttpError(status: number, body: string, retryAfterMs?: number): ModelCallError;
/**
 * 把模型/供应商级思考参数注入请求体。
 * 支持三种厂商约定：boolean（enable_thinking: true/false）、string（reasoning_effort: 'medium'）、
 * object（thinking: { type: 'enabled' }，或 nestedKey 指定的嵌套键）。
 */
export declare function applyThinkingParam(body: Record<string, unknown>, param: ThinkingParamConfig, enabled: boolean): void;
export declare function firstNonEmptyString(...values: unknown[]): string | undefined;
/** 兼容 OpenAI（prompt_tokens/completion_tokens）与自定义（input_tokens/output_tokens）用量字段 */
export declare function normalizeUsage(usage: unknown): ChatUsage | undefined;
export declare function collectUsage(accumulator: ChatUsage | undefined, usage: ChatUsage | undefined): ChatUsage | undefined;
/** 错误已带本次调用用量时再叠加之前的用量，保证扩容 / 模式重试后的总用量不丢 */
export declare function mergeErrorUsage(error: unknown, extra: ChatUsage | undefined): unknown;
export declare function messageOf(error: unknown): string;
/**
 * 从上游 HTTP 错误正文中提取可读摘要：兼容 OpenAI / OpenRouter / Anthropic 的嵌套 error JSON、
 * 非严格 JSON 的 metadata.raw 与 HTML 网关错误页，避免把整段原始响应塞进错误消息。
 */
export declare function extractProviderErrorDetail(body: string, limit?: number): string;
/** fetch/底层异常 → ModelCallError：信号中止判 ABORTED，其余按网络瞬时错误（可重试） */
export declare function classifyTransportError(error: unknown, signal: AbortSignal): ModelCallError;
/** 与 AbortSignal 竞速：binding 类调用（如 Workers AI）不支持 signal 时靠它及时响应取消/超时 */
export declare function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T>;
