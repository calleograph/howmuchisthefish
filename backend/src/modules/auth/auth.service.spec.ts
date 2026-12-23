jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('qrcode', () => ({
  toDataURL: jest.fn(async () => 'data:image/png;base64,stub'),
}));
jest.mock('bcrypt', () => ({
  hash: jest.fn(async (v: string) => `h:${v}`),
  compare: jest.fn(async (v: string, h: string) => h === `h:${v}`),
}));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('@nestjs/jwt', () => ({
  JwtService: class JwtService {
    async signAsync(payload: any, options?: any) {
      return `jwt.${Buffer.from(JSON.stringify({ payload, options })).toString('base64url')}`;
    }
    async verifyAsync(token: string) {
      if (!token.startsWith('jwt.')) throw new Error('bad token');
      return JSON.parse(Buffer.from(token.slice(4), 'base64url').toString())
        .payload;
    }
  },
}));
jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({
    sendMail: jest.fn(async () => ({ messageId: 'm1' })),
  })),
}));
jest.mock('../smtp/smtp-config.service', () => ({
  SmtpConfigService: class SmtpConfigService {},
}));

import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'crypto';
import { AuthService } from './auth.service';
import * as nodemailer from 'nodemailer';
import { generateTotp, generateTotpSecret } from './totp';

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

describe('AuthService — сессии, TOTP, сброс пароля, API-токены', () => {
  let prisma: any;
  let auth: AuthService;
  let crypto: any;
  let config: any;
  let users: any[];
  let sessions: any[];
  let resetTokens: any[];
  let apiTokens: any[];
  let auditLogs: any[];
  let seq = 0;

  beforeEach(() => {
    seq = 0;
    users = [
      {
        id: 'u1',
        email: 'admin@example.org',
        passwordHash: 'h:CorrectHorse42!',
        firstName: 'А',
        lastName: 'Б',
        role: 'ADMIN',
        mfaEnabled: false,
        mfaSecret: null,
        isActive: true,
      },
      {
        id: 'u2',
        email: 'viewer@example.org',
        passwordHash: 'h:ViewerPass123!',
        firstName: 'В',
        lastName: 'Г',
        role: 'VIEWER',
        mfaEnabled: false,
        mfaSecret: null,
        isActive: true,
      },
    ];
    sessions = [];
    resetTokens = [];
    apiTokens = [];
    auditLogs = [];
    prisma = {
      user: {
        findUnique: jest.fn(
          async ({ where }: any) =>
            users.find((u) => u.id === where.id || u.email === where.email) ??
            null,
        ),
        update: jest.fn(async ({ where, data }: any) => {
          const u = users.find((x) => x.id === where.id);
          Object.assign(u, data);
          return u;
        }),
        updateMany: jest.fn(async ({ where, data }: any) => {
          const matched = users.filter((u) => {
            if (u.id !== where.id) return false;
            if (Array.isArray(where.OR)) {
              return where.OR.some((cond: any) => {
                if (cond.lastTotpStep === null) return u.lastTotpStep == null;
                return u.lastTotpStep < cond.lastTotpStep.lt;
              });
            }
            return true;
          });
          for (const u of matched) Object.assign(u, data);
          return { count: matched.length };
        }),
      },
      session: {
        create: jest.fn(async ({ data }: any) => {
          const s = {
            id: `s${++seq}`,
            version: 1,
            createdAt: new Date(),
            lastUsedAt: new Date(),
            revokedAt: null,
            ...data,
          };
          sessions.push(s);
          return s;
        }),
        findUnique: jest.fn(async ({ where, include }: any) => {
          const s = sessions.find(
            (x) =>
              x.id === where.id ||
              x.refreshTokenHash === where.refreshTokenHash,
          );
          if (!s) return null;
          return include?.user
            ? { ...s, user: users.find((u) => u.id === s.userId) }
            : s;
        }),
        findFirst: jest.fn(
          async ({ where }: any) =>
            sessions.find(
              (s) => s.previousTokenHash === where.previousTokenHash,
            ) ?? null,
        ),
        updateMany: jest.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const s of sessions) {
            const matchId =
              where.id === undefined ||
              (typeof where.id === 'string'
                ? s.id === where.id
                : s.id !== where.id.not);
            const matchUser =
              where.userId === undefined || s.userId === where.userId;
            const matchHash =
              where.refreshTokenHash === undefined ||
              s.refreshTokenHash === where.refreshTokenHash;
            const matchNotRevoked =
              where.revokedAt === undefined || s.revokedAt === null;
            if (matchId && matchUser && matchHash && matchNotRevoked) {
              count++;
              for (const [k, v] of Object.entries(data)) {
                if (v && typeof v === 'object' && 'increment' in (v as any))
                  s[k] = (s[k] ?? 0) + (v as any).increment;
                else s[k] = v;
              }
            }
          }
          return { count };
        }),
        findMany: jest.fn(async ({ where }: any) =>
          sessions.filter((s) => s.userId === where.userId && !s.revokedAt),
        ),
      },
      passwordResetToken: {
        create: jest.fn(async ({ data }: any) => {
          const r = {
            id: `r${++seq}`,
            usedAt: null,
            createdAt: new Date(),
            ...data,
          };
          resetTokens.push(r);
          return r;
        }),
        count: jest.fn(
          async ({ where }: any) =>
            resetTokens.filter(
              (r) =>
                r.userId === where.userId && r.createdAt >= where.createdAt.gte,
            ).length,
        ),
        updateMany: jest.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const r of resetTokens) {
            if (r.userId !== where.userId) continue;
            if (where.usedAt === null && r.usedAt !== null) continue;
            Object.assign(r, data);
            count++;
          }
          return { count };
        }),
        deleteMany: jest.fn(async ({ where }: any) => {
          const before = resetTokens.length;
          for (let i = resetTokens.length - 1; i >= 0; i--) {
            const r = resetTokens[i];
            if (where.userId !== undefined && r.userId !== where.userId)
              continue;
            if (where.expiresAt?.lt && !(r.expiresAt < where.expiresAt.lt))
              continue;
            resetTokens.splice(i, 1);
          }
          return { count: before - resetTokens.length };
        }),
        findUnique: jest.fn(
          async ({ where }: any) =>
            resetTokens.find((r) => r.tokenHash === where.tokenHash) ?? null,
        ),
        update: jest.fn(async ({ where, data }: any) => {
          const r = resetTokens.find((x) => x.id === where.id);
          Object.assign(r, data);
          return r;
        }),
      },
      apiToken: {
        findUnique: jest.fn(
          async ({ where }: any) =>
            apiTokens.find((t) => t.prefix === where.prefix) ?? null,
        ),
        update: jest.fn(async ({ where, data }: any) => {
          const t = apiTokens.find((x) => x.id === where.id);
          Object.assign(t, data);
          return t;
        }),
      },
      auditLog: {
        create: jest.fn(async ({ data }: any) => {
          auditLogs.push(data);
          return data;
        }),
      },
      $transaction: jest.fn(async (ops: any) =>
        typeof ops === 'function' ? ops(prisma) : Promise.all(ops),
      ),
      $queryRaw: jest.fn(async () => []),
      $executeRaw: jest.fn(async () => 1),
      smtpConfig: { findFirst: jest.fn(async () => null) },
    };
    crypto = {
      encrypt: jest.fn((v: string) => `enc:${v}`),
      decrypt: jest.fn((v: string) => v.replace(/^enc:/, '')),
    };
    config = {
      get: (key: string, fallback?: string) => {
        const values: Record<string, string> = {
          JWT_SECRET: 'test-jwt-secret-1234567890',
          NODE_ENV: 'test',
          PUBLIC_BASE_URL: 'https://app.example.org',
          REFRESH_TTL_DAYS: '7',
          JWT_EXPIRES_IN: '15m',
        };
        return values[key] ?? fallback;
      },
    };
    auth = new AuthService(
      prisma,
      new JwtService() as any,
      config as any,
      crypto as any,
    );
  });

  it('login создаёт сессию с хэшем refresh-токена и access-JWT с sid', async () => {
    const res = await auth.login(
      'admin@example.org',
      'CorrectHorse42!',
      undefined,
      { ip: '127.0.0.1' },
    );
    expect(res.refreshToken).toBeTruthy();
    expect(res.accessToken).toMatch(/^jwt\./);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].refreshTokenHash).toBe(sha256(res.refreshToken));
    expect(sessions[0].refreshTokenHash).not.toBe(res.refreshToken);
    const payload = JSON.parse(
      Buffer.from(res.accessToken.slice(4), 'base64url').toString(),
    ).payload;
    expect(payload).toEqual(
      expect.objectContaining({ sub: 'u1', sid: 's1', role: 'ADMIN' }),
    );
    // REQUIRE_MFA_FOR_ADMINS в не-production по умолчанию выключен
    expect(res.user.mfaPending).toBe(false);
  });

  it('неверный пароль → 401 и запись auth.login_failed в аудит', async () => {
    await expect(
      auth.login('admin@example.org', 'wrong', undefined, {}),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(auditLogs.some((a) => a.action === 'auth.login_failed')).toBe(true);
  });

  it('refresh ротирует токен; повтор старого токена отзывает сессию (reuse detection)', async () => {
    const first = await auth.login(
      'viewer@example.org',
      'ViewerPass123!',
      undefined,
      {},
    );
    const second = await auth.refresh(first.refreshToken, {});
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(sessions[0].version).toBe(2);
    expect(sessions[0].previousTokenHash).toBe(sha256(first.refreshToken));

    // Злоумышленник предъявляет старый (уже ротированный) токен
    await expect(auth.refresh(first.refreshToken, {})).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(sessions[0].revokedAt).toBeInstanceOf(Date);
    expect(sessions[0].revokedReason).toBe('reuse_detected');
    expect(
      auditLogs.some((a) => a.action === 'auth.session.reuse_detected'),
    ).toBe(true);
    // После отзыва даже актуальный токен не работает
    await expect(auth.refresh(second.refreshToken, {})).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('logout отзывает сессию; logoutAll — все остальные', async () => {
    const a = await auth.login(
      'viewer@example.org',
      'ViewerPass123!',
      undefined,
      {},
    );
    const b = await auth.login(
      'viewer@example.org',
      'ViewerPass123!',
      undefined,
      {},
    );
    await auth.logout(a.refreshToken, {});
    expect(
      sessions.find((s) => s.refreshTokenHash === sha256(a.refreshToken))
        .revokedAt,
    ).toBeInstanceOf(Date);
    const res = await auth.logoutAll(
      'u2',
      sessions.find((s) => s.refreshTokenHash === sha256(b.refreshToken)).id,
      {},
    );
    expect(res.revoked).toBe(0); // вторая сессия — текущая, её не трогаем; первая уже отозвана
    const c = await auth.login(
      'viewer@example.org',
      'ViewerPass123!',
      undefined,
      {},
    );
    await auth.logoutAll('u2', undefined, {});
    expect(sessions.every((s) => s.userId !== 'u2' || s.revokedAt)).toBe(true);
    expect(c.refreshToken).toBeTruthy();
  });

  it('TOTP: вход требует код после включения; неверный код отклоняется; верный принимает', async () => {
    const setup = await auth.setupTotp('u2');
    const code = generateTotp(setup.secret);
    await auth.enableTotp('u2', code, {});
    expect(users[1].mfaEnabled).toBe(true);
    await expect(
      auth.login('viewer@example.org', 'ViewerPass123!', undefined, {}),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      auth.login('viewer@example.org', 'ViewerPass123!', '000000', {}),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    const ok = await auth.login(
      'viewer@example.org',
      'ViewerPass123!',
      generateTotp(setup.secret),
      {},
    );
    expect(ok.accessToken).toMatch(/^jwt\./);
  });

  it('ADMIN без TOTP при REQUIRE_MFA_FOR_ADMINS=true получает mfaPending-токен', async () => {
    const realGet = config.get;
    config.get = (key: string, fb?: string) =>
      key === 'REQUIRE_MFA_FOR_ADMINS' ? 'true' : realGet(key, fb);
    const res = await auth.login(
      'admin@example.org',
      'CorrectHorse42!',
      undefined,
      {},
    );
    expect(res.user.mfaPending).toBe(true);
    const payload = JSON.parse(
      Buffer.from(res.accessToken.slice(4), 'base64url').toString(),
    ).payload;
    expect(payload.mfaPending).toBe(true);
    await auth.setupTotp('u1');
    await auth.enableTotp(
      'u1',
      generateTotp(crypto.decrypt(users[0].mfaSecret)),
    );
    const refreshed = await auth.refresh(res.refreshToken, {});
    expect(refreshed.user.mfaPending).toBe(false);
  });

  it('сброс пароля: одноразовая ссылка, пароль меняется, сессии отзываются, повтор ссылки отклоняется', async () => {
    await auth.login('viewer@example.org', 'ViewerPass123!', undefined, {});
    const { resetUrl } = await auth.createResetLink('u2', 'u1', {});
    const token = new URL(resetUrl).searchParams.get('token')!;
    expect(resetUrl).toContain('https://app.example.org/reset-password?token=');
    // в БД только хэш
    expect(resetTokens[0].tokenHash).toBe(sha256(token));
    await auth.resetPassword(token, 'BrandNewPass123!', {});
    expect(users[1].passwordHash).toBe('h:BrandNewPass123!');
    expect(
      sessions.filter((s) => s.userId === 'u2').every((s) => s.revokedAt),
    ).toBe(true);
    await expect(
      auth.resetPassword(token, 'AnotherNewPass123!', {}),
    ).rejects.toThrow('недействительна');
  });

  it('смена пароля требует текущий пароль и отзывает остальные сессии, сохраняя текущую', async () => {
    const a = await auth.login(
      'viewer@example.org',
      'ViewerPass123!',
      undefined,
      {},
    );
    const b = await auth.login(
      'viewer@example.org',
      'ViewerPass123!',
      undefined,
      {},
    );
    const current = sessions.find(
      (s) => s.refreshTokenHash === sha256(b.refreshToken),
    ).id;
    await expect(
      auth.changePassword('u2', 'wrong', 'NewPassword123!', current, {}),
    ).rejects.toThrow('Текущий пароль неверен');
    await auth.changePassword(
      'u2',
      'ViewerPass123!',
      'NewPassword123!',
      current,
      {},
    );
    expect(
      sessions.find((s) => s.refreshTokenHash === sha256(a.refreshToken))
        .revokedAt,
    ).toBeInstanceOf(Date);
    expect(sessions.find((s) => s.id === current).revokedAt).toBeNull();
  });

  it('API-токен: валидный принимается, отозванный и с неверным секретом — нет', async () => {
    const prefix = 'hmf_abcd1234';
    const token = `${prefix}.secretpart`;
    apiTokens.push({
      id: 'tok1',
      name: 'CI',
      prefix,
      tokenHash: sha256(token),
      scopes: ['campaigns:read'],
      revokedAt: null,
      expiresAt: null,
    });
    const principal = await auth.authenticateApiToken(token);
    expect(principal).toEqual(
      expect.objectContaining({
        role: 'API_TOKEN',
        permissions: ['campaigns:read'],
        authType: 'api_token',
      }),
    );
    expect(await auth.authenticateApiToken(`${prefix}.wrong`)).toBeNull();
    apiTokens[0].revokedAt = new Date();
    expect(await auth.authenticateApiToken(token)).toBeNull();
  });

  it('getSessionUser отклоняет отозванную сессию и деактивированного пользователя', async () => {
    await auth.login('viewer@example.org', 'ViewerPass123!', undefined, {});
    const sid = sessions[0].id;
    expect(await auth.getSessionUser(sid, 'u2')).not.toBeNull();
    sessions[0].revokedAt = new Date();
    expect(await auth.getSessionUser(sid, 'u2')).toBeNull();
    sessions[0].revokedAt = null;
    users[1].isActive = false;
    expect(await auth.getSessionUser(sid, 'u2')).toBeNull();
  });

  it('TOTP-секрет генерируется и проверяется (дымовой тест)', () => {
    const s = generateTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]+$/);
    expect(generateTotp(s)).toMatch(/^\d{6}$/);
  });

  it('TOTP replay при входе: один и тот же код принимается только один раз (RFC 6238 §5.2)', async () => {
    const setup = await auth.setupTotp('u2');
    await auth.enableTotp('u2', generateTotp(setup.secret));
    const loginCode = generateTotp(setup.secret);
    const first = await auth.login(
      'viewer@example.org',
      'ViewerPass123!',
      loginCode,
      {},
    );
    expect(first.accessToken).toMatch(/^jwt\./);
    await expect(
      auth.login('viewer@example.org', 'ViewerPass123!', loginCode, {}),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    // Следующий временной шаг (offset +1 в пределах окна) — принимается
    const nextStep = generateTotp(setup.secret, 1);
    if (nextStep !== loginCode) {
      await expect(
        auth.login('viewer@example.org', 'ViewerPass123!', nextStep, {}),
      ).resolves.toBeDefined();
    }
  });

  it('API-токен с createdBy перестаёт работать при деактивации/удалении владельца', async () => {
    const prefix = 'hmf_cafebabe';
    const token = `${prefix}.secret-owner`;
    apiTokens.push({
      id: 'tok-owner',
      name: 'Operator token',
      prefix,
      tokenHash: sha256(token),
      scopes: ['campaigns:read'],
      createdBy: 'u2',
      revokedAt: null,
      expiresAt: null,
    });
    expect(await auth.authenticateApiToken(token)).not.toBeNull();
    users[1].isActive = false;
    expect(await auth.authenticateApiToken(token)).toBeNull();
    users[1].isActive = true;
    expect(await auth.authenticateApiToken(token)).not.toBeNull();
    // Пользователь удалён
    users.splice(1, 1);
    expect(await auth.authenticateApiToken(token)).toBeNull();
    // Машинный токен без createdBy остаётся независимым
    apiTokens[0].createdBy = null;
    expect(await auth.authenticateApiToken(token)).not.toBeNull();
  });

  it('requestPasswordReset: ответ не ждёт SMTP, лимит 3 письма/15 мин и 1 активная ссылка на email', async () => {
    (prisma.smtpConfig.findFirst as any).mockResolvedValue({
      host: 'smtp.example.org',
      port: 465,
      secure: true,
      fromAddress: 'noreply@example.org',
      username: 'u',
      passwordEnc: null,
    });
    const hangingSendMail = jest.fn(() => new Promise(() => {})); // SMTP «висит» вечно
    (nodemailer.createTransport as jest.Mock).mockReturnValue({
      sendMail: hangingSendMail,
    });

    const t0 = Date.now();
    for (let i = 0; i < 5; i++) {
      const r = await auth.requestPasswordReset('Admin@Example.org', {
        ip: '10.0.0.5',
      });
      expect(r).toEqual({ ok: true });
    }
    expect(Date.now() - t0).toBeLessThan(500);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    // Не более 3 отправленных писем и не более 3 строк токенов, активна только последняя
    expect(hangingSendMail.mock.calls.length).toBeLessThanOrEqual(3);
    expect(resetTokens.length).toBeLessThanOrEqual(3);
    expect(resetTokens.filter((r) => !r.usedAt).length).toBe(1);

    // Несуществующий email — тот же {ok:true}, ни токенов, ни писем
    const beforeTokens = resetTokens.length;
    await expect(
      auth.requestPasswordReset('nobody@example.org', {}),
    ).resolves.toEqual({ ok: true });
    expect(resetTokens.length).toBe(beforeTokens);
  });
});
