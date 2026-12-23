import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) throw new Error('Некорректный base32-символ');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

/** RFC 6238: HMAC-SHA1, 30 c, 6 цифр. */
export function generateTotp(
  secret: string,
  counterOffset = 0,
  step = 30,
  digits = 6,
  now = Date.now(),
): string {
  const counter = Math.floor(now / 1000 / step) + counterOffset;
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return (code % 10 ** digits).toString().padStart(digits, '0');
}

export function verifyTotp(
  secret: string,
  token: string,
  options: { window?: number; now?: number } = {},
): boolean {
  return verifyTotpStep(secret, token, options) !== null;
}

/** Как verifyTotp, но возвращает совпавший counter (шаг) для защиты от replay. */
export function verifyTotpStep(
  secret: string,
  token: string,
  options: { window?: number; now?: number } = {},
): number | null {
  const window = options.window ?? 1;
  const now = options.now ?? Date.now();
  if (!/^\d{6}$/.test(token ?? '')) return null;
  const period = 30;
  const baseCounter = Math.floor(now / 1000 / period);
  let matched: number | null = null;
  for (let offset = -window; offset <= window; offset++) {
    const expected = generateTotp(secret, offset, period, 6, now);
    const a = Buffer.from(expected);
    const b = Buffer.from(token);
    if (a.length === b.length && timingSafeEqual(a, b)) {
      matched = baseCounter + offset;
    }
  }
  return matched;
}

export function buildOtpauthUrl(
  secret: string,
  email: string,
  issuer = 'HowMuchIsTheFish',
): string {
  const label = encodeURIComponent(`${issuer}:${email}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
