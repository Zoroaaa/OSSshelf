import { type ChatOperationInput, type ChatOperationOutput, type OperationDriver } from '@socle/core';
export interface OpenAiCompatibleDriverOptions {
    /** 注入 fetch（测试或自定义网络层）；默认 globalThis.fetch */
    fetch?: typeof fetch;
}
/**
 * OpenAI 兼容的外部 chat driver。
 * - 请求体降级：优先按 policy.thinking.param 注入思考开关；未配置时推理模型（nemotron/qwen）自动关闭思考；
 *   400/422 时逐级去掉扩展参数重试
 * - policy.systemPrompt 仅在输入没有 system 消息时前置；图片内容转 image_url part
 * - baseUrl 只填域名时，404 回退到 `${baseUrl}/v1/chat/completions`
 * - 空正文 / JSON 被截断且 finish_reason=length 时扩容重试一次（上限 8192）
 * - 瞬时错误（429/5xx/网络）抛可重试 ModelCallError，由内核按层重试与降级
 * - invokeStream 走 SSE：增量上报正文 / reasoning 片段，流内扩容重试前发 reset 让消费方清空前序片段
 */
export declare function createOpenAiCompatibleChatDriver(options?: OpenAiCompatibleDriverOptions): OperationDriver<ChatOperationInput, ChatOperationOutput>;
