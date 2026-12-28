/**
 * openai-responses.ts — OpenAI Responses API (/responses) chat driver
 *
 * 面向原生 Responses 协议（providerProtocol: 'openai_responses'），支持多模态输入、
 * 工具调用、严格 json_schema 输出、推理 token 统计与 SSE 流式事件。
 */
import { type ChatOperationInput, type ChatOperationOutput, type OperationDriver } from '@socle/core';
import type { OpenAiCompatibleDriverOptions } from './openai-compatible.js';
export declare function createOpenAiResponsesChatDriver(options?: OpenAiCompatibleDriverOptions): OperationDriver<ChatOperationInput, ChatOperationOutput>;
