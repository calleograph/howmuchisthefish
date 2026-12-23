import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as oidc from 'openid-client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService, RequestMeta } from './auth.service';
import { isKnownRole } from './roles';

@Injectable()
export class OidcService {
  private readonly logger = new Logger(OidcService.name);
  private configPromise?: Promise<oidc.Configuration>;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly jwt: JwtService,
  ) {}

  isEnabled(): boolean {
    return (
      this.config.get<string>('OIDC_ENABLED') === 'true' &&
      !!this.config.get<string>('OIDC_ISSUER_URL') &&
      !!this.config.get<string>('OIDC_CLIENT_ID')
    );
  }

  private redirectUri(): string {
    const explicit = this.config.get<string>('OIDC_REDIRECT_URI');
    if (explicit) return explicit;
    return `${(this.config.get<string>('PUBLIC_BASE_URL') ?? '').replace(/\/$/, '')}/api/auth/oidc/callback`;
  }

  private async getConfig(): Promise<oidc.Configuration> {
    if (!this.isEnabled())
      throw new ServiceUnavailableException('OIDC не настроен');
    if (!this.configPromise) {
      const issuer = new URL(this.config.get<string>('OIDC_ISSUER_URL')!);
      const clientId = this.config.get<string>('OIDC_CLIENT_ID')!;
      const clientSecret =
        this.config.get<string>('OIDC_CLIENT_SECRET') || undefined;
      // http-issuer (например, Dex в локальном docker-compose) допустим только
      // при явном OIDC_ALLOW_INSECURE=true (dev/test); в production — только https.
      const options =
        this.config.get<string>('OIDC_ALLOW_INSECURE') === 'true'
          ? { execute: [oidc.allowInsecureRequests] }
          : undefined;
      this.configPromise = oidc
        .discovery(issuer, clientId, clientSecret, undefined, options)
        .catch((err) => {
          this.configPromise = undefined;
          throw err;
        });
    }
    return this.configPromise;
  }

  /** Возвращает URL авторизации и подписанный state-cookie (JWT, 10 минут). */
  async begin(): Promise<{ url: string; stateCookie: string }> {
    const cfg = await this.getConfig();
    const state = oidc.randomState();
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
    const url = oidc.buildAuthorizationUrl(cfg, {
      redirect_uri: this.redirectUri(),
      scope: 'openid email profile',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    const stateCookie = await this.jwt.signAsync(
      { state, codeVerifier, purpose: 'oidc' },
      { expiresIn: '10m' },
    );
    return { url: url.toString(), stateCookie };
  }

  async handleCallback(currentUrl: string, stateCookie: string | undefined) {
    const cfg = await this.getConfig();
    if (!stateCookie)
      throw new BadRequestException('OIDC state cookie отсутствует');
    let sealed: { state: string; codeVerifier: string; purpose: string };
    try {
      sealed = await this.jwt.verifyAsync(stateCookie);
    } catch {
      throw new BadRequestException('OIDC state истёк');
    }
    if (sealed.purpose !== 'oidc')
      throw new BadRequestException('Некорректный OIDC state');

    let tokens: Awaited<ReturnType<typeof oidc.authorizationCodeGrant>>;
    try {
      tokens = await oidc.authorizationCodeGrant(cfg, new URL(currentUrl), {
        pkceCodeVerifier: sealed.codeVerifier,
        expectedState: sealed.state,
      });
    } catch (err) {
      this.logger.warn(`OIDC callback ошибка: ${(err as Error).message}`);
      throw new BadRequestException('Не удалось завершить OIDC-вход');
    }
    const claims = tokens.claims() as Record<string, unknown> | undefined;
    const email =
      typeof claims?.email === 'string' ? claims.email.toLowerCase() : null;
    if (!email) throw new BadRequestException('IdP не передал email');
    // Явный отказ верификации опасен при связывании с существующим email.
    // Если claim отсутствует (некоторые LDAP-backed IdP его не шлют), сохраняем
    // прежнюю совместимость; при наличии false — вход отклоняется.
    if (claims?.email_verified === false) {
      throw new BadRequestException(
        'Email в IdP не подтверждён (email_verified=false)',
      );
    }

    let user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) {
      const defaultRoleRaw = (
        this.config.get<string>('OIDC_DEFAULT_ROLE', 'VIEWER') || 'VIEWER'
      ).toUpperCase();
      const role = isKnownRole(defaultRoleRaw) ? defaultRoleRaw : 'VIEWER';
      user = await this.prisma.user.create({
        data: {
          email,
          passwordHash: null,
          firstName: String(claims?.given_name ?? claims?.name ?? 'SSO'),
          lastName: String(claims?.family_name ?? ''),
          role: role as never,
        },
      });
    }
    if (!user.isActive)
      throw new BadRequestException('Учётная запись отключена');
    const meta: RequestMeta = {};
    const authResult = await this.auth.issueSession(user, meta);
    await this.auth.audit(
      user.id,
      'auth.oidc_login',
      'User',
      user.id,
      { email },
      null,
    );
    return authResult;
  }
}
