jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { HealthController } from './health.controller';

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
});
