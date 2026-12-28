/**
 * 进程内节流：按 key 维护并发槽、最小间隔与可选队列上限/超时。
 * 只对单实例有效；跨实例（多 isolate / 多副本）由宿主实现 ThrottlePort（如 D1/DO 分布式租约）。
 */
export function createMemoryThrottle(options = {}) {
    const maxConcurrent = Math.max(1, options.maxConcurrent ?? 2);
    const minIntervalMs = Math.max(0, options.minIntervalMs ?? 0);
    const maxQueueSize = options.maxQueueSize !== undefined ? Math.max(1, options.maxQueueSize) : undefined;
    const queueTimeoutMs = options.queueTimeoutMs !== undefined ? Math.max(1, options.queueTimeoutMs) : undefined;
    const nowFn = options.clock ? () => options.clock.now() : () => Date.now();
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
            const now = nowFn();
            if (queueTimeoutMs !== undefined) {
                const head = state.queue[0];
                if (head && now - head.enqueuedAt >= queueTimeoutMs) {
                    state.queue.shift();
                    head.reject(new Error(`节流等待超时（${queueTimeoutMs}ms）：${key}`));
                    continue;
                }
            }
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
            job.run();
        }
    };
    return {
        run(key, fn) {
            return new Promise((resolve, reject) => {
                const state = stateFor(key);
                if (maxQueueSize !== undefined && state.queue.length >= maxQueueSize) {
                    reject(new Error(`节流队列已满（${maxQueueSize}）：${key}`));
                    return;
                }
                state.queue.push({
                    enqueuedAt: nowFn(),
                    reject,
                    run: () => {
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
                    },
                });
                pump(key);
            });
        },
    };
}
//# sourceMappingURL=memory-throttle.js.map