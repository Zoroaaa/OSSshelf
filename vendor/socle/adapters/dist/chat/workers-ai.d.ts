import { ModelCallError, type ChatOperationInput, type ChatOperationOutput, type OperationDriver } from '@socle/core';
/** Cloudflare Workers AI 绑定的最小接口（env.AI 满足该形状） */
export interface WorkersAiBinding {
    run(model: string, inputs: unknown, options?: Record<string, unknown>): Promise<unknown>;
}
export interface WorkersAiDriverOptions {
    /**
     * 绑定或其获取器。Workers 环境绑定在每次请求的 env 上，传 `() => env.AI`；
     * 测试/自部署可传固定对象（或基于 REST 的自封装）。
     */
    binding: WorkersAiBinding | (() => WorkersAiBinding | undefined | null);
}
export declare function createWorkersHttpError(status: number, body: string): ModelCallError;
/**
 * Workers AI 的 chat driver。
 * - Workers AI 无内置超时：用 ctx.signal 竞速及时响应内核的取消/单次超时
 * - 支持 policy.thinking.param（如 chat_template_kwargs 嵌套开关），未配置时沿用 Qwen3 自动关闭思考
 * - 部分模型不支持 response_format / chat_template_kwargs：失败后去掉扩展参数重试一次
 * - 空正文且给了 maxTokens 时扩到 8192 再试一次
 * - 绑定调用错误按可重试处理（由内核在同层重试后再降级）
 * - invokeStream 通过 binding.run(..., { stream: true }) 读取 SSE 增量；兼容 response 与 choices 两种片段形状
 */
export declare function createWorkersAiChatDriver(options: WorkersAiDriverOptions): OperationDriver<ChatOperationInput, ChatOperationOutput>;
