import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentManifest } from '@socle/components';
import type { Env } from '../../types/env';
import { OSSSHELF_COMPONENTS, OSSSHELF_COMPONENT_IDS } from './ossshelfComponents';
import {
  buildSocleOverview,
  installSoclePackage,
  resolveSocleComponentManifest,
  syncSocleDeclarativePackages,
  uninstallSoclePackage,
  updateSoclePackage,
} from './socleManager';

interface FakeRow {
  name: string;
  version: string;
  spec_version: string;
  description: string;
  manifests_json: string;
  installed_at: string;
  updated_at: string;
}

function createFakeDb(initial: FakeRow[] = []) {
  const rows = new Map(initial.map(row => [row.name, { ...row }]));
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...values: unknown[]) {
          args = values;
          return stmt;
        },
        async all<T>() {
          if (sql.includes('SELECT manifests_json FROM socle_component_packages')) {
            return { results: [...rows.values()].map(row => ({ manifests_json: row.manifests_json })) as T[] };
          }
          return { results: [...rows.values()].sort((a, b) => a.name.localeCompare(b.name)) as T[] };
        },
        async first<T>() {
          if (sql.includes('SELECT name FROM socle_component_packages WHERE name = ?')) {
            const row = rows.get(String(args[0]));
            return (row ? { name: row.name } : null) as T | null;
          }
          return null;
        },
        async run() {
          if (sql.startsWith('DELETE FROM socle_component_packages')) {
            rows.delete(String(args[0]));
            return { success: true };
          }
          if (sql.startsWith('INSERT INTO socle_component_packages')) {
            const [name = '', version = '', specVersion = '', description = '', manifestsJson = '', installedAt = '', updatedAt = ''] = args.map(String);
            const existing = rows.get(name);
            rows.set(name, {
              name,
              version,
              spec_version: specVersion,
              description,
              manifests_json: manifestsJson,
              installed_at: existing?.installed_at ?? installedAt,
              updated_at: updatedAt,
            });
            return { success: true };
          }
          return { success: true };
        },
      };
      return stmt;
    },
  };
  return { db: db as unknown as D1Database, rows };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

interface PackageFixture {
  summary: Record<string, unknown>;
  records: Record<string, unknown>;
}

const BUILTIN_MANIFESTS: ComponentManifest[] = Object.values(OSSSHELF_COMPONENTS);

function recordFor(name: string, version: string, manifests: ComponentManifest[]): Record<string, unknown> {
  return {
    descriptor: {
      name,
      version,
      description: `${name} 测试包`,
      specVersion: '0.1',
      components: manifests.map(manifest => `${manifest.id}.json`),
    },
    manifests: manifests.map(manifest => ({ path: `${manifest.id}.json`, manifest })),
    publishedAt: '2026-12-28T00:00:00.000Z',
  };
}

function summaryFor(name: string, versions: Array<{ version: string; plugin?: boolean; compatible?: boolean }>) {
  const normalized = versions.map(item => ({
    version: item.version,
    specVersion: '0.1',
    publishedAt: '2026-12-28T00:00:00.000Z',
    compatible: item.compatible !== false,
    plugin: item.plugin === true,
  }));
  return {
    name,
    description: `${name} 描述`,
    versions: normalized,
    latest: versions[0]?.version ?? '',
    latestCompatible: normalized.find(item => item.compatible && !item.plugin)?.version,
  };
}

function mockConsole(packages: Record<string, PackageFixture>, codePackages = [{ name: '@socle/spec', version: '99.0.0' }]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      if (url.pathname === '/client-manager/manifest.json') {
        return jsonResponse({
          ok: true,
          data: {
            name: '@socle/client-manager',
            version: '0.2.0',
            description: '客户端管理组件',
            specVersion: '0.1',
            script: '/client-manager/socle-client-manager.js',
          },
        });
      }
      if (url.pathname === '/registry/v1/packages') {
        return jsonResponse({ ok: true, data: Object.values(packages).map(item => item.summary) });
      }
      if (url.pathname === '/registry/code-packages/index.json') {
        return jsonResponse({ ok: true, data: { packages: codePackages } });
      }
      const versionMatch = /^\/registry\/v1\/packages\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (versionMatch) {
        const name = decodeURIComponent(versionMatch[1] ?? '');
        const version = decodeURIComponent(versionMatch[2] ?? '');
        const record = packages[name]?.records[version];
        return record
          ? jsonResponse({ ok: true, data: record })
          : jsonResponse({ ok: false, error: { code: 'NOT_FOUND', message: '未找到' } }, 404);
      }
      const summaryMatch = /^\/registry\/v1\/packages\/([^/]+)$/.exec(url.pathname);
      if (summaryMatch) {
        const name = decodeURIComponent(summaryMatch[1] ?? '');
        const fixture = packages[name];
        return fixture
          ? jsonResponse({ ok: true, data: fixture.summary })
          : jsonResponse({ ok: false, error: { code: 'NOT_FOUND', message: '未找到' } }, 404);
      }
      return jsonResponse({ ok: false, error: { code: 'NOT_FOUND', message: '未知接口' } }, 404);
    })
  );
}

function builtinPackagesFixture(extra?: Record<string, PackageFixture>) {
  const builtinVersion = '1.1.0';
  const updatedManifests = BUILTIN_MANIFESTS.map(manifest => ({
    ...manifest,
    version: builtinVersion,
    title: manifest.id === OSSSHELF_COMPONENT_IDS.imageCaption ? '新的图片描述模板' : manifest.title,
  }));
  return {
    '@socle/ossshelf-ai': {
      summary: summaryFor('@socle/ossshelf-ai', [{ version: builtinVersion }, { version: '1.0.0' }]),
      records: { [builtinVersion]: recordFor('@socle/ossshelf-ai', builtinVersion, updatedManifests) },
    },
    ...(extra ?? {}),
  };
}

function makeEnv(db: D1Database): Env {
  return { DB: db, SOCLE_CONSOLE_URL: 'https://socle.example' } as unknown as Env;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('socleManager', () => {
  it('汇总内置组件包、代码包版本与控制台元数据', async () => {
    mockConsole(builtinPackagesFixture());
    const { db } = createFakeDb();
    const overview = await buildSocleOverview(makeEnv(db));
    expect(overview.client.name).toBe('OSSshelf');
    expect(overview.manager?.scriptUrl).toBe('https://socle.example/client-manager/socle-client-manager.js');
    expect(overview.registry.reachable).toBe(true);
    expect(overview.declarativePackages).toHaveLength(1);
    const builtin = overview.declarativePackages[0];
    expect(builtin?.name).toBe('@socle/ossshelf-ai');
    expect(builtin?.origin).toBe('builtin');
    expect(builtin?.builtinVersion).toBe('1.0.0');
    expect(builtin?.latestInstallable).toBe('1.1.0');
    expect(builtin?.updateAvailable).toBe(true);
    expect(builtin?.components.length).toBe(BUILTIN_MANIFESTS.length);
    const spec = overview.codePackages.find(item => item.name === '@socle/spec');
    expect(spec?.status).toBe('update-available');
    expect(spec?.latestVersion).toBe('99.0.0');
  });

  it('更新内置组件包后运行时解析到新 manifest，卸载后恢复内置', async () => {
    mockConsole(builtinPackagesFixture());
    const { db, rows } = createFakeDb();
    const env = makeEnv(db);
    const updated = await updateSoclePackage(env, { name: '@socle/ossshelf-ai' });
    expect(rows.has('@socle/ossshelf-ai')).toBe(true);
    const pkg = updated.declarativePackages.find(item => item.name === '@socle/ossshelf-ai');
    expect(pkg?.origin).toBe('registry');
    expect(pkg?.installedVersion).toBe('1.1.0');
    const resolved = await resolveSocleComponentManifest(env, OSSSHELF_COMPONENTS.imageCaption);
    expect(resolved.version).toBe('1.1.0');
    expect(resolved.title).toBe('新的图片描述模板');

    const restored = await uninstallSoclePackage(env, '@socle/ossshelf-ai');
    expect(rows.has('@socle/ossshelf-ai')).toBe(false);
    expect(restored.declarativePackages[0]?.origin).toBe('builtin');
    const fallback = await resolveSocleComponentManifest(env, OSSSHELF_COMPONENTS.imageCaption);
    expect(fallback).toBe(OSSSHELF_COMPONENTS.imageCaption);
  });

  it('支持安装第三方组件包，并拒绝组件 id 冲突与代码插件包', async () => {
    const extraManifest: ComponentManifest = {
      ...OSSSHELF_COMPONENTS.imageCaption,
      id: 'extra.image-caption',
      title: '扩展图片描述',
      version: '1.0.0',
    };
    const conflictManifest: ComponentManifest = {
      ...OSSSHELF_COMPONENTS.imageCaption,
      version: '1.0.0',
    };
    mockConsole(
      builtinPackagesFixture({
        '@example/extra': {
          summary: summaryFor('@example/extra', [{ version: '1.0.0' }]),
          records: { '1.0.0': recordFor('@example/extra', '1.0.0', [extraManifest]) },
        },
        '@example/conflict': {
          summary: summaryFor('@example/conflict', [{ version: '1.0.0' }]),
          records: { '1.0.0': recordFor('@example/conflict', '1.0.0', [conflictManifest]) },
        },
        '@example/plugin': {
          summary: summaryFor('@example/plugin', [{ version: '1.0.0', plugin: true }]),
          records: {},
        },
      })
    );
    const { db, rows } = createFakeDb();
    const env = makeEnv(db);

    const installed = await installSoclePackage(env, { name: '@example/extra' });
    expect(rows.get('@example/extra')?.version).toBe('1.0.0');
    const installedPkg = installed.declarativePackages.find(item => item.name === '@example/extra');
    expect(installedPkg?.origin).toBe('registry');
    expect(installedPkg?.components[0]?.id).toBe('extra.image-caption');

    await expect(installSoclePackage(env, { name: '@example/conflict' })).rejects.toThrow(/已被组件包/);
    await expect(installSoclePackage(env, { name: '@example/plugin' })).rejects.toThrow(/代码插件/);
  });

  it('一键同步声明式组件包：内置包与已安装包升级到最新兼容版本，再次同步全部为最新', async () => {
    const extraV1: ComponentManifest = {
      ...OSSSHELF_COMPONENTS.imageCaption,
      id: 'extra.image-caption',
      title: '扩展图片描述',
      version: '1.0.0',
    };
    const extraV2: ComponentManifest = { ...extraV1, version: '1.1.0', title: '扩展图片描述 v2' };
    const pluginOnlyManifest: ComponentManifest = {
      ...OSSSHELF_COMPONENTS.imageCaption,
      id: 'plugin.only',
      title: '代码插件扩展',
      version: '1.0.0',
    };
    const extraV1Record = recordFor('@example/extra', '1.0.0', [extraV1]);
    mockConsole(
      builtinPackagesFixture({
        '@example/extra': {
          summary: summaryFor('@example/extra', [{ version: '1.1.0' }, { version: '1.0.0' }]),
          records: {
            '1.0.0': extraV1Record,
            '1.1.0': recordFor('@example/extra', '1.1.0', [extraV2]),
          },
        },
        '@example/plugin-only': {
          summary: summaryFor('@example/plugin-only', [
            { version: '2.0.0', plugin: true },
            { version: '1.0.0', compatible: false },
          ]),
          records: {},
        },
      })
    );
    const { db, rows } = createFakeDb([
      {
        name: '@example/extra',
        version: '1.0.0',
        spec_version: '0.1',
        description: '@example/extra 测试包',
        manifests_json: JSON.stringify((extraV1Record as { manifests: unknown }).manifests),
        installed_at: '2026-12-28T00:00:00.000Z',
        updated_at: '2026-12-28T00:00:00.000Z',
      },
      {
        name: '@example/plugin-only',
        version: '1.0.0',
        spec_version: '0.1',
        description: '@example/plugin-only 测试包',
        manifests_json: JSON.stringify([{ path: 'plugin.json', manifest: pluginOnlyManifest }]),
        installed_at: '2026-12-28T00:00:00.000Z',
        updated_at: '2026-12-28T00:00:00.000Z',
      },
    ]);
    const env = makeEnv(db);
    const first = await syncSocleDeclarativePackages(env);
    expect(first.sync.updated).toBe(2);
    expect(first.sync.skipped).toBe(1);
    expect(first.sync.failed).toBe(0);
    expect(first.sync.items.find(item => item.name === '@example/plugin-only')?.message).toContain('代码插件');
    expect(rows.get('@socle/ossshelf-ai')?.version).toBe('1.1.0');
    expect(rows.get('@example/extra')?.version).toBe('1.1.0');
    const extraView = first.overview.declarativePackages.find(item => item.name === '@example/extra');
    expect(extraView?.installedVersion).toBe('1.1.0');
    expect(extraView?.components[0]?.title).toBe('扩展图片描述 v2');

    const second = await syncSocleDeclarativePackages(env);
    expect(second.sync.updated).toBe(0);
    expect(second.sync.upToDate).toBe(2);
    expect(second.sync.skipped).toBe(1);
  });

  it('读取覆盖记录失败时回落内置 manifest', async () => {
    const brokenDb = {
      prepare() {
        throw new Error('no such table');
      },
    } as unknown as D1Database;
    const env = makeEnv(brokenDb);
    const fallback = await resolveSocleComponentManifest(env, OSSSHELF_COMPONENTS.imageCaption);
    expect(fallback).toBe(OSSSHELF_COMPONENTS.imageCaption);
  });
});
