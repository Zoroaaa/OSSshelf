import { afterEach, describe, expect, it, vi } from 'vitest';
import { signZipTicket, verifyZipTicket } from './zipTicket';

const SECRET = 'test-secret';
const basePayload = { userId: 'u1', fileIds: ['f1', 'folder-1'], zipName: 'download' };

afterEach(() => {
  vi.useRealTimers();
});

describe('zipTicket', () => {
  it('签发后可校验，内容保持一致', async () => {
    const token = await signZipTicket(basePayload, SECRET);
    const verified = await verifyZipTicket(token, SECRET);
    expect(verified).toMatchObject(basePayload);
    expect(verified?.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it('篡改载荷或使用错误密钥均校验失败', async () => {
    const token = await signZipTicket(basePayload, SECRET);
    const [body, sig] = token.split('.');
    const tampered = `${body.slice(0, -2)}xx.${sig}`;
    expect(await verifyZipTicket(tampered, SECRET)).toBeNull();
    expect(await verifyZipTicket(token, 'other-secret')).toBeNull();
    expect(await verifyZipTicket('not-a-ticket', SECRET)).toBeNull();
  });

  it('超过 2 分钟有效期后失效', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T00:00:00Z'));
    const token = await signZipTicket(basePayload, SECRET);
    expect(await verifyZipTicket(token, SECRET)).not.toBeNull();

    vi.setSystemTime(new Date('2026-12-22T00:02:01Z'));
    expect(await verifyZipTicket(token, SECRET)).toBeNull();
  });
});
