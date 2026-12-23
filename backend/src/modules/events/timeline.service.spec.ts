jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('../integrations/webhooks.service', () => ({
  WebhooksService: class WebhooksService {},
}));
jest.mock('../geoip/geoip.service', () => ({
  GeoipService: class GeoipService {},
  normalizeIp: (ip: string | null | undefined) =>
    ip && ip.startsWith('::ffff:') ? ip.slice(7) : ip,
}));

import { EventsService } from './events.service';

const OPERATOR = {
  id: 'u1',
  email: 'op@example.org',
  role: 'OPERATOR',
  permissions: ['campaigns:read', 'employees:read'],
  authType: 'session' as const,
};
const ADMIN = {
  id: 'a1',
  email: 'admin@example.org',
  role: 'ADMIN',
  permissions: ['*'],
  authType: 'session' as const,
};

function makeEvent(over: Record<string, any> = {}) {
  const base = {
    id: 'ev1',
    type: 'FORM_SUBMITTED',
    createdAt: new Date('2026-12-19T10:00:00Z'),
    ipAddress: '203.0.113.10',
    userAgent: 'UA',
    isSuspiciousAutomated: false,
    geoCountry: 'Германия',
    geoRegion: 'Бавария',
    geoCity: 'Мюнхен',
    geoLat: 48.137,
    geoLon: 11.575,
    geoTimezone: 'Europe/Berlin',
    geoInternal: false,
    credentials: [
      {
        id: 'cred1',
        fieldName: 'password',
        createdAt: new Date('2026-12-19T10:00:00Z'),
        valueEnc: 'enc',
        valueHash: 'h',
      },
    ],
    ...over,
  };
  return base;
}

describe('EventsService — timeline, ручная проверка, экспорт', () => {
  let prisma: any;
  let events: EventsService;
  let crypto: any;

  beforeEach(() => {
    const eventsList = [
      makeEvent({
        id: 'e1',
        type: 'EMAIL_OPENED',
        credentials: [],
        ipAddress: '203.0.113.10',
      }),
      makeEvent({ id: 'e2', type: 'FORM_SUBMITTED' }),
      makeEvent({ id: 'e3', type: 'WARNING_VIEWED', credentials: [] }),
    ];
    prisma = {
      campaignTarget: {
        findFirst: jest.fn(async ({ where }: any) =>
          where.id === 't1'
            ? {
                id: 't1',
                campaignId: 'c1',
                employeeId: 'emp1',
                reviewStatus: 'UNREVIEWED',
                reviewedAt: null,
                notifiedAt: null,
                employee: {
                  id: 'emp1',
                  email: 'user@example.org',
                  firstName: 'Иван',
                  lastName: 'Петров',
                  department: 'ИТ',
                  position: 'Инженер',
                  groups: [{ group: { name: 'Разработка' } }],
                },
                campaign: {
                  id: 'c1',
                  name: 'Кампания',
                  status: 'FINISHED',
                  trainingCourseUrl: 'https://lms.example.org/c',
                  postCampaignNotify: true,
                  postCampaignAudience: 'SUBMITTED',
                  notificationsSentAt: null,
                },
              }
            : null,
        ),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 't1',
            reviewStatus: 'UNREVIEWED',
            notifiedAt: null,
            campaign: { id: 'c1', name: 'Кампания', status: 'FINISHED' },
          },
        ]),
        update: jest.fn(async ({ data }: any) => ({ id: 't1', ...data })),
      },
      employee: {
        findUnique: jest.fn(async ({ where }: any) =>
          where.id === 'emp1'
            ? {
                id: 'emp1',
                email: 'user@example.org',
                firstName: 'Иван',
                lastName: 'Петров',
                department: 'ИТ',
                position: 'Инженер',
                groups: [{ group: { name: 'Разработка' } }],
              }
            : null,
        ),
      },
      campaignEvent: {
        findMany: jest.fn(async ({ where }: any) => {
          if (where?.target) {
            return eventsList.map((e) => ({
              ...e,
              targetId: 't1',
              target: {
                campaign: { id: 'c1', name: 'Кампания', status: 'FINISHED' },
              },
            }));
          }
          return eventsList;
        }),
        count: jest.fn().mockResolvedValue(3),
        findFirst: jest.fn(
          async ({ where }: any) =>
            eventsList.find((e) => e.type === where.type) ?? null,
        ),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    crypto = {
      decryptCredential: jest.fn((v: string) => `decrypted:${v}`),
      hasCredentialKey: () => true,
    };
    const signer = { verifySignedToken: jest.fn(), signToken: jest.fn() };
    const config = {
      get: (_k: string, fb?: string) =>
        fb === undefined ? 'https://app.example.org' : fb,
    };
    events = new EventsService(
      prisma,
      crypto,
      signer as any,
      config as any,
      {} as any,
      {} as any,
    );
  });

  it('timeline участника: порядок, гео, маскирование IP и координат без secrets:reveal', async () => {
    const res = await events.timelineForTarget('c1', 't1', OPERATOR, 1, 50);
    expect(res.participant).toMatchObject({
      targetId: 't1',
      fullName: 'Иван Петров',
      department: 'ИТ',
      reviewStatus: 'UNREVIEWED',
    });
    expect(res.events).toHaveLength(3);
    expect(res.events[1].type).toBe('FORM_SUBMITTED');
    expect(res.events[1].ip).toBe('203.0.113.x');
    expect(res.events[1].ipMasked).toBe('203.0.113.x');
    expect(res.events[1].geo).toMatchObject({
      country: 'Германия',
      city: 'Мюнхен',
    });
    expect(res.events[1].geo).not.toHaveProperty('lat');
    expect(res.events[1].credentials).toEqual([
      { id: 'cred1', fieldName: 'password', createdAt: expect.any(Date) },
    ]);
    expect(res.canReveal).toBe(false);
    expect(res.participant.summary.submittedAt).toBeTruthy();
  });

  it('timeline участника с secrets:reveal отдаёт полный IP и координаты', async () => {
    const res = await events.timelineForTarget('c1', 't1', ADMIN, 1, 50);
    expect(res.events[1].ip).toBe('203.0.113.10');
    expect(res.events[1].geo).toMatchObject({ lat: 48.137, lon: 11.575 });
    expect(res.canReveal).toBe(true);
  });

  it('timeline сотрудника по всем кампаниям + 404 для неизвестного', async () => {
    const res = await events.timelineForEmployee('emp1', OPERATOR);
    expect(res.employee).toMatchObject({ id: 'emp1', department: 'ИТ' });
    expect(res.campaigns).toHaveLength(1);
    expect(res.events[0]).toEqual(
      expect.objectContaining({
        campaignId: 'c1',
        campaignName: 'Кампания',
        type: 'EMAIL_OPENED',
      }),
    );
    expect(prisma.campaignEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          target: { employeeId: 'emp1' },
          campaign: { deletedAt: null },
        },
      }),
    );
    expect(prisma.campaignEvent.count).toHaveBeenCalledWith({
      where: { target: { employeeId: 'emp1' }, campaign: { deletedAt: null } },
    });
    await expect(
      events.timelineForEmployee('missing', OPERATOR),
    ).rejects.toThrow('Сотрудник не найден');
  });

  it('ручная отметка статуса проверки пишет аудит; недопустимый статус отклоняется', async () => {
    const res = await events.reviewParticipant(
      'c1',
      't1',
      'INACTIVE',
      ADMIN,
      '127.0.0.1',
    );
    expect(res.reviewStatus).toBe('INACTIVE');
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'credential.review_status' }),
      }),
    );
    await expect(
      events.reviewParticipant('c1', 't1', 'HACKED', ADMIN),
    ).rejects.toThrow('Недопустимый статус проверки');
  });

  it('экспорт timeline: без права — маскировано, с правом — значения расшифрованы; аудит экспорта', async () => {
    const masked = await events.exportTargetTimeline(
      'c1',
      't1',
      OPERATOR,
      'json',
      '127.0.0.1',
    );
    expect(masked.content).toContain('203.0.113.x');
    expect(masked.content).toContain('***');
    expect(masked.content).not.toContain('decrypted:enc');

    const full = await events.exportTargetTimeline(
      'c1',
      't1',
      ADMIN,
      'csv',
      '127.0.0.1',
    );
    expect(full.filename).toMatch(/\.csv$/);
    expect(full.content).toContain('203.0.113.10');
    expect(full.content).toContain('decrypted:enc');
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'export.timeline' }),
      }),
    );
  });
});
