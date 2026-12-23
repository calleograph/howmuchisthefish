import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { unlink } from 'fs/promises';
import { resolve, sep } from 'path';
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

    // Порционное удаление пачками по 5000 строк: не держит долгие блокировки на миллионах строк и не раздувает WAL.
    const credentials = await this.deleteBatched(
      'DELETE FROM "captured_credentials" WHERE ctid IN (SELECT ctid FROM "captured_credentials" WHERE "createdAt" < $1 LIMIT 5000)',
      credCutoff,
    );

    const events = await this.deleteBatched(
      'DELETE FROM "campaign_events" WHERE ctid IN (SELECT ctid FROM "campaign_events" WHERE "createdAt" < $1 LIMIT 5000)',
      eventsCutoff,
    );

    const auditLogs = await this.deleteBatched(
      'DELETE FROM "audit_logs" WHERE ctid IN (SELECT ctid FROM "audit_logs" WHERE "createdAt" < $1 LIMIT 5000)',
      auditCutoff,
    );

    const sessions = await this.deleteBatched(
      'DELETE FROM "sessions" WHERE ctid IN (SELECT ctid FROM "sessions" WHERE ("expiresAt" < $1 OR ("revokedAt" IS NOT NULL AND "revokedAt" < $2)) LIMIT 5000)',
      now,
      staleSession,
    );

    const resetTokens = await this.deleteBatched(
      'DELETE FROM "password_reset_tokens" WHERE ctid IN (SELECT ctid FROM "password_reset_tokens" WHERE ("expiresAt" < $1 OR ("usedAt" IS NOT NULL AND "usedAt" < $2)) LIMIT 5000)',
      now,
      staleSession,
    );

    const nonces = await this.deleteBatched(
      'DELETE FROM "used_submit_nonces" WHERE ctid IN (SELECT ctid FROM "used_submit_nonces" WHERE "expiresAt" < $1 LIMIT 5000)',
      now,
    );

    const webhookDeliveries = await this.deleteBatched(
      'DELETE FROM "webhook_deliveries" WHERE ctid IN (SELECT ctid FROM "webhook_deliveries" WHERE "createdAt" < $1 LIMIT 5000)',
      staleWebhook,
    );

    const dispatches = await this.deleteBatched(
      'DELETE FROM "email_dispatches" WHERE ctid IN (SELECT ctid FROM "email_dispatches" WHERE "createdAt" < $1 LIMIT 5000)',
      auditCutoff,
    );

    const reportJobs = await this.deleteBatched(
      'DELETE FROM "report_jobs" WHERE ctid IN (SELECT ctid FROM "report_jobs" WHERE "createdAt" < $1 LIMIT 5000)',
      auditCutoff,
    );

    const loginAttempts = await this.deleteBatched(
      'DELETE FROM "login_attempts" WHERE ctid IN (SELECT ctid FROM "login_attempts" WHERE "createdAt" < $1 LIMIT 5000)',
      staleSession,
    );

    const employeeHistory = await this.deleteBatched(
      'DELETE FROM "employee_history" WHERE ctid IN (SELECT ctid FROM "employee_history" WHERE "createdAt" < $1 LIMIT 5000)',
      auditCutoff,
    );

    const syncRuns = await this.deleteBatched(
      'DELETE FROM "sync_runs" WHERE ctid IN (SELECT ctid FROM "sync_runs" WHERE "startedAt" < $1 LIMIT 5000)',
      auditCutoff,
    );

    const result: RetentionResult = {
      credentials: credentials,
      events: events,
      auditLogs: auditLogs,
      sessions: sessions,
      resetTokens: resetTokens,
      nonces: nonces,
      webhookDeliveries: webhookDeliveries,
      dispatches: dispatches,
      reportJobs: reportJobs,
      loginAttempts: loginAttempts,
      employeeHistory: employeeHistory,
      syncRuns: syncRuns,
    };
    if (Object.values(result).some((n) => n > 0)) {
      this.logger.log(`Retention cleanup: ${JSON.stringify(result)}`);
    }
    return result;
  }

  /** Удаляет строки порциями по 5000; SQL — только внутренние литералы с параметрами $1/$2. */
  private async deleteBatched(sql: string, ...params: Date[]): Promise<number> {
    let total = 0;
    for (let i = 0; i < 100_000; i++) {
      const n = await this.prisma.$executeRawUnsafe(sql, ...params);
      total += n;
      if (n < 5000) break;
    }
    return total;
  }
}
