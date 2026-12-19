import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

const MAX_FAILURES_PER_EMAIL = 5;
const MAX_FAILURES_PER_IP = 50;
const WINDOW_MS = 5 * 60 * 1000;
const RETENTION_MS = 24 * 60 * 60 * 1000;

/**
 * Защита от перебора учётных записей (ADR-0011): попытки входа хранятся в
 * PostgreSQL (`login_attempts`), поэтому блокировка переживает перезапуск
 * backend и работает при нескольких инстансах. После 5 неудач по email или
 * 50 неудач с одного IP за 5 минут — 429 до истечения окна.
 */
@Injectable()
export class LoginThrottleService {
  constructor(private readonly prisma: PrismaService) {}

  async assertNotLocked(email: string, ip?: string | null) {
    const normalized = email.trim().toLowerCase();
    const now = Date.now();
    const windowStart = new Date(now - WINDOW_MS);

    const [emailFailures, ipFailures] = await Promise.all([
      this.countFailures({ email: normalized }, windowStart),
      ip
        ? this.countFailures({ ip }, windowStart)
        : Promise.resolve({ count: 0, oldest: null as Date | null }),
    ]);

    let overflow = false;
    let oldestFailure: Date | null = null;
    if (emailFailures.count >= MAX_FAILURES_PER_EMAIL) {
      overflow = true;
      oldestFailure = emailFailures.oldest ?? new Date(now);
    } else if (ipFailures.count >= MAX_FAILURES_PER_IP) {
      overflow = true;
      oldestFailure = ipFailures.oldest ?? new Date(now);
    }
    if (!overflow) return;

    const lockedUntil = (oldestFailure?.getTime() ?? now) + WINDOW_MS;
    const secondsLeft = Math.max(1, Math.ceil((lockedUntil - now) / 1000));
    throw new HttpException(
      `Слишком много неудачных попыток входа. Повторите через ${secondsLeft} секунд.`,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private async countFailures(
    where: { email?: string; ip?: string },
    since: Date,
  ): Promise<{ count: number; oldest: Date | null }> {
    const failures = await this.prisma.loginAttempt.findMany({
      where: { ...where, success: false, createdAt: { gte: since } },
      select: { createdAt: true },
      orderBy: { createdAt: 'asc' },
      take: where.email ? MAX_FAILURES_PER_EMAIL : MAX_FAILURES_PER_IP,
    });
    return {
      count: failures.length,
      oldest: failures[0]?.createdAt ?? null,
    };
  }

  async recordFailure(email: string, ip?: string | null) {
    const normalized = email.trim().toLowerCase();
    await this.prisma.loginAttempt.create({
      data: { email: normalized, ip: ip ?? null, success: false },
    });
    // Лёгкая очистка старых записей (не чаще, чем нужно): удаляем старше суток.
    if (Math.random() < 0.05) {
      await this.prisma.loginAttempt
        .deleteMany({
          where: { createdAt: { lt: new Date(Date.now() - RETENTION_MS) } },
        })
        .catch(() => undefined);
    }
  }

  async recordSuccess(email: string, ip?: string | null) {
    const normalized = email.trim().toLowerCase();
    await this.prisma.loginAttempt.create({
      data: { email: normalized, ip: ip ?? null, success: true },
    });
    // Успешный вход сбрасывает счётчик неудач по email (история остаётся).
    await this.prisma.loginAttempt
      .deleteMany({ where: { email: normalized, success: false } })
      .catch(() => undefined);
  }
}
