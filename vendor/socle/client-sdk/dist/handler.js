/**
 * handler.ts — Web 标准同源客户端管理 API 处理器
 *
 * 供 <socle-client-manager> Web Component 调用：
 * GET /manager, GET /overview, POST /sync, POST /packages/install, POST /packages/update, DELETE /packages?name=
 * 统一输出 { success: true, data } / { success: false, error: { code, message } }。
 */
import { isPlainObject, messageOf, readLimitedText } from '@socle/core';
import { SocleClientError } from './types.js';
const JSON_HEADERS = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
};
function ok(data, status = 200) {
    return new Response(JSON.stringify({ success: true, data }), { status, headers: JSON_HEADERS });
}
function fail(status, code, message) {
    return new Response(JSON.stringify({ success: false, error: { code, message } }), {
        status,
        headers: JSON_HEADERS,
    });
}
export function createSocleManagerHandler(manager, options = {}) {
    const maxBodyBytes = options.maxBodyBytes ?? 64 * 1024;
    return async (request, subPath) => {
        try {
            if (options.authorize) {
                const denied = await options.authorize(request);
                if (denied)
                    return denied;
            }
            const url = new URL(request.url);
            const path = subPath.startsWith('/') ? subPath : `/${subPath}`;
            const method = request.method.toUpperCase();
            if ((path === '/manager' || path === '/overview') && method === 'GET') {
                const overview = await manager.overview();
                return ok(path === '/manager' ? { client: overview.client, manager: overview.manager } : overview);
            }
            if (path === '/sync' && method === 'POST') {
                return ok(await manager.syncAll());
            }
            if ((path === '/packages/install' || path === '/packages/update') && method === 'POST') {
                const read = await readLimitedText(request, maxBodyBytes);
                if (!read.ok)
                    return fail(413, 'PAYLOAD_TOO_LARGE', '请求体过大');
                let body;
                try {
                    body = read.text.trim() ? JSON.parse(read.text) : {};
                }
                catch {
                    return fail(400, 'INVALID_JSON', '请求体不是合法 JSON');
                }
                if (!isPlainObject(body) || typeof body.name !== 'string') {
                    return fail(400, 'INVALID_INPUT', '需要 { name, version? }');
                }
                const version = typeof body.version === 'string' && body.version.trim() ? body.version.trim() : undefined;
                const overview = path === '/packages/install'
                    ? await manager.installPackage(body.name, version)
                    : await manager.updatePackage(body.name, version);
                return ok(overview);
            }
            if (path === '/packages' && method === 'DELETE') {
                const name = url.searchParams.get('name') ?? '';
                return ok(await manager.uninstallPackage(name));
            }
            return fail(404, 'NOT_FOUND', '未找到客户端管理接口');
        }
        catch (error) {
            if (error instanceof SocleClientError) {
                return fail(error.status, error.code, error.message);
            }
            return fail(500, 'INTERNAL', messageOf(error));
        }
    };
}
//# sourceMappingURL=handler.js.map