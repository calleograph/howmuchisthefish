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
  const prevStart = new Date('2026-10-31T00:00:00.000Z').getTime();

  const incident = (
    targetId: string,
    campaignId: string,
    employeeId: string | null,
    type = 'LINK_CLICKED',
  ) => ({
    type,
    targetId,
    campaignId,
    target: { employeeId },
  });

  describe('group-stats', () => {
    let prisma: any;
    let service: ReportsService;
    const currentEvents = [
      incident('t1', 'c1', 'e1', 'LINK_CLICKED'),
      incident('t1', 'c1', 'e1', 'FORM_SUBMITTED'),
      incident('t2', 'c1', 'e2', 'FORM_SUBMITTED'),
      incident('t3', 'c1', 'e3', 'LINK_CLICKED'),
      incident('t4', 'c2', 'e4', 'LINK_CLICKED'),
      incident('t5', 'c2', null, 'LINK_CLICKED'),
    ];
    const previousEvents = [
      incident('t1', 'c1', 'e1', 'LINK_CLICKED'),
      incident('t4', 'c2', 'e4', 'LINK_CLICKED'),
    ];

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
        campaignEvent: {
          findMany: jest.fn().mockImplementation(({ where }: any) => {
            const gte = where?.createdAt?.gte?.getTime?.();
            return Promise.resolve(
              gte === prevStart ? previousEvents : currentEvents,
            );
          }),
        },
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
    const currentEvents = [
      {
        type: 'EMAIL_SENT',
        targetId: 't1',
        campaignId: 'c1',
        target: { employeeId: 'e1' },
      },
      {
        type: 'EMAIL_OPENED',
        targetId: 't1',
        campaignId: 'c1',
        target: { employeeId: 'e1' },
      },
      {
        type: 'LINK_CLICKED',
        targetId: 't1',
        campaignId: 'c1',
        target: { employeeId: 'e1' },
      },
      {
        type: 'FORM_SUBMITTED',
        targetId: 't1',
        campaignId: 'c1',
        target: { employeeId: 'e1' },
      },
      {
        type: 'EMAIL_SENT',
        targetId: 't2',
        campaignId: 'c2',
        target: { employeeId: 'e1' },
      },
      {
        type: 'LINK_CLICKED',
        targetId: 't2',
        campaignId: 'c2',
        target: { employeeId: 'e1' },
      },
      {
        type: 'EMAIL_SENT',
        targetId: 't3',
        campaignId: 'c1',
        target: { employeeId: 'e2' },
      },
      {
        type: 'REPORTED_PHISHING',
        targetId: 't3',
        campaignId: 'c1',
        target: { employeeId: 'e2' },
      },
      {
        type: 'LINK_CLICKED',
        targetId: 't3',
        campaignId: 'c1',
        target: { employeeId: 'e2' },
      },
      {
        type: 'LINK_CLICKED',
        targetId: 't9',
        campaignId: 'c3',
        target: { employeeId: null },
      },
    ];
    const previousEvents = [
      {
        type: 'LINK_CLICKED',
        targetId: 't1',
        campaignId: 'c1',
        target: { employeeId: 'e1' },
      },
    ];

    beforeEach(() => {
      prisma = {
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
              groups: [{ group: { name: 'G1' } }],
            },
            {
              id: 'e2',
              email: 'b@example.org',
              firstName: 'Борис',
              lastName: 'Петров',
              department: 'ИТ',
              position: 'Инженер',
              isActive: true,
              groups: [],
            },
            {
              id: 'e3',
              email: 'c@example.org',
              firstName: 'Вера',
              lastName: 'Сидорова',
              department: null,
              position: null,
              isActive: false,
              groups: [],
            },
          ]),
        },
        campaignEvent: {
          findMany: jest.fn().mockImplementation(({ where }: any) => {
            const gte = where?.createdAt?.gte?.getTime?.();
            return Promise.resolve(
              gte === prevStart ? previousEvents : currentEvents,
            );
          }),
        },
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
});
