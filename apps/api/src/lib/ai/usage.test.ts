import { describe, expect, it } from 'vitest';
import { resolveEffectiveLimits } from './usage';

const base = {
  enabled: true,
  adminExempt: true,
  tokenLimit: 2_000_000,
  requestLimit: 1_000,
  minuteLimit: 60,
  estimatedTokens: 1_000,
};

describe('resolveEffectiveLimits', () => {
  it('普通用户使用非管理员限制', () => {
    expect(resolveEffectiveLimits({ ...base, role: 'user' })).toEqual({
      tokenLimit: 2_000_000,
      requestLimit: 1_000,
      minuteLimit: 60,
      estimatedTokens: 1_000,
    });
  });

  it('管理员默认豁免', () => {
    expect(resolveEffectiveLimits({ ...base, role: 'admin' })).toEqual({
      tokenLimit: 0,
      requestLimit: 0,
      minuteLimit: 0,
      estimatedTokens: 1_000,
    });
  });

  it('关闭管理员豁免后管理员也受限', () => {
    expect(resolveEffectiveLimits({ ...base, adminExempt: false, role: 'admin' }).tokenLimit).toBe(2_000_000);
  });

  it('总开关关闭时所有用户不限', () => {
    expect(resolveEffectiveLimits({ ...base, enabled: false, role: 'user' })).toEqual({
      tokenLimit: 0,
      requestLimit: 0,
      minuteLimit: 0,
      estimatedTokens: 1_000,
    });
  });
});
