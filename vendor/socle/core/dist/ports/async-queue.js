/** 供 InvocationHandle.events 使用的推送式异步队列：push/close 与消费端解耦，事件不会丢失 */
export class AsyncEventQueue {
    buffer = [];
    waiters = [];
    closed = false;
    push(item) {
        if (this.closed)
            return;
        const waiter = this.waiters.shift();
        if (waiter)
            waiter({ value: item, done: false });
        else
            this.buffer.push(item);
    }
    close() {
        if (this.closed)
            return;
        this.closed = true;
        while (this.waiters.length > 0) {
            const waiter = this.waiters.shift();
            waiter?.({ value: undefined, done: true });
        }
    }
    [Symbol.asyncIterator]() {
        return {
            next: () => {
                if (this.buffer.length > 0) {
                    const item = this.buffer.shift();
                    return Promise.resolve({ value: item, done: false });
                }
                if (this.closed)
                    return Promise.resolve({ value: undefined, done: true });
                return new Promise(resolve => this.waiters.push(resolve));
            },
        };
    }
}
//# sourceMappingURL=async-queue.js.map