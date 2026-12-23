jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));

import { HttpException } from '@nestjs/common';
import { LoginThrottleService } from './login-throttle.service';

describe('LoginThrottleService (DB-backed)', () => {
  let attempts: Array<{
    email: string;
    ip: string | null;
    success: boolean;
    createdAt: Date;
  }>;
  let prisma: any;
  let service: LoginThrottleService;

  beforeEach(() => {
    attempts = [];
    prisma = {
      loginAttempt: {
        findMany: jest.fn(async ({ where }: any) => {
          const take = where.email ? 5 : 50;
          return attempts
            .filter(
              (a) =>
                (where.email === undefined || a.email === where.email) &&
                (where.ip === undefined || a.ip === where.ip) &&
                a.success === where.success &&
                a.createdAt >= where.createdAt.gte,
            )
            .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
            .slice(0, take);
        }),
        create: jest.fn(async ({ data }: any) => {
          attempts.push({ ...data, createdAt: new Date() });
          return data;
        }),
        deleteMany: jest.fn(async ({ where }: any) => {
          const before = attempts.length;
          attempts = attempts.filter((a) => {
            if (where.createdAt?.lt) return a.createdAt >= where.createdAt.lt;
            if (where.email && a.email !== where.email) return true;
            if (where.success !== undefined && a.success !== where.success)
              return true;
            return false;
          });
          return { count: before - attempts.length };
        }),
      },
      $queryRaw: jest.fn(async () => []),
      $executeRaw: jest.fn(async () => 1),
    };
    // Моделируем сериализацию advisory lock в PostgreSQL (one tx at a time).
    let txChain: Promise<unknown> = Promise.resolve();
    prisma.$transaction = jest.fn((cb: (tx: unknown) => unknown) => {
      const next = txChain.then(() => cb(prisma));
      txChain = next.catch(() => undefined);
      return next;
    });
    service = new LoginThrottleService(prisma);
  });

  it('блокирует после 5 неудач по email и разблокирует после успешного входа', async () => {
    for (let i = 0; i < 5; i++) {
      await service.recordFailure('User@Example.org', '10.0.0.1');
    }
    await expect(
      service.assertNotLocked('user@example.org', '10.0.0.1'),
    ).rejects.toBeInstanceOf(HttpException);
    await expect(
      service.assertNotLocked('other@example.org', '10.0.0.1'),
    ).resolves.toBeUndefined();
    // успешный вход сбрасывает счётчик неудач по email
    await service.recordSuccess('user@example.org', '10.0.0.1');
    await expect(
      service.assertNotLocked('user@example.org', '10.0.0.1'),
    ).resolves.toBeUndefined();
  });

  it('блокирует IP после 50 неудач за окно (распределённый перебор)', async () => {
    for (let i = 0; i < 50; i++) {
      await service.recordFailure(`victim${i}@example.org`, '203.0.113.5');
    }
    await expect(
      service.assertNotLocked('new@example.org', '203.0.113.5'),
    ).rejects.toBeInstanceOf(HttpException);
    await expect(
      service.assertNotLocked('new@example.org', '203.0.113.6'),
    ).resolves.toBeUndefined();
  });

  it('старые неудачи вне 5-минутного окна не блокируют', async () => {
    for (let i = 0; i < 5; i++)
      await service.recordFailure('old@example.org', null);
    for (const a of attempts)
      a.createdAt = new Date(Date.now() - 10 * 60 * 1000);
    await expect(
      service.assertNotLocked('old@example.org', null),
    ).resolves.toBeUndefined();
  });

  it('reserveAttempt: пачка из 20 параллельных запросов не обходит лимит 5 (5 проходят, 15 → 429)', async () => {
    const res = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        service.reserveAttempt('User@Example.org', '10.0.0.1'),
      ),
    );
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    const rejected = res.filter(
      (r) => r.status === 'rejected',
    ) as PromiseRejectedResult[];
    expect(rejected).toHaveLength(15);
    for (const r of rejected) expect(r.reason).toBeInstanceOf(HttpException);
    expect(attempts.filter((a) => !a.success)).toHaveLength(5);
  });

  it('reserveAttempt: после успешного входа счётчик email сбрасывается', async () => {
    for (let i = 0; i < 4; i++)
      await service.reserveAttempt('user@example.org', '10.0.0.2');
    await service.recordSuccess('user@example.org', '10.0.0.2');
    for (let i = 0; i < 5; i++)
      await service.reserveAttempt('user@example.org', '10.0.0.2');
    await expect(
      service.reserveAttempt('user@example.org', '10.0.0.2'),
    ).rejects.toBeInstanceOf(HttpException);
  });

  it('reserveAttempt: параллельная атака с разных email на один IP ограничена 50', async () => {
    const res = await Promise.allSettled(
      Array.from({ length: 55 }, (_, i) =>
        service.reserveAttempt(`u${i}@example.org`, '203.0.113.9'),
      ),
    );
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(50);
    expect(res.filter((r) => r.status === 'rejected')).toHaveLength(5);
  });
});
