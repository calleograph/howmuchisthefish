jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('../crypto/crypto.service', () => ({
  CryptoService: class CryptoService {},
}));
jest.mock('../auth/auth.service', () => ({
  AuthService: class AuthService {},
}));
jest.mock('../queue/queue.service', () => ({
  QueueService: class QueueService {},
}));

import { createHmac } from 'crypto';
import { signWebhookPayload } from './webhooks.service';

describe('Вебхуки: подпись', () => {
  it('signWebhookPayload = sha256=hex(HMAC(secret, "<ts>.<body>"))', () => {
    const body = '{"event":"campaign.started"}';
    const expected = `sha256=${createHmac('sha256', 'super-secret-key').update(`1700000000.${body}`).digest('hex')}`;
    expect(signWebhookPayload('super-secret-key', 1700000000, body)).toBe(
      expected,
    );
  });

  it('подпись меняется при изменении тела или времени', () => {
    const a = signWebhookPayload('k', 1, '{"a":1}');
    expect(signWebhookPayload('k', 1, '{"a":2}')).not.toBe(a);
    expect(signWebhookPayload('k', 2, '{"a":1}')).not.toBe(a);
    expect(signWebhookPayload('other', 1, '{"a":1}')).not.toBe(a);
  });
});
