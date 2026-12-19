import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, hkdfSync, randomUUID, timingSafeEqual } from 'crypto';

/**
 * Подпись публичных трекинг-токенов (ADR-0004).
 * Формат: t1.<rawToken>.<base64url(HMAC-SHA256(key, "t1." + rawToken))>
 * Ключи выводятся HKDF из TRACKING_SECRET (или JWT_SECRET, если не задан).
 */
@Injectable()
export class TrackingSignerService {
  private readonly trackingKey: Buffer;
  private readonly redirectKey: Buffer;
  private readonly nonceKey: Buffer;

  constructor(config: ConfigService) {
    const secret =
      config.get<string>('TRACKING_SECRET') ||
      config.get<string>('JWT_SECRET') ||
      '';
    if (!secret) throw new Error('TRACKING_SECRET или JWT_SECRET обязателен');
    const derive = (info: string) =>
      Buffer.from(
        hkdfSync(
          'sha256',
          Buffer.from(secret, 'utf8'),
          Buffer.from('hmf-tracking-v1'),
          Buffer.from(info),
          32,
        ),
      );
    this.trackingKey = derive('token');
    this.redirectKey = derive('redirect');
    this.nonceKey = derive('nonce');
  }

  private mac(key: Buffer, data: string): string {
    return createHmac('sha256', key).update(data).digest('base64url');
  }

  private safeEqual(a: string, b: string): boolean {
    const ba = Buffer.from(a);
    const bb = Buffer.from(b);
    return ba.length === bb.length && timingSafeEqual(ba, bb);
  }

  signToken(rawToken: string): string {
    return `t1.${rawToken}.${this.mac(this.trackingKey, `t1.${rawToken}`)}`;
  }

  /** Возвращает rawToken или null, если подпись неверна/формат не тот. */
  verifySignedToken(signed: string | undefined | null): string | null {
    if (!signed || typeof signed !== 'string') return null;
    const parts = signed.split('.');
    if (parts.length !== 3 || parts[0] !== 't1' || !parts[1]) return null;
    const [, raw, sig] = parts;
    if (!this.safeEqual(sig, this.mac(this.trackingKey, `t1.${raw}`)))
      return null;
    return raw;
  }

  signRedirect(rawToken: string, url: string): string {
    return this.mac(this.redirectKey, `redirect:${rawToken}:${url}`);
  }

  verifyRedirect(
    rawToken: string,
    url: string,
    sig: string | undefined | null,
  ): boolean {
    if (!sig) return false;
    return this.safeEqual(sig, this.signRedirect(rawToken, url));
  }

  /** Одноразовый nonce для отправки формы / событий; TTL 30 минут. */
  createNonce(rawToken: string, ttlSeconds = 1800): string {
    const payload = Buffer.from(
      JSON.stringify({
        tid: rawToken,
        jti: randomUUID(),
        exp: Math.floor(Date.now() / 1000) + ttlSeconds,
      }),
    ).toString('base64url');
    return `${payload}.${this.mac(this.nonceKey, payload)}`;
  }

  verifyNonce(
    nonce: string | undefined | null,
    rawToken: string,
  ): { jti: string; exp: number } | null {
    if (!nonce || typeof nonce !== 'string') return null;
    const parts = nonce.split('.');
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    if (!this.safeEqual(sig, this.mac(this.nonceKey, payload))) return null;
    try {
      const data = JSON.parse(
        Buffer.from(payload, 'base64url').toString('utf8'),
      );
      if (data.tid !== rawToken) return null;
      if (typeof data.exp !== 'number' || data.exp * 1000 < Date.now())
        return null;
      if (typeof data.jti !== 'string') return null;
      return { jti: data.jti, exp: data.exp };
    } catch {
      return null;
    }
  }
}
