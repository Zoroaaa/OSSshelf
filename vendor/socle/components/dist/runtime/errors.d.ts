import type { InvocationFailure } from '@socle/core';
/** 组件层受控错误码（与内核错误码区分，组件失败通过 ComponentFailure 返回） */
export type ComponentErrorCode = 'INVALID_MANIFEST' | 'UNSUPPORTED_SPEC_VERSION' | 'DUPLICATE_COMPONENT' | 'DUPLICATE_CAPABILITY' | 'INVALID_DEFINITION' | 'INVALID_PACKAGE' | 'PACKAGE_NOT_FOUND' | 'PACKAGE_LOAD_FAILED' | 'INVALID_PLUGIN_MODULE' | 'PLUGIN_REJECTED' | 'COMPONENT_NOT_FOUND' | 'COMPONENT_DISABLED' | 'INVALID_INPUT' | 'INVALID_OVERRIDES' | 'INVALID_PARAMS' | 'TEMPLATE_ERROR' | 'INVOCATION_FAILED' | 'INVALID_OUTPUT' | 'AGENT_MAX_STEPS' | 'COMPONENT_PAUSED' | 'PIPELINE_FAILED' | 'HOOK_FAILED' | 'EXECUTOR_FAILED';
export interface ComponentIssue {
    path: string;
    message: string;
}
export interface ComponentFailure {
    code: ComponentErrorCode;
    message: string;
    /** 校验类失败的明细（路径 + 原因） */
    issues?: ComponentIssue[];
    /** 上游失败码（如内核的 INVALID_OUTPUT / AI_DISABLED） */
    cause?: string;
    target?: InvocationFailure['target'];
}
export declare function makeFailure(code: ComponentErrorCode, message: string, extra?: Omit<Partial<ComponentFailure>, 'code' | 'message'>): ComponentFailure;
export declare class ComponentError extends Error {
    readonly code: ComponentErrorCode;
    readonly issues?: ComponentIssue[];
    constructor(code: ComponentErrorCode, message: string, options?: {
        issues?: ComponentIssue[];
        cause?: unknown;
    });
}
export declare function isComponentError(error: unknown): error is ComponentError;
export declare function messageOf(error: unknown): string;
/** 把校验明细压成一行可读概要，避免错误消息过长 */
export declare function describeIssues(issues: readonly ComponentIssue[], limit?: number): string;
