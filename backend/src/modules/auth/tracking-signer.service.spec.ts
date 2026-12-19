jest.mock('@nestjs/config', () => ({ ConfigService: class ConfigService {} }));

import { TrackingSignerService } from './tracking-signer.service';

describe('TrackingSignerService', () => {
  const signer = new TrackingSignerService({
    get: (key: string) =>
      key === 'JWT_SECRET'
        ? 'test-secret-value-that-is-long-enough-123456'
        : undefined,
  } as any);

  it('подписывает и проверяет токен', () => {
    const signed = signer.signToken('target-uuid');
    expect(signed.startsWith('t1.target-uuid.')).toBe(true);
    expect(signer.verifySignedToken(signed)).toBe('target-uuid');
  });

  it('отклоняет подделанный/чужой/пустой токен', () => {
    const signed = signer.signToken('target-uuid');
    expect(
      signer.verifySignedToken(signed.replace('target-uuid', 'other')),
    ).toBeNull();
    expect(signer.verifySignedToken(signed + 'x')).toBeNull();
    expect(signer.verifySignedToken('target-uuid')).toBeNull();
    expect(signer.verifySignedToken('')).toBeNull();
    expect(signer.verifySignedToken(undefined)).toBeNull();
  });

  it('другой секрет не принимает подпись', () => {
    const other = new TrackingSignerService({
      get: () => 'another-secret-value-1234567890',
    } as any);
    expect(other.verifySignedToken(signer.signToken('t'))).toBeNull();
  });

  it('подпись редиректа привязана к токену и URL', () => {
    const sig = signer.signRedirect('tok', 'https://example.org/a');
    expect(signer.verifyRedirect('tok', 'https://example.org/a', sig)).toBe(
      true,
    );
    expect(signer.verifyRedirect('tok', 'https://evil.example/a', sig)).toBe(
      false,
    );
    expect(signer.verifyRedirect('other', 'https://example.org/a', sig)).toBe(
      false,
    );
    expect(signer.verifyRedirect('tok', 'https://example.org/a', '')).toBe(
      false,
    );
  });

  it('nonce проверяется, привязан к токену и имеет срок', () => {
    const nonce = signer.createNonce('tok', 60);
    const verified = signer.verifyNonce(nonce, 'tok');
    expect(verified?.jti).toBeTruthy();
    expect(signer.verifyNonce(nonce, 'other-token')).toBeNull();
    expect(signer.verifyNonce(nonce + 'x', 'tok')).toBeNull();
    expect(signer.verifyNonce(nonce, 'tok')).not.toBeNull();
    // независимые nonce имеют разные jti
    expect(signer.verifyNonce(signer.createNonce('tok'), 'tok')?.jti).not.toBe(
      verified?.jti,
    );
  });

  it('просроченный nonce отклоняется', () => {
    const now = Math.floor(Date.now() / 1000);
    const realNow = Date.now;
    const nonce = signer.createNonce('tok', 10);
    Date.now = () => (now + 20) * 1000;
    try {
      expect(signer.verifyNonce(nonce, 'tok')).toBeNull();
    } finally {
      Date.now = realNow;
    }
  });
});
