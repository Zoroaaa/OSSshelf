import type { SocleClientManager } from './manager.js';
export interface SocleManagerHandlerOptions {
    /** 可选鉴权回调：返回 Response 时直接短路拒绝 */
    authorize?: (request: Request) => Response | null | Promise<Response | null>;
    maxBodyBytes?: number;
}
export declare function createSocleManagerHandler(manager: SocleClientManager, options?: SocleManagerHandlerOptions): (request: Request, subPath: string) => Promise<Response>;
