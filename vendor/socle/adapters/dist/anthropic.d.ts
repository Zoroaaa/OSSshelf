import { type ChatOperationInput, type ChatOperationOutput, type OperationDriver } from '@socle/core';
export interface AnthropicDriverOptions {
    /** 注入 fetch（测试或自定义网络层）；默认 globalThis.fetch */
    fetch?: typeof fetch;
    /** Anthropic API 版本头，默认 2023-06-01 */
    apiVersion?: string;
    /** 未指定 maxTokens 时的默认输出上限（Anthropic 接口必填 max_tokens） */
    defaultMaxTokens?: number;
}
/**
 * Anthropic 原生 Messages 协议的 chat driver。
 * - 鉴权走 x-api-key + anthropic-version；system 消息合并到顶层 system 字段
 * - policy.systemPrompt 仅在输入没有 system 消息时前置；图片转 base64 image block
 * - policy.thinking.enabled 为 true 时启用扩展思考（budget_tokens 默认 1024），并按官方要求省略 temperature
 * - 429/5xx/529 可重试，400/401/403/422 不可重试，交由内核按层降级
 * - invokeStream 走 SSE：解析 content_block_delta 的 text/thinking、
 *   message_start / message_delta 的用量以及 message_stop 结束标记
 */
export declare function createAnthropicChatDriver(options?: AnthropicDriverOptions): OperationDriver<ChatOperationInput, ChatOperationOutput>;
