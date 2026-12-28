/**
 * socleManager.ts — Socle 客户端管理：集成状态、声明式组件包安装 / 更新 / 卸载与运行时覆盖
 *
 * 约束：
 * - 注册中心只读公开接口（/registry/v1/packages 与 /client-manager/manifest.json），不需要写入密钥；
 * - 只安装 manifest-only 组件包，声明代码插件的版本明确拒绝（Workers 运行时不执行外部代码）；
 * - 安装记录写 D1 的 socle_component_packages；AI 调用时按组件 id 读取覆盖版本，失败回落内置 manifest；
 * - 内置包（@socle/ossshelf-ai）不可卸载，卸载只删除 D1 覆盖记录并恢复到内置版本。
 */
import {
  checkManifestCompatibility,
  checkPackageCompatibility,
  compareSemver,
  parseSpecVersion,
  validateComponentManifest,
  validateComponentPackageDescriptor,
  type ComponentManifest,
  type ComponentPackageDescriptor,
} from '@socle/components';
import { SPEC_VERSION } from '@socle/spec';
import { logger } from '@osshelf/shared';
import type { Env } from '../../types/env';
import { AppError } from '../../middleware/error';
import { OSSSHELF_COMPONENTS } from './ossshelfComponents';
import socleLock from '../../../../../vendor/socle/socle-lock.json';

const CONSOLE_TIMEOUT_MS = 8000;
const CLIENT_NAME = 'OSSshelf';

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
  override: { version: string; installedAt: string; updatedAt: string } | null;
  latestVersion: string | null;
  latestInstallable: string | null;
  updateAvailable: boolean;
}

export interface SocleOverview {
  client: { name: string; consoleUrl: string; specVersion: string };
  manager: SocleManagerInfo | null;
  managerError: string | null;
  registry: { reachable: boolean; error: string | null; packages: RegistryPackageSummary[] };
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

interface BuiltinPackageSpec {
  name: string;
  version: string;
  description: string;
  manifests: ComponentManifest[];
}

interface InstalledRow {
  name: string;
  version: string;
  spec_version: string;
  description: string;
  manifests_json: string;
  installed_at: string;
  updated_at: string;
}

interface ManifestEntry {
  path: string;
  manifest: ComponentManifest;
}

/** 内置组件包元数据；与 Socle 仓库 component-packages/ossshelf-ai 保持同源（版本变更同步更新） */
const BUILTIN_PACKAGE: BuiltinPackageSpec = {
  name: '@socle/ossshelf-ai',
  version: '1.0.0',
  description: 'OSSshelf AI 功能组件包：摘要、重命名、图片理解、OCR、转写、向量化与只读子代理',
  manifests: Object.values(OSSSHELF_COMPONENTS),
};

const BUILTIN_PACKAGES: BuiltinPackageSpec[] = [BUILTIN_PACKAGE];

function fail(code: 'VALIDATION_ERROR' | 'NOT_FOUND' | 'CONFLICT' | 'SERVICE_UNAVAILABLE', message: string): never {
  throw new AppError(code, { message });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatIssues(issues: ReadonlyArray<{ path?: string; message: string }>): string {
  const first = issues[0];
  if (!first) return '未知校验错误';
  return `${first.path ? `${first.path} ` : ''}${first.message}`;
}

export function resolveConsoleUrl(env: Pick<Env, 'SOCLE_CONSOLE_URL'>): string {
  const raw = (env.SOCLE_CONSOLE_URL ?? '').trim().replace(/\/+$/, '');
  if (!raw) fail('SERVICE_UNAVAILABLE', '未配置 SOCLE_CONSOLE_URL，无法连接 Socle 控制台');
  if (!/^https?:\/\//i.test(raw)) fail('SERVICE_UNAVAILABLE', 'SOCLE_CONSOLE_URL 必须以 http:// 或 https:// 开头');
  return raw;
}

async function fetchConsoleJson<T>(consoleUrl: string, path: string, label: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONSOLE_TIMEOUT_MS);
  let response: Response;
  let payload: unknown = null;
  try {
    try {
      response = await fetch(`${consoleUrl}${path}`, {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
    } catch (error) {
      const reason = error instanceof Error && error.name === 'AbortError' ? '请求超时' : errorMessage(error);
      fail('SERVICE_UNAVAILABLE', `无法连接 Socle 控制台（${reason}）`);
    }
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    const detail =
      isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === 'string'
        ? payload.error.message
        : `HTTP ${response.status}`;
    if (response.status === 404) fail('NOT_FOUND', `${label}：${detail}`);
    fail('SERVICE_UNAVAILABLE', `${label}：${detail}`);
  }
  if (!isRecord(payload) || payload.ok !== true || payload.data === undefined) {
    fail('SERVICE_UNAVAILABLE', `${label}：控制台返回格式无效`);
  }
  return payload.data as T;
}

function parseManagerManifest(raw: unknown): {
  name: string;
  version: string;
  description: string;
  specVersion: string;
  script: string;
} {
  if (!isRecord(raw)) fail('SERVICE_UNAVAILABLE', '客户端管理组件元数据格式无效');
  const { name, version, script } = raw;
  if (typeof name !== 'string' || typeof version !== 'string' || typeof script !== 'string' || !script) {
    fail('SERVICE_UNAVAILABLE', '客户端管理组件元数据缺少必要字段');
  }
  return {
    name,
    version,
    description: typeof raw.description === 'string' ? raw.description : '',
    specVersion: typeof raw.specVersion === 'string' ? raw.specVersion : SPEC_VERSION,
    script,
  };
}

export async function getSocleManagerInfo(env: Env): Promise<SocleManagerInfo> {
  const consoleUrl = resolveConsoleUrl(env);
  const raw = await fetchConsoleJson<unknown>(consoleUrl, '/client-manager/manifest.json', '读取客户端管理组件失败');
  const manifest = parseManagerManifest(raw);
  let scriptUrl: string;
  try {
    scriptUrl = new URL(manifest.script, `${consoleUrl}/`).toString();
  } catch {
    fail('SERVICE_UNAVAILABLE', '客户端管理组件脚本地址无效');
  }
  return {
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    specVersion: manifest.specVersion,
    scriptUrl,
    consoleUrl,
  };
}

function parseRegistryPackages(raw: unknown): RegistryPackageSummary[] {
  if (!Array.isArray(raw)) fail('SERVICE_UNAVAILABLE', '注册中心返回的组件包列表格式无效');
  const packages: RegistryPackageSummary[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.name !== 'string' || !Array.isArray(item.versions)) continue;
    const versions: RegistryVersionSummary[] = [];
    for (const version of item.versions) {
      if (!isRecord(version) || typeof version.version !== 'string') continue;
      versions.push({
        version: version.version,
        specVersion: typeof version.specVersion === 'string' ? version.specVersion : '',
        publishedAt: typeof version.publishedAt === 'string' ? version.publishedAt : '',
        compatible: version.compatible === true,
        plugin: version.plugin === true,
      });
    }
    versions.sort((a, b) => compareSemver(b.version, a.version));
    const latest = typeof item.latest === 'string' ? item.latest : (versions[0]?.version ?? '');
    packages.push({
      name: item.name,
      ...(typeof item.description === 'string' ? { description: item.description } : {}),
      versions,
      latest,
      ...(typeof item.latestCompatible === 'string' ? { latestCompatible: item.latestCompatible } : {}),
    });
  }
  return packages.sort((a, b) => a.name.localeCompare(b.name));
}

async function fetchRegistryPackages(consoleUrl: string): Promise<RegistryPackageSummary[]> {
  const raw = await fetchConsoleJson<unknown>(consoleUrl, '/registry/v1/packages', '读取组件注册中心失败');
  return parseRegistryPackages(raw);
}

async function fetchPackageSummary(consoleUrl: string, name: string): Promise<RegistryPackageSummary> {
  const raw = await fetchConsoleJson<unknown>(
    consoleUrl,
    `/registry/v1/packages/${encodeURIComponent(name)}`,
    `读取组件包 ${name} 失败`
  );
  const summary = parseRegistryPackages([raw])[0];
  if (!summary) fail('SERVICE_UNAVAILABLE', `组件包 ${name} 的注册信息格式无效`);
  return summary;
}

async function fetchPackageRecord(consoleUrl: string, name: string, version: string): Promise<unknown> {
  return fetchConsoleJson<unknown>(
    consoleUrl,
    `/registry/v1/packages/${encodeURIComponent(name)}/${encodeURIComponent(version)}`,
    `读取组件包 ${name}@${version} 失败`
  );
}

async function fetchCodePackageLatest(consoleUrl: string): Promise<Map<string, string>> {
  const raw = await fetchConsoleJson<unknown>(consoleUrl, '/registry/code-packages/index.json', '读取代码包索引失败');
  const list = isRecord(raw) && Array.isArray(raw.packages) ? raw.packages : [];
  const latest = new Map<string, string>();
  for (const item of list) {
    if (!isRecord(item) || typeof item.name !== 'string' || typeof item.version !== 'string') continue;
    const current = latest.get(item.name);
    if (!current || compareSemver(item.version, current) > 0) latest.set(item.name, item.version);
  }
  return latest;
}

function selectVersion(summary: RegistryPackageSummary, requested: string | undefined): string {
  if (requested) {
    const match = summary.versions.find(item => item.version === requested);
    if (!match) fail('NOT_FOUND', `注册中心中组件包 ${summary.name} 不存在版本 ${requested}`);
    if (!match.compatible) {
      fail('VALIDATION_ERROR', `组件包 ${summary.name}@${requested} 与当前宿主契约 spec ${SPEC_VERSION} 不兼容`);
    }
    if (match.plugin) fail('VALIDATION_ERROR', '该组件包版本声明了代码插件，客户端暂不支持安装代码插件包');
    return requested;
  }
  const best = summary.versions.find(item => item.compatible && !item.plugin);
  if (best) return best.version;
  if (summary.versions.some(item => item.compatible && item.plugin)) {
    fail('VALIDATION_ERROR', '该组件包版本声明了代码插件，客户端暂不支持安装代码插件包');
  }
  fail('VALIDATION_ERROR', '注册中心没有与当前宿主契约兼容的版本');
}

function parsePackageRecord(
  raw: unknown,
  expectedName: string,
  expectedVersion: string
): { descriptor: ComponentPackageDescriptor; entries: ManifestEntry[] } {
  if (!isRecord(raw)) fail('VALIDATION_ERROR', '组件包记录格式无效');
  const descriptorResult = validateComponentPackageDescriptor(raw.descriptor);
  if (!descriptorResult.ok) {
    fail('VALIDATION_ERROR', `组件包描述符校验失败：${formatIssues(descriptorResult.issues)}`);
  }
  const descriptor = descriptorResult.descriptor;
  if (descriptor.name !== expectedName) {
    fail('VALIDATION_ERROR', `组件包名称不一致（期望 ${expectedName}，实际 ${descriptor.name}）`);
  }
  if (descriptor.version !== expectedVersion) {
    fail('VALIDATION_ERROR', `组件包版本不一致（期望 ${expectedVersion}，实际 ${descriptor.version}）`);
  }
  const compatibility = checkPackageCompatibility(descriptor, { hostSpecVersion: SPEC_VERSION });
  if (!compatibility.compatible) {
    fail('VALIDATION_ERROR', compatibility.issues[0]?.message ?? '组件包与当前宿主契约不兼容');
  }
  if (descriptor.plugin) fail('VALIDATION_ERROR', '该组件包声明了代码插件，客户端暂不支持安装代码插件包');
  if (!Array.isArray(raw.manifests)) fail('VALIDATION_ERROR', '组件包记录缺少 manifests');
  const manifestsByPath = new Map<string, unknown>();
  for (const item of raw.manifests) {
    if (!isRecord(item) || typeof item.path !== 'string' || !('manifest' in item)) continue;
    manifestsByPath.set(item.path, item.manifest);
  }
  const descriptorMajor = parseSpecVersion(descriptor.specVersion)?.major;
  const seenIds = new Set<string>();
  const entries: ManifestEntry[] = [];
  for (const path of descriptor.components) {
    if (!manifestsByPath.has(path)) {
      fail('VALIDATION_ERROR', `组件包 ${expectedName}@${expectedVersion} 缺少 manifest「${path}」`);
    }
    const manifestResult = validateComponentManifest(manifestsByPath.get(path));
    if (!manifestResult.ok) {
      fail('VALIDATION_ERROR', `组件 manifest「${path}」校验失败：${formatIssues(manifestResult.issues)}`);
    }
    const manifest = manifestResult.manifest;
    const manifestMajor = parseSpecVersion(manifest.specVersion)?.major;
    if (descriptorMajor !== undefined && manifestMajor !== descriptorMajor) {
      fail('VALIDATION_ERROR', `组件 manifest「${path}」的契约主版本与组件包不一致`);
    }
    const manifestCompat = checkManifestCompatibility(manifest, { hostSpecVersion: SPEC_VERSION });
    if (!manifestCompat.compatible) fail('VALIDATION_ERROR', `组件 manifest「${path}」与当前宿主契约不兼容`);
    if (seenIds.has(manifest.id)) fail('VALIDATION_ERROR', `组件 id 在包内重复：${manifest.id}`);
    seenIds.add(manifest.id);
    entries.push({ path, manifest });
  }
  if (entries.length === 0) fail('VALIDATION_ERROR', '组件包未包含任何可安装的组件');
  return { descriptor, entries };
}

function parseStoredManifests(json: string): ManifestEntry[] {
  try {
    const raw: unknown = JSON.parse(json);
    if (!Array.isArray(raw)) return [];
    const entries: ManifestEntry[] = [];
    for (const item of raw) {
      if (!isRecord(item) || typeof item.path !== 'string') continue;
      const result = validateComponentManifest(item.manifest);
      if (result.ok) entries.push({ path: item.path, manifest: result.manifest });
    }
    return entries;
  } catch {
    return [];
  }
}

async function listInstalledRows(db: D1Database): Promise<InstalledRow[]> {
  const result = await db
    .prepare(
      'SELECT name, version, spec_version, description, manifests_json, installed_at, updated_at FROM socle_component_packages ORDER BY name'
    )
    .all<InstalledRow>();
  return result.results ?? [];
}

function buildComponentOwners(rows: InstalledRow[], excludePackageName: string): Map<string, string> {
  const owners = new Map<string, string>();
  for (const pkg of BUILTIN_PACKAGES) {
    if (pkg.name === excludePackageName) continue;
    for (const manifest of pkg.manifests) owners.set(manifest.id, pkg.name);
  }
  for (const row of rows) {
    if (row.name === excludePackageName) continue;
    for (const entry of parseStoredManifests(row.manifests_json)) {
      if (!owners.has(entry.manifest.id)) owners.set(entry.manifest.id, row.name);
    }
  }
  return owners;
}

function assertNoComponentConflicts(entries: ManifestEntry[], owners: Map<string, string>): void {
  for (const entry of entries) {
    const owner = owners.get(entry.manifest.id);
    if (owner) fail('CONFLICT', `组件 id「${entry.manifest.id}」已被组件包「${owner}」占用`);
  }
}

function buildDeclarativePackages(rows: InstalledRow[], registry: RegistryPackageSummary[]): SocleDeclarativePackageView[] {
  const registryMap = new Map(registry.map(item => [item.name, item]));
  const builtinMap = new Map(BUILTIN_PACKAGES.map(item => [item.name, item]));
  const rowMap = new Map(rows.map(item => [item.name, item]));
  const names = [...new Set([...builtinMap.keys(), ...rowMap.keys()])].sort((a, b) => a.localeCompare(b));
  return names.map(name => {
    const builtin = builtinMap.get(name);
    const row = rowMap.get(name);
    const entries = row
      ? parseStoredManifests(row.manifests_json)
      : (builtin?.manifests ?? []).map(manifest => ({ path: `${manifest.id}.json`, manifest }));
    const installedVersion = row?.version ?? builtin?.version ?? '';
    const summary = registryMap.get(name);
    const latestInstallable = summary?.versions.find(item => item.compatible && !item.plugin)?.version ?? null;
    return {
      name,
      description: row?.description || builtin?.description || summary?.description || '',
      builtinVersion: builtin?.version ?? null,
      installedVersion,
      origin: row ? 'registry' : 'builtin',
      components: entries.map(entry => ({
        id: entry.manifest.id,
        title: entry.manifest.title ?? entry.manifest.id,
        version: entry.manifest.version,
        kind: entry.manifest.kind,
      })),
      override: row
        ? { version: row.version, installedAt: row.installed_at, updatedAt: row.updated_at }
        : null,
      latestVersion: summary?.latest ?? null,
      latestInstallable,
      updateAvailable: Boolean(latestInstallable && installedVersion && compareSemver(latestInstallable, installedVersion) > 0),
    };
  });
}

async function upsertInstalledPackage(
  env: Env,
  name: string,
  version: string,
  descriptor: ComponentPackageDescriptor,
  entries: ManifestEntry[],
  now: string
): Promise<void> {
  await env.DB
    .prepare(
      `INSERT INTO socle_component_packages (name, version, spec_version, description, manifests_json, installed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET
         version = excluded.version,
         spec_version = excluded.spec_version,
         description = excluded.description,
         manifests_json = excluded.manifests_json,
         updated_at = excluded.updated_at`
    )
    .bind(name, version, descriptor.specVersion, descriptor.description ?? '', JSON.stringify(entries), now, now)
    .run();
}

function buildCodePackages(latest: Map<string, string>, indexError: string | null): SocleCodePackageStatus[] {
  const packages = socleLock.packages as Record<string, { version?: string }>;
  return Object.entries(packages)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, entry]) => {
      const version = typeof entry.version === 'string' ? entry.version : '';
      const latestVersion = indexError ? null : (latest.get(name) ?? null);
      let status: SocleCodePackageStatus['status'] = 'unknown';
      if (latestVersion && version) {
        const cmp = compareSemver(latestVersion, version);
        status = cmp > 0 ? 'update-available' : cmp < 0 ? 'ahead' : 'current';
      }
      return { name, version, latestVersion, status };
    });
}

export async function buildSocleOverview(env: Env): Promise<SocleOverview> {
  let consoleUrl = '';
  let configError: string | null = null;
  try {
    consoleUrl = resolveConsoleUrl(env);
  } catch (error) {
    configError = errorMessage(error);
  }

  let manager: SocleManagerInfo | null = null;
  let managerError: string | null = configError;
  let registry: SocleOverview['registry'] = { reachable: false, error: configError, packages: [] };
  let latestCode = new Map<string, string>();
  let codeIndexError: string | null = configError;

  if (consoleUrl) {
    const [managerResult, registryResult, codeIndexResult] = await Promise.allSettled([
      getSocleManagerInfo(env),
      fetchRegistryPackages(consoleUrl),
      fetchCodePackageLatest(consoleUrl),
    ]);
    if (managerResult.status === 'fulfilled') {
      manager = managerResult.value;
      managerError = null;
    } else {
      managerError = errorMessage(managerResult.reason);
    }
    if (registryResult.status === 'fulfilled') {
      registry = { reachable: true, error: null, packages: registryResult.value };
    } else {
      registry = { reachable: false, error: errorMessage(registryResult.reason), packages: [] };
    }
    if (codeIndexResult.status === 'fulfilled') {
      latestCode = codeIndexResult.value;
      codeIndexError = null;
    } else {
      codeIndexError = errorMessage(codeIndexResult.reason);
    }
  }

  const rows = await listInstalledRows(env.DB);
  return {
    client: { name: CLIENT_NAME, consoleUrl, specVersion: SPEC_VERSION },
    manager,
    managerError,
    registry,
    codePackages: buildCodePackages(latestCode, codeIndexError),
    declarativePackages: buildDeclarativePackages(rows, registry.packages),
  };
}

export async function installSoclePackage(
  env: Env,
  input: { name: string; version?: string }
): Promise<SocleOverview> {
  const consoleUrl = resolveConsoleUrl(env);
  const rows = await listInstalledRows(env.DB);
  if (rows.some(row => row.name === input.name)) fail('CONFLICT', `组件包 ${input.name} 已安装，请使用更新`);
  if (BUILTIN_PACKAGES.some(pkg => pkg.name === input.name)) {
    fail('CONFLICT', `组件包 ${input.name} 为客户端内置包，请使用更新`);
  }
  const summary = await fetchPackageSummary(consoleUrl, input.name);
  const version = selectVersion(summary, input.version);
  const record = await fetchPackageRecord(consoleUrl, input.name, version);
  const parsed = parsePackageRecord(record, input.name, version);
  assertNoComponentConflicts(parsed.entries, buildComponentOwners(rows, input.name));
  const now = new Date().toISOString();
  await env.DB
    .prepare(
      'INSERT INTO socle_component_packages (name, version, spec_version, description, manifests_json, installed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(
      input.name,
      version,
      parsed.descriptor.specVersion,
      parsed.descriptor.description ?? '',
      JSON.stringify(parsed.entries),
      now,
      now
    )
    .run();
  return buildSocleOverview(env);
}

export async function updateSoclePackage(
  env: Env,
  input: { name: string; version?: string }
): Promise<SocleOverview> {
  const consoleUrl = resolveConsoleUrl(env);
  const rows = await listInstalledRows(env.DB);
  const row = rows.find(item => item.name === input.name);
  const builtin = BUILTIN_PACKAGES.find(item => item.name === input.name);
  if (!row && !builtin) fail('NOT_FOUND', `未安装组件包 ${input.name}`);
  const currentVersion = row?.version ?? builtin?.version ?? '';
  const summary = await fetchPackageSummary(consoleUrl, input.name);
  const version = selectVersion(summary, input.version);
  const cmp = compareSemver(version, currentVersion);
  if (cmp === 0) fail('CONFLICT', `组件包 ${input.name} 已是版本 ${currentVersion}`);
  if (cmp < 0) fail('VALIDATION_ERROR', `不支持降级（当前 ${currentVersion}，目标 ${version}）`);
  const record = await fetchPackageRecord(consoleUrl, input.name, version);
  const parsed = parsePackageRecord(record, input.name, version);
  assertNoComponentConflicts(parsed.entries, buildComponentOwners(rows, input.name));
  await upsertInstalledPackage(env, input.name, version, parsed.descriptor, parsed.entries, new Date().toISOString());
  return buildSocleOverview(env);
}

/**
 * 一键同步声明式组件包（等价客户端在线版 socle:sync --component-packages）：
 * 把内置组件包与已安装动态包逐个升级到注册中心最新兼容且非插件的版本；
 * 已是最新或本地领先则跳过，不降级；单个包失败不影响其余包。
 */
export async function syncSocleDeclarativePackages(env: Env): Promise<SocleSyncResult> {
  const consoleUrl = resolveConsoleUrl(env);
  const registry = await fetchRegistryPackages(consoleUrl);
  const registryMap = new Map(registry.map(item => [item.name, item]));
  const builtinMap = new Map(BUILTIN_PACKAGES.map(item => [item.name, item]));
  const initialRows = await listInstalledRows(env.DB);
  const names = [...new Set([...builtinMap.keys(), ...initialRows.map(row => row.name)])].sort((a, b) =>
    a.localeCompare(b)
  );
  const items: SocleSyncItem[] = [];
  for (const name of names) {
    const builtin = builtinMap.get(name);
    const currentRows = await listInstalledRows(env.DB);
    const row = currentRows.find(item => item.name === name);
    const fromVersion = row?.version ?? builtin?.version ?? '';
    if (!fromVersion) continue;
    const summary = registryMap.get(name);
    if (!summary) {
      items.push({ name, fromVersion, toVersion: null, status: 'skipped', message: '注册中心中未找到该组件包' });
      continue;
    }
    const target = summary.versions.find(item => item.compatible && !item.plugin);
    if (!target) {
      const pluginOnly = summary.versions.some(item => item.compatible && item.plugin);
      items.push({
        name,
        fromVersion,
        toVersion: null,
        status: 'skipped',
        message: pluginOnly ? '注册中心兼容版本声明了代码插件，已跳过' : '注册中心没有与当前宿主兼容的版本',
      });
      continue;
    }
    if (compareSemver(target.version, fromVersion) <= 0) {
      items.push({ name, fromVersion, toVersion: null, status: 'up-to-date' });
      continue;
    }
    try {
      const record = await fetchPackageRecord(consoleUrl, name, target.version);
      const parsed = parsePackageRecord(record, name, target.version);
      assertNoComponentConflicts(parsed.entries, buildComponentOwners(currentRows, name));
      await upsertInstalledPackage(env, name, target.version, parsed.descriptor, parsed.entries, new Date().toISOString());
      items.push({ name, fromVersion, toVersion: target.version, status: 'updated' });
    } catch (error) {
      items.push({ name, fromVersion, toVersion: target.version, status: 'failed', message: errorMessage(error) });
    }
  }
  const overview = await buildSocleOverview(env);
  return {
    overview,
    sync: {
      items,
      updated: items.filter(item => item.status === 'updated').length,
      upToDate: items.filter(item => item.status === 'up-to-date').length,
      skipped: items.filter(item => item.status === 'skipped').length,
      failed: items.filter(item => item.status === 'failed').length,
    },
  };
}

export async function uninstallSoclePackage(env: Env, name: string): Promise<SocleOverview> {
  const row = await env.DB
    .prepare('SELECT name FROM socle_component_packages WHERE name = ?')
    .bind(name)
    .first<{ name: string }>();
  if (!row) {
    if (BUILTIN_PACKAGES.some(pkg => pkg.name === name)) {
      fail('CONFLICT', `组件包 ${name} 为客户端内置包，不可卸载`);
    }
    fail('NOT_FOUND', `未安装组件包 ${name}`);
  }
  await env.DB.prepare('DELETE FROM socle_component_packages WHERE name = ?').bind(name).run();
  return buildSocleOverview(env);
}

function findStoredManifestById(json: string, id: string): ComponentManifest | undefined {
  try {
    const raw: unknown = JSON.parse(json);
    if (!Array.isArray(raw)) return undefined;
    for (const item of raw) {
      if (!isRecord(item) || !isRecord(item.manifest) || item.manifest.id !== id) continue;
      const result = validateComponentManifest(item.manifest);
      if (result.ok) return result.manifest;
    }
    return undefined;
  } catch {
    return undefined;
  }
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
      error: errorMessage(error),
    });
  }
  return fallback;
}
