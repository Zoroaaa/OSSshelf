/**
 * types.ts — @socle/client-sdk 共享契约与标准存储 DDL
 *
 * 供 Inkseek / OSSshelf 及任意第三方宿主复用，统一远程管理组件 /overview /sync /packages 接口形状。
 */
import type { ComponentManifest } from '@socle/components';
export declare const SOCLE_COMPONENT_PACKAGES_DDL = "CREATE TABLE IF NOT EXISTS socle_component_packages (\n  name TEXT PRIMARY KEY,\n  version TEXT NOT NULL,\n  spec_version TEXT NOT NULL,\n  description TEXT NOT NULL DEFAULT '',\n  manifests_json TEXT NOT NULL,\n  installed_at TEXT NOT NULL,\n  updated_at TEXT NOT NULL\n);";
export interface RegistryVersionSummary {
    version: string;
    specVersion: string;
    publishedAt: string;
    compatible: boolean;
    plugin: boolean;
}
export interface RegistryPackageSummary {
    name: string;
    description?: string;
    versions: RegistryVersionSummary[];
    latest: string;
    latestCompatible?: string;
}
export interface SocleManagerInfo {
    name: string;
    version: string;
    description: string;
    specVersion: string;
    scriptUrl: string;
    consoleUrl: string;
    integrity?: string;
}
export interface SocleCodePackageStatus {
    name: string;
    version: string;
    latestVersion: string | null;
    status: 'current' | 'update-available' | 'ahead' | 'unknown';
}
export interface SocleDeclarativeComponentView {
    id: string;
    title: string;
    version: string;
    kind: string;
}
export interface SocleDeclarativePackageView {
    name: string;
    description: string;
    builtinVersion: string | null;
    installedVersion: string;
    origin: 'builtin' | 'registry';
    components: SocleDeclarativeComponentView[];
    override: {
        version: string;
        installedAt: string;
        updatedAt: string;
    } | null;
    latestVersion: string | null;
    latestInstallable: string | null;
    updateAvailable: boolean;
}
export interface SocleOverview {
    client: {
        name: string;
        consoleUrl: string;
        specVersion: string;
    };
    manager: SocleManagerInfo | null;
    managerError: string | null;
    registry: {
        reachable: boolean;
        error: string | null;
        packages: RegistryPackageSummary[];
    };
    codePackages: SocleCodePackageStatus[];
    declarativePackages: SocleDeclarativePackageView[];
}
export interface SocleSyncItem {
    name: string;
    fromVersion: string;
    toVersion: string | null;
    status: 'updated' | 'up-to-date' | 'skipped' | 'failed';
    message?: string;
}
export interface SocleSyncSummary {
    items: SocleSyncItem[];
    updated: number;
    upToDate: number;
    skipped: number;
    failed: number;
}
export interface SocleSyncResult {
    overview: SocleOverview;
    sync: SocleSyncSummary;
}
export interface BuiltinPackageSpec {
    name: string;
    version: string;
    description: string;
    manifests: ComponentManifest[];
}
export interface InstalledPackageRow {
    name: string;
    version: string;
    specVersion: string;
    description: string;
    manifests: Array<{
        path: string;
        manifest: ComponentManifest;
    }>;
    installedAt: string;
    updatedAt: string;
}
/** 宿主数据库适配器：D1 / SQLite / 内存均可接入 */
export interface SocleClientStore {
    listInstalled(): Promise<InstalledPackageRow[]>;
    getInstalled(name: string): Promise<InstalledPackageRow | null>;
    upsertInstalled(row: InstalledPackageRow): Promise<void>;
    deleteInstalled(name: string): Promise<void>;
}
export interface SocleControlSnapshot {
    generatedAt: string;
    policy: {
        temperature: number;
        maxTokens: number;
        timeoutMs: number;
        maxRetriesPerTarget: number;
    };
    chain: Array<{
        modelRowId: string;
        kind: string;
        label: string;
        model: string;
        operation: string;
        providerId?: string;
    }>;
    components: Array<{
        id: string;
        manifest: ComponentManifest;
        hostOverride: Record<string, unknown> | null;
        updatedAt: string;
    }>;
    health: Array<{
        key: string;
        state: 'closed' | 'open' | 'half_open';
        consecutiveFailures: number;
        recentFailures: number;
        recentTotal: number;
        ewmaLatencyMs: number | null;
        openUntil: number | null;
        lastErrorCode?: string;
        lastUpdatedAt: number;
    }>;
}
export interface SocleUsageTelemetryEvent {
    createdAt?: string;
    operation: string;
    ok: boolean;
    errorCode?: string;
    durationMs: number;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
    cacheCreationTokens?: number;
    reasoningTokens?: number;
    model?: string;
    providerLabel?: string;
}
export declare class SocleClientError extends Error {
    readonly code: string;
    readonly status: number;
    constructor(code: string, message: string, status?: number);
}
