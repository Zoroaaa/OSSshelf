import { describe, expect, it } from 'vitest';
import { findModelRanking, normalizeModelKey } from './modelRankings';

describe('normalizeModelKey', () => {
  it('去 provider 前缀与日期后缀', () => {
    expect(normalizeModelKey('openai/gpt-4o-2024-08-06')).toBe('gpt-4o');
    expect(normalizeModelKey('anthropic/claude-3-5-sonnet')).toBe('claude-3-5-sonnet');
  });

  it('不改变普通模型名', () => {
    expect(normalizeModelKey('DeepSeek-V3')).toBe('deepseek-v3');
  });
});

describe('findModelRanking', () => {
  const entries = [
    { modelKey: 'gpt-4o', displayName: 'GPT-4o', score: 1300, rank: 1 },
    { modelKey: 'gpt-4o-mini', displayName: 'GPT-4o mini', score: 1200, rank: 2 },
  ];

  it('精确匹配优先', () => {
    expect(findModelRanking(entries, 'gpt-4o-mini', 'whatever')?.rank).toBe(2);
  });

  it('再按展示名匹配', () => {
    expect(findModelRanking(entries, 'unknown-model', 'GPT-4o')?.rank).toBe(1);
  });

  it('不做模糊包含，避免 gpt-4o 错配 mini', () => {
    expect(findModelRanking(entries, 'gpt-4o-extra-unknown', undefined)).toBeNull();
  });
});
