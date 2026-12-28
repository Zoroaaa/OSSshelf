/**
 * streaming.ts — 组件流式事件、中间件与 Agent HITL 审批检查点契约
 *
 * 约束：
 * - AgentCheckpoint 为纯 JSON 可序列化对象（不含函数/闭包），可安全持久化到 DO / D1；
 * - 中间件按洋葱模型包裹 run()，统一承载缓存、脱敏、审计与指标上报。
 */
import type { ChatMessage, InvocationContext, InvocationTrace, OperationId } from '@socle/core';
import type { AgentToolCallRecord, ComponentRunRequest, ComponentRunResult } from './executor.js';
import type { ComponentManifest } from '../manifest/manifest.js';
export type ComponentStreamEvent = {
    type: 'start';
    componentId: string;
    componentVersion: string;
    operation: OperationId;
} | {
    type: 'step_start';
    step: number;
} | {
    type: 'step_end';
    step: number;
} | {
    type: 'text_delta';
    text: string;
    targetIndex?: number;
    attempt?: number;
    reset?: boolean;
} | {
    type: 'reasoning_delta';
    reasoning: string;
    targetIndex?: number;
    attempt?: number;
    reset?: boolean;
} | {
    type: 'tool_call';
    id: string;
    name: string;
    arguments: string;
} | {
    type: 'tool_result';
    id: string;
    name: string;
    ok: boolean;
    durationMs: number;
    error?: string;
} | {
    type: 'approval_required';
    checkpoint: AgentCheckpoint;
} | {
    type: 'fallback';
    reason: string;
} | {
    type: 'repair';
    repairAttempt: number;
    issues: string;
} | {
    type: 'final';
    result: ComponentRunResult;
};
export interface ComponentStreamHandle<TValue = unknown> {
    events: AsyncIterable<ComponentStreamEvent>;
    result: Promise<ComponentRunResult<TValue>>;
    cancel(reason?: string): void;
}
export interface AgentPendingToolCall {
    id: string;
    name: string;
    arguments: string;
    reason?: string;
}
/** 纯 JSON 可序列化的 Agent 暂停快照，供人工审批后调用 runtime.resume 续跑 */
export interface AgentCheckpoint {
    version: 1;
    componentId: string;
    componentVersion: string;
    step: number;
    messages: ChatMessage[];
    pendingToolCalls: AgentPendingToolCall[];
    toolCallRecords: AgentToolCallRecord[];
    /** 已完成的工具调用（同一轮部分工具已执行时免重复执行） */
    input: unknown;
    params: Record<string, unknown>;
    trace?: InvocationTrace;
    createdAt: number;
}
export type ToolApprovalDecision = {
    decision: 'allow';
} | {
    decision: 'deny';
    reason?: string;
} | {
    decision: 'pause';
    reason?: string;
};
export interface BeforeToolCallInfo {
    componentId: string;
    toolName: string;
    args: unknown;
    callId: string;
    step: number;
    meta?: Record<string, unknown>;
}
export interface ResumeDecision {
    /** 允许执行的 pending toolCall id（未列出且在 pending 中的视为拒绝，除非传 approveAll: true） */
    approveAll?: boolean;
    approvedIds?: string[];
    deniedReasons?: Record<string, string>;
}
export interface ComponentMiddlewareContext {
    componentId: string;
    componentVersion: string;
    manifest: ComponentManifest;
    request: ComponentRunRequest;
    ctx?: InvocationContext;
}
export type ComponentMiddleware = (context: ComponentMiddlewareContext, next: () => Promise<ComponentRunResult>) => Promise<ComponentRunResult>;
