jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { HealthController, MetricsController } from './health.controller';

describe('HealthController (V12-10)', () => {
  function setup(dbOk: boolean, queueReady: boolean) {
    const prisma: any = {
      $queryRaw: dbOk
        ? jest.fn().mockResolvedValue([{ '?column?': 1 }])
        : jest.fn().mockRejectedValue(new Error('db down')),
    };
    const queue: any = { isReady: () => queueReady };
    const res: any = { status: jest.fn(() => res) };
    return {
      controller: new HealthController(prisma, queue),
      res,
    };
  }

  it('200 и status ok, когда БД и очередь доступны', async () => {
    const { controller, res } = setup(true, true);
    const body = await controller.check(res);
    expect(body).toEqual({
      status: 'ok',
      checks: { app: 'ok', database: 'ok', queue: 'ok' },
    });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('503 и degraded при ошибке БД', async () => {
    const { controller, res } = setup(false, true);
    const body = await controller.check(res);
    expect(body).toEqual({
      status: 'degraded',
      checks: { app: 'ok', database: 'error', queue: 'ok' },
    });
    expect(res.status).toHaveBeenCalledWith(503);
  });

  it('503 и degraded, когда очередь не запущена', async () => {
    const { controller, res } = setup(true, false);
    const body = await controller.check(res);
    expect(body.checks.queue).toBe('error');
    expect(res.status).toHaveBeenCalledWith(503);
  });

  it('MetricsController: формат Prometheus и кэш 15 с (не пересчитывает count на каждый scrape)', async () => {
    const prisma: any = {
      campaign: {
        groupBy: jest
          .fn()
          .mockResolvedValue([{ status: 'RUNNING', _count: { _all: 2 } }]),
      },
      emailDispatch: { groupBy: jest.fn().mockResolvedValue([]) },
      campaignEvent: { count: jest.fn().mockResolvedValue(42) },
      session: { count: jest.fn().mockResolvedValue(3) },
      $queryRaw: jest.fn().mockResolvedValue([{ count: 7n }]),
    };
    const ctrl = new MetricsController(prisma);
    const body1 = await ctrl.metrics();
    const body2 = await ctrl.metrics();
    expect(body1).toBe(body2);
    expect(body1).toContain('hmf_campaign_events_total 42');
    expect(body1).toContain('hmf_queue_jobs_pending 7');
    expect(prisma.campaignEvent.count).toHaveBeenCalledTimes(1);
  });
});
