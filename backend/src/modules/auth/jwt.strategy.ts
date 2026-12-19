import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../../prisma/prisma.service';
import { permissionsForRole, Principal } from './permissions';
import { AuthService } from './auth.service';

interface JwtPayload {
  sub: string;
  email: string;
  role: string;
  sid?: string;
  mfaPending?: boolean;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.get<string>('JWT_SECRET'),
    });
  }

  async validate(payload: JwtPayload): Promise<Principal> {
    if (!payload.sub) throw new UnauthorizedException('Недействительный токен');

    // Ограниченный токен до настройки TOTP: сессия уже проверена при выдаче.
    if (payload.mfaPending) {
      return {
        id: payload.sub,
        email: payload.email,
        role: payload.role,
        permissions: permissionsForRole(payload.role),
        authType: 'session',
        mfaPending: true,
        sessionId: payload.sid,
      };
    }

    if (!payload.sid) {
      throw new UnauthorizedException({
        message: 'Требуется активная сессия',
        code: 'SESSION_REQUIRED',
      });
    }
    const session = await this.prisma.session.findUnique({
      where: { id: payload.sid },
    });
    if (
      !session ||
      session.userId !== payload.sub ||
      session.revokedAt ||
      session.expiresAt.getTime() <= Date.now()
    ) {
      throw new UnauthorizedException({
        message: 'Сессия отозвана или истекла',
        code: 'SESSION_REVOKED',
      });
    }
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
    });
    if (!user || !user.isActive) {
      throw new UnauthorizedException({
        message: 'Учётная запись недоступна',
        code: 'SESSION_REVOKED',
      });
    }
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      permissions: permissionsForRole(user.role),
      authType: 'session',
      mfaPending: this.auth.computeMfaPending(user.role, user.mfaEnabled),
      sessionId: session.id,
    };
  }
}
