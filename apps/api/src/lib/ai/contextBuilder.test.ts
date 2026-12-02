import { describe, expect, it } from 'vitest';
import { computeEffectiveContextTokens } from './contextBuilder';

describe('computeEffectiveContextTokens', () => {
  it('模型未声明窗口时回退到 fallback 并扣除输出预留', () => {
    expect(
      computeEffectiveContextTokens({
        configuredMaxTokens: 200_000,
        modelContextWindow: undefined,
        fallbackContextTokens: 128_000,
        reserveRatio: 0.2,
      })
    ).toBe(102_400);
  });

  it('模型窗口大于配置上限时以配置上限为准', () => {
    expect(
      computeEffectiveContextTokens({
        configuredMaxTokens: 200_000,
        modelContextWindow: 1_000_000,
        fallbackContextTokens: 128_000,
        reserveRatio: 0.2,
      })
    ).toBe(160_000);
  });

  it('模型窗口小于配置上限时以模型窗口为准', () => {
    expect(
      computeEffectiveContextTokens({
        configuredMaxTokens: 200_000,
        modelContextWindow: 32_000,
        fallbackContextTokens: 128_000,
        reserveRatio: 0.2,
      })
    ).toBe(25_600);
  });

  it('reserveRatio=0 时不扣输出预留', () => {
    expect(
      computeEffectiveContextTokens({
        configuredMaxTokens: 128_000,
        modelContextWindow: 128_000,
        fallbackContextTokens: 128_000,
        reserveRatio: 0,
      })
    ).toBe(128_000);
  });

  it('异常输入仍保持最小预算', () => {
    expect(
      computeEffectiveContextTokens({
        configuredMaxTokens: 0,
        modelContextWindow: 0,
        fallbackContextTokens: 0,
        reserveRatio: 1,
      })
    ).toBe(1_000);
  });
});
