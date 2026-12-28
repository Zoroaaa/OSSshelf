import { SPEC_VERSION } from '@socle/core';
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
const SPEC_VERSION_RE = /^(\d+)\.(\d+)((?:\.\d+)*)$/;
/** 解析 semver；格式非法返回 undefined */
export function parseSemver(value) {
    if (typeof value !== 'string')
        return undefined;
    const match = SEMVER_RE.exec(value.trim());
    if (!match)
        return undefined;
    return {
        major: Number(match[1]),
        minor: Number(match[2]),
        patch: Number(match[3]),
        prerelease: match[4] === undefined ? [] : match[4].split('.'),
    };
}
export function isValidSemver(value) {
    return parseSemver(value) !== undefined;
}
/**
 * 生成升版本后的 semver：注册中心版本不可变，重新发布需生成新版本号。
 * 非法版本返回 undefined；预发布版本升 patch 时去除预发布标识（1.0.0-beta → 1.0.0）。
 */
export function bumpSemver(version, bump) {
    const parsed = parseSemver(version);
    if (!parsed)
        return undefined;
    if (bump === 'major')
        return `${parsed.major + 1}.0.0`;
    if (bump === 'minor')
        return `${parsed.major}.${parsed.minor + 1}.0`;
    return parsed.prerelease.length > 0
        ? `${parsed.major}.${parsed.minor}.${parsed.patch}`
        : `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
}
function comparePrerelease(a, b) {
    // semver：无预发布标识的版本高于有预发布标识的版本
    if (a.length === 0 && b.length === 0)
        return 0;
    if (a.length === 0)
        return 1;
    if (b.length === 0)
        return -1;
    const length = Math.max(a.length, b.length);
    for (let index = 0; index < length; index += 1) {
        const left = a[index];
        const right = b[index];
        if (left === undefined)
            return -1;
        if (right === undefined)
            return 1;
        if (left === right)
            continue;
        const leftNumeric = /^\d+$/.test(left);
        const rightNumeric = /^\d+$/.test(right);
        if (leftNumeric && rightNumeric)
            return Number(left) - Number(right);
        // 数字标识优先级低于字母数字标识
        if (leftNumeric)
            return -1;
        if (rightNumeric)
            return 1;
        return left < right ? -1 : 1;
    }
    return 0;
}
/** 按 semver 规则比较两个版本，返回值语义同 Array.prototype.sort 比较器 */
export function compareSemver(a, b) {
    const left = parseSemver(a);
    const right = parseSemver(b);
    if (!left || !right)
        throw new Error(`无效的 semver：${left ? b : a}`);
    if (left.major !== right.major)
        return left.major - right.major;
    if (left.minor !== right.minor)
        return left.minor - right.minor;
    if (left.patch !== right.patch)
        return left.patch - right.patch;
    return comparePrerelease(left.prerelease, right.prerelease);
}
/** 解析 `主版本.次版本(.修补...)?` 形态的契约版本；返回规范化文本 */
export function parseSpecVersion(value) {
    if (typeof value !== 'string')
        return undefined;
    const trimmed = value.trim();
    const match = SPEC_VERSION_RE.exec(trimmed);
    if (!match)
        return undefined;
    return {
        major: Number(match[1]),
        minor: Number(match[2]),
        normalized: trimmed,
    };
}
/**
 * 契约版本兼容检查：宿主只接受同主版本的 specVersion（格式非法返回原因）。
 * 与 manifest 校验共用同一规则，避免注册、加载、注册中心口径漂移。
 */
export function checkSpecCompatibility(specVersion, hostSpecVersion = SPEC_VERSION) {
    const host = parseSpecVersion(hostSpecVersion);
    if (!host) {
        return { compatible: false, reason: `宿主契约版本「${hostSpecVersion}」格式无效` };
    }
    const parsed = parseSpecVersion(specVersion);
    if (!parsed) {
        return {
            compatible: false,
            reason: `specVersion「${String(specVersion)}」格式无效，应为「主版本.次版本」（如 ${hostSpecVersion}）`,
        };
    }
    if (parsed.major !== host.major) {
        return {
            compatible: false,
            reason: `不支持的 specVersion「${parsed.normalized}」：当前只支持 ${host.major}.x`,
        };
    }
    return { compatible: true };
}
//# sourceMappingURL=version.js.map