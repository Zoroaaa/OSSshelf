/**
 * sync-client.ts — 混合模式控制面快照同步与脱敏用量批量回报
 *
 * 拉取 /v1/control/snapshot 支持 ETag/If-None-Match 304 与 TTL 缓存，
 * 上报 /v1/telemetry/usage 仅含指标（无 prompt / 输出 / 密钥）。
 */
import type { SocleControlSnapshot, SocleUsageTelemetryEvent } from './types.js';
export interface ConfigSyncClientOptions {
    consoleUrl: string;
    apiKey: string;
    ttlMs?: number;
    fetch?: typeof fetch;
    now?: () => number;
}
export interface ConfigSyncClient {
    getSnapshot(options?: {
        force?: boolean;
    }): Promise<SocleControlSnapshot | null>;
    reportUsage(events: readonly SocleUsageTelemetryEvent[]): Promise<boolean>;
}
export declare function createConfigSyncClient(options: ConfigSyncClientOptions): ConfigSyncClient;
