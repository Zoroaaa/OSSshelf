import { type ModelPolicyInput, type ModelPolicyLayers, type ModelPolicyOverrides, type ModelTarget, type OperationId, type ResolvedModelPolicy, type TargetSettings } from '@socle/spec';
export declare function isPolicyLayers(input: ModelPolicyInput | undefined): input is ModelPolicyLayers;
/**
 * 固定四层合并：call > user > host > component，逐键取最高优先级的已定义值。
 * 不硬编码字段清单——新增策略字段无需修改解析逻辑。
 * 例外：thinking 的子字段按层合并，上层只改 enabled/budgetTokens 时仍继承下层的 param。
 */
export declare function mergePolicyLayers(layers: ModelPolicyLayers): ModelPolicyOverrides;
/** 相同来源与模型自动去重，保留首次出现的顺序 */
export declare function dedupeTargets(targets: readonly ModelTarget[]): ModelTarget[];
/** 校验模型级默认设置；字段名与策略覆盖一致，便于作为 host 与 target 之间的默认层 */
export declare function assertTargetSettings(value: unknown, path: string): TargetSettings;
export declare function resolveModelPolicy(input?: ModelPolicyInput, fallbackOperation?: OperationId): ResolvedModelPolicy;
/**
 * 计算单个目标的生效策略：target.settings 覆盖 host/component 默认，但 user/call 覆盖仍优先。
 * 这样「模型默认参数」可以压过全局默认值，而调试台等单次调用覆盖不会被模型默认吃掉。
 */
export declare function resolvePolicyForTarget(input: ModelPolicyInput | undefined, fallbackOperation: OperationId, settings: TargetSettings | undefined): ResolvedModelPolicy;
