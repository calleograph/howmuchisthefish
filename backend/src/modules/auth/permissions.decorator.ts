import { SetMetadata } from '@nestjs/common';
import type { Permission } from './permissions';

export const PERMISSIONS_KEY = 'permissions';
export const AUTHENTICATED_KEY = 'authenticatedOnly';
export const ALLOW_MFA_PENDING_KEY = 'allowMfaPending';

/** Требует указанные права (см. permissions.ts). */
export const Permissions = (...permissions: Permission[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);

/** Любой аутентифицированный пользователь (self-service маршруты). */
export const Authenticated = () => SetMetadata(AUTHENTICATED_KEY, true);

/** Разрешает доступ с токеном mfaPending (только настройка TOTP/me/logout). */
export const AllowMfaPending = () => SetMetadata(ALLOW_MFA_PENDING_KEY, true);
