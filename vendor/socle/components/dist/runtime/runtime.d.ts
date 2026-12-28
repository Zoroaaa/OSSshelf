import { type InvocationContext, type InvocationTrace, type Kernel, type Ports } from '@socle/core';
import { type ComponentFailure } from './errors.js';
import { type ComponentAgentSummary, type ComponentPreviewResult, type ComponentRunRequest, type ComponentRunResult, type ExecutorDefinition, type RetrieverDefinition, type ToolDefinition } from './executor.js';
import type { HookDefinition } from './hooks.js';
import { type ComponentManifest, type ComponentRequires } from '../manifest/manifest.js';
import type { ComponentOverrideLayers } from './overrides.js';
export interface PluginProvides {
    executors?: ExecutorDefinition[];
    hooks?: HookDefinition[];
    tools?: ToolDefinition[];
    retrievers?: RetrieverDefinition[];
}
export type PluginRequires = ComponentRequires;
export interface ComponentPlugin {
    id: string;
    version?: string;
    description?: string;
    provides?: PluginProvides;
    requires?: PluginRequires;
}
export interface PluginRegistrationResult {
    pluginId: string;
    ok: boolean;
    reasons: string[];
}
/**
 * 宿主插件能力显式配置入口：hooks / tools / retrievers / 自定义 executors / plugins / providedPorts。
 * 声明与授权由宿主显式完成（不提供默认信任或默认授予全部权限），运行时据此做加载期能力协商。
 */
export interface ComponentHostCapabilities {
    hooks?: HookDefinition[];
    tools?: ToolDefinition[];
    retrievers?: RetrieverDefinition[];
    executors?: ExecutorDefinition[];
    plugins?: ComponentPlugin[];
    /** 除内核内置 5 个 Port 能力名外，额外声明已提供的 Port 能力名 */
    providedPorts?: string[];
}
export interface ComponentRuntimeOptions extends ComponentHostCapabilities {
    kernel: Kernel;
    /** hooks 日志等使用的默认 Ports（不影响传入内核的端口） */
    ports?: Partial<Ports>;
}
export interface ComponentRegistration {
    manifest: ComponentManifest;
    enabled: boolean;
    /** 加载期能力协商未满足的依赖说明；enabled=false 时非空 */
    reasons: string[];
    /** 实际执行该组件的执行器 id（requires.executor ?? manifest.kind） */
    executorId: string;
}
export interface ComponentTestOptions {
    /** manifest.tests 中的样例名或下标；省略时跑全部样例 */
    sample?: string | number;
    /** 临时样例（不依赖 manifest.tests） */
    input?: unknown;
    params?: Record<string, unknown>;
    /** 固定模型输出文本：使用同执行路径的固定输出内核做离线确定性测试 */
    modelOutput?: string;
    /** 实时测试使用的内核；省略时使用 runtime 的内核 */
    kernel?: Kernel;
    /** 宿主 / 用户覆盖层；样例 params 作为 call 层参数并优先于 layers.call.params */
    layers?: ComponentOverrideLayers;
    ctx?: InvocationContext;
    /** 可选宿主附加输出校验，保持测试与正式 run() 口径一致 */
    outputValidator?: (value: unknown) => boolean;
}
export interface ComponentTestCaseResult {
    name: string;
    ok: boolean;
    value?: unknown;
    error?: ComponentFailure;
    trace?: InvocationTrace;
    agent?: ComponentAgentSummary;
    message?: string;
}
export interface ComponentTestReport {
    ok: boolean;
    componentId: string;
    componentVersion?: string;
    cases: ComponentTestCaseResult[];
    message?: string;
}
export interface CapabilitySnapshot {
    executors: string[];
    hooks: string[];
    tools: string[];
    retrievers: string[];
    ports: string[];
}
export interface ComponentRuntime {
    /** 校验并注册组件；manifest 非法 / specVersion 不支持 / id 重复抛 ComponentError，缺依赖则登记为禁用并给出原因 */
    register(manifest: unknown): ComponentRegistration;
    /** 原子替换已有组件（先完成校验再替换，失败保留原注册） */
    replace(manifest: unknown): ComponentRegistration;
    unregister(id: string): boolean;
    get(id: string): ComponentRegistration | undefined;
    list(): ComponentRegistration[];
    /** 注册插件；插件 requires 未满足或能力冲突时整体拒绝并返回原因 */
    registerPlugin(plugin: ComponentPlugin): PluginRegistrationResult;
    listCapabilities(): CapabilitySnapshot;
    /** 无副作用预览：校验输入、合并四层覆盖并渲染 prompt，不发起任何模型调用 */
    preview(id: string, request: Pick<ComponentRunRequest, 'input' | 'layers'>): ComponentPreviewResult;
    run(id: string, request: ComponentRunRequest): Promise<ComponentRunResult>;
    /** 组件测试：固定样例与正式调用走同一执行器路径 */
    test(id: string, options?: ComponentTestOptions): Promise<ComponentTestReport>;
}
export declare function createComponentRuntime(options: ComponentRuntimeOptions): ComponentRuntime;
