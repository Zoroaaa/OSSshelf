export interface SseMessage {
    event?: string;
    data: string;
}
/**
 * 增量解析 text/event-stream：按空行分隔事件，多行 data 以换行拼接，忽略注释与未知字段。
 * signal 中止时取消底层读取并立即抛 ABORTED，不等上游流自然结束。
 */
export declare function readSseMessages(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<SseMessage, void, void>;
