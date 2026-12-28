/**
 * gemini.ts — Google Gemini 原生 REST API chat driver
 *
 * 面向 Gemini 协议（providerProtocol: 'gemini'），支持 systemInstruction、
 * 图片 / PDF inlineData、functionDeclarations / functionCall、responseSchema 与 SSE 流式响应。
 */
import { type ChatOperationInput, type ChatOperationOutput, type OperationDriver } from '@socle/core';
import type { OpenAiCompatibleDriverOptions } from './openai-compatible.js';
export declare function createGeminiChatDriver(options?: OpenAiCompatibleDriverOptions): OperationDriver<ChatOperationInput, ChatOperationOutput>;
