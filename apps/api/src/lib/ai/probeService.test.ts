import { describe, expect, it } from 'vitest';
import { aggregateProbeResults } from './probeService';

describe('aggregateProbeResults', () => {
  it('按模型聚合成功率与延迟分位', () => {
    const rows = [
      { modelRowId: 'm1', modelKey: 'k1', modelName: 'M1', provider: 'p', ok: true, latencyMs: 100, ttftMs: 50, inputTokens: 10, outputTokens: 2, errorCode: null, errorMessage: null },
      { modelRowId: 'm1', modelKey: 'k1', modelName: 'M1', provider: 'p', ok: true, latencyMs: 200, ttftMs: 80, inputTokens: 20, outputTokens: 4, errorCode: null, errorMessage: null },
      { modelRowId: 'm2', modelKey: 'k2', modelName: 'M2', provider: 'p', ok: false, latencyMs: 300, ttftMs: null, inputTokens: 0, outputTokens: 0, errorCode: 'AI_TIMEOUT', errorMessage: 'timeout' },
    ];

    const result = aggregateProbeResults(rows);
    expect(result).toHaveLength(2);

    const m1 = result.find((item) => item.modelRowId === 'm1');
    expect(m1?.successRate).toBe(1);
    expect(m1?.latencyP50).toBe(100);
    expect(m1?.latencyP95).toBe(200);
    expect(m1?.ttftP50).toBe(50);

    const m2 = result.find((item) => item.modelRowId === 'm2');
    expect(m2?.successRate).toBe(0);
    expect(m2?.lastError).toContain('AI_TIMEOUT');
  });

  it('空结果返回空数组', () => {
    expect(aggregateProbeResults([])).toEqual([]);
  });
});
