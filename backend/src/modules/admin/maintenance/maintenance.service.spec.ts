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
    const service = new MaintenanceService(prisma, settings, config);

    const result = await service.runRetention(new Date());
    expect(result.dispatches).toBe(2);
    expect(result.reportJobs).toBe(2);
    expect(result.loginAttempts).toBe(2);
    expect(result.employeeHistory).toBe(2);
    expect(result.syncRuns).toBe(2);
    expect(prisma.emailDispatch.deleteMany).toHaveBeenCalled();
    expect(prisma.reportJob.deleteMany).toHaveBeenCalled();
    expect(prisma.loginAttempt.deleteMany).toHaveBeenCalled();
    expect(prisma.employeeHistory.deleteMany).toHaveBeenCalled();
    expect(prisma.syncRun.deleteMany).toHaveBeenCalled();
    expect(existsSync(reportFile)).toBe(false);
    expect(existsSync(outsideFile)).toBe(true);
  });
});
