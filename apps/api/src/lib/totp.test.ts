/**
 * totp.test.ts
 * TOTP 实现单测：对齐 RFC 6238 测试向量，覆盖时间窗与恢复码归一化。
 */
import { describe, expect, it } from 'vitest';
import {
  generateRecoveryCodes,
  generateTotpCode,
  generateTotpSecret,
  hashRecoveryCode,
  verifyTotpCode,
} from './totp';

// RFC 6238 附录 B 的 SHA-1 密钥（ASCII "12345678901234567890"）对应的 base32
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('generateTotpCode', () => {
  it('匹配 RFC 6238 时间向量（59s → 287082）', async () => {
    expect(await generateTotpCode(RFC_SECRET, 59_000)).toBe('287082');
  });

  it('同一时间窗内稳定，跨窗口变化', async () => {
    const a = await generateTotpCode(RFC_SECRET, 59_000);
    const b = await generateTotpCode(RFC_SECRET, 59_999);
    const c = await generateTotpCode(RFC_SECRET, 89_000);
    expect(b).toBe(a);
    expect(c).not.toBe(a);
  });
});

describe('verifyTotpCode', () => {
  it('接受当前码与 ±1 窗口内的码', async () => {
    const now = 1_700_000_000_000;
    const prev = await generateTotpCode(RFC_SECRET, now - 30_000);
    const next = await generateTotpCode(RFC_SECRET, now + 30_000);

    expect(await verifyTotpCode(RFC_SECRET, prev, { timestamp: now })).toBe(true);
    expect(await verifyTotpCode(RFC_SECRET, next, { timestamp: now })).toBe(true);
  });

  it('拒绝窗口外的码与非 6 位输入', async () => {
    const now = 1_700_000_000_000;
    const old = await generateTotpCode(RFC_SECRET, now - 120_000);
    expect(await verifyTotpCode(RFC_SECRET, old, { timestamp: now })).toBe(false);
    expect(await verifyTotpCode(RFC_SECRET, 'abcdef', { timestamp: now })).toBe(false);
    expect(await verifyTotpCode(RFC_SECRET, '12345', { timestamp: now })).toBe(false);
  });
});

describe('密钥与恢复码', () => {
  it('生成的密钥可直接用于校验', async () => {
    const secret = generateTotpSecret();
    const code = await generateTotpCode(secret, 1_700_000_000_000);
    expect(await verifyTotpCode(secret, code, { timestamp: 1_700_000_000_000 })).toBe(true);
  });

  it('恢复码哈希对大小写与连字符不敏感', async () => {
    const [code] = generateRecoveryCodes(1);
    expect(code).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}$/);
    const hash = await hashRecoveryCode(code);
    expect(await hashRecoveryCode(code.toLowerCase().replace('-', ''))).toBe(hash);
  });
});
