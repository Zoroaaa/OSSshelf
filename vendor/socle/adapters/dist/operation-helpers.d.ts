import { type DriverContext, type ExternalProviderConfig } from '@socle/core';
export interface ResolvedOpenAiTarget {
    provider: ExternalProviderConfig;
    apiKey?: string;
    baseUrl: string;
    model: string;
}
/** 校验并解析 external 目标（provider 配置、地址、Key、模型），失败抛不可重试 CONFIG */
export declare function resolveOpenAiTarget(ctx: DriverContext): ResolvedOpenAiTarget;
/** 组装请求头：自定义头 + Authorization；未传 contentType 时忽略自定义 Content-Type（FormData 由 fetch 生成 boundary） */
export declare function openAiHeaders(target: ResolvedOpenAiTarget, options?: {
    contentType?: string;
}): Record<string, string>;
/** 经节流器发起 POST；网络 / 中止错误按统一口径分类 */
export declare function postOpenAi(fetchImpl: typeof fetch, target: ResolvedOpenAiTarget, url: string, init: {
    headers: Record<string, string>;
    body: BodyInit;
}, ctx: DriverContext): Promise<Response>;
/** 读取并解析 JSON 响应；非 2xx 转受控 HTTP 错误，非法 JSON 视为可重试 INVALID_RESPONSE */
export declare function readOpenAiJsonResponse(response: Response, ctx: DriverContext): Promise<unknown>;
/** baseUrl 只填域名时，404 回退到 `${baseUrl}/v1${suffix}`（与 chat driver 的 /v1 回退一致） */
export declare function withV1Fallback<T>(baseUrl: string, suffix: string, call: (url: string) => Promise<T>): Promise<T>;
/** 校验 embed 输入：非空字符串或非空字符串数组 */
export declare function normalizeEmbedInput(input: unknown): string | string[];
export declare function bytesToBase64(bytes: Uint8Array): string;
export declare function base64ToBytes(base64: string): Uint8Array;
export interface ParsedBase64DataUrl {
    mimeType: string;
    base64: string;
    bytes: Uint8Array;
}
/** 解析 base64 data URL；mimePrefix 限定媒体类型（如 audio/） */
export declare function parseBase64DataUrl(value: unknown, field: string, options?: {
    mimePrefix?: string;
}): ParsedBase64DataUrl;
export declare function sniffImageMime(base64: string): string;
/** base64 / data URL → data URL；嗅探常见图片魔数，非 base64 原样视作 data URL */
export declare function toImageDataUrl(base64: string, mimeType?: string): string;
