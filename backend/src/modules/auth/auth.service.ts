import {
  BadRequestException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import * as bcrypt from 'bcrypt';
import * as QRCode from 'qrcode';
import * as nodemailer from 'nodemailer';
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from '../crypto/crypto.service';
import { assertPasswordPolicy } from './password-policy';
import { permissionsForRole, Principal } from './permissions';
import {
  buildOtpauthUrl,
  generateTotpSecret,
  verifyTotp,
  verifyTotpStep,
} from './totp';

const BCRYPT_ROUNDS = 12;
export const REFRESH_COOKIE = 'hmf_refresh';
const ACCESS_TTL_SECONDS = 15 * 60;
const RESET_TTL_MINUTES = 60;

export interface RequestMeta {
  ip?: string | null;
  userAgent?: string | null;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    role: string;
    mfaEnabled: boolean;
    mfaPending: boolean;
    permissions: string[];
    authType: 'session';
  };
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly crypto: CryptoService,
  ) {}

  // ---------- Пароль и вход ----------

  async validateCredentials(email: string, password: string, totp?: string) {
    const normalized = email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email: normalized },
    });
    if (!user || !user.isActive || !user.passwordHash) {
      throw new UnauthorizedException('Неверный email или пароль');
    }
    const matches = await bcrypt.compare(password, user.passwordHash);
    if (!matches) throw new UnauthorizedException('Неверный email или пароль');

    if (user.mfaEnabled) {
      if (!totp) {
        throw new UnauthorizedException({
          message: 'Требуется код двухфакторной аутентификации',
          code: 'TOTP_REQUIRED',
        });
      }
      const totpStep = user.mfaSecret
        ? verifyTotpStep(this.crypto.decrypt(user.mfaSecret), totp)
        : null;
      // RFC 6238 §5.2: успешно использованный шаг не принимается повторно.
      if (totpStep === null || !(await this.claimTotpStep(user.id, totpStep))) {
        throw new UnauthorizedException({
          message: 'Неверный код двухфакторной аутентификации',
          code: 'TOTP_INVALID',
        });
      }
    }
    return user;
  }

  /** Атомарно отмечает шаг TOTP использованным (один шаг нельзя применить дважды). */
  private async claimTotpStep(userId: string, step: number): Promise<boolean> {
    const res = await this.prisma.user.updateMany({
      where: {
        id: userId,
        OR: [{ lastTotpStep: null }, { lastTotpStep: { lt: step } }],
      },
      data: { lastTotpStep: step },
    });
    return res.count === 1;
  }

  isMfaRequiredForAdmin(): boolean {
    const raw = this.config.get<string>('REQUIRE_MFA_FOR_ADMINS');
    if (raw !== undefined && raw !== '') return raw === 'true' || raw === '1';
    return this.config.get<string>('NODE_ENV') === 'production';
  }

  computeMfaPending(role: string, mfaEnabled: boolean): boolean {
    return role === 'ADMIN' && this.isMfaRequiredForAdmin() && !mfaEnabled;
  }

  private accessExpiresIn(): string {
    return this.config.get<string>('JWT_EXPIRES_IN', '15m');
  }

  private refreshTtlDays(): number {
    return Number(this.config.get<string>('REFRESH_TTL_DAYS', '7')) || 7;
  }

  /** Создаёт сессию и пару токенов. Используется локальным входом и OIDC. */
  async issueSession(
    user: {
      id: string;
      email: string;
      firstName: string;
      lastName: string;
      role: string;
      mfaEnabled: boolean;
    },
    meta: RequestMeta = {},
  ): Promise<AuthTokens> {
    const refreshToken = randomBytes(48).toString('base64url');
    const expiresAt = new Date(
      Date.now() + this.refreshTtlDays() * 24 * 3600 * 1000,
    );
    const session = await this.prisma.session.create({
      data: {
        userId: user.id,
        refreshTokenHash: sha256(refreshToken),
        expiresAt,
        ip: meta.ip ?? null,
        userAgent: meta.userAgent?.slice(0, 500) ?? null,
      },
    });
    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });
    const mfaPending = this.computeMfaPending(user.role, user.mfaEnabled);
    return this.buildTokens(user, session.id, refreshToken, mfaPending);
  }

  private async buildTokens(
    user: {
      id: string;
      email: string;
      firstName: string;
      lastName: string;
      role: string;
      mfaEnabled: boolean;
    },
    sessionId: string,
    refreshToken: string,
    mfaPending: boolean,
  ): Promise<AuthTokens> {
    const accessToken = await this.jwt.signAsync(
      {
        sub: user.id,
        email: user.email,
        role: user.role,
        sid: sessionId,
        mfaPending: mfaPending || undefined,
      },
      { expiresIn: this.accessExpiresIn() as never },
    );
    return {
      accessToken,
      refreshToken,
      expiresIn: ACCESS_TTL_SECONDS,
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        mfaEnabled: user.mfaEnabled,
        mfaPending,
        permissions: permissionsForRole(user.role),
        authType: 'session' as const,
      },
    };
  }

  async login(
    email: string,
    password: string,
    totp: string | undefined,
    meta: RequestMeta,
  ) {
    try {
      const user = await this.validateCredentials(email, password, totp);
      return await this.issueSession(user, meta);
    } catch (err) {
      await this.audit(
        null,
        'auth.login_failed',
        'User',
        null,
        { email: email.toLowerCase() },
        meta.ip,
      );
      throw err;
    }
  }

  /**
   * Ротация refresh-токена. Повторное предъявление предыдущего токена —
   * признак кражи: сессия отзывается (reuse-detected).
   */
  async refresh(
    refreshToken: string | undefined,
    meta: RequestMeta = {},
  ): Promise<AuthTokens> {
    const invalid = () =>
      new UnauthorizedException({
        message: 'Сессия недействительна',
        code: 'INVALID_REFRESH',
      });
    if (!refreshToken) throw invalid();
    const tokenHash = sha256(refreshToken);
    const session = await this.prisma.session.findUnique({
      where: { refreshTokenHash: tokenHash },
      include: { user: true },
    });
    if (!session) {
      const reused = await this.prisma.session.findFirst({
        where: { previousTokenHash: tokenHash },
      });
      if (reused) {
        await this.revokeSessionRow(reused.id, 'reuse_detected');
        await this.audit(
          reused.userId,
          'auth.session.reuse_detected',
          'Session',
          reused.id,
          null,
          meta.ip,
        );
      }
      throw invalid();
    }
    if (
      session.revokedAt ||
      session.expiresAt.getTime() <= Date.now() ||
      !session.user.isActive
    ) {
      throw invalid();
    }

    const nextToken = randomBytes(48).toString('base64url');
    const nextHash = sha256(nextToken);
    const newExpiry = new Date(
      Date.now() + this.refreshTtlDays() * 24 * 3600 * 1000,
    );

    // Атомарная ротация: если параллельный запрос уже сменил hash — сработает reuse-detection.
    const updated = await this.prisma.session.updateMany({
      where: { id: session.id, refreshTokenHash: tokenHash, revokedAt: null },
      data: {
        previousTokenHash: tokenHash,
        refreshTokenHash: nextHash,
        rotatedAt: new Date(),
        version: { increment: 1 },
        lastUsedAt: new Date(),
        expiresAt: newExpiry,
        ip: meta.ip ?? session.ip,
      },
    });
    if (updated.count === 0) {
      await this.revokeSessionRow(session.id, 'reuse_detected');
      throw invalid();
    }

    const user = session.user;
    const mfaPending = this.computeMfaPending(user.role, user.mfaEnabled);
    return this.buildTokens(user, session.id, nextToken, mfaPending);
  }

  async logout(refreshToken: string | undefined, meta: RequestMeta = {}) {
    if (!refreshToken) return { ok: true };
    const session = await this.prisma.session.findUnique({
      where: { refreshTokenHash: sha256(refreshToken) },
    });
    if (session && !session.revokedAt) {
      await this.revokeSessionRow(session.id, 'logout');
      await this.audit(
        session.userId,
        'auth.logout',
        'Session',
        session.id,
        null,
        meta.ip,
      );
    }
    return { ok: true };
  }

  async logoutAll(
    userId: string,
    currentSessionId?: string,
    meta: RequestMeta = {},
  ) {
    const result = await this.prisma.session.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(currentSessionId ? { id: { not: currentSessionId } } : {}),
      },
      data: { revokedAt: new Date(), revokedReason: 'logout_all' },
    });
    await this.audit(
      userId,
      'auth.logout_all',
      'User',
      userId,
      { revoked: result.count },
      meta.ip,
    );
    return { revoked: result.count };
  }

  async listSessions(userId: string, currentSessionId?: string) {
    const sessions = await this.prisma.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
    });
    return sessions.map((s) => ({
      id: s.id,
      ip: s.ip,
      userAgent: s.userAgent,
      createdAt: s.createdAt,
      lastUsedAt: s.lastUsedAt,
      expiresAt: s.expiresAt,
      current: s.id === currentSessionId,
    }));
  }

  async revokeOwnSession(
    userId: string,
    sessionId: string,
    actorSessionId?: string,
    ip?: string,
  ) {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, userId },
    });
    if (!session) throw new BadRequestException('Сессия не найдена');
    if (session.id === actorSessionId) {
      throw new BadRequestException(
        'Для выхода из текущей сессии используйте /auth/logout',
      );
    }
    await this.revokeSessionRow(session.id, 'revoked_by_user');
    await this.audit(
      userId,
      'auth.session.revoked',
      'Session',
      session.id,
      null,
      ip,
    );
    return { ok: true };
  }

  private async revokeSessionRow(id: string, reason: string) {
    await this.prisma.session.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
  }

  /** Отзыв всех активных сессий пользователя (смена пароля/роли/TOTP/деактивация). */
  async revokeAllSessionsForUser(
    userId: string,
    reason: string,
    keepSessionId?: string,
  ) {
    await this.prisma.session.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(keepSessionId ? { id: { not: keepSessionId } } : {}),
      },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
  }

  // ---------- TOTP ----------

  async setupTotp(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException();
    if (user.mfaEnabled)
      throw new BadRequestException(
        'Двухфакторная аутентификация уже включена',
      );
    const secret = generateTotpSecret();
    await this.prisma.user.update({
      where: { id: userId },
      data: { mfaSecret: this.crypto.encrypt(secret) },
    });
    const otpauthUrl = buildOtpauthUrl(secret, user.email);
    const qrDataUrl = await QRCode.toDataURL(otpauthUrl, {
      margin: 1,
      width: 220,
    });
    return { secret, otpauthUrl, qrDataUrl };
  }

  async enableTotp(userId: string, code: string, meta: RequestMeta = {}) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.mfaSecret)
      throw new BadRequestException('Сначала начните настройку TOTP');
    if (!verifyTotp(this.crypto.decrypt(user.mfaSecret), code)) {
      throw new BadRequestException('Неверный код подтверждения');
    }
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { mfaEnabled: true, lastTotpStep: null },
    });
    await this.audit(
      userId,
      'auth.totp_enabled',
      'User',
      userId,
      null,
      meta.ip,
    );
    return { ok: true, mfaEnabled: updated.mfaEnabled };
  }

  async disableTotp(userId: string, code: string, meta: RequestMeta = {}) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.mfaEnabled || !user.mfaSecret)
      throw new BadRequestException('TOTP не включён');
    if (!verifyTotp(this.crypto.decrypt(user.mfaSecret), code)) {
      throw new BadRequestException('Неверный код');
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: { mfaEnabled: false, mfaSecret: null, lastTotpStep: null },
    });
    await this.audit(
      userId,
      'auth.totp_disabled',
      'User',
      userId,
      null,
      meta.ip,
    );
    return { ok: true };
  }

  // ---------- Пароли и сброс ----------

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    keepSessionId?: string,
    meta: RequestMeta = {},
  ) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException();
    if (user.passwordHash) {
      const ok = await bcrypt.compare(currentPassword ?? '', user.passwordHash);
      if (!ok) throw new BadRequestException('Текущий пароль неверен');
    }
    assertPasswordPolicy(newPassword, 'Новый пароль');
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await bcrypt.hash(newPassword, BCRYPT_ROUNDS) },
    });
    await this.revokeAllSessionsForUser(
      userId,
      'password_changed',
      keepSessionId,
    );
    await this.audit(
      userId,
      'auth.password_changed',
      'User',
      userId,
      null,
      meta.ip,
    );
    return { ok: true };
  }

  /** Админ создаёт одноразовую ссылку сброса (сам пароль не генерируется и не возвращается). */
  async createResetLink(
    targetUserId: string,
    adminId: string,
    meta: RequestMeta = {},
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });
    if (!user) throw new BadRequestException('Пользователь не найден');
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + RESET_TTL_MINUTES * 60 * 1000);
    await this.prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: sha256(token),
        expiresAt,
        createdBy: adminId,
      },
    });
    await this.audit(
      adminId,
      'auth.password_reset_created',
      'User',
      user.id,
      null,
      meta.ip,
    );
    const base = (this.config.get<string>('PUBLIC_BASE_URL') ?? '').replace(
      /\/$/,
      '',
    );
    return { resetUrl: `${base}/reset-password?token=${token}`, expiresAt };
  }

  /**
   * Самостоятельный запрос сброса: всегда одинаковый быстрый ответ, без раскрытия
   * наличия email. Токен создаётся в транзакции с per-email лимитом (не более 3
   * писем за 15 минут — защита от email-бомбинга и раздувания таблицы), старые
   * активные ссылки гасятся. Письмо и аудит отправляются в фоне (SMTP-таймаут
   * не влияет на время ответа и не создаёт timing-канал существования email).
   */
  async requestPasswordReset(email: string, meta: RequestMeta = {}) {
    const normalized = email.trim().toLowerCase();
    const now = new Date();
    const windowStart = new Date(now.getTime() - 15 * 60 * 1000);

    const reserved = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${normalized}, 0))`;
      const user = await tx.user.findUnique({ where: { email: normalized } });
      if (!user || !user.isActive || !user.passwordHash) return null;

      const recentCount = await tx.passwordResetToken.count({
        where: { userId: user.id, createdAt: { gte: windowStart } },
      });
      if (recentCount >= 3) return null; // тихий лимит: ответ неотличим от успеха

      await tx.passwordResetToken.deleteMany({
        where: { userId: user.id, expiresAt: { lt: now } },
      });
      await tx.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: now },
      });

      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(now.getTime() + RESET_TTL_MINUTES * 60 * 1000);
      await tx.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: sha256(token),
          expiresAt,
          createdBy: null,
        },
      });
      return { user, token };
    });

    if (reserved) {
      const base = (this.config.get<string>('PUBLIC_BASE_URL') ?? '').replace(
        /\/$/,
        '',
      );
      const resetUrl = `${base}/reset-password?token=${reserved.token}`;
      const userId = reserved.user.id;
      const toEmail = reserved.user.email;
      void this.sendResetPasswordEmail(toEmail, resetUrl).catch((err) =>
        this.logger.warn(`Фоновая отправка сброса пароля: ${String(err)}`),
      );
      void this.audit(
        userId,
        'auth.password_reset_requested',
        'User',
        userId,
        null,
        meta.ip,
      ).catch(() => undefined);
    }
    return { ok: true };
  }

  private async sendResetPasswordEmail(toEmail: string, resetUrl: string) {
    try {
      const smtp = await this.prisma.smtpConfig.findFirst({
        where: {},
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      });
      if (smtp) {
        if (!smtp.secure && process.env.SMTP_ALLOW_INSECURE !== 'true') {
          this.logger.warn(
            'Запрос сброса пароля: SMTP-профиль без TLS запрещён, письмо не отправлено',
          );
        } else {
          const implicitTls = smtp.port === 465 && smtp.secure;
          const transport = nodemailer.createTransport({
            host: smtp.host,
            port: smtp.port,
            secure: implicitTls,
            requireTLS: smtp.secure && !implicitTls,
            ignoreTLS: !smtp.secure,
            auth: smtp.username
              ? {
                  user: smtp.username,
                  pass: smtp.passwordEnc
                    ? this.crypto.decrypt(smtp.passwordEnc)
                    : '',
                }
              : undefined,
            tls: { rejectUnauthorized: true },
            connectionTimeout: 15000,
            greetingTimeout: 10000,
            socketTimeout: 30000,
          });
          await transport.sendMail({
            from: smtp.fromAddress,
            to: toEmail,
            subject: 'HowMuchIsTheFish — сброс пароля',
            text: `Для сброса пароля перейдите по ссылке (действует ${RESET_TTL_MINUTES} минут): ${resetUrl}`,
          });
        }
      } else {
        this.logger.warn(
          'Запрос сброса пароля: SMTP не настроен, письмо не отправлено',
        );
      }
    } catch (err) {
      this.logger.warn(
        `Не удалось отправить письмо сброса пароля: ${(err as Error).message}`,
      );
    }
  }

  async resetPassword(
    token: string,
    newPassword: string,
    meta: RequestMeta = {},
  ) {
    assertPasswordPolicy(newPassword, 'Пароль');
    const record = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: sha256(token ?? '') },
    });
    if (!record || record.usedAt || record.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException(
        'Ссылка сброса недействительна или истекла',
      );
    }
    const user = await this.prisma.user.findUnique({
      where: { id: record.userId },
    });
    if (!user || !user.isActive)
      throw new BadRequestException('Пользователь недоступен');
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await bcrypt.hash(newPassword, BCRYPT_ROUNDS) },
      }),
      this.prisma.passwordResetToken.update({
        where: { id: record.id },
        data: { usedAt: new Date() },
      }),
    ]);
    await this.revokeAllSessionsForUser(user.id, 'password_reset');
    await this.audit(
      user.id,
      'auth.password_reset',
      'User',
      user.id,
      null,
      meta.ip,
    );
    return { ok: true };
  }

  // ---------- API-токены и проверка принципала ----------

  async authenticateApiToken(fullToken: string): Promise<Principal | null> {
    const match = /^(hmf_[a-f0-9]{8})\.(.+)$/.exec(fullToken);
    if (!match) return null;
    const [, prefix, secret] = match;
    const record = await this.prisma.apiToken.findUnique({ where: { prefix } });
    if (!record || record.revokedAt) return null;
    if (record.expiresAt && record.expiresAt.getTime() <= Date.now())
      return null;
    const expected = Buffer.from(record.tokenHash);
    const actual = Buffer.from(sha256(`${prefix}.${secret}`));
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      return null;
    // Токен человека перестаёт работать после деактивации/удаления владельца.
    // Машинные токены с createdBy=null (выпущенные другим токеном) независимы.
    if (record.createdBy) {
      const owner = await this.prisma.user.findUnique({
        where: { id: record.createdBy },
        select: { isActive: true },
      });
      if (!owner || !owner.isActive) return null;
    }
    await this.prisma.apiToken.update({
      where: { id: record.id },
      data: { lastUsedAt: new Date() },
    });
    return {
      id: `api-token:${record.id}`,
      email: `api-token:${record.name}`,
      role: 'API_TOKEN',
      permissions: record.scopes,
      authType: 'api_token',
    };
  }

  async getSessionUser(sessionId: string, userId: string) {
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
    });
    if (
      !session ||
      session.userId !== userId ||
      session.revokedAt ||
      session.expiresAt.getTime() <= Date.now()
    ) {
      return null;
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.isActive) return null;
    return user;
  }

  async getProfile(principal: Principal) {
    if (principal.authType === 'api_token') {
      return {
        id: principal.id,
        email: principal.email,
        firstName: 'API',
        lastName: 'Token',
        role: principal.role,
        mfaEnabled: false,
        mfaPending: false,
        permissions: principal.permissions,
        authType: principal.authType,
      };
    }
    const user = await this.prisma.user.findUnique({
      where: { id: principal.id },
    });
    if (!user) throw new UnauthorizedException();
    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      mfaEnabled: user.mfaEnabled,
      mfaPending: this.computeMfaPending(user.role, user.mfaEnabled),
      permissions: permissionsForRole(user.role),
      authType: principal.authType,
    };
  }

  async audit(
    userId: string | null,
    action: string,
    entityType: string,
    entityId: string | null,
    metadata: Record<string, unknown> | null,
    ip?: string | null,
  ) {
    try {
      await this.prisma.auditLog.create({
        data: {
          userId: userId && !userId.startsWith('api-token:') ? userId : null,
          action,
          entityType,
          entityId,
          metadata: (metadata ?? undefined) as never,
          ipAddress: ip ?? null,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Не удалось записать аудит ${action}: ${(err as Error).message}`,
      );
    }
  }

  static hashPassword(plain: string): Promise<string> {
    return bcrypt.hash(plain, BCRYPT_ROUNDS);
  }
}
