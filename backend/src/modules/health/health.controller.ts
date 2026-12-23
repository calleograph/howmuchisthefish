import {
  Controller,
  Get,
  Header,
  Headers,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { Public } from '../auth/public.decorator';
import { QueueService } from '../queue/queue.service';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
  ) {}

  // Публичный healthcheck для Docker/установщика; версия и детали наружу не
  // отдаются. При недоступной БД или незапущенной очереди — HTTP 503, чтобы
  // healthcheck и оркестратор считали контейнер unhealthy (V12-10).
  @Public()
  @Get()
  async check(@Res({ passthrough: true }) res: Response) {
    const checks: Record<string, 'ok' | 'error'> = { app: 'ok' };
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      checks.database = 'ok';
    } catch {
      checks.database = 'error';
    }
    checks.queue = this.queue.isReady() ? 'ok' : 'error';
    const healthy = Object.values(checks).every((v) => v === 'ok');
    res.status(healthy ? 200 : 503);
    return { status: healthy ? 'ok' : 'degraded', checks };
  }
}

@ApiTags('health')
@Controller('metrics')
export class MetricsController {
  private cache?: { at: number; body: string };
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async metrics(@Headers('authorization') authorization?: string) {
    const token = process.env.METRICS_TOKEN;
    if (token && authorization !== `Bearer ${token}`) {
      throw new UnauthorizedException('Недействительный токен метрик');
    }
    // Кэш 15 с (интервал scrape Prometheus): не считаем count(*) по всей таблице событий на каждый scrape.
    if (this.cache && Date.now() - this.cache.at < 15_000)
      return this.cache.body;
    const [campaigns, dispatches, events, activeSessions, pendingJobs] =
      await Promise.all([
        this.prisma.campaign.groupBy({
          by: ['status'],
          _count: { _all: true },
        }),
        this.prisma.emailDispatch.groupBy({
          by: ['state'],
          _count: { _all: true },
        }),
        this.prisma.campaignEvent.count(),
        this.prisma.session.count({
          where: { revokedAt: null, expiresAt: { gt: new Date() } },
        }),
        this.prisma.$queryRaw<
          Array<{ count: bigint }>
        >`SELECT count(*)::bigint AS count FROM pgboss.job WHERE state IN ('created', 'retry')`
          .then((rows) => Number(rows[0]?.count ?? 0))
          .catch(() => -1),
      ]);
    const lines: string[] = [
      '# HELP hmf_campaigns_total Кампании по статусам',
      '# TYPE hmf_campaigns_total gauge',
      ...campaigns.map(
        (c) => `hmf_campaigns_total{status="${c.status}"} ${c._count._all}`,
      ),
      '# HELP hmf_dispatches_total Письма по состояниям доставки',
      '# TYPE hmf_dispatches_total gauge',
      ...dispatches.map(
        (d) => `hmf_dispatches_total{state="${d.state}"} ${d._count._all}`,
      ),
      '# HELP hmf_campaign_events_total События трекинга',
      '# TYPE hmf_campaign_events_total counter',
      `hmf_campaign_events_total ${events}`,
      '# HELP hmf_active_sessions Активные refresh-сессии',
      '# TYPE hmf_active_sessions gauge',
      `hmf_active_sessions ${activeSessions}`,
      '# HELP hmf_queue_jobs_pending Задачи pg-boss в ожидании',
      '# TYPE hmf_queue_jobs_pending gauge',
      `hmf_queue_jobs_pending ${pendingJobs}`,
      '',
    ];
    const body = lines.join('\n');
    this.cache = { at: Date.now(), body };
    return body;
  }
}
