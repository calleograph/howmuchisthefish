import {
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { IS_PUBLIC_KEY } from './public.decorator';
import { AuthService } from './auth.service';

/**
 * Глобальный guard (APP_GUARD). Пропускает @Public(), поддерживает
 * access-JWT (passport-jwt, с проверкой сессии в JwtStrategy) и машинные
 * API-токены вида `hmf_<prefix>.<secret>`.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {
    super();
  }

  async canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest();
    const header: string | undefined = req.headers?.authorization;
    if (header?.startsWith('Bearer hmf_')) {
      const principal = await this.auth.authenticateApiToken(
        header.slice(7).trim(),
      );
      if (!principal)
        throw new UnauthorizedException('Недействительный API-токен');
      req.user = principal;
      return true;
    }
    return (await super.canActivate(context)) as boolean;
  }
}
