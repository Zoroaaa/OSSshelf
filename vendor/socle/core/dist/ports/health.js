export function createMemoryHealthTracker(options = {}) {
    const failureThreshold = Math.max(1, options.failureThreshold ?? 3);
    const windowSize = Math.max(4, options.windowSize ?? 20);
    const failureRateThreshold = Math.min(1, Math.max(0.1, options.failureRateThreshold ?? 0.6));
    const minSamples = Math.max(2, options.minSamples ?? 5);
    const cooldownMs = Math.max(100, options.cooldownMs ?? 30_000);
    const ewmaAlpha = Math.min(1, Math.max(0.05, options.ewmaAlpha ?? 0.2));
    const states = new Map();
    const ensure = (key, nowMs) => {
        let entry = states.get(key);
        if (!entry) {
            entry = {
                state: 'closed',
                consecutiveFailures: 0,
                outcomes: [],
                ewmaLatencyMs: null,
                openUntil: null,
                halfOpenInFlight: false,
                lastUpdatedAt: nowMs,
            };
            states.set(key, entry);
        }
        return entry;
    };
    const transition = (key, entry, next, errorCode) => {
        if (entry.state === next)
            return;
        const prev = entry.state;
        entry.state = next;
        options.onStateChange?.({
            key,
            from: prev,
            to: next,
            ...(errorCode !== undefined ? { errorCode } : {}),
        });
    };
    const recordOutcome = (entry, ok) => {
        entry.outcomes.push(ok);
        if (entry.outcomes.length > windowSize)
            entry.outcomes.shift();
    };
    const updateLatency = (entry, latencyMs) => {
        if (!Number.isFinite(latencyMs) || latencyMs < 0)
            return;
        entry.ewmaLatencyMs =
            entry.ewmaLatencyMs === null
                ? Math.round(latencyMs)
                : Math.round(entry.ewmaLatencyMs * (1 - ewmaAlpha) + latencyMs * ewmaAlpha);
    };
    const toSnapshot = (key, entry) => {
        const recentFailures = entry.outcomes.filter(ok => !ok).length;
        return {
            key,
            state: entry.state,
            consecutiveFailures: entry.consecutiveFailures,
            recentFailures,
            recentTotal: entry.outcomes.length,
            ewmaLatencyMs: entry.ewmaLatencyMs,
            openUntil: entry.openUntil,
            ...(entry.lastErrorCode !== undefined ? { lastErrorCode: entry.lastErrorCode } : {}),
            lastUpdatedAt: entry.lastUpdatedAt,
        };
    };
    return {
        canRequest(key, nowMs) {
            const entry = states.get(key);
            if (!entry || entry.state === 'closed')
                return true;
            if (entry.state === 'open') {
                if (entry.openUntil !== null && nowMs >= entry.openUntil) {
                    transition(key, entry, 'half_open');
                    entry.halfOpenInFlight = true;
                    entry.lastUpdatedAt = nowMs;
                    return true;
                }
                return false;
            }
            // half_open：只允许一个探测请求在途，避免雷鸣羊群
            if (entry.halfOpenInFlight)
                return false;
            entry.halfOpenInFlight = true;
            entry.lastUpdatedAt = nowMs;
            return true;
        },
        recordSuccess(key, latencyMs, nowMs) {
            const entry = ensure(key, nowMs);
            entry.consecutiveFailures = 0;
            entry.halfOpenInFlight = false;
            entry.openUntil = null;
            delete entry.lastErrorCode;
            entry.lastUpdatedAt = nowMs;
            recordOutcome(entry, true);
            updateLatency(entry, latencyMs);
            transition(key, entry, 'closed');
        },
        recordFailure(key, info, nowMs) {
            const entry = ensure(key, nowMs);
            entry.lastUpdatedAt = nowMs;
            if (info.errorCode !== undefined)
                entry.lastErrorCode = info.errorCode;
            updateLatency(entry, info.latencyMs);
            // 仅对可重试/鉴权/服务端/限流故障计数；用户输入错误不影响节点健康度
            if (info.errorCode === 'INVALID_INPUT' || info.errorCode === 'ABORTED') {
                if (entry.state === 'half_open')
                    entry.halfOpenInFlight = false;
                return;
            }
            entry.consecutiveFailures += 1;
            recordOutcome(entry, false);
            const failureCount = entry.outcomes.filter(ok => !ok).length;
            const rateExceeded = entry.outcomes.length >= minSamples && failureCount / entry.outcomes.length >= failureRateThreshold;
            const shouldOpen = entry.state === 'half_open' || entry.consecutiveFailures >= failureThreshold || rateExceeded;
            if (shouldOpen) {
                entry.halfOpenInFlight = false;
                const waitMs = Math.max(cooldownMs, info.retryAfterMs ?? 0);
                entry.openUntil = nowMs + waitMs;
                transition(key, entry, 'open', info.errorCode);
            }
        },
        getSnapshot(key) {
            if (key !== undefined) {
                const entry = states.get(key);
                return entry ? [toSnapshot(key, entry)] : [];
            }
            return Array.from(states.entries()).map(([k, entry]) => toSnapshot(k, entry));
        },
        reset(key) {
            if (key !== undefined)
                states.delete(key);
            else
                states.clear();
        },
    };
}
//# sourceMappingURL=health.js.map