export function createConfigSyncClient(options) {
    const baseUrl = options.consoleUrl.trim().replace(/\/+$/, '');
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const ttlMs = Math.max(1000, options.ttlMs ?? 30_000);
    const now = options.now ?? (() => Date.now());
    let cachedSnapshot = null;
    let cachedEtag = null;
    let cachedAt = 0;
    return {
        async getSnapshot(reqOptions = {}) {
            const current = now();
            if (!reqOptions.force && cachedSnapshot && current - cachedAt < ttlMs) {
                return cachedSnapshot;
            }
            const headers = {
                accept: 'application/json',
                authorization: `Bearer ${options.apiKey}`,
            };
            if (cachedEtag)
                headers['if-none-match'] = cachedEtag;
            try {
                const response = await fetchImpl(`${baseUrl}/v1/control/snapshot`, { headers });
                if (response.status === 304) {
                    cachedAt = current;
                    return cachedSnapshot;
                }
                if (!response.ok)
                    return cachedSnapshot;
                const body = (await response.json());
                if (body.ok && body.data) {
                    cachedSnapshot = body.data;
                    cachedEtag = response.headers.get('etag');
                    cachedAt = current;
                }
                return cachedSnapshot;
            }
            catch {
                // 控制台暂时不可达时优雅回退本地最近快照
                return cachedSnapshot;
            }
        },
        async reportUsage(events) {
            if (events.length === 0)
                return true;
            try {
                const response = await fetchImpl(`${baseUrl}/v1/telemetry/usage`, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        authorization: `Bearer ${options.apiKey}`,
                    },
                    body: JSON.stringify({ events: events.slice(0, 100) }),
                });
                return response.ok;
            }
            catch {
                return false;
            }
        },
    };
}
//# sourceMappingURL=sync-client.js.map