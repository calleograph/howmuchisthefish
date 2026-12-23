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

import { PassThrough } from 'stream';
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
            { id: 'e5', isActive: true, groups: [{ groupId: 'g2' }] },
          ]),
        },
        $queryRaw: jest.fn().mockImplementation((query: any) => {
          const sql: string = query.sql;
          if (
            sql.includes('AS "incidents"') &&
            sql.includes('GROUP BY t."employeeId"')
          ) {
            return Promise.resolve([
              { employeeId: 'e1', incidents: 1n },
              { employeeId: 'e2', incidents: 1n },
              { employeeId: 'e3', incidents: 1n },
              { employeeId: 'e4', incidents: 1n },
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
        'Глубина',
        'ИТ',
        'Продажи',
        'Отдел продаж',
      ]);
      const root = res.items.find((r: any) => r.groupId === 'g1');
      // В поддереве 3 активных (e1,e2,e5), инциденты у 2 (e1,e2): rate 66.7%;
      // incidents — пары сотрудник+кампания (включая неактивного e3).
      expect(root).toEqual({
        groupId: 'g1',
        groupName: 'Продажи',
        parentGroupId: null,
        activeMembers: 3,
        incidentTargets: 2,
        incidents: 3,
        rate: 66.7,
        prevRate: 33.3,
        delta: 33.4,
        share: 60,
      });
      const mid = res.items.find((r: any) => r.groupId === 'g2');
      expect(mid).toMatchObject({
        parentGroupId: 'g1',
        activeMembers: 2,
        incidentTargets: 1,
        incidents: 2,
        rate: 50,
        prevRate: 0,
        delta: 50,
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
        activeMembers: 3,
        incidentTargets: 2,
        incidents: 3,
        rate: 66.7,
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

  describe('v1.4.2 — односторонний период: delta = 0 без фейкового роста', () => {
    it('groupStats: from без to → period.previous = null, delta = 0', async () => {
      const prisma: any = {
        group: {
          findMany: jest
            .fn()
            .mockResolvedValue([
              { id: 'g1', name: 'Продажи', parentGroupId: null },
            ]),
        },
        employee: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'e1', isActive: true, groups: [{ groupId: 'g1' }] },
            { id: 'e2', isActive: true, groups: [{ groupId: 'g1' }] },
          ]),
        },
        $queryRaw: jest.fn().mockImplementation((query: any) => {
          const sql: string = query.sql;
          if (sql.includes('"prevTargetIds"')) {
            return Promise.reject(new Error('previous query must not run'));
          }
          if (sql.includes('AS "incidents"')) {
            return Promise.resolve([{ employeeId: 'e1', incidents: 1n }]);
          }
          return Promise.resolve([{ total: 1n }]);
        }),
      };
      const service = new ReportsService(prisma);
      const res = await service.groupStats({ from: '2026-12-01' });
      expect(res.period).toEqual({
        from: '2026-12-01T00:00:00.000Z',
        to: null,
      });
      expect(res.items[0]).toMatchObject({
        activeMembers: 2,
        incidentTargets: 1,
        rate: 50,
        prevRate: 0,
        delta: 0,
      });
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    });

    it('userStats: to без from → period.previous = null, delta = 0', async () => {
      const prisma: any = {
        employee: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'e1',
              email: 'a@example.org',
              firstName: 'Анна',
              lastName: 'Иванова',
              department: 'Продажи',
              position: 'Менеджер',
              isActive: true,
            },
          ]),
        },
        employeeGroup: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn().mockImplementation((query: any) => {
          const sql: string = query.sql;
          if (sql.includes('"prevIncidents"')) {
            return Promise.reject(new Error('previous query must not run'));
          }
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
            ]);
          }
          return Promise.resolve([{ total: 2n }]);
        }),
      };
      const service = new ReportsService(prisma);
      const res = await service.userStats({ to: '2026-12-31' });
      expect(res.period).toEqual({
        from: null,
        to: '2026-12-31T23:59:59.999Z',
      });
      expect(res.totalIncidents).toBe(2);
      expect(res.items[0]).toMatchObject({
        incidents: 2,
        prevIncidents: 0,
        delta: 0,
        campaignsReceived: 2,
      });
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    });
  });

  describe('timeline', () => {
    it('агрегирует по дням через SQL и возвращает числа по возрастанию дат', async () => {
      const prisma: any = {
        campaign: { findFirst: jest.fn() },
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
      const res = await service.timeline(
        undefined,
        new Date('2026-12-01T00:00:00.000Z'),
        new Date('2026-12-02T23:59:59.999Z'),
      );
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
      expect(prisma.campaign.findFirst).not.toHaveBeenCalled();
      await expect(service.timeline(0)).rejects.toThrow('days');
    });

    it('дополняет пропущенные дни нулями между событиями', async () => {
      const prisma: any = {
        $queryRaw: jest.fn().mockResolvedValue([
          {
            date: '2026-12-01',
            sent: 1n,
            opened: 0n,
            clicked: 0n,
            submitted: 0n,
            reportedPhishing: 0n,
          },
          {
            date: '2026-12-05',
            sent: 2n,
            opened: 1n,
            clicked: 0n,
            submitted: 1n,
            reportedPhishing: 0n,
          },
        ]),
      };
      const service = new ReportsService(prisma);
      const res = await service.timeline(
        undefined,
        new Date('2026-12-01T00:00:00.000Z'),
        new Date('2026-12-05T23:59:59.999Z'),
      );
      expect(res.map((r) => r.date)).toEqual([
        '2026-12-01',
        '2026-12-02',
        '2026-12-03',
        '2026-12-04',
        '2026-12-05',
      ]);
      expect(res[1]).toEqual({
        date: '2026-12-02',
        sent: 0,
        opened: 0,
        clicked: 0,
        submitted: 0,
        reportedPhishing: 0,
      });
      expect(res[3].sent).toBe(0);
      expect(res[4]).toMatchObject({ sent: 2, opened: 1, submitted: 1 });
    });

    it('пустой результат SQL → [] (без нулевых точек)', async () => {
      const prisma: any = { $queryRaw: jest.fn().mockResolvedValue([]) };
      const service = new ReportsService(prisma);
      const res = await service.timeline(
        undefined,
        new Date('2026-12-01T00:00:00.000Z'),
        new Date('2026-12-03T23:59:59.999Z'),
      );
      expect(res).toEqual([]);
    });

    it('без периода: from = первая кампания, конец = сегодня UTC, пропуски нулевые', async () => {
      const DAY = 86_400_000;
      const todayStart = Date.UTC(
        new Date().getUTCFullYear(),
        new Date().getUTCMonth(),
        new Date().getUTCDate(),
      );
      const start = todayStart - 2 * DAY;
      const format = (ms: number) => new Date(ms).toISOString().slice(0, 10);
      const prisma: any = {
        campaign: {
          findFirst: jest.fn().mockResolvedValue({
            createdAt: new Date(start + 10 * 3600_000),
          }),
        },
        $queryRaw: jest.fn().mockResolvedValue([
          {
            date: format(start),
            sent: 1n,
            opened: 0n,
            clicked: 0n,
            submitted: 0n,
            reportedPhishing: 0n,
          },
          {
            date: format(todayStart),
            sent: 2n,
            opened: 1n,
            clicked: 0n,
            submitted: 0n,
            reportedPhishing: 0n,
          },
        ]),
      };
      const service = new ReportsService(prisma);
      const res = await service.timeline();
      expect(prisma.campaign.findFirst).toHaveBeenCalledTimes(1);
      expect(res.map((r) => r.date)).toEqual([
        format(start),
        format(start + DAY),
        format(todayStart),
      ]);
      expect(res[0].sent).toBe(1);
      expect(res[1]).toMatchObject({
        sent: 0,
        opened: 0,
        clicked: 0,
        submitted: 0,
        reportedPhishing: 0,
      });
      expect(res[2]).toMatchObject({ sent: 2, opened: 1 });
    });

    it('диапазон >400 дней: сгруппировано по неделям (пн YYYY-MM-DD) с нулевыми неделями', async () => {
      const prisma: any = {
        $queryRaw: jest.fn().mockResolvedValue([
          {
            date: '2024-01-03',
            sent: 5n,
            opened: 1n,
            clicked: 0n,
            submitted: 0n,
            reportedPhishing: 0n,
          },
          {
            date: '2024-01-08',
            sent: 1n,
            opened: 0n,
            clicked: 0n,
            submitted: 0n,
            reportedPhishing: 0n,
          },
        ]),
      };
      const service = new ReportsService(prisma);
      const res = await service.timeline(
        undefined,
        new Date('2024-01-01T00:00:00.000Z'),
        new Date('2025-12-31T23:59:59.999Z'),
      );
      // Понедельники с 2024-01-01 по 2025-12-29 включительно = 105 недель.
      expect(res).toHaveLength(105);
      expect(res[0]).toMatchObject({ date: '2024-01-01', sent: 5, opened: 1 });
      expect(res[1]).toMatchObject({ date: '2024-01-08', sent: 1 });
      expect(res[2]).toMatchObject({ date: '2024-01-15', sent: 0 });
      for (let i = 0; i < res.length; i++) {
        expect(new Date(`${res[i].date}T00:00:00Z`).getUTCDay()).toBe(1);
        if (i > 0) {
          expect(
            Date.parse(`${res[i].date}T00:00:00Z`) -
              Date.parse(`${res[i - 1].date}T00:00:00Z`),
          ).toBe(7 * 86_400_000);
        }
      }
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
          groupBy: jest
            .fn()
            .mockResolvedValueOnce([
              { campaignId: 'c1', type: 'EMAIL_SENT', _count: { _all: 4 } },
              {
                campaignId: 'c1',
                type: 'FORM_SUBMITTED',
                _count: { _all: 1 },
              },
              { campaignId: 'c1', type: 'COURSE_VIEWED', _count: { _all: 2 } },
            ])
            .mockResolvedValueOnce([{ campaignId: 'c1', targetId: 't1' }]),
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
      expect(prisma.campaignEvent.groupBy).toHaveBeenNthCalledWith(1, {
        by: ['campaignId', 'type'],
        where: {
          campaignId: { in: ['c1', 'c2'] },
          createdAt: { gte: from, lte: to },
        },
        _count: { _all: true },
      });
      expect(prisma.campaignEvent.groupBy).toHaveBeenNthCalledWith(2, {
        by: ['campaignId', 'targetId'],
        where: {
          campaignId: { in: ['c1', 'c2'] },
          type: 'FORM_SUBMITTED',
          createdAt: { gte: from, lte: to },
        },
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

    it('повторные FORM_SUBMITTED одной цели не дают submissionRate > 100%', async () => {
      const prisma: any = {
        campaign: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'c1',
              name: 'Кампания 1',
              status: 'FINISHED',
              _count: { targets: 4 },
            },
          ]),
        },
        campaignEvent: {
          groupBy: jest
            .fn()
            .mockResolvedValueOnce([
              {
                campaignId: 'c1',
                type: 'FORM_SUBMITTED',
                _count: { _all: 5 },
              },
            ])
            .mockResolvedValueOnce([
              { campaignId: 'c1', targetId: 't1' },
              { campaignId: 'c1', targetId: 't2' },
            ]),
        },
      };
      const service = new ReportsService(prisma);
      const res = await service.compareCampaigns();
      expect(res[0].submitted).toBe(5);
      expect(res[0].submissionRate).toBe(50);
      expect(res[0].submissionRate).toBeLessThanOrEqual(100);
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

describe('ReportsService — CSV пользователей кампании и employeeDetail (v1.4.2)', () => {
  it('exportCampaignUsersCsv: старые колонки первыми, новые в конце и экранированы', async () => {
    const prisma: any = {
      campaignTarget: {
        findMany: jest.fn().mockResolvedValue([
          {
            employee: {
              email: 'a@example.org',
              firstName: '=1+1',
              lastName: 'Иванов, Пётр',
              department: 'ИТ',
              position: '+нач',
            },
            reviewStatus: 'ACTIVE',
            notifiedAt: new Date('2026-12-20T10:00:00Z'),
            dispatch: { state: 'SENT' },
            events: [{ type: 'EMAIL_SENT' }],
          },
          {
            employee: null,
            reviewStatus: undefined,
            notifiedAt: null,
            dispatch: null,
            events: [],
          },
        ]),
      },
    };
    const service = new ReportsService(prisma);
    const csv = await service.exportCampaignUsersCsv('c1');
    expect(prisma.campaignTarget.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { campaignId: 'c1' },
        include: expect.objectContaining({
          dispatch: { select: { state: true } },
        }),
      }),
    );
    const lines = csv.split('\n');
    expect(lines[0]).toBe(
      'email,sent,opened,clicked,submitted,reported_phishing,firstName,lastName,department,position,reviewStatus,notifiedAt,dispatchState',
    );
    expect(lines[1]).toBe(
      `a@example.org,true,false,false,false,false,"'=1+1","Иванов, Пётр",ИТ,"'+нач",ACTIVE,2026-12-20T10:00:00.000Z,SENT`,
    );
    expect(lines[2]).toBe(',false,false,false,false,false,,,,,UNREVIEWED,,');
  });

  it('employeeDetail исключает мягко удалённые кампании', async () => {
    const prisma: any = {
      employee: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'e1',
          email: 'a@example.org',
          firstName: 'Анна',
          lastName: 'Иванова',
          department: 'Продажи',
          position: 'Менеджер',
          isActive: true,
          source: 'manual',
          sourceId: null,
          customFields: {},
          tags: [],
          importedAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-01-01T00:00:00Z'),
          groups: [],
        }),
      },
      campaignTarget: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new ReportsService(prisma);
    const res = await service.employeeDetail('e1');
    expect(prisma.campaignTarget.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { employeeId: 'e1', campaign: { deletedAt: null } },
      }),
    );
    expect(res.campaigns).toEqual([]);
  });
});

describe('ReportsService.overview — unique submitters vs credential capture (v1.4.1)', () => {
  it('возвращает submittedEmployees из SQL и сохраняет compromised/submitted раздельно', async () => {
    const prisma: any = {
      campaign: {
        count: jest.fn().mockResolvedValue(4),
        findFirst: jest
          .fn()
          .mockResolvedValue({ createdAt: new Date('2026-01-01') }),
      },
      employee: { count: jest.fn().mockResolvedValue(120) },
      group: { count: jest.fn().mockResolvedValue(10) },
      campaignTarget: { count: jest.fn().mockResolvedValue(0) },
      campaignEvent: {
        groupBy: jest.fn().mockResolvedValue([
          { type: 'EMAIL_SENT', _count: 300 },
          { type: 'FORM_SUBMITTED', _count: 42 },
        ]),
      },
      $queryRaw: jest.fn().mockResolvedValue([{ count: 19 }]),
    };
    const service = new ReportsService(prisma);
    const res = await service.overview(
      new Date('2026-12-01T00:00:00.000Z'),
      new Date('2026-12-22T23:59:59.999Z'),
    );
    expect(res.events.submitted).toBe(42);
    expect(res.events.compromised).toBe(0);
    expect(res.events.submittedEmployees).toBe(19);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });
  it('overview, timeline, userStats и groupStats исключают мягко удалённые кампании (v1.4.1)', async () => {
    const prisma: any = {
      campaign: {
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest
          .fn()
          .mockResolvedValue({ createdAt: new Date('2026-01-01') }),
      },
      employee: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
      },
      group: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
      },
      campaignTarget: { count: jest.fn().mockResolvedValue(0) },
      campaignEvent: { groupBy: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const service = new ReportsService(prisma);
    await service.overview(undefined, undefined);
    await service.timeline(undefined, null, null);
    const range = { from: '2026-12-01', to: '2026-12-22' };
    await service.userStats(range);
    await service.groupStats(range);

    expect(prisma.campaign.count).toHaveBeenCalledWith({
      where: { deletedAt: null },
    });
    expect(prisma.campaignEvent.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          campaign: { deletedAt: null },
        }),
      }),
    );
    const sqlCalls = prisma.$queryRaw.mock.calls.map(([q]: any[]) => q.sql);
    expect(sqlCalls.length).toBe(8); // submittedEmployees + timeline + groupStats(3) + userStats(3)
    for (const sql of sqlCalls) {
      expect(sql).toContain('c."deletedAt" IS NULL');
    }
  });

  it('writeCampaignEventsCsv: потоковый keyset-чанкинг по (createdAt, id) отдаёт CSV, идентичный строковой выгрузке', async () => {
    const all = Array.from({ length: 4500 }, (_, i) => ({
      id: `e${String(i).padStart(6, '0')}`,
      campaignId: 'c1',
      type: i % 2 ? 'EMAIL_OPENED' : 'LINK_CLICKED',
      createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, Math.floor(i / 3))), // по 3 одинаковых createdAt
      isSuspiciousAutomated: false,
      ipAddress: '203.0.113.7',
      geoCountry: 'RU',
      geoRegion: null,
      geoCity: 'Москва',
      geoLat: 55.75,
      geoLon: 37.62,
      geoInternal: false,
      target: { employee: { email: `u${i}@example.org` } },
    }));
    const findMany = jest.fn(async ({ where, take }: any) => {
      const out = all.filter((e) => {
        if (!where.OR) return true;
        const [gt, eq] = where.OR;
        return (
          e.createdAt.getTime() > gt.createdAt.gt.getTime() ||
          (e.createdAt.getTime() === eq.createdAt.getTime() && e.id > eq.id.gt)
        );
      });
      out.sort(
        (a, b) =>
          a.createdAt.getTime() - b.createdAt.getTime() ||
          a.id.localeCompare(b.id),
      );
      return out.slice(0, take);
    });
    const prisma: any = { campaignEvent: { findMany } };
    const service = new ReportsService(prisma);
    const actor = {
      id: 'u1',
      email: 'a@example.org',
      role: 'ADMIN',
      permissions: ['secrets:reveal'],
      authType: 'session',
    } as any;

    const expected = await service.exportCampaignEventsCsv('c1', actor);
    const callsBeforeStream = findMany.mock.calls.length;
    const stream = new PassThrough();
    const chunks: Buffer[] = [];
    stream.on('data', (c) => chunks.push(Buffer.from(c)));
    const done = new Promise<string>((resolve) =>
      stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8'))),
    );
    await service.writeCampaignEventsCsv('c1', actor, stream as any);
    const actual = await done;

    expect(actual).toBe(expected);
    expect(findMany.mock.calls.length - callsBeforeStream).toBe(3); // 2000 + 2000 + 500
    expect(actual.split('\n')).toHaveLength(4501); // заголовок + 4500 строк
  });
});
