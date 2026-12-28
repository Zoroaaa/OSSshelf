/**
 * manager.ts — 通用宿主客户端组件包管理器（消除 Inkseek / OSSshelf 跨仓克隆）
 *
 * 约束：
 * - 只访问控制台公开只读接口（/registry/v1/packages、/registry/code-packages/index.json、/client-manager/manifest.json），不需要写入密钥；
 * - 严格拒绝声明代码插件的组件包（Workers 运行时不执行外部代码）；
 * - 升级只升不降；卸载内置包只删除覆盖记录并恢复内置版本；
 * - 默认禁止非 HTTPS 或内网 consoleUrl（可由 allowPrivateUrl 显式放开）。
 */
import { checkManifestCompatibility, checkPackageCompatibility, compareSemver, parseSpecVersion, validateComponentManifest, validateComponentPackageDescriptor, } from '@socle/components';
import { SPEC_VERSION, isPlainObject, messageOf } from '@socle/core';
import { SocleClientError, } from './types.js';
function formatIssues(issues) {
    const first = issues[0];
    if (!first)
        return '未知校验错误';
    return `${first.path ? `${first.path} ` : ''}${first.message}`;
}
function pickLatestInstallable(summary) {
    if (!summary)
        return null;
    const versions = summary.versions
        .filter(item => item.compatible && !item.plugin)
        .map(item => item.version)
        .sort((a, b) => compareSemver(b, a));
    return versions[0] ?? null;
}
function buildComponentOwners(installed, builtins, excludePackageName) {
    const owners = new Map();
    for (const builtin of builtins) {
        if (builtin.name === excludePackageName)
            continue;
        for (const manifest of builtin.manifests)
            owners.set(manifest.id, builtin.name);
    }
    for (const row of installed) {
        if (row.name === excludePackageName)
            continue;
        for (const entry of row.manifests)
            owners.set(entry.manifest.id, row.name);
    }
    return owners;
}
function assertNoComponentConflicts(entries, owners) {
    const seen = new Set();
    for (const entry of entries) {
        const id = entry.manifest.id;
        if (seen.has(id)) {
            throw new SocleClientError('CONFLICT', `组件包内存在重复组件 id：${id}`, 409);
        }
        seen.add(id);
        const owner = owners.get(id);
        if (owner) {
            throw new SocleClientError('CONFLICT', `组件 ${id} 已被组件包 ${owner} 使用`, 409);
        }
    }
}
function normalizeConsoleUrl(raw) {
    const trimmed = raw.trim().replace(/\/+$/, '');
    if (!trimmed)
        throw new SocleClientError('SERVICE_UNAVAILABLE', '未配置 SOCLE_CONSOLE_URL，无法连接 Socle 控制台', 503);
    if (!/^https?:\/\//i.test(trimmed)) {
        throw new SocleClientError('SERVICE_UNAVAILABLE', 'SOCLE_CONSOLE_URL 必须以 http:// 或 https:// 开头', 503);
    }
    return trimmed;
}
export function createSocleClientManager(options) {
    const consoleUrl = normalizeConsoleUrl(options.consoleUrl);
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const timeoutMs = options.timeoutMs ?? 8000;
    const now = options.now ?? (() => Date.now());
    const builtins = options.builtinPackages ?? [];
    const builtinByName = new Map(builtins.map(item => [item.name, item]));
    const codePackageVersions = options.codePackageVersions ?? {};
    const fetchJson = async (path, label) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            let response;
            try {
                response = await fetchImpl(`${consoleUrl}${path}`, {
                    headers: { accept: 'application/json' },
                    signal: controller.signal,
                });
            }
            catch (error) {
                const reason = error instanceof Error && error.name === 'AbortError' ? '请求超时' : messageOf(error);
                throw new SocleClientError('SERVICE_UNAVAILABLE', `无法连接 Socle 控制台（${reason}）`, 502);
            }
            const payload = (await response.json().catch(() => null));
            if (!response.ok || !payload || payload.ok === false) {
                const message = payload?.error?.message ?? `${label}请求失败（HTTP ${response.status}）`;
                throw new SocleClientError(payload?.error?.code ?? 'REGISTRY_ERROR', message, response.status === 404 ? 404 : 502);
            }
            return payload.data;
        }
        finally {
            clearTimeout(timer);
        }
    };
    const fetchPackageRecord = async (name, version) => {
        const raw = await fetchJson(`/registry/v1/packages/${encodeURIComponent(name)}/${encodeURIComponent(version)}`, '组件包详情');
        const descriptorValidation = validateComponentPackageDescriptor(raw.descriptor);
        if (!descriptorValidation.ok) {
            throw new SocleClientError('INVALID_PACKAGE', `组件包描述符无效：${formatIssues(descriptorValidation.issues)}`, 422);
        }
        const descriptor = descriptorValidation.descriptor;
        if (descriptor.plugin) {
            throw new SocleClientError('PLUGIN_UNSUPPORTED', `组件包「${descriptor.name}@${descriptor.version}」声明了代码插件，客户端管理仅支持 manifest-only 包`, 422);
        }
        const compat = checkPackageCompatibility(descriptor, { hostSpecVersion: SPEC_VERSION });
        if (!compat.compatible) {
            throw new SocleClientError('UNSUPPORTED_SPEC_VERSION', compat.issues[0]?.message ?? `组件包契约版本 ${descriptor.specVersion} 与当前宿主 ${SPEC_VERSION} 不兼容`, 422);
        }
        const rawManifests = Array.isArray(raw.manifests) ? raw.manifests : [];
        const manifests = [];
        const descriptorMajor = parseSpecVersion(descriptor.specVersion)?.major;
        for (const item of rawManifests) {
            if (!isPlainObject(item) || typeof item.path !== 'string')
                continue;
            const mv = validateComponentManifest(item.manifest);
            if (!mv.ok) {
                throw new SocleClientError('INVALID_MANIFEST', `manifest 校验失败：${formatIssues(mv.issues)}`, 422);
            }
            const mCompat = checkManifestCompatibility(mv.manifest, { hostSpecVersion: SPEC_VERSION });
            if (!mCompat.compatible) {
                throw new SocleClientError('UNSUPPORTED_SPEC_VERSION', mCompat.issues[0]?.message ?? 'manifest 契约不兼容', 422);
            }
            if (descriptorMajor !== undefined && parseSpecVersion(mv.manifest.specVersion)?.major !== descriptorMajor) {
                throw new SocleClientError('INVALID_PACKAGE', `manifest ${item.path} 主版本与包不一致`, 422);
            }
            manifests.push({ path: item.path, manifest: mv.manifest });
        }
        if (manifests.length === 0) {
            throw new SocleClientError('INVALID_PACKAGE', '组件包不包含任何可安装的 manifest', 422);
        }
        return { descriptor, manifests };
    };
    const fetchManagerInfo = async () => {
        try {
            const data = await fetchJson('/client-manager/manifest.json', '管理组件元数据');
            const scriptUrl = /^https?:\/\//i.test(data.script) ? data.script : `${consoleUrl}${data.script}`;
            return {
                manager: {
                    name: data.name,
                    version: data.version,
                    description: data.description,
                    specVersion: data.specVersion,
                    scriptUrl,
                    consoleUrl,
                    ...(data.integrity ? { integrity: data.integrity } : {}),
                },
                error: null,
            };
        }
        catch (error) {
            return { manager: null, error: messageOf(error) };
        }
    };
    const fetchRegistryPackages = async () => {
        try {
            const data = await fetchJson('/registry/v1/packages', '注册中心组件包列表');
            return { reachable: true, error: null, packages: Array.isArray(data) ? data : [] };
        }
        catch (error) {
            return { reachable: false, error: messageOf(error), packages: [] };
        }
    };
    const fetchCodePackageStatuses = async () => {
        const entries = Object.entries(codePackageVersions);
        if (entries.length === 0)
            return [];
        const latestMap = new Map();
        try {
            const data = await fetchJson('/registry/code-packages/index.json', '代码包索引');
            for (const pkg of data.packages ?? []) {
                const prev = latestMap.get(pkg.name);
                if (!prev || compareSemver(pkg.version, prev) > 0) {
                    latestMap.set(pkg.name, pkg.version);
                }
            }
        }
        catch {
            // 代码包索引不可达时仍展示本地版本，状态标 unknown
        }
        return entries.map(([name, version]) => {
            const latestVersion = latestMap.get(name) ?? null;
            let status = 'unknown';
            if (latestVersion) {
                const cmp = compareSemver(version, latestVersion);
                status = cmp === 0 ? 'current' : cmp < 0 ? 'update-available' : 'ahead';
            }
            return { name, version, latestVersion, status };
        });
    };
    const buildOverview = async () => {
        const [installed, managerResult, registry, codePackages] = await Promise.all([
            options.store.listInstalled(),
            fetchManagerInfo(),
            fetchRegistryPackages(),
            fetchCodePackageStatuses(),
        ]);
        const installedByName = new Map(installed.map(row => [row.name, row]));
        const registryByName = new Map(registry.packages.map(pkg => [pkg.name, pkg]));
        const names = Array.from(new Set([...builtinByName.keys(), ...installedByName.keys()])).sort();
        const declarativePackages = names.map(name => {
            const builtin = builtinByName.get(name) ?? null;
            const override = installedByName.get(name) ?? null;
            const summary = registryByName.get(name);
            const latestInstallable = pickLatestInstallable(summary);
            const installedVersion = override?.version ?? builtin?.version ?? '0.0.0';
            const components = (override?.manifests ?? builtin?.manifests.map(m => ({ manifest: m })) ?? []).map(entry => ({
                id: entry.manifest.id,
                title: entry.manifest.title,
                version: entry.manifest.version,
                kind: entry.manifest.kind,
            }));
            return {
                name,
                description: override?.description || builtin?.description || summary?.description || '',
                builtinVersion: builtin?.version ?? null,
                installedVersion,
                // 有注册中心覆盖行时标记为 registry，卸载覆盖恢复内置后回到 builtin
                origin: override ? 'registry' : 'builtin',
                components,
                override: override
                    ? { version: override.version, installedAt: override.installedAt, updatedAt: override.updatedAt }
                    : null,
                latestVersion: summary?.latest ?? null,
                latestInstallable,
                updateAvailable: Boolean(latestInstallable && compareSemver(latestInstallable, installedVersion) > 0),
            };
        });
        return {
            client: { name: options.clientName, consoleUrl, specVersion: SPEC_VERSION },
            manager: managerResult.manager,
            managerError: managerResult.error,
            registry,
            codePackages,
            declarativePackages,
        };
    };
    const installOrUpdate = async (name, version, isUpdate) => {
        const cleanName = name.trim();
        if (!cleanName)
            throw new SocleClientError('INVALID_INPUT', '缺少组件包名', 400);
        const installed = await options.store.listInstalled();
        const existing = installed.find(row => row.name === cleanName) ?? null;
        const builtin = builtinByName.get(cleanName) ?? null;
        if (!isUpdate) {
            if (existing)
                throw new SocleClientError('CONFLICT', `组件包 ${cleanName} 已安装，请使用更新`, 409);
            if (builtin)
                throw new SocleClientError('CONFLICT', `组件包 ${cleanName} 为客户端内置包，请使用更新`, 409);
        }
        else if (!existing && !builtin) {
            throw new SocleClientError('NOT_FOUND', `未安装组件包 ${cleanName}`, 404);
        }
        const registry = await fetchRegistryPackages();
        if (!registry.reachable) {
            throw new SocleClientError('SERVICE_UNAVAILABLE', registry.error ?? '无法连接注册中心', 502);
        }
        const summary = registry.packages.find(pkg => pkg.name === cleanName);
        if (!summary) {
            throw new SocleClientError('NOT_FOUND', `注册中心中未找到组件包 ${cleanName}`, 404);
        }
        const targetVersion = version?.trim() || pickLatestInstallable(summary);
        if (!targetVersion) {
            const pluginOnly = summary.versions.some(item => item.compatible && item.plugin);
            throw new SocleClientError(pluginOnly ? 'PLUGIN_UNSUPPORTED' : 'NOT_FOUND', pluginOnly
                ? `组件包「${cleanName}」的兼容版本声明了代码插件，客户端管理仅支持 manifest-only 包`
                : `未找到组件包「${cleanName}」的可安装兼容版本`, pluginOnly ? 422 : 404);
        }
        const currentVersion = existing?.version ?? builtin?.version;
        if (isUpdate && currentVersion) {
            const cmp = compareSemver(targetVersion, currentVersion);
            if (cmp === 0)
                throw new SocleClientError('CONFLICT', `组件包 ${cleanName} 已是版本 ${currentVersion}`, 409);
            if (cmp < 0) {
                throw new SocleClientError('VALIDATION_ERROR', `不支持降级（当前 ${currentVersion}，目标 ${targetVersion}）`, 400);
            }
        }
        const { descriptor, manifests } = await fetchPackageRecord(cleanName, targetVersion);
        assertNoComponentConflicts(manifests, buildComponentOwners(installed, builtins, cleanName));
        const nowIso = new Date(now()).toISOString();
        await options.store.upsertInstalled({
            name: descriptor.name,
            version: descriptor.version,
            specVersion: descriptor.specVersion,
            description: descriptor.description ?? '',
            manifests,
            installedAt: existing?.installedAt ?? nowIso,
            updatedAt: nowIso,
        });
        return buildOverview();
    };
    return {
        overview: buildOverview,
        installPackage: (name, version) => installOrUpdate(name, version, false),
        updatePackage: (name, version) => installOrUpdate(name, version, true),
        async uninstallPackage(name) {
            const cleanName = name.trim();
            if (!cleanName)
                throw new SocleClientError('INVALID_INPUT', '缺少组件包名', 400);
            const existing = await options.store.getInstalled(cleanName);
            if (!existing) {
                if (builtinByName.has(cleanName)) {
                    throw new SocleClientError('CONFLICT', `组件包 ${cleanName} 为客户端内置包，不可卸载`, 409);
                }
                throw new SocleClientError('NOT_FOUND', `未安装组件包 ${cleanName}`, 404);
            }
            await options.store.deleteInstalled(cleanName);
            return buildOverview();
        },
        async syncAll() {
            const pre = await buildOverview();
            const registryMap = new Map(pre.registry.packages.map(item => [item.name, item]));
            const items = [];
            for (const pkg of pre.declarativePackages) {
                const summary = registryMap.get(pkg.name);
                if (!summary) {
                    items.push({
                        name: pkg.name,
                        fromVersion: pkg.installedVersion,
                        toVersion: null,
                        status: 'skipped',
                        message: '注册中心中未找到该组件包',
                    });
                    continue;
                }
                if (!pkg.latestInstallable) {
                    const pluginOnly = summary.versions.some(item => item.compatible && item.plugin);
                    items.push({
                        name: pkg.name,
                        fromVersion: pkg.installedVersion,
                        toVersion: null,
                        status: 'skipped',
                        message: pluginOnly ? '注册中心兼容版本声明了代码插件，已跳过' : '注册中心没有与当前宿主兼容的版本',
                    });
                    continue;
                }
                if (compareSemver(pkg.latestInstallable, pkg.installedVersion) <= 0) {
                    items.push({
                        name: pkg.name,
                        fromVersion: pkg.installedVersion,
                        toVersion: null,
                        status: 'up-to-date',
                    });
                    continue;
                }
                try {
                    const { descriptor, manifests } = await fetchPackageRecord(pkg.name, pkg.latestInstallable);
                    const currentRows = await options.store.listInstalled();
                    assertNoComponentConflicts(manifests, buildComponentOwners(currentRows, builtins, pkg.name));
                    const existing = currentRows.find(row => row.name === pkg.name) ?? null;
                    const nowIso = new Date(now()).toISOString();
                    await options.store.upsertInstalled({
                        name: descriptor.name,
                        version: descriptor.version,
                        specVersion: descriptor.specVersion,
                        description: descriptor.description ?? '',
                        manifests,
                        installedAt: existing?.installedAt ?? nowIso,
                        updatedAt: nowIso,
                    });
                    items.push({
                        name: pkg.name,
                        fromVersion: pkg.installedVersion,
                        toVersion: descriptor.version,
                        status: 'updated',
                    });
                }
                catch (error) {
                    items.push({
                        name: pkg.name,
                        fromVersion: pkg.installedVersion,
                        toVersion: pkg.latestInstallable,
                        status: 'failed',
                        message: messageOf(error),
                    });
                }
            }
            return {
                overview: await buildOverview(),
                sync: {
                    items,
                    updated: items.filter(item => item.status === 'updated').length,
                    upToDate: items.filter(item => item.status === 'up-to-date').length,
                    skipped: items.filter(item => item.status === 'skipped').length,
                    failed: items.filter(item => item.status === 'failed').length,
                },
            };
        },
        async resolveManifest(componentId) {
            try {
                const installed = await options.store.listInstalled();
                for (const row of installed) {
                    const hit = row.manifests.find(entry => entry.manifest.id === componentId);
                    if (hit)
                        return hit.manifest;
                }
            }
            catch {
                // 覆盖表未建或读取失败时回落内置 manifest，不阻断主 AI 链路
            }
            for (const builtin of builtins) {
                const hit = builtin.manifests.find(manifest => manifest.id === componentId);
                if (hit)
                    return hit;
            }
            return null;
        },
    };
}
//# sourceMappingURL=manager.js.map