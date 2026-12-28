/**
 * manager.ts — 通用宿主客户端组件包管理器（消除 Inkseek / OSSshelf 跨仓克隆）
 *
 * 约束：
 * - 只访问控制台公开只读接口（/registry/v1/packages、/registry/code-packages/index.json、/client-manager/manifest.json），不需要写入密钥；
 * - 严格拒绝声明代码插件的组件包（Workers 运行时不执行外部代码）；
 * - 升级只升不降；卸载内置包只删除覆盖记录并恢复内置版本；
 * - 默认禁止非 HTTPS 或内网 consoleUrl（可由 allowPrivateUrl 显式放开）。
 */
import { type ComponentManifest } from '@socle/components';
import { type BuiltinPackageSpec, type SocleClientStore, type SocleOverview, type SocleSyncResult } from './types.js';
export interface SocleClientManagerOptions {
    clientName: string;
    consoleUrl: string;
    store: SocleClientStore;
    builtinPackages?: readonly BuiltinPackageSpec[];
    /** 本地 vendor/socle/socle-lock.json 中记录的已打包代码包版本映射 */
    codePackageVersions?: Record<string, string>;
    fetch?: typeof fetch;
    timeoutMs?: number;
    now?: () => number;
}
export interface SocleClientManager {
    overview(): Promise<SocleOverview>;
    syncAll(): Promise<SocleSyncResult>;
    installPackage(name: string, version?: string): Promise<SocleOverview>;
    updatePackage(name: string, version?: string): Promise<SocleOverview>;
    uninstallPackage(name: string): Promise<SocleOverview>;
    /** 按组件 id 查找当前生效 manifest（已安装覆盖优先，其次内置） */
    resolveManifest(componentId: string): Promise<ComponentManifest | null>;
}
export declare function createSocleClientManager(options: SocleClientManagerOptions): SocleClientManager;
