import { ModelCallError } from '@socle/core';
import { messageOf } from './chat-helpers.js';
/**
 * 增量解析 text/event-stream：按空行分隔事件，多行 data 以换行拼接，忽略注释与未知字段。
 * signal 中止时取消底层读取并立即抛 ABORTED，不等上游流自然结束。
 */
export async function* readSseMessages(body, signal) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let pendingEvent;
    let pendingData = [];
    let finished = false;
    const abortedError = (cause) => new ModelCallError('ABORTED', '模型请求已中止', { retryable: false, ...(cause !== undefined ? { cause } : {}) });
    const readError = (error) => new ModelCallError('NETWORK', `模型流式响应读取失败：${messageOf(error)}`, { retryable: true, cause: error });
    const consumeLine = (line) => {
        if (line === '') {
            if (pendingData.length === 0) {
                pendingEvent = undefined;
                return null;
            }
            const message = {
                data: pendingData.join('\n'),
                ...(pendingEvent ? { event: pendingEvent } : {}),
            };
            pendingEvent = undefined;
            pendingData = [];
            return message;
        }
        if (line.startsWith(':'))
            return null;
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? '' : line.slice(colon + 1);
        if (value.startsWith(' '))
            value = value.slice(1);
        if (field === 'event')
            pendingEvent = value;
        else if (field === 'data')
            pendingData.push(value);
        return null;
    };
    let aborted = false;
    const onAbort = () => {
        aborted = true;
        void reader.cancel().catch(() => undefined);
    };
    if (signal.aborted) {
        await reader.cancel().catch(() => undefined);
        throw abortedError();
    }
    signal.addEventListener('abort', onAbort, { once: true });
    try {
        while (true) {
            let result;
            try {
                result = await reader.read();
            }
            catch (error) {
                if (aborted || signal.aborted)
                    throw abortedError(error);
                throw readError(error);
            }
            if (aborted || signal.aborted)
                throw abortedError();
            if (result.done) {
                finished = true;
                buffer += decoder.decode();
                let newlineIndex = buffer.indexOf('\n');
                while (newlineIndex !== -1) {
                    let line = buffer.slice(0, newlineIndex);
                    buffer = buffer.slice(newlineIndex + 1);
                    if (line.endsWith('\r'))
                        line = line.slice(0, -1);
                    const message = consumeLine(line);
                    if (message)
                        yield message;
                    newlineIndex = buffer.indexOf('\n');
                }
                if (buffer.length > 0) {
                    let line = buffer;
                    buffer = '';
                    if (line.endsWith('\r'))
                        line = line.slice(0, -1);
                    const message = consumeLine(line);
                    if (message)
                        yield message;
                }
                if (pendingData.length > 0) {
                    yield {
                        data: pendingData.join('\n'),
                        ...(pendingEvent ? { event: pendingEvent } : {}),
                    };
                }
                break;
            }
            buffer += decoder.decode(result.value, { stream: true });
            let newlineIndex = buffer.indexOf('\n');
            while (newlineIndex !== -1) {
                let line = buffer.slice(0, newlineIndex);
                buffer = buffer.slice(newlineIndex + 1);
                if (line.endsWith('\r'))
                    line = line.slice(0, -1);
                const message = consumeLine(line);
                if (message)
                    yield message;
                newlineIndex = buffer.indexOf('\n');
            }
        }
    }
    finally {
        signal.removeEventListener('abort', onAbort);
        if (!finished)
            void reader.cancel().catch(() => undefined);
        try {
            reader.releaseLock();
        }
        catch {
            // 已释放或流已关闭
        }
    }
}
//# sourceMappingURL=sse.js.map