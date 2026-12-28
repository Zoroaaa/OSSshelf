/**
 * internal.ts — 跨包共享的零宿主 Web 标准底层原语（@socle/core/internal）
 *
 * 集中收敛原本分散在 adapters / components / registry / server / console 的重复实现：
 * 常量时间比较、受限请求体读取、base64/data URL 解析、Retry-After 解析、chat 输入校验与统一响应信封。
 */
import type { ChatMessageContent, ChatOperationInput } from '@socle/spec';
export declare function isPlainObject(value: unknown): value is Record<string, unknown>;
export declare function messageOf(error: unknown): string;
export declare function clipText(text: string, limit: number): string;
export declare function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean;
export declare function timingSafeEqualText(left: string, right: string): boolean;
export type ReadLimitedBytesResult = {
    ok: true;
    bytes: Uint8Array;
} | {
    ok: false;
    reason: 'too_large' | 'read_error';
};
export type ReadLimitedTextResult = {
    ok: true;
    text: string;
} | {
    ok: false;
    reason: 'too_large' | 'read_error';
};
export declare function readLimitedBytes(request: Request, maxBytes: number): Promise<ReadLimitedBytesResult>;
export declare function readLimitedText(request: Request, maxBytes: number): Promise<ReadLimitedTextResult>;
export declare const BASE64_DATA_URL_RE: RegExp;
export declare const PDF_DATA_URL_RE: RegExp;
export declare function bytesToBase64(bytes: Uint8Array): string;
export declare function base64ToBytes(base64: string): Uint8Array;
export interface ParsedBase64DataUrl {
    mimeType: string;
    base64: string;
    bytes: Uint8Array;
}
/** 解析 base64 data URL；mimePrefix 可限定媒体类型（如 audio/ 或 application/pdf） */
export declare function parseBase64DataUrl(value: unknown, field: string, options?: {
    mimePrefix?: string;
    exactMime?: string;
}): ParsedBase64DataUrl;
export declare function parseRetryAfterMs(header: string | null, nowMs?: number): number | undefined;
export interface OkEnvelope<TData = unknown, TMeta = Record<string, unknown>> {
    ok: true;
    data: TData;
    meta?: TMeta;
}
export interface ErrorEnvelopePayload {
    code: string;
    message: string;
    requestId?: string;
    traceId?: string;
    issues?: unknown[];
    cause?: string;
    target?: unknown;
    trace?: unknown;
}
export interface ErrorEnvelope {
    ok: false;
    error: ErrorEnvelopePayload;
}
export declare function okEnvelope<TData, TMeta = Record<string, unknown>>(data: TData, meta?: TMeta): OkEnvelope<TData, TMeta>;
export declare function errorEnvelope(error: ErrorEnvelopePayload): ErrorEnvelope;
export declare function normalizeChatMessageContent(content: unknown, path: string, options?: {
    allowCacheHint?: boolean;
}): ChatMessageContent;
/** 校验 chat 输入（非空 messages，role/content/tools 合法）；不合法抛不可重试的 INVALID_INPUT */
export declare function assertChatInput(input: unknown): ChatOperationInput;
