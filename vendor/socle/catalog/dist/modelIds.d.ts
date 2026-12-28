/**
 * modelIds.ts — Workers AI 模型 ID 校验
 *
 * 支持格式（与 Workers AI 运行时一致）：
 * - @cf/<author>/<model>
 * - AI Gateway 目录：<author>/<model>
 * - 动态路由：dynamic/<route>
 * UUID、空串、带空格的名称都不是可调用模型 ID。
 */
export declare function isSupportedModelId(value: unknown): value is string;
/** 依次尝试候选值，返回第一个合法模型 ID */
export declare function pickSupportedModelId(...candidates: unknown[]): string | null;
export declare const MODEL_ID_FORMAT_HINT = "@cf/<author>/<model>\u3001<author>/<model> \u6216 dynamic/<route>";
