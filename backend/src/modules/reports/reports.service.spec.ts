jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('../events/events.service', () => ({
  maskIp: (ip: string | null | undefined) => (ip ? 'masked' : null),
}));

import { ReportsService } from './reports.service';

describe('ReportsService CSV-экспорты (V12-09)', () => {
  it('экранирует формульные символы в email/гео и событиях', async () => {
    const prisma: any = {
      campaignEvent: {
        findMany: jest.fn().mockResolvedValue([
          {
            type: 'LINK_CLICKED',
            createdAt: new Date('2026-01-01T00:00:00Z'),
            isSuspiciousAutomated: false,
            ipAddress: '127.0.0.1',
            geoCountry: '=1+1',
            geoRegion: '+cmd',
            geoCity: ' IT, City',
            geoLat: 1,
            geoLon: 2,
            geoInternal: false,
            target: { employee: { email: '=admin@example.org' } },
          },
        ]),
      },
      campaignTarget: {
        findMany: jest.fn().mockResolvedValue([
          {
            employee: { email: '@evil@example.org' },
            events: [{ type: 'EMAIL_SENT' }],
          },
        ]),
      },
    };
    const service = new ReportsService(prisma);

    const events = await service.exportCampaignEventsCsv('c1', {
      id: 'u1',
      email: 'op@example.org',
      role: 'OPERATOR',
      authType: 'session',
    } as any);
    expect(events).toContain(`"'=admin@example.org"`);
    expect(events).toContain(`"'=1+1"`);
    expect(events).toContain(`"'+cmd"`);
    expect(events).toContain(`"' IT, City"`);

    const users = await service.exportCampaignUsersCsv('c1');
    expect(users).toContain(`"'@evil@example.org"`);
  });
});

describe('ReportsService — срезы group-stats и user-stats (V12-11)', () => {
  const period = { from: '2026-12-01', to: '2026-12-31' };

  describe('group-stats', () => {
    let prisma: any;
    let service: ReportsService;

    beforeEach(() => {
      prisma = {
        group: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'g1', name: 'Продажи', parentGroupId: null },
            { id: 'g2', name: 'Отдел продаж', parentGroupId: 'g1' },
            { id: 'g3', name: 'Глубина', parentGroupId: 'g2' },
            { id: 'g4', name: 'ИТ', parentGroupId: null },
          ]),
        },
        employee: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'e1', isActive: true, groups: [{ groupId: 'g1' }] },
            { id: 'e2', isActive: true, groups: [{ groupId: 'g3' }] },
            { id: 'e3', isActive: false, groups: [{ groupId: 'g2' }] },
            { id: 'e4', isActive: true, groups: [{ groupId: 'g4' }] },
            { id: 'e5', isActive: true, groups: [] },
          ]),
        },
        $queryRaw: jest.fn().mockImplementation((query: any) => {
          const sql: string = query.sql;
          if (sql.includes('"incidentTargets"')) {
            return Promise.resolve([
              { employeeId: 'e1', incidents: 1n, incidentTargets: 1n },
              { employeeId: 'e2', incidents: 1n, incidentTargets: 1n },
              { employeeId: 'e3', incidents: 1n, incidentTargets: 1n },
              { employeeId: 'e4', incidents: 1n, incidentTargets: 1n },
            ]);
          }
          if (sql.includes('"prevTargetIds"')) {
            return Promise.resolve([
              { employeeId: 'e1', prevTargetIds: 1n },
              { employeeId: 'e4', prevTargetIds: 1n },
            ]);
          }
          if (sql.includes('AS "total"')) {
            return Promise.resolve([{ total: 5n }]);
          }
          return Promise.reject(new Error(`unexpected query: ${sql}`));
        }),
      };
      service = new ReportsService(prisma);
    });

    it('транзитивные подгруппы, rate/prevRate/delta/share и totalIncidents', async () => {
      const res = await service.groupStats(period);
      expect(res.total).toBe(4);
      expect(res.totalIncidents).toBe(5);
      expect(res.period).toEqual({
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-31T23:59:59.999Z',
      });
      expect(res.items.map((r: any) => r.groupName)).toEqual([
        'Отдел продаж',
        'Продажи',
        'Глубина',
        'ИТ',
      ]);
      const root = res.items.find((r: any) => r.groupId === 'g1');
      expect(root).toEqual({
        groupId: 'g1',
        groupName: 'Продажи',
        parentGroupId: null,
        activeMembers: 2,
        incidentTargets: 3,
        incidents: 3,
        rate: 150,
        prevRate: 50,
        delta: 100,
        share: 60,
      });
      const mid = res.items.find((r: any) => r.groupId === 'g2');
      expect(mid).toMatchObject({
        parentGroupId: 'g1',
        activeMembers: 1,
        incidentTargets: 2,
        incidents: 2,
        rate: 200,
        prevRate: 0,
        delta: 200,
        share: 40,
      });
      const leaf = res.items.find((r: any) => r.groupId === 'g4');
      expect(leaf).toMatchObject({
        activeMembers: 1,
        incidentTargets: 1,
        incidents: 1,
        rate: 100,
        prevRate: 100,
        delta: 0,
        share: 20,
      });
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
      expect(prisma.campaignEvent).toBeUndefined();
    });

    it('all=1: all-time период, без previous, delta=0', async () => {
      const res = await service.groupStats({ all: '1' });
      expect(res.period).toEqual({ from: null, to: null });
      expect(res.totalIncidents).toBe(5);
      const root = res.items.find((r: any) => r.groupId === 'g1');
      expect(root).toMatchObject({
        activeMembers: 2,
        incidentTargets: 3,
        incidents: 3,
        rate: 150,
        prevRate: 0,
        delta: 0,
        share: 60,
      });
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
      for (const [query] of prisma.$queryRaw.mock.calls) {
        expect(query.sql).not.toContain('"prevTargetIds"');
        expect(query.sql).not.toContain('"createdAt"');
      }
      const resTrue = await service.groupStats({ all: 'true' });
      expect(resTrue.period).toEqual({ from: null, to: null });
    });

    it('поиск, сортировка и пагинация', async () => {
      const first = await service.groupStats({
        ...period,
        search: 'ПРОДАЖ',
        sortBy: 'groupName',
        sortDir: 'asc',
        page: '1',
        pageSize: '1',
      });
      expect(first.total).toBe(2);
      expect(first.page).toBe(1);
      expect(first.pageSize).toBe(1);
      expect(first.items.map((r: any) => r.groupName)).toEqual([
        'Отдел продаж',
      ]);
      const second = await service.groupStats({
        ...period,
        search: 'продаж',
        sortBy: 'groupName',
        sortDir: 'asc',
        page: '2',
        pageSize: '1',
      });
      expect(second.items.map((r: any) => r.groupName)).toEqual(['Продажи']);

      const clamped = await service.groupStats({
        ...period,
        pageSize: '999',
      });
      expect(clamped.pageSize).toBe(200);
    });

    it('валидирует sortBy, sortDir и период', async () => {
      await expect(
        service.groupStats({ ...period, sortBy: 'oops' }),
      ).rejects.toThrow('sortBy');
      await expect(
        service.groupStats({ ...period, sortDir: 'up' }),
      ).rejects.toThrow('sortDir');
      await expect(
        service.groupStats({ from: '2026-12-31', to: '2026-12-01' }),
      ).rejects.toThrow('периода');
    });
  });

  describe('user-stats', () => {
    let prisma: any;
    let service: ReportsService;

    const employeeRows = [
      {
        id: 'e1',
        email: 'a@example.org',
        firstName: 'Анна',
        lastName: 'Иванова',
        department: 'Продажи',
        position: 'Менеджер',
        isActive: true,
      },
      {
        id: 'e2',
        email: 'b@example.org',
        firstName: 'Борис',
        lastName: 'Петров',
        department: 'ИТ',
        position: 'Инженер',
        isActive: true,
      },
      {
        id: 'e3',
        email: 'c@example.org',
        firstName: 'Вера',
        lastName: 'Сидорова',
        department: null,
        position: null,
        isActive: false,
      },
    ];

    beforeEach(() => {
      prisma = {
        employee: {
          findMany: jest.fn().mockResolvedValue(employeeRows),
        },
        employeeGroup: {
          findMany: jest.fn().mockImplementation(({ where }: any) => {
            const ids: string[] = where?.employeeId?.in ?? [];
            const rows = [{ employeeId: 'e1', group: { name: 'G1' } }];
            return Promise.resolve(
              rows.filter((row) => ids.includes(row.employeeId)),
            );
          }),
        },
        $queryRaw: jest.fn().mockImplementation((query: any) => {
          const sql: string = query.sql;
          if (sql.includes('"sentCampaigns"')) {
            return Promise.resolve([
              {
                employeeId: 'e1',
                sent: 2n,
                opened: 1n,
                clicked: 2n,
                submitted: 1n,
                reportedPhishing: 0n,
                incidents: 2n,
                sentCampaigns: 2n,
              },
              {
                employeeId: 'e2',
                sent: 1n,
                opened: 0n,
                clicked: 1n,
                submitted: 0n,
                reportedPhishing: 1n,
                incidents: 1n,
                sentCampaigns: 1n,
              },
            ]);
          }
          if (sql.includes('"prevIncidents"')) {
            return Promise.resolve([{ employeeId: 'e1', prevIncidents: 1n }]);
          }
          if (sql.includes('AS "total"')) {
            return Promise.resolve([{ total: 4n }]);
          }
          return Promise.reject(new Error(`unexpected query: ${sql}`));
        }),
      };
      service = new ReportsService(prisma);
    });

    it('счётчики, инциденты, доли, rate/delta и группы', async () => {
      const res = await service.userStats(period);
      expect(res.total).toBe(3);
      expect(res.totalIncidents).toBe(4);
      expect(res.items.map((r: any) => r.employeeId)).toEqual([
        'e1',
        'e2',
        'e3',
      ]);
      expect(res.items[0]).toEqual({
        employeeId: 'e1',
        email: 'a@example.org',
        fullName: 'Анна Иванова',
        department: 'Продажи',
        position: 'Менеджер',
        isActive: true,
        groups: ['G1'],
        sent: 2,
        opened: 1,
        clicked: 2,
        submitted: 1,
        reportedPhishing: 0,
        incidents: 2,
        prevIncidents: 1,
        delta: 1,
        share: 50,
        rate: 100,
        campaignsReceived: 2,
      });
      expect(res.items[1]).toMatchObject({
        employeeId: 'e2',
        sent: 1,
        opened: 0,
        clicked: 1,
        submitted: 0,
        reportedPhishing: 1,
        incidents: 1,
        prevIncidents: 0,
        delta: 1,
        share: 25,
        rate: 100,
        campaignsReceived: 1,
      });
      expect(res.items[2]).toMatchObject({
        employeeId: 'e3',
        isActive: false,
        groups: [],
        sent: 0,
        incidents: 0,
        share: 0,
        rate: 0,
      });
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
    });

    it('all=1: all-time, без previous, delta=0, группы только для страницы', async () => {
      const res = await service.userStats({
        all: '1',
        page: '1',
        pageSize: '1',
      });
      expect(res.period).toEqual({ from: null, to: null });
      expect(res.total).toBe(3);
      expect(res.totalIncidents).toBe(4);
      expect(res.items).toHaveLength(1);
      expect(res.items[0]).toMatchObject({
        employeeId: 'e1',
        groups: ['G1'],
        sent: 2,
        opened: 1,
        incidents: 2,
        prevIncidents: 0,
        delta: 0,
        share: 50,
        rate: 100,
        campaignsReceived: 2,
      });
      expect(prisma.employeeGroup.findMany).toHaveBeenCalledWith({
        where: { employeeId: { in: ['e1'] } },
        select: { employeeId: true, group: { select: { name: true } } },
      });
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
      for (const [query] of prisma.$queryRaw.mock.calls) {
        expect(query.sql).not.toContain('"prevIncidents"');
        expect(query.sql).not.toContain('"createdAt"');
      }
    });

    it('filter, поиск, сортировка и пагинация', async () => {
      const reported = await service.userStats({
        ...period,
        filter: 'reportedPhishing',
      });
      expect(reported.total).toBe(1);
      expect(reported.items[0].employeeId).toBe('e2');

      const sent = await service.userStats({ ...period, filter: 'sent' });
      expect(sent.items.map((r: any) => r.employeeId)).toEqual(['e1', 'e2']);

      const searchDept = await service.userStats({ ...period, search: 'ит' });
      expect(searchDept.items.map((r: any) => r.employeeId)).toEqual(['e2']);

      const searchName = await service.userStats({
        ...period,
        search: 'АННА',
      });
      expect(searchName.items.map((r: any) => r.employeeId)).toEqual(['e1']);

      const namesAsc = await service.userStats({
        ...period,
        sortBy: 'fullName',
        sortDir: 'asc',
      });
      expect(namesAsc.items.map((r: any) => r.employeeId)).toEqual([
        'e1',
        'e2',
        'e3',
      ]);

      const page2 = await service.userStats({
        ...period,
        page: '2',
        pageSize: '1',
      });
      expect(page2.total).toBe(3);
      expect(page2.items.map((r: any) => r.employeeId)).toEqual(['e2']);
      expect(prisma.employeeGroup.findMany).toHaveBeenLastCalledWith({
        where: { employeeId: { in: ['e2'] } },
        select: { employeeId: true, group: { select: { name: true } } },
      });
    });

    it('валидирует filter и sortBy', async () => {
      await expect(
        service.userStats({ ...period, filter: 'oops' }),
      ).rejects.toThrow('filter');
      await expect(
        service.userStats({ ...period, sortBy: 'oops' }),
      ).rejects.toThrow('sortBy');
    });
  });

  describe('timeline', () => {
    it('агрегирует по дням через SQL и возвращает числа по возрастанию дат', async () => {
      const prisma: any = {
        campaign: {
          findFirst: jest.fn().mockResolvedValue({
            createdAt: new Date('2026-12-01T00:00:00Z'),
          }),
        },
        $queryRaw: jest.fn().mockResolvedValue([
          {
            date: '2026-12-02',
            sent: 2n,
            opened: 1n,
            clicked: 1n,
            submitted: 0n,
            reportedPhishing: 1n,
          },
          {
            date: '2026-12-01',
            sent: 1n,
            opened: 0n,
            clicked: 0n,
            submitted: 0n,
            reportedPhishing: 0n,
          },
        ]),
      };
      const service = new ReportsService(prisma);
      const res = await service.timeline();
      expect(res).toEqual([
        {
          date: '2026-12-01',
          sent: 1,
          opened: 0,
          clicked: 0,
          submitted: 0,
          reportedPhishing: 0,
        },
        {
          date: '2026-12-02',
          sent: 2,
          opened: 1,
          clicked: 1,
          submitted: 0,
          reportedPhishing: 1,
        },
      ]);
      const query = prisma.$queryRaw.mock.calls[0][0];
      expect(query.sql).toContain(`to_char(ev."createdAt", 'YYYY-MM-DD')`);
      expect(query.sql).toContain('GROUP BY 1');
      expect(query.sql).toContain('"createdAt"');
      expect(prisma.campaign.findFirst).toHaveBeenCalledTimes(1);
      await expect(service.timeline(0)).rejects.toThrow('days');
    });
  });

  describe('compareCampaigns', () => {
    it('только не удалённые кампании, стабильный порядок и groupBy событий', async () => {
      const from = new Date('2026-12-01T00:00:00.000Z');
      const to = new Date('2026-12-31T23:59:59.999Z');
      const prisma: any = {
        campaign: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'c1',
              name: 'Кампания 1',
              status: 'FINISHED',
              _count: { targets: 4 },
            },
            {
              id: 'c2',
              name: 'Кампания 2',
              status: 'DRAFT',
              _count: { targets: 0 },
            },
          ]),
        },
        campaignEvent: {
          groupBy: jest.fn().mockResolvedValue([
            { campaignId: 'c1', type: 'EMAIL_SENT', _count: { _all: 4 } },
            {
              campaignId: 'c1',
              type: 'FORM_SUBMITTED',
              _count: { _all: 1 },
            },
            { campaignId: 'c1', type: 'COURSE_VIEWED', _count: { _all: 2 } },
          ]),
        },
      };
      const service = new ReportsService(prisma);
      const res = await service.compareCampaigns(from, to);

      expect(prisma.campaign.findMany).toHaveBeenCalledWith({
        where: { deletedAt: null },
        select: {
          id: true,
          name: true,
          status: true,
          _count: { select: { targets: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      });
      expect(prisma.campaignEvent.groupBy).toHaveBeenCalledWith({
        by: ['campaignId', 'type'],
        where: {
          campaignId: { in: ['c1', 'c2'] },
          createdAt: { gte: from, lte: to },
        },
        _count: { _all: true },
      });
      expect(res).toEqual([
        {
          campaignId: 'c1',
          name: 'Кампания 1',
          status: 'FINISHED',
          totalTargets: 4,
          sent: 4,
          opened: 0,
          clicked: 0,
          submitted: 1,
          reportedPhishing: 0,
          submissionRate: 25,
        },
        {
          campaignId: 'c2',
          name: 'Кампания 2',
          status: 'DRAFT',
          totalTargets: 0,
          sent: 0,
          opened: 0,
          clicked: 0,
          submitted: 0,
          reportedPhishing: 0,
          submissionRate: 0,
        },
      ]);
    });

    it('пустой список кампаний не вызывает groupBy', async () => {
      const prisma: any = {
        campaign: { findMany: jest.fn().mockResolvedValue([]) },
        campaignEvent: { groupBy: jest.fn() },
      };
      const service = new ReportsService(prisma);
      await expect(service.compareCampaigns()).resolves.toEqual([]);
      expect(prisma.campaignEvent.groupBy).not.toHaveBeenCalled();
    });
  });
});
