jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('../integrations/webhooks.service', () => ({
  WebhooksService: class WebhooksService {},
}));

import { BadRequestException } from '@nestjs/common';
import { EventsService } from './events.service';

const OPERATOR = {
  id: 'u1',
  email: 'op@example.org',
  role: 'OPERATOR',
  permissions: ['campaigns:read'],
  authType: 'session' as const,
};
const ADMIN = {
  id: 'a1',
  email: 'admin@example.org',
  role: 'ADMIN',
  permissions: ['*'],
  authType: 'session' as const,
};

const row = {
  id: 'ev1',
  campaignId: 'c1',
  targetId: 't1',
  type: 'EMAIL_OPENED',
  createdAt: new Date('2026-12-19T10:00:00Z'),
  ipAddress: '203.0.113.10',
  userAgent: 'UA',
  isSuspiciousAutomated: false,
  geoInternal: false,
  geoCountry: 'Германия',
  geoRegion: 'Бавария',
  geoCity: 'Мюнхен',
  geoTimezone: 'Europe/Berlin',
  geoLat: 48.137,
  geoLon: 11.575,
  credentials: [
    {
      id: 'cred1',
      fieldName: 'password',
      createdAt: new Date('2026-12-19T10:00:00Z'),
    },
  ],
  target: { id: 't1', employee: { id: 'e1' }, group: null },
};

describe('EventsService.pageForCampaign', () => {
  let prisma: any;
  let events: EventsService;

  beforeEach(() => {
    prisma = {
      campaignEvent: {
        findMany: jest.fn().mockResolvedValue([row]),
        count: jest.fn().mockResolvedValue(42),
      },
    };
    const signer = { verifySignedToken: jest.fn(), signToken: jest.fn() };
    const config = { get: (_k: string, fb?: string) => fb };
    events = new EventsService(
      prisma,
      { hasCredentialKey: () => false } as any,
      signer as any,
      config as any,
      { emit: jest.fn() } as any,
      { lookup: jest.fn(() => null) } as any,
    );
  });

  it('по умолчанию limit=20, offset=0, фильтр deletedAt и та же структура, что у listForCampaign', async () => {
    const page: any = await events.pageForCampaign('c1', OPERATOR, {});
    expect(prisma.campaignEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { campaignId: 'c1', campaign: { deletedAt: null } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: 0,
        take: 20,
      }),
    );
    expect(prisma.campaignEvent.count).toHaveBeenCalledWith({
      where: { campaignId: 'c1', campaign: { deletedAt: null } },
    });
    expect(page).toMatchObject({ total: 42, limit: 20, offset: 0 });
    expect(page.items).toHaveLength(1);
    expect(page.items[0].ipAddress).toBe('203.0.113.x');
    expect(page.items[0].ipMasked).toBe('203.0.113.x');
    expect(page.items[0].geo).not.toHaveProperty('lat');

    const listItems: any = await events.listForCampaign('c1', OPERATOR);
    expect(page.items[0]).toEqual(listItems[0]);
  });

  it('передаёт type, limit, offset в Prisma; пустой type и limit трактуются как отсутствие фильтра', async () => {
    await events.pageForCampaign('c1', ADMIN, {
      limit: '200 ',
      offset: '10',
      type: ' LINK_CLICKED ',
    });
    const findArg = prisma.campaignEvent.findMany.mock.calls.at(-1)[0];
    expect(findArg.take).toBe(200);
    expect(findArg.skip).toBe(10);
    expect(findArg.where.type).toBe('LINK_CLICKED');
    expect(findArg.where.campaign).toEqual({ deletedAt: null });

    await events.pageForCampaign('c1', undefined, {
      limit: '   ',
      offset: '',
      type: '  ',
    });
    const secondArg = prisma.campaignEvent.findMany.mock.calls.at(-1)[0];
    expect(secondArg.where).toEqual({
      campaignId: 'c1',
      campaign: { deletedAt: null },
    });
    expect(secondArg.take).toBe(20);
    expect(secondArg.skip).toBe(0);
  });

  it('с secrets:reveal отдаёт полный IP и координаты', async () => {
    const page: any = await events.pageForCampaign('c1', ADMIN, {});
    expect(page.items[0].ipAddress).toBe('203.0.113.10');
    expect(page.items[0].geo).toMatchObject({ lat: 48.137, lon: 11.575 });
  });

  it('400 на невалидные limit, offset и type без чтения событий', async () => {
    for (const bad of ['0', '201', 'abc', '1.5', '-1']) {
      await expect(
        events.pageForCampaign('c1', OPERATOR, { limit: bad }),
      ).rejects.toThrow('Некорректный параметр limit');
    }
    for (const bad of ['abc', '1.5', '-1']) {
      await expect(
        events.pageForCampaign('c1', OPERATOR, { offset: bad }),
      ).rejects.toThrow('Некорректный параметр offset');
    }
    await expect(
      events.pageForCampaign('c1', OPERATOR, { type: 'UNKNOWN' }),
    ).rejects.toThrow('Некорректный параметр type');
    await expect(
      events.pageForCampaign('c1', OPERATOR, { offset: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.campaignEvent.findMany).not.toHaveBeenCalled();
    expect(prisma.campaignEvent.count).not.toHaveBeenCalled();
  });
});
