import type { InvocationTrace, LoggerPort } from '@socle/core';
import { type ComponentFailure } from './errors.js';
import type { ComponentManifest } from '../manifest/manifest.js';
export interface ComponentHookContext {
    componentId: string;
    componentVersion: string;
    manifest: ComponentManifest;
    input: unknown;
    params: Record<string, unknown>;
    /** 模型返回的原始文本 */
    modelText: string;
    /** 模型调用轨迹 */
    trace: InvocationTrace;
    logger: LoggerPort;
    signal?: AbortSignal;
    meta?: Record<string, unknown>;
}
/** 返回新值替换当前输出；返回 undefined 表示保持当前值（适合只做校验或副作用） */
export type HookRun = (value: unknown, ctx: ComponentHookContext) => unknown | Promise<unknown>;
export interface HookDefinition {
    id: string;
    description?: string;
    run: HookRun;
}
export type HookRunResult = {
    ok: true;
    value: unknown;
} | {
    ok: false;
    failure: ComponentFailure;
};
/** 按 manifest.requires.hooks 的顺序执行后处理钩子；缺 hook 时直接返回明确失败 */
export declare function runHookChain(hookIds: readonly string[], hooks: ReadonlyMap<string, HookDefinition>, value: unknown, ctx: ComponentHookContext): Promise<HookRunResult>;
