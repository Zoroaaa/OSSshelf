import { ModelCallError, type ClockPort, type DriverContext, type Kernel } from '@socle/core';
import type { ExecutorContext } from '../executor.js';
import type { HookDefinition } from '../hooks.js';
import type { ComponentManifest } from '../../manifest/manifest.js';
export declare function fakeClock(): ClockPort;
/** 真实内核 + 可编排 driver：字符串作为模型正文，ModelCallError 作为一次性失败 */
export declare function scriptedKernel(steps: Array<string | ModelCallError>, options?: {
    providerIds?: string[];
    onCall?: (input: unknown, ctx: DriverContext, index: number) => void;
}): Kernel;
export declare function classifyManifest(overrides?: Partial<ComponentManifest>): ComponentManifest;
export declare function executorContext(kernel: Kernel, options?: {
    hooks?: HookDefinition[];
}): ExecutorContext;
export declare const classifyOutput = "{\"category\":\"\u7384\u5E7B\",\"tags\":[\"\u84B8\u6C7D\u670B\u514B\"],\"confidence\":0.9}";
