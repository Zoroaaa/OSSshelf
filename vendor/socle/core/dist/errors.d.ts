import type { ChatUsage, DriverErrorCode } from '@socle/spec';
export interface ModelCallErrorOptions {
    retryable?: boolean;
    httpStatus?: number;
    retryAfterMs?: number;
    usage?: ChatUsage;
    cause?: unknown;
}
/** driver 抛出的受控错误：内核据此决定重试、降级与失败分类。 */
export declare class ModelCallError extends Error {
    readonly code: DriverErrorCode;
    readonly retryable: boolean;
    readonly httpStatus?: number;
    readonly retryAfterMs?: number;
    usage?: ChatUsage;
    constructor(code: DriverErrorCode, message: string, options?: ModelCallErrorOptions);
}
export declare function isModelCallError(error: unknown): error is ModelCallError;
/** 把已实际消耗的 usage 附加到错误上（已有 usage 时不覆盖）；非 ModelCallError 原样返回。 */
export declare function withModelCallErrorUsage(error: unknown, usage: ChatUsage | undefined): unknown;
export declare class PolicyError extends Error {
    constructor(message: string);
}
