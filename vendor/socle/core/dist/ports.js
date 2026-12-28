function abortError() {
    const error = new Error('操作被中止');
    error.name = 'AbortError';
    return error;
}
/** 默认时钟：真实时间 + 可被 signal 取消的 setTimeout */
export const systemClock = {
    now: () => Date.now(),
    sleep(ms, signal) {
        if (ms <= 0)
            return Promise.resolve();
        return new Promise((resolve, reject) => {
            if (signal?.aborted) {
                reject(abortError());
                return;
            }
            let timer;
            const onAbort = () => {
                if (timer !== undefined)
                    clearTimeout(timer);
                reject(abortError());
            };
            timer = setTimeout(() => {
                signal?.removeEventListener('abort', onAbort);
                resolve();
            }, ms);
            signal?.addEventListener('abort', onAbort, { once: true });
        });
    },
};
export const noopLogger = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
};
export const noopUsage = { record: () => undefined };
export const allowAllBudget = { check: () => ({ allowed: true }) };
export const passThroughThrottle = { run: (_key, fn) => fn() };
/** 组装默认 Ports：未传入的端口一律回落到 noop/内存实现 */
export function createDefaultPorts(overrides = {}) {
    return {
        clock: overrides.clock ?? systemClock,
        logger: overrides.logger ?? noopLogger,
        usage: overrides.usage ?? noopUsage,
        budget: overrides.budget ?? allowAllBudget,
        throttle: overrides.throttle ?? passThroughThrottle,
    };
}
//# sourceMappingURL=ports.js.map