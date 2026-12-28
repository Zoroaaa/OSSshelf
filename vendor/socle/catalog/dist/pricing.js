function validPrice(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
export function estimateCallCost(usage, pricing, operation = 'chat') {
    const inputTotal = Math.max(0, usage.inputTokens || 0);
    const isInputOnly = operation === 'embed' || operation === 'rerank';
    const rawOutput = isInputOnly ? 0 : Math.max(0, usage.outputTokens || 0);
    if (operation === 'image' && validPrice(pricing?.perRequest)) {
        return { priced: true, costUsd: pricing.perRequest, cacheSavingsUsd: 0 };
    }
    // 零 Token 请求（如连接失败）不需要单价，不应计入缺价格统计
    if (inputTotal === 0 && rawOutput === 0) {
        return { priced: true, costUsd: 0, cacheSavingsUsd: 0 };
    }
    if (!pricing)
        return { priced: false, costUsd: 0, cacheSavingsUsd: 0 };
    const cachedInput = Math.min(inputTotal, Math.max(0, usage.cachedInputTokens ?? 0));
    const cacheCreation = Math.max(0, usage.cacheCreationTokens ?? 0);
    const uncachedInput = Math.max(0, inputTotal - cachedInput - cacheCreation);
    const reasoning = isInputOnly ? 0 : Math.min(rawOutput, Math.max(0, usage.reasoningTokens ?? 0));
    const nonReasoningOutput = Math.max(0, rawOutput - reasoning);
    const useTier = validPrice(pricing.tierThresholdTokens) &&
        inputTotal > pricing.tierThresholdTokens;
    const inputRate = useTier && validPrice(pricing.tierInput)
        ? pricing.tierInput
        : validPrice(pricing.input)
            ? pricing.input
            : null;
    const outputRate = useTier && validPrice(pricing.tierOutput)
        ? pricing.tierOutput
        : validPrice(pricing.output)
            ? pricing.output
            : null;
    const cacheReadRate = validPrice(pricing.cacheRead) ? pricing.cacheRead : inputRate;
    const cacheWriteRate = validPrice(pricing.cacheWrite) ? pricing.cacheWrite : inputRate;
    const reasoningRate = validPrice(pricing.reasoning) ? pricing.reasoning : outputRate;
    const needsInputPrice = inputTotal > 0;
    const needsOutputPrice = rawOutput > 0;
    if ((needsInputPrice && inputRate === null) || (needsOutputPrice && outputRate === null)) {
        return { priced: false, costUsd: 0, cacheSavingsUsd: 0 };
    }
    const costUsd = (uncachedInput * (inputRate ?? 0) +
        cachedInput * (cacheReadRate ?? 0) +
        cacheCreation * (cacheWriteRate ?? 0) +
        nonReasoningOutput * (outputRate ?? 0) +
        reasoning * (reasoningRate ?? 0)) /
        1_000_000;
    const cacheSavingsUsd = cachedInput > 0 && inputRate !== null && cacheReadRate !== null && cacheReadRate < inputRate
        ? (cachedInput * (inputRate - cacheReadRate)) / 1_000_000
        : 0;
    return { priced: true, costUsd, cacheSavingsUsd };
}
//# sourceMappingURL=pricing.js.map