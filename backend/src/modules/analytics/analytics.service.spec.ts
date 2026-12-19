jest.mock('../events/events.service', () => ({
  maskIp: (ip: string | null | undefined) => {
    if (!ip) return null;
    if (ip.includes('.')) return ip.split('.').slice(0, 3).join('.') + '.x';
    return ip;
  },
}));

import { AnalyticsService } from './analytics.service';

const event = (over: Record<string, any> = {}) => ({
  id: 'e1',
  type: 'EMAIL_SENT',
  createdAt: new Date('2026-12-19T10:00:00Z'),
  ipAddress: null,
  geoCountry: null,
  geoRegion: null,
  geoCity: null,
  geoLat: null,
  geoLon: null,
  geoInternal: false,
  credentials: [],
  ...over,
});

describe('AnalyticsService — агрегации дашбордов', () => {
  let prisma: any;
  let service: AnalyticsService;

  beforeEach(() => {
    prisma = {
      campaign: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'c1',
          name: 'Кампания',
          status: 'FINISHED',
        }),
        count: jest.fn().mockResolvedValue(2),
      },
      employee: { count: jest.fn().mockResolvedValue(10) },
      campaignTarget: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 't1',
            employee: {
              id: 'emp1',
              email: 'a@example.org',
              firstName: 'Анна',
              lastName: 'Иванова',
              department: 'Продажи',
            },
            reviewStatus: 'UNREVIEWED',
            notifiedAt: null,
            events: [
              event({ id: 'e1', type: 'EMAIL_SENT' }),
              event({ id: 'e2', type: 'EMAIL_OPENED' }),
              event({ id: 'e3', type: 'LINK_CLICKED' }),
              event({
                id: 'e4',
                type: 'FORM_SUBMITTED',
                ipAddress: '203.0.113.10',
                geoCountry: 'Германия',
                geoRegion: 'Бавария',
                geoCity: 'Мюнхен',
                geoLat: 48.137,
                geoLon: 11.575,
                credentials: [{ id: 'cred1', fieldName: 'password' }],
              }),
              event({ id: 'e5', type: 'WARNING_VIEWED' }),
              event({ id: 'e6', type: 'NOTIFICATION_SENT' }),
            ],
          },
          {
            id: 't2',
            employee: {
              id: 'emp2',
              email: 'b@example.org',
              firstName: 'Борис',
              lastName: 'Петров',
              department: 'ИТ',
            },
            reviewStatus: 'ACTIVE',
            notifiedAt: null,
            events: [
              event({ id: 'e7', type: 'EMAIL_SENT' }),
              event({
                id: 'e8',
                type: 'EMAIL_OPENED',
                ipAddress: '192.168.1.5',
                geoInternal: true,
              }),
            ],
          },
          {
            id: 't3',
            employee: {
              id: 'emp3',
              email: 'c@example.org',
              firstName: 'Вера',
              lastName: 'Сидорова',
              department: null,
            },
            reviewStatus: 'UNREVIEWED',
            notifiedAt: null,
            events: [],
          },
        ]),
      },
    };
    service = new AnalyticsService(prisma);
  });

  it('кампания: стадии, департаменты, гео, попавшиеся и маскирование IP', async () => {
    const res = await service.campaignDashboard('c1');
    expect(res.totalTargets).toBe(3);
    expect(res.actions.submitted).toBe(1);
    expect(res.actions.opened).toBe(2);
    expect(res.actions.warningViewed).toBe(1);
    expect(res.actions.notified).toBe(1);
    expect(res.stages.reduce((s, x) => s + x.value, 0)).toBe(3);
    expect(res.stages.find((s) => s.key === 'submitted')?.value).toBe(1);
    expect(res.departments[0].department).toBe('Продажи');
    expect(res.departments.some((d) => d.department === 'Не определено')).toBe(
      true,
    );
    expect(res.countries[0]).toMatchObject({
      country: 'Германия',
      compromised: 1,
    });
    expect(res.points.length).toBe(1);
    expect(res.points[0]).toMatchObject({
      city: 'Мюнхен',
      lat: 48.137,
      compromised: 1,
    });
    expect(res.geoSummary.internalEvents).toBe(1);
    expect(res.compromised).toHaveLength(1);
    expect(res.compromised[0]).toMatchObject({
      targetId: 't1',
      department: 'Продажи',
      city: 'Мюнхен',
      ip: '203.0.113.x',
      reviewStatus: 'UNREVIEWED',
    });
    expect(res.compromised[0].credentials).toEqual([
      { id: 'cred1', fieldName: 'password' },
    ]);
  });

  it('кэширует результат в пределах TTL и сбрасывает по clearCache', async () => {
    await service.campaignDashboard('c1');
    await service.campaignDashboard('c1');
    expect(prisma.campaignTarget.findMany).toHaveBeenCalledTimes(1);
    service.clearCache();
    await service.campaignDashboard('c1');
    expect(prisma.campaignTarget.findMany).toHaveBeenCalledTimes(2);
  });

  it('обзор: totals и горячие точки', async () => {
    const res = await service.overview();
    expect(res.totals).toEqual({ campaigns: 2, employees: 10, targets: 3 });
    expect(res.hotSpots.departments[0].department).toBe('Продажи');
    expect(res.hotSpots.cities[0].city).toBe('Мюнхен');
  });

  it('404 для несуществующей кампании', async () => {
    prisma.campaign.findFirst.mockResolvedValue(null);
    await expect(service.campaignDashboard('missing')).rejects.toThrow(
      'Кампания не найдена',
    );
  });
});
