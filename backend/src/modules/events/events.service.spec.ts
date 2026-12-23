jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('../integrations/webhooks.service', () => ({
  WebhooksService: class WebhooksService {},
}));

import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'crypto';
import { EventsService, maskIp } from './events.service';
import { TrackingSignerService } from '../auth/tracking-signer.service';
import { CryptoService } from '../crypto/crypto.service';

const JWT_SECRET = 'unit-test-secret-value-1234567890abcdef';

function makeCrypto(): CryptoService {
  const config: any = {
    get: (key: string) => {
      if (key === 'APP_MASTER_KEY') return 'master-key-for-tests';
      if (key === 'CREDENTIAL_ENCRYPTION_KEY')
        return 'credential-key-for-tests';
      return undefined;
    },
  };
  const crypto = new CryptoService(config);
  crypto.onModuleInit();
  return crypto;
}

describe('EventsService — подпись, дедупликация, формы, post-actions', () => {
  let prisma: any;
  let events: EventsService;
  let webhooks: any;
  let signer: TrackingSignerService;
  let config: any;
  let crypto: CryptoService;
  let geoip: any;
  let target: any;
  let page: any;
  let eventStore: any[];
  let nonceStore: Set<string>;

  beforeEach(() => {
    page = { id: 'p1', capturesCredentials: false };
    target = {
      id: 't1',
      campaignId: 'c1',
      trackingToken: 'raw-token-1',
      employeeId: 'e1',
      employee: { id: 'e1', email: 'user@example.org', tags: [] as string[] },
      campaign: {
        id: 'c1',
        name: 'Кампания',
        status: 'RUNNING',
        deletedAt: null,
        archivedAt: null,
        pageId: 'p1',
        trainingCourseId: 'course-default',
        postActions: [
          { trigger: 'click', type: 'tag', tag: 'clicked' },
          { trigger: 'submit', type: 'training' },
          { trigger: 'submit', type: 'blocklist' },
        ],
      },
    };
    eventStore = [];
    nonceStore = new Set();
    prisma = {
      campaignTarget: {
        findUnique: jest.fn(async ({ where }: any) =>
          where.trackingToken === 'raw-token-1'
            ? JSON.parse(JSON.stringify(target))
            : null,
        ),
      },
      campaignEvent: {
        findFirst: jest.fn(async ({ where }: any) => {
          return (
            eventStore.find((e) => {
              if (e.targetId !== where.targetId || e.type !== where.type)
                return false;
              if (where.createdAt?.gte)
                return e.createdAt >= where.createdAt.gte;
              return true;
            }) ?? null
          );
        }),
        create: jest.fn(async ({ data }: any) => {
          const e = {
            id: `evt-${eventStore.length + 1}`,
            createdAt: new Date(),
            ...data,
          };
          eventStore.push(e);
          return e;
        }),
        count: jest.fn(
          async ({ where }: any) =>
            eventStore.filter(
              (e) =>
                e.targetId === where.targetId &&
                (!where.createdAt?.gte || e.createdAt >= where.createdAt.gte),
            ).length,
        ),
        findMany: jest.fn().mockResolvedValue([]),
      },
      landingPage: { findUnique: jest.fn(async () => page) },
      capturedCredential: {
        create: jest.fn(async ({ data }: any) => ({ id: 'cred-1', ...data })),
      },
      usedSubmitNonce: {
        create: jest.fn(async ({ data }: any) => {
          if (nonceStore.has(data.jti)) {
            const err: any = new Error('unique');
            err.code = 'P2002';
            throw err;
          }
          nonceStore.add(data.jti);
          return data;
        }),
      },
      blocklistEntry: { upsert: jest.fn(async () => ({})) },
      employee: { update: jest.fn(async () => ({})) },
      auditLog: { create: jest.fn(async () => ({})) },
      $queryRaw: jest.fn(async () => []),
      $executeRaw: jest.fn(async () => 1),
    };
    // Сериализуем транзакции и откатываем in-memory массивы при исключении (модель БД).
    let txChain: Promise<unknown> = Promise.resolve();
    prisma.$transaction = jest.fn((cb: (tx: unknown) => unknown) => {
      const run = async () => {
        const evLen = eventStore.length;
        const snapNonces = new Set(nonceStore);
        try {
          return await cb(prisma);
        } catch (err) {
          eventStore.splice(evLen);
          for (const n of [...nonceStore]) {
            if (!snapNonces.has(n)) nonceStore.delete(n);
          }
          throw err;
        }
      };
      const next = txChain.then(run, run);
      txChain = next.catch(() => undefined);
      return next;
    });
    webhooks = { emit: jest.fn().mockResolvedValue(undefined) };
    signer = new TrackingSignerService({
      get: (k: string) => (k === 'JWT_SECRET' ? JWT_SECRET : undefined),
    } as any);
    config = {
      get: (k: string, fb?: string) =>
        k === 'PUBLIC_BASE_URL' ? 'https://app.example.org' : fb,
    };
    crypto = makeCrypto();
    geoip = { lookup: jest.fn().mockReturnValue(null) };
    events = new EventsService(prisma, crypto, signer, config, webhooks, geoip);
  });

  it('отклоняет неподписанный токен (сырой UUID) и ничего не пишет', async () => {
    const res = await events.record({
      signedToken: 'raw-token-1',
      type: 'email_opened',
    });
    expect(res.recorded).toBe(false);
    expect(prisma.campaignEvent.create).not.toHaveBeenCalled();
  });

  it('дедуплицирует email_opened: второе открытие не создаёт событие', async () => {
    const signed = signer.signToken('raw-token-1');
    const first = await events.record({
      signedToken: signed,
      type: 'email_opened',
      userAgent: 'Mozilla',
    });
    const second = await events.record({
      signedToken: signed,
      type: 'email_opened',
    });
    expect(first.recorded).toBe(true);
    expect(second).toEqual(
      expect.objectContaining({ recorded: false, duplicate: true }),
    );
    expect(prisma.campaignEvent.create).toHaveBeenCalledTimes(1);
    expect(webhooks.emit).toHaveBeenCalledWith(
      'event.opened',
      expect.objectContaining({ campaignId: 'c1' }),
    );
  });

  it('link_clicked применяет post-action tag и возвращает redirectUrl при наличии', async () => {
    target.campaign.postActions.unshift({
      trigger: 'click',
      type: 'redirect',
      url: 'https://portal.example.org/',
    });
    const signed = signer.signToken('raw-token-1');
    const res = await events.record({
      signedToken: signed,
      type: 'link_clicked',
      nonce: signer.createNonce('raw-token-1'),
    });
    expect(res.recorded).toBe(true);
    expect(res.redirectUrl).toBe('https://portal.example.org/');
    expect(prisma.employee.update).toHaveBeenCalledWith({
      where: { id: 'e1' },
      data: { tags: { push: 'clicked' } },
    });
  });

  it('не записывает события для черновика/архивной кампании', async () => {
    target.campaign.status = 'DRAFT';
    const res = await events.record({
      signedToken: signer.signToken('raw-token-1'),
      type: 'email_opened',
    });
    expect(res.recorded).toBe(false);
    expect(prisma.campaignEvent.create).not.toHaveBeenCalled();
  });

  it('form_submitted: post-action training даёт redirectUrl на /q, blocklist добавляет email', async () => {
    const signed = signer.signToken('raw-token-1');
    const res = await events.record({
      signedToken: signed,
      type: 'form_submitted',
      nonce: signer.createNonce('raw-token-1'),
    });
    expect(res.recorded).toBe(true);
    expect(res.redirectUrl).toMatch(
      /^https:\/\/app\.example\.org\/q\/t1\.raw-token-1\./,
    );
    expect(res.redirectUrl).toContain('course=course-default');
    expect(prisma.blocklistEntry.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { email: 'user@example.org' },
        create: expect.objectContaining({ email: 'user@example.org' }),
      }),
    );
  });

  it('redirect с не-http(s) URL игнорируется', async () => {
    target.campaign.postActions = [
      { trigger: 'click', type: 'redirect', url: 'javascript:alert(1)' },
    ];
    const res = await events.record({
      signedToken: signer.signToken('raw-token-1'),
      type: 'link_clicked',
      nonce: signer.createNonce('raw-token-1'),
    });
    expect(res.redirectUrl).toBeUndefined();
  });

  describe('recordCredentials', () => {
    it('без валидного nonce отклоняет запрос', async () => {
      const signed = signer.signToken('raw-token-1');
      await expect(
        events.recordCredentials({
          signedToken: signed,
          nonce: 'bad',
          fields: [{ name: 'password', value: 'x' }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('без capturesCredentials сохраняет только факт, значения не шифрует и не пишет', async () => {
      const signed = signer.signToken('raw-token-1');
      const nonce = signer.createNonce('raw-token-1');
      const res = await events.recordCredentials({
        signedToken: signed,
        nonce,
        fields: [{ name: 'password', value: 'Secret123!' }],
      });
      expect(res.recorded).toBe(true);
      expect(res.captured).toBe(0);
      expect(prisma.capturedCredential.create).not.toHaveBeenCalled();
    });

    it('при capturesCredentials шифрует значение и хранит HMAC-хэш (не SHA-256 значения)', async () => {
      page.capturesCredentials = true;
      const signed = signer.signToken('raw-token-1');
      const nonce = signer.createNonce('raw-token-1');
      const res = await events.recordCredentials({
        signedToken: signed,
        nonce,
        fields: [
          { name: 'login', value: 'user@example.org' },
          { name: 'password', value: 'Secret123!' },
          { name: 'password2', value: 'Secret123!' }, // дубль значения за отправку
        ],
      });
      expect(res.captured).toBe(2);
      const created = prisma.capturedCredential.create.mock.calls[0][0].data;
      expect(created.valueEnc).not.toContain('user@example.org');
      expect(crypto.decryptCredential(created.valueEnc)).toBe(
        'user@example.org',
      );
      expect(created.valueHash).not.toBe(
        // не простой sha256 значения
        createHash('sha256').update('user@example.org').digest('hex'),
      );
      expect(created.valueHash).toHaveLength(64);
    });

    it('повторный nonce (replay) отклоняется с 409', async () => {
      const signed = signer.signToken('raw-token-1');
      const nonce = signer.createNonce('raw-token-1');
      await events.recordCredentials({
        signedToken: signed,
        nonce,
        fields: [],
      });
      await expect(
        events.recordCredentials({ signedToken: signed, nonce, fields: [] }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('повторная отправка формы в окне 30 секунд дедуплицируется', async () => {
      const signed = signer.signToken('raw-token-1');
      const first = await events.recordCredentials({
        signedToken: signed,
        nonce: signer.createNonce('raw-token-1'),
        fields: [],
      });
      const second = await events.recordCredentials({
        signedToken: signed,
        nonce: signer.createNonce('raw-token-1'),
        fields: [],
      });
      expect(first.recorded).toBe(true);
      expect(second).toEqual(
        expect.objectContaining({ recorded: false, duplicate: true }),
      );
      // FORM_SUBMITTED + implicit EMAIL_OPENED (ADR-0017)
      expect(prisma.campaignEvent.create).toHaveBeenCalledTimes(2);
    });
  });

  it('обогащает событие геоданными из GeoIP (публичный IP) и помечает приватный internal', async () => {
    geoip.lookup.mockReturnValueOnce({
      internal: false,
      country: 'Германия',
      region: 'Бавария',
      city: 'Мюнхен',
      lat: 48.137,
      lon: 11.575,
      timezone: 'Europe/Berlin',
    });
    const signed = signer.signToken('raw-token-1');
    await events.record({
      signedToken: signed,
      type: 'email_opened',
      ipAddress: '203.0.113.10',
    });
    const created = prisma.campaignEvent.create.mock.calls.at(-1)[0].data;
    expect(created).toEqual(
      expect.objectContaining({
        ipAddress: '203.0.113.10',
        geoCountry: 'Германия',
        geoCity: 'Мюнхен',
        geoLat: 48.137,
        geoInternal: false,
      }),
    );

    geoip.lookup.mockReturnValueOnce({ internal: true });
    await events.record({
      signedToken: signed,
      type: 'link_clicked',
      nonce: signer.createNonce('raw-token-1'),
      ipAddress: '192.168.1.5',
    });
    const createdPrivate =
      prisma.campaignEvent.create.mock.calls.at(-1)[0].data;
    expect(createdPrivate.geoInternal).toBe(true);
    expect(createdPrivate.geoCountry).toBeUndefined();
  });

  it('без post-action для submit по умолчанию редиректит на страницу предупреждения', async () => {
    target.campaign.postActions = [];
    const signed = signer.signToken('raw-token-1');
    const res = await events.record({
      signedToken: signed,
      type: 'form_submitted',
      nonce: signer.createNonce('raw-token-1'),
    });
    expect(res.recorded).toBe(true);
    expect(res.redirectUrl).toMatch(
      /^https:\/\/app\.example\.org\/warning\/t1\.raw-token-1\./,
    );
  });

  it('явный post-action warning ведёт на /warning, а warning_viewed дедуплицируется', async () => {
    target.campaign.postActions = [{ trigger: 'submit', type: 'warning' }];
    const signed = signer.signToken('raw-token-1');
    const res = await events.record({
      signedToken: signed,
      type: 'form_submitted',
      nonce: signer.createNonce('raw-token-1'),
    });
    expect(res.redirectUrl).toContain('/warning/');
    const first = await events.record({
      signedToken: signed,
      type: 'warning_viewed',
    });
    const second = await events.record({
      signedToken: signed,
      type: 'warning_viewed',
    });
    expect(first.recorded).toBe(true);
    expect(second).toEqual(
      expect.objectContaining({ recorded: false, duplicate: true }),
    );
  });

  it('maskIp скрывает последний октет IPv4 и хвост IPv6', () => {
    expect(maskIp('203.0.113.10')).toBe('203.0.113.x');
    expect(maskIp('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:x');
    expect(maskIp('::ffff:7f00:1')).toBe('::ffff:127.0.0.x');
    expect(maskIp(null)).toBeNull();
  });

  it('revealCredential пишет аудит даже при ненайденной записи', async () => {
    prisma.capturedCredential.findFirst = jest.fn().mockResolvedValue(null);
    await expect(
      events.revealCredential(
        'c1',
        'missing',
        {
          id: 'admin-1',
          email: 'admin@example.org',
          role: 'ADMIN',
          permissions: ['*'],
          authType: 'session',
        },
        '127.0.0.1',
      ),
    ).rejects.toThrow();
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'credential.reveal',
          entityId: 'missing',
        }),
      }),
    );
  });

  it('preview-токен test:preview:<pageId> открывает страницу только с allowTest и без nonce/событий', async () => {
    const previewPage = { id: 'page-preview-1', isArchived: false };
    prisma.landingPage.findUnique = jest.fn(async ({ where }: any) =>
      where.id === previewPage.id ? previewPage : null,
    );
    const signed = signer.signToken(`test:preview:${previewPage.id}`);
    expect(await events.resolveTarget(signed)).toBeNull();
    expect(await events.targetExists(signed)).toBe(false);
    expect(await events.resolveTarget(signed, { allowTest: true })).toEqual({
      target: {
        id: 'test:preview',
        campaign: { id: 'preview', pageId: previewPage.id },
      },
      rawToken: `test:preview:${previewPage.id}`,
      isTest: true,
    });
    expect(await events.createNonceForSignedToken(signed)).toBeNull();
    expect(
      await events.record({ signedToken: signed, type: 'email_opened' }),
    ).toEqual({ recorded: false });
    expect(prisma.campaignEvent.create).not.toHaveBeenCalled();
  });

  it('preview-токен отклоняется для отсутствующей или архивной страницы', async () => {
    prisma.landingPage.findUnique = jest.fn(async ({ where }: any) => {
      if (where.id === 'page-archived')
        return { id: 'page-archived', isArchived: true };
      return null;
    });
    expect(
      await events.resolveTarget(signer.signToken('test:preview:missing'), {
        allowTest: true,
      }),
    ).toBeNull();
    expect(
      await events.resolveTarget(
        signer.signToken('test:preview:page-archived'),
        {
          allowTest: true,
        },
      ),
    ).toBeNull();
  });

  it('обычный тестовый токен test:<campaignId>:<pageId> работает при allowTest', async () => {
    prisma.campaign = {
      findFirst: jest.fn(async ({ where }: any) =>
        where.id === 'c1' ? { id: 'c1', pageId: 'p1' } : null,
      ),
    };
    const signed = signer.signToken('test:c1:p1');
    expect(await events.resolveTarget(signed)).toBeNull();
    expect(await events.resolveTarget(signed, { allowTest: true })).toEqual({
      target: { id: 'test:c1', campaign: { id: 'c1', pageId: 'p1' } },
      rawToken: 'test:c1:p1',
      isTest: true,
    });
    expect(await events.createNonceForSignedToken(signed)).toBeNull();
  });

  it('V12-01: клик создаёт implicit EMAIL_OPENED один раз, повторный клик дедуплицируется', async () => {
    const signed = signer.signToken('raw-token-1');
    const first = await events.record({
      signedToken: signed,
      type: 'link_clicked',
      skipNonceCheck: true,
    });
    expect(first.recorded).toBe(true);
    expect(eventStore.map((e) => e.type).sort()).toEqual([
      'EMAIL_OPENED',
      'LINK_CLICKED',
    ]);
    const second = await events.record({
      signedToken: signed,
      type: 'link_clicked',
      skipNonceCheck: true,
    });
    expect(second.recorded).toBe(false);
    expect(eventStore.filter((e) => e.type === 'EMAIL_OPENED')).toHaveLength(1);
    expect(eventStore.filter((e) => e.type === 'LINK_CLICKED')).toHaveLength(1);
  });

  describe('Атомарность nonce и дедупликация (аудит надёжности)', () => {
    it('reported_phishing дедуплицируется: повторная жалоба не накручивает события', async () => {
      const signed = signer.signToken('raw-token-1');
      const first = await events.record({
        signedToken: signed,
        type: 'reported_phishing',
      });
      const second = await events.record({
        signedToken: signed,
        type: 'reported_phishing',
      });
      expect(first.recorded).toBe(true);
      expect(second).toEqual(
        expect.objectContaining({ recorded: false, duplicate: true }),
      );
      expect(
        eventStore.filter((e: any) => e.type === 'REPORTED_PHISHING'),
      ).toHaveLength(1);
    });

    it('параллельные 3 открытия пикселя создают ровно одно событие EMAIL_OPENED', async () => {
      const signed = signer.signToken('raw-token-1');
      const res = await Promise.all([
        events.record({ signedToken: signed, type: 'email_opened' }),
        events.record({ signedToken: signed, type: 'email_opened' }),
        events.record({ signedToken: signed, type: 'email_opened' }),
      ]);
      expect(res.filter((r) => r.recorded)).toHaveLength(1);
      expect(
        eventStore.filter((e: any) => e.type === 'EMAIL_OPENED'),
      ).toHaveLength(1);
    });

    it('при сбое записи события nonce откатывается: повтор с тем же nonce проходит, затем replay 409', async () => {
      const signed = signer.signToken('raw-token-1');
      const nonce = signer.createNonce('raw-token-1');
      const realCreate = prisma.campaignEvent.create.getMockImplementation();
      let failed = false;
      prisma.campaignEvent.create.mockImplementation(async (args: any) => {
        if (!failed && args.data.type === 'FORM_SUBMITTED') {
          failed = true;
          throw new Error('transient db error');
        }
        return realCreate(args);
      });

      await expect(
        events.recordCredentials({ signedToken: signed, nonce, fields: [] }),
      ).rejects.toThrow('transient db error');
      expect(nonceStore.size).toBe(0); // nonce НЕ сгорел!
      expect(
        eventStore.filter((e: any) => e.type === 'FORM_SUBMITTED'),
      ).toHaveLength(0);

      const retry = await events.recordCredentials({
        signedToken: signed,
        nonce,
        fields: [],
      });
      expect(retry.recorded).toBe(true);
      await expect(
        events.recordCredentials({ signedToken: signed, nonce, fields: [] }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('черновик кампании не сжигает nonce формы', async () => {
      target.campaign.status = 'DRAFT';
      const signed = signer.signToken('raw-token-1');
      const nonce = signer.createNonce('raw-token-1');
      const res = await events.recordCredentials({
        signedToken: signed,
        nonce,
        fields: [],
      });
      expect(res).toEqual({ recorded: false });
      expect(nonceStore.size).toBe(0);
      target.campaign.status = 'RUNNING';
      const retry = await events.recordCredentials({
        signedToken: signed,
        nonce,
        fields: [],
      });
      expect(retry.recorded).toBe(true);
    });
  });

  describe('listForCampaign: limit и стабильная сортировка', () => {
    const row = {
      id: 'ev1',
      type: 'EMAIL_OPENED',
      ipAddress: '203.0.113.10',
      ipMasked: null,
      geoInternal: false,
      geoCountry: null,
      geoRegion: null,
      geoCity: null,
      geoTimezone: null,
      geoLat: null,
      geoLon: null,
    };

    it('без limit возвращает массив как раньше и сортирует по createdAt desc + id desc', async () => {
      prisma.campaignEvent.findMany.mockResolvedValue([row]);
      const res = await events.listForCampaign('c1');
      expect(Array.isArray(res)).toBe(true);
      expect(res).toHaveLength(1);
      const arg = prisma.campaignEvent.findMany.mock.calls.at(-1)[0];
      expect(arg.where).toEqual({ campaignId: 'c1' });
      expect(arg.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
      expect(arg).not.toHaveProperty('take');
    });

    it('limit передаётся как take и валидируется как целое 1..200', async () => {
      prisma.campaignEvent.findMany.mockResolvedValue([]);
      await events.listForCampaign('c1', undefined, '1');
      expect(prisma.campaignEvent.findMany.mock.calls.at(-1)[0].take).toBe(1);
      await events.listForCampaign('c1', undefined, '200');
      expect(prisma.campaignEvent.findMany.mock.calls.at(-1)[0].take).toBe(200);
      await events.listForCampaign('c1', undefined, '  ');
      expect(
        prisma.campaignEvent.findMany.mock.calls.at(-1)[0],
      ).not.toHaveProperty('take');
    });

    it('некорректный limit отклоняется с 400 и не читает события', async () => {
      prisma.campaignEvent.findMany.mockClear();
      for (const bad of ['0', '201', 'abc', '1.5', '-1']) {
        await expect(
          events.listForCampaign('c1', undefined, bad),
        ).rejects.toThrow(BadRequestException);
        await expect(
          events.listForCampaign('c1', undefined, bad),
        ).rejects.toThrow('Некорректный параметр limit');
      }
      expect(prisma.campaignEvent.findMany).not.toHaveBeenCalled();
    });
  });
});
