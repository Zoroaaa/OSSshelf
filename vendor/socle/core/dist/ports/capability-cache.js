export function createMemoryCapabilityCache(options = {}) {
    const maxEntries = Math.max(10, options.maxEntries ?? 500);
    const ttlMs = Math.max(1000, options.ttlMs ?? 6 * 60 * 60 * 1000);
    const now = options.now ?? Date.now;
    const cache = new Map();
    return {
        get(key) {
            const entry = cache.get(key);
            if (!entry)
                return undefined;
            if (entry.updatedAt !== undefined && now() - entry.updatedAt > ttlMs) {
                cache.delete(key);
                return undefined;
            }
            return { ...entry };
        },
        set(key, patch) {
            const existing = cache.get(key) ?? {};
            const next = {
                ...existing,
                ...patch,
                updatedAt: now(),
            };
            if (cache.has(key))
                cache.delete(key);
            cache.set(key, next);
            if (cache.size > maxEntries) {
                const oldest = cache.keys().next().value;
                if (oldest !== undefined)
                    cache.delete(oldest);
            }
        },
        clear(key) {
            if (key !== undefined)
                cache.delete(key);
            else
                cache.clear();
        },
    };
}
//# sourceMappingURL=capability-cache.js.map