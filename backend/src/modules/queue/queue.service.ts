import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PgBoss } from 'pg-boss';

export type QueueJob<T = unknown> = {
  id: string;
  data: T;
  retryCount?: number;
};

/**
 * Единая обёртка над pg-boss (ADR-0001): очередь поверх PostgreSQL, без Redis.
 * Один экземпляр PgBoss на процесс; очереди регистрируются в onModuleInit
 * модулей-потребителей через createQueue/work. Если QUEUE_DISABLED=true или
 * нет DATABASE_URL (unit-тесты), вызовы становятся безопасными no-op.
 */
@Injectable()
export class QueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(QueueService.name);
  private boss?: PgBoss;
  private initPromise!: Promise<void>;
  private handlers: Array<{
    name: string;
    handler: (jobs: QueueJob[]) => Promise<void>;
  }> = [];

  constructor(private readonly config: ConfigService) {}

  onModuleInit() {
    this.initPromise = this.init();
    return this.initPromise;
  }

  private async init() {
    if (this.config.get<string>('QUEUE_DISABLED') === 'true') return;
    const url = this.config.get<string>('DATABASE_URL');
    if (!url) return;
    const boss = new PgBoss(url);
    boss.on('error', (err) => this.logger.error('pg-boss error', err));
    await boss.start();
    this.boss = boss;
    for (const { name, handler } of this.handlers) {
      await boss.work(name, handler as never);
    }
  }

  async onModuleDestroy() {
    await this.initPromise?.catch(() => undefined);
    await this.boss?.stop({ graceful: true });
  }

  private async ready(): Promise<PgBoss | undefined> {
    if (this.initPromise) await this.initPromise.catch(() => undefined);
    return this.boss;
  }

  async createQueue(name: string, options: Record<string, unknown> = {}) {
    const boss = await this.ready();
    if (!boss) return;
    await boss.createQueue(name, options as never);
  }

  async send<T>(
    name: string,
    data: T,
    options: Record<string, unknown> = {},
  ): Promise<string | null> {
    const boss = await this.ready();
    if (!boss) return null;
    return boss.send(name, data as never, options as never);
  }

  /** Пакетная вставка задач одним SQL-запросом (pg-boss insert) — без N round-trip'ов send(). */
  async insert(
    name: string,
    jobs: Array<Record<string, unknown>>,
  ): Promise<string[] | null> {
    if (jobs.length === 0) return [];
    const boss = await this.ready();
    if (!boss) return null;
    return (await boss.insert(name, jobs as never)) as unknown as
      string[] | null;
  }

  /** Регистрирует обработчик; если PgBoss ещё не стартовал — зарегистрируется при старте. */
  async work<T>(name: string, handler: (jobs: QueueJob<T>[]) => Promise<void>) {
    this.handlers.push({ name, handler: handler as never });
    const boss = await this.ready();
    if (boss) await boss.work(name, handler as never);
  }

  isReady(): boolean {
    return !!this.boss;
  }
}
