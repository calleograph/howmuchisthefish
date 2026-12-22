jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { ReportDataService } from './report-data.service';

describe('ReportDataService — buildCampaigns фильтры (V12-11)', () => {
  it('status=FINISHED и период по finishedAt', async () => {
    const prisma: any = {
      campaign: {
        findMany: jest.fn().mockResolvedValue([
          {
            name: 'Кампания 1',
            status: 'FINISHED',
            createdAt: new Date('2026-11-01T00:00:00Z'),
            _count: { targets: 3, events: 5 },
          },
        ]),
      },
    };
    const service = new ReportDataService(prisma);
    const table = await service.build('campaigns', {
      status: 'FINISHED',
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(prisma.campaign.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: 'FINISHED',
          finishedAt: {
            gte: new Date('2026-12-01T00:00:00.000Z'),
            lte: new Date('2026-12-31T23:59:59.999Z'),
          },
        },
      }),
    );
    expect(table.rows).toEqual([
      ['Кампания 1', 'FINISHED', 3, 5, '2026-11-01T00:00:00.000Z'],
    ]);
  });

  it('без фильтров — where не задан, невалидный статус/период → 400', async () => {
    const prisma: any = {
      campaign: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new ReportDataService(prisma);
    await service.build('campaigns', {});
    expect(prisma.campaign.findMany.mock.calls[0][0].where).toBeUndefined();
    await expect(
      service.build('campaigns', { status: 'UNKNOWN' }),
    ).rejects.toThrow('статус');
    await expect(
      service.build('campaigns', { from: 'bad-date' }),
    ).rejects.toThrow('дата');
  });
});

describe('ReportDataService — buildAuditLog (v1.4: фильтры и маска IP)', () => {
  it('применяет action/from/to и всегда маскирует IP в отчёте', async () => {
    const prisma: any = {
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            action: 'auth.login',
            entityType: 'User',
            entityId: 'u1',
            userId: 'u1',
            ipAddress: '203.0.113.5',
            createdAt: new Date('2026-12-01T10:00:00.000Z'),
          },
          {
            action: 'auth.login',
            entityType: 'User',
            entityId: null,
            userId: null,
            ipAddress: null,
            createdAt: new Date('2026-12-01T09:00:00.000Z'),
          },
        ]),
      },
    };
    const service = new ReportDataService(prisma);
    const table = await service.build('audit-log', {
      action: ' auth.login ',
      from: '2026-12-01',
      to: '2026-12-02',
    });
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          action: { contains: 'auth.login' },
          createdAt: {
            gte: new Date('2026-12-01T00:00:00.000Z'),
            lte: new Date('2026-12-02T23:59:59.999Z'),
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    );
    expect(table.rows[0][4]).toBe('203.0.113.x');
    expect(table.rows[1][4]).toBe('');
  });

  it('поддерживает прежний since, пустые фильтры и отклоняет невалидную дату', async () => {
    const prisma: any = {
      auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new ReportDataService(prisma);
    await service.build('audit-log', {});
    expect(prisma.auditLog.findMany.mock.calls[0][0].where).toBeUndefined();
    await service.build('audit-log', { since: '2026-12-01T00:00:00.000Z' });
    expect(prisma.auditLog.findMany.mock.calls[1][0].where).toEqual({
      createdAt: { gte: new Date('2026-12-01T00:00:00.000Z') },
    });
    await expect(
      service.build('audit-log', { from: 'bad-date' }),
    ).rejects.toThrow('Некорректная дата');
  });
});
