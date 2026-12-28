export function makeFailure(code, message, extra = {}) {
    return { code, message, ...extra };
}
export class ComponentError extends Error {
    code;
    issues;
    constructor(code, message, options = {}) {
        super(message, options.cause === undefined ? undefined : { cause: options.cause });
        this.name = 'ComponentError';
        this.code = code;
        if (options.issues !== undefined)
            this.issues = options.issues;
    }
}
export function isComponentError(error) {
    return error instanceof ComponentError;
}
export function messageOf(error) {
    if (error instanceof Error)
        return error.message;
    if (typeof error === 'string')
        return error;
    return String(error);
}
/** 把校验明细压成一行可读概要，避免错误消息过长 */
export function describeIssues(issues, limit = 3) {
    const head = issues
        .slice(0, limit)
        .map(issue => `${issue.path} ${issue.message}`)
        .join('；');
    return issues.length > limit ? `${head}（共 ${issues.length} 处）` : head;
}
//# sourceMappingURL=errors.js.map