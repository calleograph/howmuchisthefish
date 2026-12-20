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
