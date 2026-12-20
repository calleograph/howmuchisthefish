import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { unlink } from 'fs/promises';
import { join, resolve, sep } from 'path';
import { PrismaService } from '../../../prisma/prisma.service';
import { SettingsService } from '../../integrations/settings.service';
import { PurgeTarget } from './dto/purge-old-records.dto';

export interface RetentionResult {
  credentials: number;
  events: number;
  auditLogs: number;
  sessions: number;
  resetTokens: number;
  nonces: number;
  webhookDeliveries: number;
  dispatches: number;
  reportJobs: number;
  loginAttempts: number;
  employeeHistory: number;
  syncRuns: number;
}

@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger(MaintenanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly config: ConfigService,
  ) {}

  private cutoffDate(olderThanDays: number): Date {
    return new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
  }

  async countOldRecords(
    target: PurgeTarget,
    olderThanDays: number,
  ): Promise<number> {
    const cutoff = this.cutoffDate(olderThanDays);
    if (target === 'audit_logs') {
      return this.prisma.auditLog.count({
        where: { createdAt: { lt: cutoff } },
      });
    }
    return this.prisma.campaignEvent.count({
      where: { createdAt: { lt: cutoff } },
    });
  }

  async purgeOldRecords(
    target: PurgeTarget,
    olderThanDays: number,
  ): Promise<{ deleted: number }> {
    const cutoff = this.cutoffDate(olderThanDays);
    if (target === 'audit_logs') {
      const result = await this.prisma.auditLog.deleteMany({
        where: { createdAt: { lt: cutoff } },
      });
      return { deleted: result.count };
    }
    const result = await this.prisma.campaignEvent.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
    return { deleted: result.count };
  }

  /** Автоматическая retention-очистка по настройкам `retention` (вызывается планировщиком). */
  async runRetention(now = new Date()): Promise<RetentionResult> {
    const retention = await this.settings.getRetention();
    const credCutoff = new Date(
      now.getTime() - retention.credentialsDays * 24 * 3600 * 1000,
    );
    const eventsCutoff = new Date(
      now.getTime() - retention.eventsDays * 24 * 3600 * 1000,
    );
    const auditCutoff = new Date(
      now.getTime() - retention.auditDays * 24 * 3600 * 1000,
    );
    const staleSession = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
    const staleWebhook = new Date(now.getTime() - 90 * 24 * 3600 * 1000);

    // Файлы старых фоновых отчётов удаляем до записей; путь проверяем, чтобы
    // не выйти за STORAGE_ROOT/reports.
    const storageRoot = resolve(
      this.config.get<string>('STORAGE_ROOT', '/data/storage'),
    );
    const reportsDir = resolve(storageRoot, 'reports');
    const oldReportJobs = await this.prisma.reportJob.findMany({
      where: { createdAt: { lt: auditCutoff } },
      select: { filePath: true },
    });
    for (const job of oldReportJobs) {
      if (!job.filePath) continue;
      const target = resolve(storageRoot, job.filePath);
      if (!target.startsWith(reportsDir + sep)) continue;
      await unlink(target).catch(() => undefined);
    }

    const credentials = await this.prisma.capturedCredential.deleteMany({
      where: { createdAt: { lt: credCutoff } },
    });
    const events = await this.prisma.campaignEvent.deleteMany({
      where: { createdAt: { lt: eventsCutoff } },
    });
    const auditLogs = await this.prisma.auditLog.deleteMany({
      where: { createdAt: { lt: auditCutoff } },
    });
    const sessions = await this.prisma.session.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: now } },
          { revokedAt: { not: null, lt: staleSession } },
        ],
      },
    });
    const resetTokens = await this.prisma.passwordResetToken.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: now } },
          { usedAt: { not: null, lt: staleSession } },
        ],
      },
    });
    const nonces = await this.prisma.usedSubmitNonce.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    const webhookDeliveries = await this.prisma.webhookDelivery.deleteMany({
      where: { createdAt: { lt: staleWebhook } },
    });
    const dispatches = await this.prisma.emailDispatch.deleteMany({
      where: { createdAt: { lt: auditCutoff } },
    });
    const reportJobs = await this.prisma.reportJob.deleteMany({
      where: { createdAt: { lt: auditCutoff } },
    });
    const loginAttempts = await this.prisma.loginAttempt.deleteMany({
      where: { createdAt: { lt: staleSession } },
    });
    const employeeHistory = await this.prisma.employeeHistory.deleteMany({
      where: { createdAt: { lt: auditCutoff } },
    });
    const syncRuns = await this.prisma.syncRun.deleteMany({
      where: { startedAt: { lt: auditCutoff } },
    });

    const result: RetentionResult = {
      credentials: credentials.count,
      events: events.count,
      auditLogs: auditLogs.count,
      sessions: sessions.count,
      resetTokens: resetTokens.count,
      nonces: nonces.count,
      webhookDeliveries: webhookDeliveries.count,
      dispatches: dispatches.count,
      reportJobs: reportJobs.count,
      loginAttempts: loginAttempts.count,
      employeeHistory: employeeHistory.count,
      syncRuns: syncRuns.count,
    };
    if (Object.values(result).some((n) => n > 0)) {
      this.logger.log(`Retention cleanup: ${JSON.stringify(result)}`);
    }
    return result;
  }
}
