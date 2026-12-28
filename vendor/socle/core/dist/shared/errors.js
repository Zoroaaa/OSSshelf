/** driver 抛出的受控错误：内核据此决定重试、降级与失败分类。 */
export class ModelCallError extends Error {
    code;
    retryable;
    httpStatus;
    retryAfterMs;
    usage;
    constructor(code, message, options = {}) {
        super(message, options.cause === undefined ? undefined : { cause: options.cause });
        this.name = 'ModelCallError';
        this.code = code;
        this.retryable = options.retryable ?? false;
        this.httpStatus = options.httpStatus;
        this.retryAfterMs = options.retryAfterMs;
        this.usage = options.usage;
    }
}
export function isModelCallError(error) {
    return error instanceof ModelCallError;
}
/** 把已实际消耗的 usage 附加到错误上（已有 usage 时不覆盖）；非 ModelCallError 原样返回。 */
export function withModelCallErrorUsage(error, usage) {
    if (!usage || !(error instanceof ModelCallError) || error.usage)
        return error;
    return new ModelCallError(error.code, error.message, {
        retryable: error.retryable,
        httpStatus: error.httpStatus,
        retryAfterMs: error.retryAfterMs,
        usage,
        cause: error,
    });
}
export class PolicyError extends Error {
    constructor(message) {
        super(message);
        this.name = 'PolicyError';
    }
}
//# sourceMappingURL=errors.js.map