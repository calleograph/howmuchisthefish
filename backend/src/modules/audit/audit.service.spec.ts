jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AuditService, maskAuditIp } from './audit.service';

describe('AuditService: маскирование IP для ролей без secrets:reveal', () => {
  function setup() {
    const row = {
      id: 'a1',
      createdAt: new Date('2026-01-01T00:00:00Z'),
      action: 'auth.login',
      entityType: 'User',
      entityId: 'u1',
      ipAddress: '127.0.0.1',
      metadata: { x: 1 },
      user: { email: 'admin@example.org' },
    };
    const prisma: any = {
      auditLog: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValue([row]),
      },
      $transaction: jest.fn(async (ops: Promise<unknown>[]) =>
        Promise.all(ops),
      ),
    };
    return { service: new AuditService(prisma), prisma };
  }

  it('list: maskIp=true скрывает последний октет, false — отдаёт полный IP', async () => {
    const { service } = setup();
    const masked = await service.list({}, { maskIp: true });
    expect(masked.rows[0].ipAddress).toBe('127.0.0.x');
    const full = await service.list({}, { maskIp: false });
    expect(full.rows[0].ipAddress).toBe('127.0.0.1');
  });

  it('exportCsv: для AUDITOR без полного IP, для ADMIN — полный', async () => {
    const { service } = setup();
    const maskedCsv = await service.exportCsv({}, { maskIp: true });
    expect(maskedCsv).toContain('127.0.0.x');
    expect(maskedCsv).not.toContain('127.0.0.1');
    const fullCsv = await service.exportCsv({}, { maskIp: false });
    expect(fullCsv).toContain('127.0.0.1');
  });
});

describe('maskAuditIp', () => {
  it('маскирует IPv4, IPv4-mapped IPv6 (dotted и hex) и IPv6', () => {
    expect(maskAuditIp('203.0.113.5')).toBe('203.0.113.x');
    expect(maskAuditIp('::ffff:127.0.0.1')).toBe('::ffff:127.0.0.x');
    expect(maskAuditIp('::ffff:7f00:1')).toBe('::ffff:127.0.0.x');
    expect(maskAuditIp('2001:db8:1::5')).toBe('2001:db8:x');
    expect(maskAuditIp(null)).toBeNull();
  });
});
