import { type ComponentIssue } from '../runtime/errors.js';
import { type ComponentManifest } from './manifest.js';
import type { ComponentRegistration, ComponentRuntime } from '../runtime/runtime.js';
/** package.json 中承载组件包描述符的字段名 */
export declare const COMPONENT_PACKAGE_FIELD = "socle";
/** 含代码插件的声明；manifest-only 包不写 plugin 字段 */
export interface ComponentPackagePluginDeclaration {
    /** 插件模块入口，相对包根目录（禁止绝对路径与 `..`） */
    entry: string;
    /** 显式信任标记：含代码插件必须声明为 'code' */
    trust: 'code';
    /** 声明权限（可为空数组，但字段必须显式给出），全部被宿主授予后才允许加载 */
    permissions: string[];
}
export interface ComponentPackageProvenance {
    publisher?: string;
    commit?: string;
    builtAt?: string;
}
/** 组件包描述符：由 package.json 的 name / version / description 与 socle 字段组装 */
export interface ComponentPackageDescriptor {
    name: string;
    version: string;
    description?: string;
    specVersion: string;
    /** 相对包根目录的 manifest JSON 路径（已规范化，不含前导 ./） */
    components: string[];
    plugin?: ComponentPackagePluginDeclaration;
    /** 可选内容完整性摘要（如 sha512-...）与来源元数据 */
    integrity?: string;
    provenance?: ComponentPackageProvenance;
}
export type PackageValidationResult = {
    ok: true;
    descriptor: ComponentPackageDescriptor;
} | {
    ok: false;
    issues: ComponentIssue[];
};
export interface PluginTrustPolicy {
    /** 宿主显式信任的包名；含代码插件的包必须在此列 */
    trustedPackages?: readonly string[];
    /** 宿主授予插件的权限白名单；必须覆盖插件声明的全部权限 */
    grantedPermissions?: readonly string[];
}
export type PluginTrustDecision = {
    allowed: true;
} | {
    allowed: false;
    reasons: string[];
};
export interface ComponentPackagePayload {
    /** 未校验的包描述符（接受 package.json 组装后的对象） */
    descriptor: unknown;
    /** 按 descriptor.components 路径提供的 manifest JSON 解析值 */
    manifests: Record<string, unknown>;
    /** 宿主完成信任检查后导入的插件模块（或直接传入 ComponentPlugin） */
    pluginModule?: unknown;
    /** 插件未加载原因（未信任、未授权等）；未提供时由装载器决定 */
    pluginSkippedReasons?: readonly string[];
}
export interface ComponentPackagePluginResult {
    loaded: boolean;
    pluginId?: string;
    reasons: string[];
}
export interface ComponentPackageRegistrationResult {
    descriptor: ComponentPackageDescriptor;
    components: ComponentRegistration[];
    plugin?: ComponentPackagePluginResult;
    warnings: string[];
}
/** 校验组件包描述符结构（不检查宿主主版本兼容性，见 checkPackageCompatibility） */
export declare function validateComponentPackageDescriptor(value: unknown): PackageValidationResult;
/** 解析描述符；结构非法抛 INVALID_PACKAGE，主版本不受支持抛 UNSUPPORTED_SPEC_VERSION */
export declare function parseComponentPackageDescriptor(value: unknown): ComponentPackageDescriptor;
export interface CompatibilityOptions {
    /** 宿主契约版本，默认 @socle/core 的 SPEC_VERSION */
    hostSpecVersion?: string;
}
/** 检查组件包描述符的契约版本是否兼容宿主 */
export declare function checkPackageCompatibility(descriptor: Pick<ComponentPackageDescriptor, 'specVersion'>, options?: CompatibilityOptions): {
    compatible: boolean;
    issues: ComponentIssue[];
};
/** 检查单个组件 manifest 的契约版本是否兼容宿主 */
export declare function checkManifestCompatibility(manifest: Pick<ComponentManifest, 'specVersion'>, options?: CompatibilityOptions): {
    compatible: boolean;
    issues: ComponentIssue[];
};
/** 判断组件包的代码插件是否允许加载：必须被宿主显式信任且声明权限全部被授予 */
export declare function evaluatePluginTrust(descriptor: Pick<ComponentPackageDescriptor, 'name' | 'plugin'>, policy?: PluginTrustPolicy): PluginTrustDecision;
/** 兼容 ESM 默认导出、具名 plugin 导出与直接传入 ComponentPlugin 三种形态 */
export declare function resolvePluginModuleExport(moduleValue: unknown): unknown;
/**
 * 把一个组件包的内容装配进 runtime：
 * - 先完成描述符 / 契约版本 / 全部 manifest 校验与重复 id 检查，再写入，避免半装载状态
 * - 插件模块由宿主在完成信任检查后导入并传入；未传入时记录跳过原因并以警告返回，不影响 manifest-only 组件
 */
export declare function registerComponentPackage(runtime: ComponentRuntime, payload: ComponentPackagePayload): ComponentPackageRegistrationResult;
