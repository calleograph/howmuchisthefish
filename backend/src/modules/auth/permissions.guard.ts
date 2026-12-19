import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from './public.decorator';
import {
  ALLOW_MFA_PENDING_KEY,
  AUTHENTICATED_KEY,
  PERMISSIONS_KEY,
} from './permissions.decorator';
import { ROLES_KEY } from './roles.decorator';
import { hasPermission, Principal } from './permissions';

/**
 * Deny-by-default: каждый не-публичный маршрут обязан иметь @Permissions(),
 * @Roles() или @Authenticated(). Иначе 403 (ADR-0003).
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(
      IS_PUBLIC_KEY,
      targets,
    );
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest();
    const user = req.user as Principal | undefined;
    if (!user) throw new UnauthorizedException('Требуется аутентификация');

    const allowMfaPending = this.reflector.getAllAndOverride<boolean>(
      ALLOW_MFA_PENDING_KEY,
      targets,
    );
    if (user.mfaPending && !allowMfaPending) {
      throw new ForbiddenException({
        message: 'Требуется настроить двухфакторную аутентификацию',
        code: 'MFA_SETUP_REQUIRED',
      });
    }

    const authenticatedOnly = this.reflector.getAllAndOverride<boolean>(
      AUTHENTICATED_KEY,
      targets,
    );
    if (authenticatedOnly) return true;

    const roles = this.reflector.getAllAndOverride<string[]>(
      ROLES_KEY,
      targets,
    );
    if (roles?.length) {
      if (!roles.includes(user.role)) {
        throw new ForbiddenException('Недостаточно прав для этого действия');
      }
      return true;
    }

    const required = this.reflector.getAllAndOverride<string[]>(
      PERMISSIONS_KEY,
      targets,
    );
    if (!required?.length) {
      // Fail-closed: маршрут забыли разметить — он закрыт.
      throw new ForbiddenException('Маршрут не имеет политики доступа');
    }
    if (!required.every((p) => hasPermission(user, p))) {
      throw new ForbiddenException('Недостаточно прав для этого действия');
    }
    return true;
  }
}
