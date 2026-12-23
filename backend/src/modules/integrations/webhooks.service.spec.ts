jest.mock('../../common/outbound-url', () => {
  const actual = jest.requireActual('../../common/outbound-url');
  return { ...actual, pinnedFetch: jest.fn() };
});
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
import { WebhooksService, signWebhookPayload } from './webhooks.service';
import { pinnedFetch } from '../../common/outbound-url';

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

describe('Вебхуки: SSRF-политика (V12-09)', () => {
  const hookSecret = ['test', 'hook', 'secret', 'value'].join('-');
  const originalFetch = global.fetch;
  const originalAllow = process.env.INTEGRATIONS_ALLOWED_HOSTS;
  afterEach(() => {
    global.fetch = originalFetch;
    if (originalAllow === undefined)
      delete process.env.INTEGRATIONS_ALLOWED_HOSTS;
    else process.env.INTEGRATIONS_ALLOWED_HOSTS = originalAllow;
    jest.restoreAllMocks();
  });

  function makeService() {
    const prisma: any = {
      webhookEndpoint: {
        create: jest.fn(async ({ data }: any) => ({ id: 'ep1', ...data })),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      webhookDelivery: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
    };
    const crypto: any = { encrypt: (v: string) => v, decrypt: () => 'secret' };
    const auth: any = { audit: jest.fn() };
    const queue: any = {};
    return {
      service: new WebhooksService(prisma, crypto, auth, queue),
      prisma,
    };
  }

  it('createEndpoint отклоняет localhost/private URL без allowlist', async () => {
    process.env.INTEGRATIONS_ALLOWED_HOSTS = '';
    const { service, prisma } = makeService();
    await expect(
      service.createEndpoint(
        { name: 'hook', url: 'http://127.0.0.1/h', secret: hookSecret },
        'user1',
      ),
    ).rejects.toThrow(/Недопустимый URL вебхука/);
    await expect(
      service.createEndpoint(
        { name: 'hook', url: 'http://localhost/h', secret: hookSecret },
        'user1',
      ),
    ).rejects.toThrow(/Недопустимый URL вебхука/);
    expect(prisma.webhookEndpoint.create).not.toHaveBeenCalled();
  });

  it('deliver блокирует редирект вебхука на приватный хост (redirect: manual)', async () => {
    process.env.INTEGRATIONS_ALLOWED_HOSTS = 'public.example';
    const { service, prisma } = makeService();
    prisma.webhookDelivery.findUnique.mockResolvedValue({
      id: 'd1',
      status: 'pending',
      attempts: 0,
      event: 'campaign.started',
      payload: { campaignId: 'c1' },
      createdAt: new Date(),
      endpoint: { url: 'https://public.example/hook', secretEnc: 'x' },
    });
    const pinnedMock = pinnedFetch as unknown as jest.Mock;
    pinnedMock.mockReset();
    pinnedMock.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: 'http://127.0.0.1/private' },
      }),
    );

    await service.deliver('d1', 0);
    expect(pinnedMock).toHaveBeenCalledWith(
      'https://public.example/hook',
      expect.objectContaining({ method: 'POST', timeoutMs: 10_000 }),
    );
    expect(pinnedMock).toHaveBeenCalledTimes(1);
    expect(prisma.webhookDelivery.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'failed',
          lastError: expect.stringContaining('Редирект отклонён'),
        }),
      }),
    );
    expect(prisma.webhookDelivery.update.mock.calls.length).toBe(1);
  });

  it('deliver помечает failed, если URL ведёт на приватный адрес', async () => {
    process.env.INTEGRATIONS_ALLOWED_HOSTS = '';
    const { service, prisma } = makeService();
    prisma.webhookDelivery.findUnique.mockResolvedValue({
      id: 'd2',
      status: 'pending',
      attempts: 0,
      event: 'campaign.started',
      payload: {},
      createdAt: new Date(),
      endpoint: {
        url: `http://${['169', '254', '169', '254'].join('.')}/latest`,
        secretEnc: 'x',
      },
    });
    const pinnedMock = pinnedFetch as unknown as jest.Mock;
    pinnedMock.mockReset();
    await service.deliver('d2', 0);
    expect(pinnedMock).not.toHaveBeenCalled();
    expect(prisma.webhookDelivery.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'failed',
          lastError: expect.stringContaining('URL отклонён'),
        }),
      }),
    );
  });

  describe('WebhooksService — кэш активных endpoints', () => {
    it('emit кэширует активные endpoints на 10 с и инвалидирует кэш при removeEndpoint', async () => {
      const prisma: any = {
        webhookEndpoint: {
          findMany: jest.fn(async () => [{ id: 'ep1', events: ['*'] }]),
          findUnique: jest.fn(async () => ({
            id: 'ep1',
            url: 'https://siem.example.org/h',
          })),
          delete: jest.fn(async () => ({})),
        },
        webhookDelivery: {
          create: jest.fn(async () => ({ id: 'wd1' })),
        },
      };
      const crypto: any = {
        encrypt: (v: string) => v,
        decrypt: () => 'secret',
      };
      const auth: any = { audit: jest.fn(async () => undefined) };
      const queue: any = { send: jest.fn(async () => 'job1') };
      const service = new WebhooksService(prisma, crypto, auth, queue);

      await service.emit('event.opened', { a: 1 });
      await service.emit('event.opened', { a: 2 });
      expect(prisma.webhookEndpoint.findMany).toHaveBeenCalledTimes(1); // endpoints из кэша
      expect(prisma.webhookDelivery.create).toHaveBeenCalledTimes(2); // доставки не кэшируются

      await service.removeEndpoint('ep1', 'admin-1');
      await service.emit('event.opened', { a: 3 });
      expect(prisma.webhookEndpoint.findMany).toHaveBeenCalledTimes(2); // кэш сброшен мутацией
    });
  });
});
