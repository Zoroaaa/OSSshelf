/** 解析后的 semver（仅保留排序需要的字段，build 元数据不参与比较） */
export interface ParsedSemver {
    major: number;
    minor: number;
    patch: number;
    prerelease: string[];
}
export interface ParsedSpecVersion {
    major: number;
    minor: number;
    normalized: string;
}
export interface CompatibilityCheckResult {
    compatible: boolean;
    reason?: string;
}
/** 解析 semver；格式非法返回 undefined */
export declare function parseSemver(value: unknown): ParsedSemver | undefined;
export declare function isValidSemver(value: unknown): value is string;
export type SemverBump = 'patch' | 'minor' | 'major';
/**
 * 生成升版本后的 semver：注册中心版本不可变，重新发布需生成新版本号。
 * 非法版本返回 undefined；预发布版本升 patch 时去除预发布标识（1.0.0-beta → 1.0.0）。
 */
export declare function bumpSemver(version: string, bump: SemverBump): string | undefined;
/** 按 semver 规则比较两个版本，返回值语义同 Array.prototype.sort 比较器 */
export declare function compareSemver(a: string, b: string): number;
/** 解析 `主版本.次版本(.修补...)?` 形态的契约版本；返回规范化文本 */
export declare function parseSpecVersion(value: unknown): ParsedSpecVersion | undefined;
/**
 * 契约版本兼容检查：宿主只接受同主版本的 specVersion（格式非法返回原因）。
 * 与 manifest 校验共用同一规则，避免注册、加载、注册中心口径漂移。
 */
export declare function checkSpecCompatibility(specVersion: unknown, hostSpecVersion?: string): CompatibilityCheckResult;
