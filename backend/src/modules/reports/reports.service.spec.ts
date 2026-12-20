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
