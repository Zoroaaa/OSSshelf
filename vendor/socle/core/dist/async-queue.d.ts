/** 供 InvocationHandle.events 使用的推送式异步队列：push/close 与消费端解耦，事件不会丢失 */
export declare class AsyncEventQueue<T> implements AsyncIterable<T> {
    private readonly buffer;
    private readonly waiters;
    private closed;
    push(item: T): void;
    close(): void;
    [Symbol.asyncIterator](): AsyncIterator<T>;
}
