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

  it('выбирает FORM_SUBMITTED детерминированно (createdAt asc, id asc)', async () => {
    await service.campaignDashboard('c1');
    const arg = prisma.campaignTarget.findMany.mock.calls[0][0];
    expect(arg.include.events.orderBy).toEqual([
      { createdAt: 'asc' },
      { id: 'asc' },
    ]);
  });

  it('дедуплицирует одновременные промахи кэша', async () => {
    let release!: (value: unknown) => void;
    prisma.campaignTarget.findMany.mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    const p1 = service.campaignDashboard('c1');
    const p2 = service.campaignDashboard('c1');
    await new Promise((resolve) => setImmediate(resolve));
    expect(prisma.campaignTarget.findMany).toHaveBeenCalledTimes(1);
    release([]);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.totalTargets).toBe(0);
    expect(r2.totalTargets).toBe(0);
    expect(prisma.campaignTarget.findMany).toHaveBeenCalledTimes(1);
    await service.campaignDashboard('c1');
    expect(prisma.campaignTarget.findMany).toHaveBeenCalledTimes(1);
  });

  it('не кэширует rejected и очищает in-flight', async () => {
    prisma.campaignTarget.findMany.mockRejectedValueOnce(new Error('boom'));
    await expect(service.campaignDashboard('c1')).rejects.toThrow('boom');
    const res = await service.campaignDashboard('c1');
    expect(res.totalTargets).toBe(3);
    expect(prisma.campaignTarget.findMany).toHaveBeenCalledTimes(2);
  });

  it('удаляет истёкшие записи и ограничивает размер кэша', async () => {
    const cache = (service as any).cache as Map<
      string,
      { expires: number; value: unknown }
    >;
    cache.set('stale-key', { expires: Date.now() - 1000, value: 1 });
    await service.campaignDashboard('c1');
    expect(cache.has('stale-key')).toBe(false);

    prisma.campaign.findFirst.mockImplementation(({ where }: any) =>
      Promise.resolve({
        id: where?.id ?? 'c1',
        name: 'Кампания',
        status: 'FINISHED',
      }),
    );
    for (let i = 0; i < 205; i++) {
      await service.campaignDashboard(`perf-${i}`);
    }
    expect(cache.size).toBeLessThanOrEqual(200);
    expect(cache.has('campaign:perf-204')).toBe(true);
    expect(cache.has('campaign:perf-0')).toBe(false);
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

  describe('обзор за период (V12-11)', () => {
    it('фильтрует события периодом, период входит в кэш-ключ, пустой период нулевой', async () => {
      const from = new Date('2026-12-01T00:00:00.000Z');
      const to = new Date('2026-12-02T23:59:59.999Z');
      await service.overview(from, to);
      await service.overview(from, to);
      expect(prisma.campaignTarget.findMany).toHaveBeenCalledTimes(1);
      const arg = prisma.campaignTarget.findMany.mock.calls[0][0];
      expect(arg.include.events.where.createdAt).toEqual({
        gte: from,
        lte: to,
      });

      await service.overview(new Date('2026-11-01T00:00:00.000Z'), to);
      expect(prisma.campaignTarget.findMany).toHaveBeenCalledTimes(2);

      prisma.campaignTarget.findMany.mockResolvedValueOnce([]);
      const empty = await service.overview(
        new Date('2020-01-01T00:00:00.000Z'),
        new Date('2020-01-02T23:59:59.999Z'),
      );
      expect(empty.totalTargets).toBe(0);
      expect(empty.actions.sent).toBe(0);
      expect(empty.sentSeries.points).toEqual([]);
      expect(empty.responseTime).toEqual({
        clickMedianMinutes: null,
        reportMedianMinutes: null,
        clickSamples: 0,
        reportSamples: 0,
      });
      expect(empty.repeatOffenders).toEqual([]);
      expect(empty.coverage).toEqual({
        sentTargets: 0,
        activeEmployees: 10,
        percent: 0,
      });
    });

    const scheduledTargets = () => [
      {
        id: 't1',
        campaignId: 'c1',
        employee: {
          id: 'emp1',
          email: 'a@example.org',
          firstName: 'Анна',
          lastName: 'Иванова',
          department: 'Продажи',
        },
        events: [
          event({
            id: 'e1',
            type: 'EMAIL_SENT',
            createdAt: new Date('2026-12-01T10:00:00Z'),
          }),
          event({
            id: 'e2',
            type: 'LINK_CLICKED',
            createdAt: new Date('2026-12-01T10:10:00Z'),
          }),
          event({
            id: 'e3',
            type: 'FORM_SUBMITTED',
            createdAt: new Date('2026-12-01T10:20:00Z'),
          }),
          event({
            id: 'e4',
            type: 'REPORTED_PHISHING',
            createdAt: new Date('2026-12-01T10:30:00Z'),
          }),
        ],
      },
      {
        id: 't2',
        campaignId: 'c2',
        employee: {
          id: 'emp1',
          email: 'a@example.org',
          firstName: 'Анна',
          lastName: 'Иванова',
          department: 'Продажи',
        },
        events: [
          event({
            id: 'e5',
            type: 'EMAIL_SENT',
            createdAt: new Date('2026-12-02T10:00:00Z'),
          }),
          event({
            id: 'e6',
            type: 'LINK_CLICKED',
            createdAt: new Date('2026-12-02T10:30:00Z'),
          }),
        ],
      },
      {
        id: 't3',
        campaignId: 'c1',
        employee: {
          id: 'emp2',
          email: 'b@example.org',
          firstName: 'Борис',
          lastName: 'Петров',
          department: 'ИТ',
        },
        events: [
          event({
            id: 'e7',
            type: 'EMAIL_SENT',
            createdAt: new Date('2026-12-08T10:00:00Z'),
          }),
          event({
            id: 'e8',
            type: 'REPORTED_PHISHING',
            createdAt: new Date('2026-12-08T10:05:00Z'),
          }),
        ],
      },
      {
        id: 't4',
        campaignId: 'c1',
        employee: {
          id: 'emp3',
          email: 'c@example.org',
          firstName: 'Вера',
          lastName: 'Сидорова',
          department: null,
        },
        events: [
          event({
            id: 'e9',
            type: 'EMAIL_SENT',
            createdAt: new Date('2026-12-09T10:06:00Z'),
          }),
          event({
            id: 'e10',
            type: 'LINK_CLICKED',
            createdAt: new Date('2026-12-09T10:00:00Z'),
          }),
        ],
      },
    ];

    it('sentSeries (week), responseTime, repeatOffenders, coverage', async () => {
      prisma.campaignTarget.findMany.mockResolvedValue(scheduledTargets());
      const from = new Date('2026-12-01T00:00:00.000Z');
      const to = new Date('2026-12-10T23:59:59.999Z');
      const res = await service.overview(from, to);
      expect(res.period).toEqual({
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-10T23:59:59.999Z',
      });
      expect(res.sentSeries).toEqual({
        granularity: 'week',
        points: [
          { period: '2026-11-30', sent: 2 },
          { period: '2026-12-07', sent: 2 },
        ],
      });
      expect(res.responseTime).toEqual({
        clickMedianMinutes: 20,
        reportMedianMinutes: 17.5,
        clickSamples: 2,
        reportSamples: 2,
      });
      expect(res.repeatOffenders).toEqual([
        {
          employeeId: 'emp1',
          email: 'a@example.org',
          fullName: 'Анна Иванова',
          department: 'Продажи',
          incidents: 2,
          campaigns: 2,
          lastIncidentAt: '2026-12-02T10:30:00.000Z',
        },
      ]);
      expect(res.coverage).toEqual({
        sentTargets: 3,
        activeEmployees: 10,
        percent: 30,
      });
    });

    it('v1.4.1: охват и «Топ подразделений» на обзоре считают уникальных людей и ≤100%', async () => {
      prisma.employee.count.mockResolvedValue(2);
      prisma.campaignTarget.findMany.mockResolvedValue([
        {
          id: 't1',
          campaignId: 'c1',
          employee: {
            id: 'e1',
            email: 'a@example.org',
            firstName: 'Анна',
            lastName: 'А',
            department: 'Продажи',
            isActive: true,
          },
          events: [
            {
              type: 'EMAIL_SENT',
              geoInternal: true,
              createdAt: new Date('2026-12-01T10:00:00Z'),
            },
            {
              type: 'FORM_SUBMITTED',
              geoInternal: true,
              createdAt: new Date('2026-12-01T10:20:00Z'),
              credentials: [],
            },
          ],
        },
        {
          id: 't2',
          campaignId: 'c2',
          employee: {
            id: 'e1',
            email: 'a@example.org',
            firstName: 'Анна',
            lastName: 'А',
            department: 'Продажи',
            isActive: true,
          },
          events: [
            {
              type: 'EMAIL_SENT',
              geoInternal: true,
              createdAt: new Date('2026-12-02T10:00:00Z'),
            },
          ],
        },
        {
          id: 't3',
          campaignId: 'c1',
          employee: {
            id: 'e-off',
            email: 'off@example.org',
            firstName: 'Уволен',
            lastName: 'У',
            department: 'Продажи',
            isActive: false,
          },
          events: [
            {
              type: 'EMAIL_SENT',
              geoInternal: true,
              createdAt: new Date('2026-12-02T10:00:00Z'),
            },
            {
              type: 'FORM_SUBMITTED',
              geoInternal: true,
              createdAt: new Date('2026-12-02T10:10:00Z'),
              credentials: [],
            },
          ],
        },
        {
          id: 't4',
          campaignId: 'c1',
          employee: {
            id: 'e2',
            email: 'b@example.org',
            firstName: 'Борис',
            lastName: 'Б',
            department: 'Продажи',
            isActive: true,
          },
          events: [
            {
              type: 'EMAIL_SENT',
              geoInternal: true,
              createdAt: new Date('2026-12-03T10:00:00Z'),
            },
          ],
        },
      ]);
      const res = await service.overview();
      expect(res.coverage).toEqual({
        sentTargets: 2,
        activeEmployees: 2,
        percent: 100,
      });
      const dept = res.departments.find((d) => d.department === 'Продажи');
      // 3 уникальных сотрудника в целях (e1, e2, e-off), ввели форму 2 (e1 и e-off).
      expect(dept).toMatchObject({ total: 3, submitted: 2, rate: 66.7 });
    });

    it('all-time: гранулярность по фактическому разбросу EMAIL_SENT (week) и period = null', async () => {
      prisma.campaignTarget.findMany.mockResolvedValue(scheduledTargets());
      const res = await service.overview();
      expect(res.period).toEqual({ from: null, to: null });
      expect(res.sentSeries).toEqual({
        granularity: 'week',
        points: [
          { period: '2026-11-30', sent: 2 },
          { period: '2026-12-07', sent: 2 },
        ],
      });
    });

    it('all-time: разброс EMAIL_SENT >183 дней → month, одна дата → week', async () => {
      const mk = (id: string, sentAt: string) => ({
        id,
        campaignId: 'c1',
        employee: {
          id: `emp-${id}`,
          email: `${id}@example.org`,
          firstName: 'Имя',
          lastName: 'Фамилия',
          department: 'ИТ',
        },
        events: [
          event({
            id: `${id}-s`,
            type: 'EMAIL_SENT',
            createdAt: new Date(sentAt),
          }),
        ],
      });
      prisma.campaignTarget.findMany.mockResolvedValue([
        mk('t1', '2026-01-10T10:00:00Z'),
        mk('t2', '2026-09-01T10:00:00Z'),
      ]);
      const long = await service.overview();
      expect(long.sentSeries).toEqual({
        granularity: 'month',
        points: [
          { period: '2026-01', sent: 1 },
          { period: '2026-09', sent: 1 },
        ],
      });

      service.clearCache();
      prisma.campaignTarget.findMany.mockResolvedValue([
        mk('t3', '2026-12-09T10:00:00Z'),
      ]);
      const single = await service.overview();
      expect(single.sentSeries).toEqual({
        granularity: 'week',
        points: [{ period: '2026-12-07', sent: 1 }],
      });
    });
  });

  describe('v1.4.2 — стадии, горячие точки и полные счётчики', () => {
    const mkTarget = (
      id: string,
      types: string[],
      over: {
        empId?: string;
        department?: string | null;
        credentials?: boolean;
      } = {},
    ) => ({
      id,
      campaignId: 'c1',
      employee: {
        id: over.empId ?? `emp-${id}`,
        email: `${over.empId ?? id}@example.org`,
        firstName: 'Имя',
        lastName: id,
        department: over.department ?? 'ИТ',
        isActive: true,
      },
      reviewStatus: 'UNREVIEWED',
      notifiedAt: null,
      events: types.map((type, i) =>
        event({
          id: `${id}-e${i}`,
          type,
          credentials: over.credentials
            ? [{ id: `${id}-cred`, fieldName: 'password' }]
            : [],
        }),
      ),
    });

    it('стадии: порядок, подписи, приоритет submitted > reported > clicked > course > opened > no_reaction', async () => {
      prisma.campaignTarget.findMany.mockResolvedValue([
        mkTarget('t1', [
          'EMAIL_SENT',
          'FORM_SUBMITTED',
          'REPORTED_PHISHING',
          'LINK_CLICKED',
          'COURSE_VIEWED',
          'EMAIL_OPENED',
        ]),
        mkTarget('t2', [
          'EMAIL_SENT',
          'REPORTED_PHISHING',
          'LINK_CLICKED',
          'COURSE_VIEWED',
          'EMAIL_OPENED',
        ]),
        mkTarget('t3', [
          'EMAIL_SENT',
          'LINK_CLICKED',
          'COURSE_VIEWED',
          'EMAIL_OPENED',
        ]),
        mkTarget('t4', ['EMAIL_SENT', 'COURSE_VIEWED', 'EMAIL_OPENED']),
        mkTarget('t5', ['EMAIL_SENT', 'EMAIL_OPENED']),
        mkTarget('t6', ['EMAIL_SENT']),
        mkTarget('t7', []),
      ]);
      const res = await service.campaignDashboard('c1');
      expect(res.stages).toEqual([
        { key: 'submitted', label: 'Ввели данные', value: 1 },
        { key: 'reported', label: 'Сообщили о фишинге', value: 1 },
        { key: 'clicked', label: 'Перешли по ссылке', value: 1 },
        { key: 'course', label: 'Открыли обучение', value: 1 },
        { key: 'opened', label: 'Открыли письмо', value: 1 },
        { key: 'no_reaction', label: 'Не отреагировали', value: 2 },
      ]);
      expect(res.stagesTotal).toBe(7);
    });

    it('обзор: стадии только для целей с EMAIL_SENT, черновики/без отправки исключены', async () => {
      prisma.campaignTarget.findMany.mockResolvedValue([
        mkTarget('t1', ['EMAIL_SENT', 'FORM_SUBMITTED'], {
          empId: 'e1',
          department: 'Продажи',
        }),
        mkTarget('t2', ['EMAIL_SENT', 'REPORTED_PHISHING'], {
          empId: 'e2',
          department: 'Бухгалтерия',
        }),
        mkTarget('t3', ['FORM_SUBMITTED', 'LINK_CLICKED'], {
          empId: 'e3',
          department: 'ИТ',
        }),
        mkTarget('t4', [], { empId: 'e4', department: 'ИТ' }),
      ]);
      const res = await service.overview();
      expect(res.totalTargets).toBe(4);
      expect(res.stagesTotal).toBe(2);
      expect(res.stages).toEqual([
        { key: 'submitted', label: 'Ввели данные', value: 1 },
        { key: 'reported', label: 'Сообщили о фишинге', value: 1 },
        { key: 'clicked', label: 'Перешли по ссылке', value: 0 },
        { key: 'course', label: 'Открыли обучение', value: 0 },
        { key: 'opened', label: 'Открыли письмо', value: 0 },
        { key: 'no_reaction', label: 'Не отреагировали', value: 0 },
      ]);
      expect(res.stages.reduce((s, x) => s + x.value, 0)).toBe(2);

      service.clearCache();
      const draftOnly = await service.campaignDashboard('c1');
      expect(draftOnly.stagesTotal).toBe(4);
      expect(draftOnly.stages.find((s) => s.key === 'submitted')?.value).toBe(
        2,
      );
    });

    it('hotSpots.departments возвращает все подразделения с submitted > 0 без среза 5', async () => {
      const targets = [];
      for (let i = 1; i <= 7; i++) {
        targets.push(
          mkTarget(`t${i}`, ['EMAIL_SENT', 'FORM_SUBMITTED'], {
            empId: `e${i}`,
            department: `Отдел ${i}`,
          }),
        );
      }
      targets.push(
        mkTarget('t8', ['EMAIL_SENT'], {
          empId: 'e8',
          department: 'Без формы',
        }),
      );
      prisma.campaignTarget.findMany.mockResolvedValue(targets);
      const res = await service.overview();
      expect(res.hotSpots.departments).toHaveLength(7);
      expect(res.hotSpots.departments.every((d) => d.submitted > 0)).toBe(true);
      expect(res.hotSpots.departments.map((d) => d.department)).not.toContain(
        'Без формы',
      );
    });

    it('repeatOffenders: срез 100, repeatOffendersTotal = полное число до среза', async () => {
      const targets = [];
      for (let i = 0; i < 105; i++) {
        for (const campaignId of ['c1', 'c2']) {
          targets.push({
            ...mkTarget(`t${i}-${campaignId}`, ['EMAIL_SENT', 'LINK_CLICKED'], {
              empId: `emp${i}`,
              department: 'ИТ',
            }),
            campaignId,
          });
        }
      }
      prisma.campaignTarget.findMany.mockResolvedValue(targets);
      const res = await service.overview();
      expect(res.repeatOffenders).toHaveLength(100);
      expect(res.repeatOffendersTotal).toBe(105);
    });

    it('compromised: срез 200, compromisedTotal = полное число до среза', async () => {
      const targets = [];
      for (let i = 0; i < 205; i++) {
        targets.push(
          mkTarget(`t${i}`, ['EMAIL_SENT', 'FORM_SUBMITTED'], {
            empId: `emp${i}`,
            department: 'Продажи',
            credentials: true,
          }),
        );
      }
      prisma.campaignTarget.findMany.mockResolvedValue(targets);
      const res = await service.overview();
      expect(res.compromised).toHaveLength(200);
      expect(res.compromisedTotal).toBe(205);
      expect(res.stagesTotal).toBe(205);
    });
  });
});
