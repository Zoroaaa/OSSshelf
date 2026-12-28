import { SPEC_VERSION } from '@socle/core';
import { ComponentError, describeIssues } from '../runtime/errors.js';
import { unsupportedSpecVersionMessage, validateComponentManifest, } from './manifest.js';
import { isPlainObject } from './schema.js';
import { checkSpecCompatibility, isValidSemver, parseSpecVersion } from './version.js';
/** package.json 中承载组件包描述符的字段名 */
export const COMPONENT_PACKAGE_FIELD = 'socle';
const PACKAGE_NAME_MAX_LENGTH = 214;
const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const PERMISSION_RE = /^[a-z][a-z0-9:_-]*$/;
const PACKAGE_KEYS = ['name', 'version', 'description', 'specVersion', 'components', 'plugin', 'integrity', 'provenance'];
const PLUGIN_KEYS = ['entry', 'trust', 'permissions'];
function checkUnknownKeys(record, allowed, basePath, issues) {
    for (const key of Object.keys(record)) {
        if (!allowed.includes(key))
            issues.push({ path: basePath, message: `不支持的字段「${key}」` });
    }
}
/** 规范化为包内相对路径：去掉前导 ./，拒绝绝对路径、反斜杠、空段与 .. */
function normalizePackagePath(value, path, label, issues) {
    if (typeof value !== 'string' || !value.trim()) {
        issues.push({ path, message: `${label} 必须是非空字符串` });
        return undefined;
    }
    let normalized = value.trim();
    if (normalized.includes('\\')) {
        issues.push({ path, message: `${label} 不能包含反斜杠` });
        return undefined;
    }
    while (normalized.startsWith('./'))
        normalized = normalized.slice(2);
    if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || /[?#]/.test(normalized)) {
        issues.push({ path, message: `${label} 必须是包内相对路径` });
        return undefined;
    }
    const segments = normalized.split('/');
    if (segments.some(segment => !segment || segment === '.' || segment === '..')) {
        issues.push({ path, message: `${label} 不能包含空段、. 或 .. 路径段` });
        return undefined;
    }
    return normalized;
}
function validatePluginDeclaration(raw, issues) {
    if (!isPlainObject(raw)) {
        issues.push({ path: '$.plugin', message: 'plugin 必须是对象' });
        return undefined;
    }
    checkUnknownKeys(raw, PLUGIN_KEYS, '$.plugin', issues);
    const entry = normalizePackagePath(raw.entry, '$.plugin.entry', 'plugin.entry', issues);
    if (raw.trust !== 'code') {
        issues.push({ path: '$.plugin.trust', message: '含代码插件必须显式声明 trust: "code" 信任标记' });
    }
    const permissions = [];
    if (!Array.isArray(raw.permissions)) {
        issues.push({ path: '$.plugin.permissions', message: '含代码插件必须声明 permissions（字符串数组，可为空数组）' });
    }
    else {
        const seen = new Set();
        raw.permissions.forEach((item, index) => {
            if (typeof item !== 'string' || !PERMISSION_RE.test(item)) {
                issues.push({
                    path: `$.plugin.permissions[${index}]`,
                    message: '权限标识必须是小写字母开头的标识符（可含数字、冒号、下划线、连字符）',
                });
                return;
            }
            if (seen.has(item)) {
                issues.push({ path: `$.plugin.permissions[${index}]`, message: `权限声明重复：${item}` });
                return;
            }
            seen.add(item);
            permissions.push(item);
        });
    }
    if (entry === undefined || raw.trust !== 'code')
        return undefined;
    return { entry, trust: 'code', permissions };
}
/** 校验组件包描述符结构（不检查宿主主版本兼容性，见 checkPackageCompatibility） */
export function validateComponentPackageDescriptor(value) {
    const issues = [];
    if (!isPlainObject(value)) {
        return { ok: false, issues: [{ path: '$', message: '组件包描述符必须是对象' }] };
    }
    checkUnknownKeys(value, PACKAGE_KEYS, '$', issues);
    if (typeof value.name !== 'string' ||
        value.name.length > PACKAGE_NAME_MAX_LENGTH ||
        !PACKAGE_NAME_RE.test(value.name)) {
        issues.push({ path: '$.name', message: 'name 必须是小写 npm 包名（可带 @scope/ 前缀，不超过 214 字符）' });
    }
    if (!isValidSemver(value.version)) {
        issues.push({ path: '$.version', message: 'version 必须是 semver（如 1.0.0）' });
    }
    if (value.description !== undefined && typeof value.description !== 'string') {
        issues.push({ path: '$.description', message: 'description 必须是字符串' });
    }
    const specVersion = typeof value.specVersion === 'string' ? value.specVersion.trim() : '';
    if (!parseSpecVersion(specVersion)) {
        issues.push({
            path: '$.specVersion',
            message: `specVersion「${String(value.specVersion)}」格式无效，应为「主版本.次版本」（如 ${SPEC_VERSION}）`,
        });
    }
    const components = [];
    if (value.components !== undefined) {
        if (!Array.isArray(value.components)) {
            issues.push({ path: '$.components', message: 'components 必须是字符串数组' });
        }
        else {
            const seen = new Set();
            value.components.forEach((item, index) => {
                const normalized = normalizePackagePath(item, `$.components[${index}]`, '组件 manifest 路径', issues);
                if (normalized === undefined)
                    return;
                if (!normalized.endsWith('.json')) {
                    issues.push({ path: `$.components[${index}]`, message: '组件 manifest 路径必须以 .json 结尾' });
                    return;
                }
                if (seen.has(normalized)) {
                    issues.push({ path: `$.components[${index}]`, message: `组件 manifest 路径重复：${normalized}` });
                    return;
                }
                seen.add(normalized);
                components.push(normalized);
            });
        }
    }
    const plugin = value.plugin === undefined ? undefined : validatePluginDeclaration(value.plugin, issues);
    if (components.length === 0 && plugin === undefined && value.plugin === undefined) {
        issues.push({ path: '$', message: '组件包至少需要声明一个组件（components）或代码插件（plugin）' });
    }
    const integrity = typeof value.integrity === 'string' && value.integrity.trim() ? value.integrity.trim() : undefined;
    let provenance;
    if (value.provenance !== undefined) {
        if (!isPlainObject(value.provenance)) {
            issues.push({ path: '$.provenance', message: 'provenance 必须是对象' });
        }
        else {
            provenance = {
                ...(typeof value.provenance.publisher === 'string' ? { publisher: value.provenance.publisher } : {}),
                ...(typeof value.provenance.commit === 'string' ? { commit: value.provenance.commit } : {}),
                ...(typeof value.provenance.builtAt === 'string' ? { builtAt: value.provenance.builtAt } : {}),
            };
        }
    }
    if (issues.length > 0)
        return { ok: false, issues };
    const descriptor = {
        name: value.name,
        version: value.version,
        ...(typeof value.description === 'string' ? { description: value.description } : {}),
        specVersion,
        components,
        ...(plugin !== undefined ? { plugin } : {}),
        ...(integrity !== undefined ? { integrity } : {}),
        ...(provenance !== undefined ? { provenance } : {}),
    };
    return { ok: true, descriptor };
}
/** 解析描述符；结构非法抛 INVALID_PACKAGE，主版本不受支持抛 UNSUPPORTED_SPEC_VERSION */
export function parseComponentPackageDescriptor(value) {
    const validation = validateComponentPackageDescriptor(value);
    if (!validation.ok) {
        throw new ComponentError('INVALID_PACKAGE', `组件包描述符校验失败：${describeIssues(validation.issues)}`, { issues: validation.issues });
    }
    const compatibility = checkPackageCompatibility(validation.descriptor);
    if (!compatibility.compatible) {
        const message = compatibility.issues[0]?.message ?? `不支持的组件包 specVersion「${validation.descriptor.specVersion}」`;
        throw new ComponentError('UNSUPPORTED_SPEC_VERSION', message, { issues: compatibility.issues });
    }
    return validation.descriptor;
}
/** 检查组件包描述符的契约版本是否兼容宿主 */
export function checkPackageCompatibility(descriptor, options = {}) {
    const result = checkSpecCompatibility(descriptor.specVersion, options.hostSpecVersion ?? SPEC_VERSION);
    if (result.compatible)
        return { compatible: true, issues: [] };
    return {
        compatible: false,
        issues: [{ path: '$.specVersion', message: result.reason ?? '组件包 specVersion 与宿主不兼容' }],
    };
}
/** 检查单个组件 manifest 的契约版本是否兼容宿主 */
export function checkManifestCompatibility(manifest, options = {}) {
    const result = checkSpecCompatibility(manifest.specVersion, options.hostSpecVersion ?? SPEC_VERSION);
    if (result.compatible)
        return { compatible: true, issues: [] };
    return {
        compatible: false,
        issues: [{ path: '$.specVersion', message: result.reason ?? '组件 manifest specVersion 与宿主不兼容' }],
    };
}
/** 判断组件包的代码插件是否允许加载：必须被宿主显式信任且声明权限全部被授予 */
export function evaluatePluginTrust(descriptor, policy = {}) {
    const plugin = descriptor.plugin;
    if (!plugin)
        return { allowed: true };
    const reasons = [];
    if (!(policy.trustedPackages ?? []).includes(descriptor.name)) {
        reasons.push(`组件包「${descriptor.name}」包含代码插件，但未被宿主显式信任（trustedPackages 未列入）`);
    }
    const granted = new Set(policy.grantedPermissions ?? []);
    const missing = plugin.permissions.filter(permission => !granted.has(permission));
    if (missing.length > 0) {
        reasons.push(`插件声明权限未被宿主授予：${missing.join('、')}`);
    }
    return reasons.length > 0 ? { allowed: false, reasons } : { allowed: true };
}
/** 兼容 ESM 默认导出、具名 plugin 导出与直接传入 ComponentPlugin 三种形态 */
export function resolvePluginModuleExport(moduleValue) {
    if (!isPlainObject(moduleValue))
        return moduleValue;
    if (Object.prototype.hasOwnProperty.call(moduleValue, 'default'))
        return moduleValue.default;
    if (Object.prototype.hasOwnProperty.call(moduleValue, 'plugin'))
        return moduleValue.plugin;
    return moduleValue;
}
/**
 * 把一个组件包的内容装配进 runtime：
 * - 先完成描述符 / 契约版本 / 全部 manifest 校验与重复 id 检查，再写入，避免半装载状态
 * - 插件模块由宿主在完成信任检查后导入并传入；未传入时记录跳过原因并以警告返回，不影响 manifest-only 组件
 */
export function registerComponentPackage(runtime, payload) {
    const descriptor = parseComponentPackageDescriptor(payload.descriptor);
    if (!isPlainObject(payload.manifests)) {
        throw new ComponentError('INVALID_PACKAGE', '组件包的 manifests 必须是路径到 manifest 的对象');
    }
    const descriptorMajor = parseSpecVersion(descriptor.specVersion)?.major;
    const manifestIssues = [];
    const parsedManifests = [];
    for (const path of descriptor.components) {
        if (!Object.prototype.hasOwnProperty.call(payload.manifests, path)) {
            manifestIssues.push({ path: `manifests.${path}`, message: `缺少组件 manifest「${path}」` });
            continue;
        }
        const raw = payload.manifests[path];
        const unsupported = isPlainObject(raw) ? unsupportedSpecVersionMessage(raw.specVersion) : undefined;
        if (unsupported) {
            throw new ComponentError('UNSUPPORTED_SPEC_VERSION', `组件 manifest「${path}」：${unsupported}`);
        }
        const validation = validateComponentManifest(raw);
        if (!validation.ok) {
            for (const issue of validation.issues) {
                manifestIssues.push({ path: `${path}${issue.path.replace(/^\$/, '')}`, message: issue.message });
            }
            continue;
        }
        const manifestMajor = parseSpecVersion(validation.manifest.specVersion)?.major;
        if (descriptorMajor !== undefined && manifestMajor !== descriptorMajor) {
            manifestIssues.push({
                path: `${path}.specVersion`,
                message: `manifest 的 specVersion 主版本 ${manifestMajor} 与组件包 ${descriptorMajor} 不一致`,
            });
            continue;
        }
        parsedManifests.push({ path, manifest: validation.manifest });
    }
    if (manifestIssues.length > 0) {
        throw new ComponentError('INVALID_MANIFEST', `组件包「${descriptor.name}」的 manifest 校验失败：${describeIssues(manifestIssues)}`, { issues: manifestIssues });
    }
    const duplicates = [];
    const seenIds = new Set();
    for (const { manifest } of parsedManifests) {
        if (seenIds.has(manifest.id) || runtime.get(manifest.id) !== undefined)
            duplicates.push(manifest.id);
        seenIds.add(manifest.id);
    }
    if (duplicates.length > 0) {
        throw new ComponentError('DUPLICATE_COMPONENT', `组件包「${descriptor.name}」包含重复或已注册的组件：${[...new Set(duplicates)].join('、')}`);
    }
    const warnings = [];
    let pluginResult;
    if (descriptor.plugin) {
        if (payload.pluginModule === undefined) {
            const reasons = [...new Set((payload.pluginSkippedReasons ?? []).filter(reason => reason.trim()))];
            if (reasons.length === 0)
                reasons.push('插件模块未提供');
            pluginResult = { loaded: false, reasons };
            warnings.push(`组件包「${descriptor.name}」的代码插件未加载：${reasons.join('；')}`);
        }
        else {
            const exported = resolvePluginModuleExport(payload.pluginModule);
            if (!isPlainObject(exported) || typeof exported.id !== 'string' || !exported.id.trim()) {
                throw new ComponentError('INVALID_PLUGIN_MODULE', `组件包「${descriptor.name}」的插件模块必须默认导出 ComponentPlugin（含非空 id）`);
            }
            const registration = runtime.registerPlugin(exported);
            if (!registration.ok) {
                throw new ComponentError('PLUGIN_REJECTED', `组件包「${descriptor.name}」的插件「${registration.pluginId || '未知'}」加载失败：${registration.reasons.join('；')}`);
            }
            pluginResult = { loaded: true, pluginId: registration.pluginId, reasons: [] };
        }
    }
    else if (payload.pluginModule !== undefined) {
        throw new ComponentError('INVALID_PACKAGE', `组件包「${descriptor.name}」未声明 plugin，但传入了插件模块`);
    }
    const components = parsedManifests.map(({ manifest }) => runtime.register(manifest));
    return {
        descriptor,
        components,
        ...(pluginResult !== undefined ? { plugin: pluginResult } : {}),
        warnings,
    };
}
//# sourceMappingURL=package.js.map