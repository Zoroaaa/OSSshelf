/**
 * 进程内节流：按 key 维护并发槽与最小间隔，超出排队。
 * 只对单实例有效；跨实例（多 isolate / 多副本）由宿主实现 ThrottlePort（如 D1 分布式租约）。
 */
export function createMemoryThrottle(options = {}) {
    const maxConcurrent = Math.max(1, options.maxConcurrent ?? 2);
    const minIntervalMs = Math.max(0, options.minIntervalMs ?? 0);
    const states = new Map();
    const stateFor = (key) => {
        let state = states.get(key);
        if (!state) {
            state = { inflight: 0, lastStartAt: 0, queue: [] };
            states.set(key, state);
        }
        return state;
    };
    const pump = (key) => {
        const state = stateFor(key);
        if (state.timer !== undefined) {
            clearTimeout(state.timer);
            state.timer = undefined;
        }
        while (state.queue.length > 0 && state.inflight < maxConcurrent) {
            const now = Date.now();
            const wait = minIntervalMs - (now - state.lastStartAt);
            if (wait > 0) {
                state.timer = setTimeout(() => {
                    state.timer = undefined;
                    pump(key);
                }, wait);
                return;
            }
            const job = state.queue.shift();
            if (!job)
                return;
            state.inflight += 1;
            state.lastStartAt = now;
            job();
        }
    };
    return {
        run(key, fn) {
            return new Promise((resolve, reject) => {
                const state = stateFor(key);
                state.queue.push(() => {
                    void (async () => {
                        try {
                            resolve(await fn());
                        }
                        catch (error) {
                            reject(error);
                        }
                        finally {
                            state.inflight -= 1;
                            pump(key);
                        }
                    })();
                });
                pump(key);
            });
        },
    };
}
//# sourceMappingURL=memory-throttle.js.map