/**
 * socleManager.ts — OSSshelf 侧 @socle/client-sdk 薄适配器
 *
 * 复用 @socle/client-sdk 的通用组件包管理、兼容检查、冲突校验与同步逻辑；
 * 本文件仅负责 D1 表适配、内置组件包声明、socle-lock.json 读取与 AppError 错误映射。
 */
import {
  createSocleClientManager,
  SocleClientError,
  type BuiltinPackageSpec,
  type InstalledPackageRow,
  type SocleClientStore,
  type SocleManagerInfo,
  type SocleOverview,
  type SocleSyncResult,
} from '@socle/client-sdk';
import { validateComponentManifest, type ComponentManifest } from '@socle/components';
import { logger } from '@osshelf/shared';
import type { Env } from '../../types/env';
import { AppError } from '../../middleware/error';
import { OSSSHELF_COMPONENTS } from './ossshelfComponents';
import socleLock from '../../../../../vendor/socle/socle-lock.json';

export type {
  RegistryPackageSummary,
  RegistryVersionSummary,
  SocleCodePackageStatus,
  SocleDeclarativeComponentView,
  SocleDeclarativePackageView,
  SocleManagerInfo,
  SocleOverview,
  SocleSyncItem,
  SocleSyncResult,
  SocleSyncSummary,
} from '@socle/client-sdk';

interface RawInstalledRow {
  name: string;
  version: string;
  spec_version: string;
  description: string;
  manifests_json: string;
  installed_at: string;
  updated_at: string;
}

const BUILTIN_PACKAGE: BuiltinPackageSpec = {
  name: '@socle/ossshelf-ai',
  version: '1.0.0',
  description: 'OSSshelf AI 组件包：摘要、重命名、图片理解、OCR、转写、向量化与只读调研子代理的默认契约与离线样例',
  manifests: Object.values(OSSSHELF_COMPONENTS),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseManifestsJson(raw: string): InstalledPackageRow['manifests'] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const entries: InstalledPackageRow['manifests'] = [];
    for (const item of parsed) {
      if (!isRecord(item) || typeof item.path !== 'string' || !isRecord(item.manifest)) continue;
      const valid = validateComponentManifest(item.manifest);
      if (valid.ok) entries.push({ path: item.path, manifest: valid.manifest });
    }
    return entries;
  } catch {
    return [];
  }
}

function toInstalledRow(row: RawInstalledRow): InstalledPackageRow {
  return {
    name: row.name,
    version: row.version,
    specVersion: row.spec_version,
    description: row.description,
    manifests: parseManifestsJson(row.manifests_json),
    installedAt: row.installed_at,
    updatedAt: row.updated_at,
  };
}

function createD1Store(db: D1Database): SocleClientStore {
  return {
    async listInstalled(): Promise<InstalledPackageRow[]> {
      const result = await db
        .prepare(
          'SELECT name, version, spec_version, description, manifests_json, installed_at, updated_at FROM socle_component_packages ORDER BY name ASC'
        )
        .all<RawInstalledRow>();
      return (result.results ?? []).map(toInstalledRow);
    },
    async getInstalled(name: string): Promise<InstalledPackageRow | null> {
      const list = await this.listInstalled();
      return list.find(row => row.name === name) ?? null;
    },
    async upsertInstalled(row: InstalledPackageRow): Promise<void> {
      await db
        .prepare(
          'INSERT INTO socle_component_packages (name, version, spec_version, description, manifests_json, installed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET version = excluded.version, spec_version = excluded.spec_version, description = excluded.description, manifests_json = excluded.manifests_json, updated_at = excluded.updated_at'
        )
        .bind(
          row.name,
          row.version,
          row.specVersion,
          row.description,
          JSON.stringify(row.manifests),
          row.installedAt,
          row.updatedAt
        )
        .run();
    },
    async deleteInstalled(name: string): Promise<void> {
      await db.prepare('DELETE FROM socle_component_packages WHERE name = ?').bind(name).run();
    },
  };
}

function codePackageVersions(): Record<string, string> {
  const packages = (socleLock as { packages?: Record<string, { version: string }> }).packages ?? {};
  const map: Record<string, string> = {};
  for (const [name, meta] of Object.entries(packages)) {
    if (typeof meta?.version === 'string') map[name] = meta.version;
  }
  return map;
}

function mapError(error: unknown): never {
  if (error instanceof AppError) throw error;
  if (error instanceof SocleClientError) {
    if (error.code === 'NOT_FOUND') throw new AppError('NOT_FOUND', { message: error.message });
    if (error.code === 'CONFLICT') throw new AppError('CONFLICT', { message: error.message });
    if (error.code === 'SERVICE_UNAVAILABLE') {
      throw new AppError('SERVICE_UNAVAILABLE', { message: error.message });
    }
    throw new AppError('VALIDATION_ERROR', { message: error.message });
  }
  throw new AppError('SERVICE_UNAVAILABLE', {
    message: error instanceof Error ? error.message : String(error),
  });
}

export function resolveConsoleUrl(env: Pick<Env, 'SOCLE_CONSOLE_URL'>): string {
  const raw = (env.SOCLE_CONSOLE_URL ?? '').trim().replace(/\/+$/, '');
  if (!raw) {
    throw new AppError('SERVICE_UNAVAILABLE', {
      message: '未配置 SOCLE_CONSOLE_URL，无法连接 Socle 控制台',
    });
  }
  if (!/^https?:\/\//i.test(raw)) {
    throw new AppError('SERVICE_UNAVAILABLE', {
      message: 'SOCLE_CONSOLE_URL 必须以 http:// 或 https:// 开头',
    });
  }
  return raw;
}

function createManager(env: Env) {
  return createSocleClientManager({
    clientName: 'OSSshelf',
    consoleUrl: resolveConsoleUrl(env),
    store: createD1Store(env.DB),
    builtinPackages: [BUILTIN_PACKAGE],
    codePackageVersions: codePackageVersions(),
  });
}

export async function getSocleManagerInfo(env: Env): Promise<SocleManagerInfo> {
  try {
    const overview = await createManager(env).overview();
    if (!overview.manager) {
      throw new AppError('SERVICE_UNAVAILABLE', {
        message: overview.managerError ?? '无法获取管理组件元数据',
      });
    }
    return overview.manager;
  } catch (error) {
    mapError(error);
  }
}

export async function buildSocleOverview(env: Env): Promise<SocleOverview> {
  try {
    return await createManager(env).overview();
  } catch (error) {
    mapError(error);
  }
}

export async function installSoclePackage(
  env: Env,
  input: { name: string; version?: string }
): Promise<SocleOverview> {
  try {
    return await createManager(env).installPackage(input.name, input.version);
  } catch (error) {
    mapError(error);
  }
}

export async function updateSoclePackage(
  env: Env,
  input: { name: string; version?: string }
): Promise<SocleOverview> {
  try {
    return await createManager(env).updatePackage(input.name, input.version);
  } catch (error) {
    mapError(error);
  }
}

export async function syncSocleDeclarativePackages(env: Env): Promise<SocleSyncResult> {
  try {
    return await createManager(env).syncAll();
  } catch (error) {
    mapError(error);
  }
}

export async function uninstallSoclePackage(env: Env, name: string): Promise<SocleOverview> {
  try {
    return await createManager(env).uninstallPackage(name);
  } catch (error) {
    mapError(error);
  }
}

function findStoredManifestById(json: string, id: string): ComponentManifest | undefined {
  return parseManifestsJson(json).find(entry => entry.manifest.id === id)?.manifest;
}

/**
 * 解析运行时生效的组件 manifest：D1 中存在同 id 的注册中心覆盖版本时优先使用；
 * 读取 / 解析失败（含迁移未执行）不影响内置组件调用。
 */
export async function resolveSocleComponentManifest(
  env: Env,
  fallback: ComponentManifest
): Promise<ComponentManifest> {
  if (!env.DB) return fallback;
  try {
    const result = await env.DB
      .prepare('SELECT manifests_json FROM socle_component_packages')
      .all<{ manifests_json: string }>();
    for (const row of result.results ?? []) {
      const match = findStoredManifestById(row.manifests_json, fallback.id);
      if (match) return match;
    }
  } catch (error) {
    logger.warn('AI', 'Failed to load socle component override', {
      componentId: fallback.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return fallback;
}
