import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthService, RequestMeta } from './auth.service';
import { OidcService } from './oidc.service';
import { LoginDto } from './dto/login.dto';
import {
  ChangePasswordDto,
  ForgotPasswordDto,
  ResetPasswordDto,
  TotpCodeDto,
} from './dto/auth.dto';
import { LoginThrottleService } from './login-throttle.service';
import { Public } from './public.decorator';
import { AllowMfaPending, Authenticated } from './permissions.decorator';
import { Principal } from './permissions';
import {
  clearRefreshCookie,
  isCookieSecure,
  readCookie,
  setRefreshCookie,
} from './cookies';

const OIDC_STATE_COOKIE = 'hmf_oidc_state';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly throttle: LoginThrottleService,
    private readonly oidc: OidcService,
    private readonly config: ConfigService,
  ) {}

  private meta(req: Request): RequestMeta {
    return { ip: req.ip, userAgent: req.headers['user-agent'] ?? null };
  }

  private refreshMaxAge(): number {
    const days = Number(this.config.get<string>('REFRESH_TTL_DAYS', '7')) || 7;
    return days * 24 * 3600 * 1000;
  }

  @Public()
  @Get('methods')
  methods() {
    return { local: true, oidc: this.oidc.isEnabled(), passwordReset: true };
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const email = dto.email.trim().toLowerCase();
    // Атомарно резервирует попытку (записывает failure-строку до bcrypt).
    await this.throttle.reserveAttempt(email, req.ip);
    try {
      const result = await this.auth.login(
        email,
        dto.password,
        dto.totp,
        this.meta(req),
      );
      await this.throttle.recordSuccess(email, req.ip);
      setRefreshCookie(res, result.refreshToken, this.refreshMaxAge());
      await this.auth.audit(
        result.user.id,
        'auth.login',
        'User',
        result.user.id,
        null,
        req.ip,
      );
      const body: Record<string, unknown> = { ...result };
      delete body.refreshToken;
      return body;
    } catch (err) {
      // Попытка уже учтена в reserveAttempt до проверки пароля — не дублируем запись.
      throw err;
    }
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const token = readCookie(req, 'hmf_refresh');
    try {
      const result = await this.auth.refresh(token, this.meta(req));
      setRefreshCookie(res, result.refreshToken, this.refreshMaxAge());
      const body: Record<string, unknown> = { ...result };
      delete body.refreshToken;
      return body;
    } catch (err) {
      clearRefreshCookie(res);
      throw err;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(readCookie(req, 'hmf_refresh'), this.meta(req));
    clearRefreshCookie(res);
    return { ok: true };
  }

  @ApiBearerAuth()
  @Authenticated()
  @AllowMfaPending()
  @Post('me')
  @HttpCode(200)
  me(@Req() req: Request & { user: Principal }) {
    return this.auth.getProfile(req.user);
  }

  @ApiBearerAuth()
  @Authenticated()
  @AllowMfaPending()
  @Post('logout-all')
  @HttpCode(200)
  async logoutAll(@Req() req: Request & { user: Principal }) {
    if (req.user.authType !== 'session') return { revoked: 0 };
    return this.auth.logoutAll(req.user.id, req.user.sessionId, this.meta(req));
  }

  @ApiBearerAuth()
  @Authenticated()
  @Get('sessions')
  sessions(@Req() req: Request & { user: Principal }) {
    if (req.user.authType !== 'session') return [];
    return this.auth.listSessions(req.user.id, req.user.sessionId);
  }

  @ApiBearerAuth()
  @Authenticated()
  @Delete('sessions/:id')
  revokeSession(
    @Param('id') id: string,
    @Req() req: Request & { user: Principal },
  ) {
    if (req.user.authType !== 'session') throw new UnauthorizedException();
    return this.auth.revokeOwnSession(
      req.user.id,
      id,
      req.user.sessionId,
      req.ip,
    );
  }

  @ApiBearerAuth()
  @Authenticated()
  @AllowMfaPending()
  @Post('totp/setup')
  @HttpCode(200)
  setupTotp(@Req() req: Request & { user: Principal }) {
    return this.auth.setupTotp(req.user.id);
  }

  @ApiBearerAuth()
  @Authenticated()
  @AllowMfaPending()
  @Post('totp/enable')
  @HttpCode(200)
  enableTotp(
    @Body() dto: TotpCodeDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.auth.enableTotp(req.user.id, dto.code, this.meta(req));
  }

  @ApiBearerAuth()
  @Authenticated()
  @Post('totp/disable')
  @HttpCode(200)
  disableTotp(
    @Body() dto: TotpCodeDto,
    @Req() req: Request & { user: Principal },
  ) {
    return this.auth.disableTotp(req.user.id, dto.code, this.meta(req));
  }

  @ApiBearerAuth()
  @Authenticated()
  @Post('change-password')
  @HttpCode(200)
  changePassword(
    @Body() dto: ChangePasswordDto,
    @Req() req: Request & { user: Principal },
  ) {
    if (req.user.authType !== 'session') throw new UnauthorizedException();
    return this.auth.changePassword(
      req.user.id,
      dto.currentPassword,
      dto.newPassword,
      req.user.sessionId,
      this.meta(req),
    );
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(202)
  forgotPassword(@Body() dto: ForgotPasswordDto, @Req() req: Request) {
    return this.auth.requestPasswordReset(dto.email, this.meta(req));
  }

  @Public()
  @Post('reset-password')
  @HttpCode(200)
  resetPassword(@Body() dto: ResetPasswordDto, @Req() req: Request) {
    return this.auth.resetPassword(dto.token, dto.newPassword, this.meta(req));
  }

  @Public()
  @Get('oidc/login')
  async oidcLogin(@Res() res: Response) {
    if (!this.oidc.isEnabled()) {
      res.redirect('/login?error=oidc_disabled');
      return;
    }
    const { url, stateCookie } = await this.oidc.begin();
    res.cookie(OIDC_STATE_COOKIE, stateCookie, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isCookieSecure(),
      path: '/api/auth/oidc',
      maxAge: 10 * 60 * 1000,
    });
    res.redirect(url);
  }

  @Public()
  @Get('oidc/callback')
  async oidcCallback(
    @Req() req: Request,
    @Res() res: Response,
    @Query('error') error?: string,
  ) {
    const base = (this.config.get<string>('PUBLIC_BASE_URL') ?? '').replace(
      /\/$/,
      '',
    );
    const query = new URLSearchParams(
      req.query as Record<string, string>,
    ).toString();
    const currentUrl = `${base}/api/auth/oidc/callback?${query}`;
    try {
      if (error) throw new Error(error);
      const result = await this.oidc.handleCallback(
        currentUrl,
        readCookie(req, OIDC_STATE_COOKIE),
      );
      setRefreshCookie(res, result.refreshToken, this.refreshMaxAge());
      res.clearCookie(OIDC_STATE_COOKIE, { path: '/api/auth/oidc' });
      if (result.user.mfaPending) {
        // mfaPending — администратор без настроенного TOTP; у SSO-пользователя
        // может не быть локального пароля, поэтому ведём сразу в настройку TOTP.
        res.redirect('/security');
      } else {
        res.redirect('/');
      }
    } catch {
      res.clearCookie(OIDC_STATE_COOKIE, { path: '/api/auth/oidc' });
      res.redirect('/login?error=oidc');
    }
  }
}
