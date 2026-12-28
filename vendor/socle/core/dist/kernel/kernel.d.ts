import type { ExternalProviderConfig, InvocationContext, InvocationHandle, ModelPolicyInput, OperationDriver, OperationId, Ports, ProviderPort } from '@socle/spec';
export interface RetryOptions {
    /** 首次重试的基础退避（ms，默认 1000），之后按 2 倍递增 */
    baseDelayMs: number;
    /** 单次退避上限（ms，默认 6000）；Retry-After 也受它封顶 */
    maxDelayMs: number;
    /** 随机抖动上限（ms，默认 300）；测试可设 0 以获得确定性 */
    jitterMs: number;
}
export interface KernelOptions {
    /** 注册的 driver；同一 (operation, providerKind) 只能注册一个 */
    drivers: OperationDriver[];
    /** 外部 provider 配置来源；数组时按 id 索引（apiKey 需已解密） */
    providers?: ExternalProviderConfig[] | ProviderPort;
    /** 宿主能力端口；未提供的使用 noop/内存默认实现 */
    ports?: Partial<Ports>;
    retry?: Partial<RetryOptions>;
    /** 可注入随机源（退避抖动）；测试可传固定值 */
    rng?: () => number;
}
export interface Kernel {
    /**
     * 发起一次模型调用。同步返回句柄：events 按发生顺序推送，result 一定 resolve（失败也是 ok:false）。
     * @param operation 操作标识（如 chat）
     * @param input 操作输入（chat 为 { messages }）
     * @param policy 调用策略：单层覆盖（视作 call 层）或四层集合（component/host/user/call）
     * @param ctx 上下文：身份、预算作用域、截止时间、取消信号、迟到结算回调
     */
    invoke<TValue = unknown>(operation: OperationId, input: unknown, policy?: ModelPolicyInput, ctx?: InvocationContext): InvocationHandle<TValue>;
}
export declare function createKernel(options: KernelOptions): Kernel;
