import { SetMetadata } from '@nestjs/common';

export const ROLES_KEY = 'roles';

/** Сахар для точечного ограничения по роли: @Roles('ADMIN', 'OPERATOR'). */
export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);
