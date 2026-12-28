import { makeFailure, messageOf } from './errors.js';
/** 按 manifest.requires.hooks 的顺序执行后处理钩子；缺 hook 时直接返回明确失败 */
export async function runHookChain(hookIds, hooks, value, ctx) {
    let current = value;
    for (const hookId of hookIds) {
        const hook = hooks.get(hookId);
        if (!hook) {
            return {
                ok: false,
                failure: makeFailure('HOOK_FAILED', `未注册 Hook「${hookId}」，组件「${ctx.componentId}」无法完成输出后处理`),
            };
        }
        try {
            const transformed = await hook.run(current, ctx);
            if (transformed !== undefined)
                current = transformed;
        }
        catch (error) {
            return {
                ok: false,
                failure: makeFailure('HOOK_FAILED', `Hook「${hookId}」执行失败：${messageOf(error)}`),
            };
        }
    }
    return { ok: true, value: current };
}
//# sourceMappingURL=hooks.js.map