export function createToolCallAccumulator() {
    return new Map();
}
export function mergeToolCallDeltas(accumulator, deltas) {
    for (const delta of deltas) {
        const current = accumulator.get(delta.index) ?? { id: '', name: '', arguments: '' };
        if (delta.id)
            current.id = delta.id;
        if (delta.name)
            current.name += delta.name;
        if (delta.arguments)
            current.arguments += delta.arguments;
        accumulator.set(delta.index, current);
    }
}
export function collectToolCalls(accumulator) {
    const calls = [];
    for (const [index, item] of [...accumulator.entries()].sort((a, b) => a[0] - b[0])) {
        if (!item.name)
            continue;
        calls.push({
            id: item.id || `call_${index}`,
            name: item.name,
            arguments: item.arguments,
        });
    }
    return calls.length > 0 ? calls : undefined;
}
export function rawDeltaString(...values) {
    for (const value of values) {
        if (typeof value === 'string' && value.length > 0)
            return value;
    }
    return undefined;
}
/** 从 OpenAI 兼容 / Workers AI 流式 delta.tool_calls 中提取规范化增量 */
export function extractOpenAiToolCallDeltas(rawToolCalls) {
    if (!Array.isArray(rawToolCalls))
        return [];
    const deltas = [];
    rawToolCalls.forEach((item, position) => {
        if (!item || typeof item !== 'object')
            return;
        const call = item;
        const fn = call.function && typeof call.function === 'object' ? call.function : call;
        const index = typeof call.index === 'number' ? call.index : position;
        const id = typeof call.id === 'string' && call.id ? call.id : undefined;
        const name = typeof fn.name === 'string' && fn.name ? fn.name : undefined;
        const args = typeof fn.arguments === 'string' ? fn.arguments : undefined;
        if (id !== undefined || name !== undefined || args !== undefined) {
            deltas.push({
                index,
                ...(id !== undefined ? { id } : {}),
                ...(name !== undefined ? { name } : {}),
                ...(args !== undefined ? { arguments: args } : {}),
            });
        }
    });
    return deltas;
}
//# sourceMappingURL=stream-accumulator.js.map