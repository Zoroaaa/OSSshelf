import type { JsonSchema } from './model.js';
export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';
export interface ChatTextContentPart {
    type: 'text';
    text: string;
}
/** 图片输入：data URL（data:image/png;base64,...）；由 adapter 转成各协议格式 */
export interface ChatImageContentPart {
    type: 'image';
    dataUrl: string;
    detail?: 'auto' | 'low' | 'high';
}
/** 文件附件输入：PDF base64 data URL（data:application/pdf;base64,...）；由 adapter 转成各协议格式 */
export interface ChatFileContentPart {
    type: 'file';
    dataUrl: string;
    filename?: string;
}
export type ChatContentPart = ChatTextContentPart | ChatImageContentPart | ChatFileContentPart;
export type ChatMessageContent = string | ChatContentPart[];
/** 暴露给模型的工具（Agent / 工具调用场景）；parameters 为 JSON Schema */
export interface ChatToolDefinition {
    name: string;
    description?: string;
    parameters?: JsonSchema;
}
/** 模型发起的一次工具调用：arguments 为模型生成的原始 JSON 文本 */
export interface ChatToolCall {
    id: string;
    name: string;
    arguments: string;
}
export interface ChatMessage {
    role: ChatRole;
    content: ChatMessageContent;
    /** assistant 消息可携带模型发起的工具调用 */
    toolCalls?: ChatToolCall[];
    /** role='tool' 时对应 assistant 的 toolCall.id */
    toolCallId?: string;
    /** role='tool' 时的工具名（部分协议可选，便于追踪） */
    name?: string;
}
export interface ChatUsage {
    inputTokens: number;
    outputTokens: number;
}
export interface ChatOperationInput {
    messages: ChatMessage[];
    /** 可用工具定义；仅 chat 操作支持 */
    tools?: ChatToolDefinition[];
    /** auto 默认 / none 禁止 / required 必须调用工具 */
    toolChoice?: 'auto' | 'none' | 'required';
}
export interface ChatOperationOutput {
    content: string;
    reasoning?: string;
    finishReason?: string;
    model: string;
    providerKind: 'external' | 'workers';
    /** external 目标的外部 provider id */
    providerId?: string;
    /** 模型请求调用的工具；为空表示普通文本回复 */
    toolCalls?: ChatToolCall[];
}
