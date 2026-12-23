jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('../../integrations/settings.service', () => ({
  SettingsService: class SettingsService {},
}));
jest.mock('../../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { MaintenanceService } from './maintenance.service';

describe('MaintenanceService.runRetention (V12-10)', () => {
  const storage = mkdtempSync(join(tmpdir(), 'hmf-retention-'));
  afterAll(() => rmSync(storage, { recursive: true, force: true }));

  it('удаляет старые EmailDispatch/ReportJob(+файлы)/LoginAttempt/EmployeeHistory/SyncRun', async () => {
    const reportsDir = join(storage, 'reports');
    mkdirSync(reportsDir, { recursive: true });
    const reportFile = join(reportsDir, 'old.csv');
    writeFileSync(reportFile, 'x');
    const outsideFile = join(storage, 'keep.txt');
    writeFileSync(outsideFile, 'keep');

    const deleteMany = () => jest.fn().mockResolvedValue({ count: 2 });
    const prisma: any = {
      capturedCredential: { deleteMany: deleteMany() },
      campaignEvent: { deleteMany: deleteMany() },
      auditLog: { deleteMany: deleteMany() },
      session: { deleteMany: deleteMany() },
      passwordResetToken: { deleteMany: deleteMany() },
      usedSubmitNonce: { deleteMany: deleteMany() },
      webhookDelivery: { deleteMany: deleteMany() },
      emailDispatch: { deleteMany: deleteMany() },
      reportJob: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { filePath: 'reports/old.csv' },
            { filePath: '../keep.txt' },
            { filePath: null },
          ]),
        deleteMany: deleteMany(),
      },
      loginAttempt: { deleteMany: deleteMany() },
      employeeHistory: { deleteMany: deleteMany() },
      syncRun: { deleteMany: deleteMany() },
    };
    const settings: any = {
      getRetention: jest.fn().mockResolvedValue({
        eventsDays: 365,
        auditDays: 365,
        credentialsDays: 30,
      }),
    };
    const config: any = { get: () => storage };
    prisma.$executeRawUnsafe = jest.fn(async () => 2);
    const service = new MaintenanceService(prisma, settings, config);

    const result = await service.runRetention(new Date());
    expect(result.dispatches).toBe(2);
    expect(result.reportJobs).toBe(2);
    expect(result.loginAttempts).toBe(2);
    expect(result.employeeHistory).toBe(2);
    expect(result.syncRuns).toBe(2);
    expect(prisma.$executeRawUnsafe).toHaveBeenCalled();
    const sqls = prisma.$executeRawUnsafe.mock.calls.map((c: any) => c[0]);
    for (const tbl of [
      'email_dispatches',
      'report_jobs',
      'login_attempts',
      'employee_history',
      'sync_runs',
    ]) {
      expect(sqls.some((q: string) => q.includes(`FROM "${tbl}"`))).toBe(true);
    }
    expect(existsSync(reportFile)).toBe(false);
    expect(existsSync(outsideFile)).toBe(true);
  });

  it('батчирование: продолжает удаление пачками, пока пачка равна 5000, и суммирует количество', async () => {
    const prisma: any = {
      reportJob: { findMany: jest.fn().mockResolvedValue([]) },
      $executeRawUnsafe: jest
        .fn()
        .mockResolvedValueOnce(5000)
        .mockResolvedValueOnce(120)
        .mockResolvedValue(0),
    };
    const settings: any = {
      getRetention: jest.fn().mockResolvedValue({
        eventsDays: 30,
        auditDays: 30,
        credentialsDays: 30,
      }),
    };
    const config: any = { get: () => '/tmp/hmf-retention-test-none' };
    const service = new MaintenanceService(prisma, settings, config);
    const res = await service.runRetention(new Date('2026-12-23T00:00:00Z'));
    expect(res.credentials).toBe(5120);
    expect(prisma.$executeRawUnsafe.mock.calls[0][0]).toContain(
      '"captured_credentials"',
    );
    expect(prisma.$executeRawUnsafe.mock.calls[1][0]).toContain(
      '"captured_credentials"',
    );
    expect(prisma.$executeRawUnsafe.mock.calls[2][0]).toContain(
      '"campaign_events"',
    );
  });
});
