import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { CampaignsService } from './campaigns.service';
import { MaintenanceService } from '../admin/maintenance/maintenance.service';
import { MailerQueueService } from '../mailer/mailer-queue.service';

export const SCHEDULER_INTERVAL_MS = 30_000;
const RETENTION_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Фоновый планировщик (ADR-0005): запуск SCHEDULED-кампаний, материализация
 * follow-up, retention-очистка раз в час. Один тик — CampaignsService.tick().
 */
@Injectable()
export class CampaignSchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CampaignSchedulerService.name);
  private timer?: NodeJS.Timeout;
  private lastRetentionAt = 0;

  constructor(
    private readonly campaigns: CampaignsService,
    private readonly maintenance: MaintenanceService,
    private readonly mailerQueue: MailerQueueService,
  ) {}

  onModuleInit() {
    if (process.env.SCHEDULER_DISABLED === 'true') return;
    const interval =
      Number(process.env.SCHEDULER_INTERVAL_MS) || SCHEDULER_INTERVAL_MS;
    this.timer = setInterval(() => void this.runOnce(), interval);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(now = new Date()) {
    try {
      await this.campaigns.tick(now);
      await this.mailerQueue.reconcileStaleDispatches(now);
      if (now.getTime() - this.lastRetentionAt > RETENTION_INTERVAL_MS) {
        this.lastRetentionAt = now.getTime();
        await this.maintenance.runRetention();
      }
    } catch (err) {
      this.logger.error(`Ошибка планировщика: ${(err as Error).message}`);
    }
  }
}
