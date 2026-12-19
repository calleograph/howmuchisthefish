/**
 * Матрица прав RBAC (ADR-0003). Права проверяются на уровне действий
 * (PermissionsGuard); маршрут без явной политики запрещён (fail-closed).
 */
export type Role = 'ADMIN' | 'OPERATOR' | 'VIEWER' | 'AUDITOR';

export const ALL_PERMISSIONS = [
  'employees:read',
  'employees:manage',
  'content:read',
  'content:manage',
  'domains:read',
  'domains:manage',
  'smtp:read',
  'smtp:manage',
  'campaigns:read',
  'campaigns:manage',
  'delivery:manage',
  'analytics:read',
  'reports:export',
  'users:read',
  'users:manage',
  'audit:read',
  'audit:manage',
  'settings:read',
  'settings:manage',
  'integrations:read',
  'integrations:manage',
  'sync:manage',
  'apikeys:manage',
  'secrets:reveal',
  'admin:update',
] as const;

export type Permission = (typeof ALL_PERMISSIONS)[number];

const OPERATOR_PERMISSIONS: Permission[] = [
  'employees:read',
  'employees:manage',
  'content:read',
  'content:manage',
  'domains:read',
  'domains:manage',
  'smtp:read',
  'smtp:manage',
  'campaigns:read',
  'campaigns:manage',
  'delivery:manage',
  'analytics:read',
  'reports:export',
  'settings:read',
  'integrations:read',
  'integrations:manage',
  'sync:manage',
  'apikeys:manage',
];

const VIEWER_PERMISSIONS: Permission[] = [
  'employees:read',
  'content:read',
  'domains:read',
  'smtp:read',
  'campaigns:read',
  'analytics:read',
  'reports:export',
  'settings:read',
  'integrations:read',
];

const AUDITOR_PERMISSIONS: Permission[] = [
  'employees:read',
  'content:read',
  'domains:read',
  'smtp:read',
  'campaigns:read',
  'analytics:read',
  'reports:export',
  'users:read',
  'audit:read',
  'settings:read',
  'integrations:read',
];

export const ROLE_PERMISSIONS: Record<Role, string[]> = {
  ADMIN: ['*'],
  OPERATOR: OPERATOR_PERMISSIONS,
  VIEWER: VIEWER_PERMISSIONS,
  AUDITOR: AUDITOR_PERMISSIONS,
};

export interface Principal {
  id: string;
  email: string;
  role: string;
  permissions: string[];
  authType: 'session' | 'api_token';
  mfaPending?: boolean;
  sessionId?: string;
}

export function permissionsForRole(role: string): string[] {
  return ROLE_PERMISSIONS[role as Role] ?? [];
}

/** Проверка: '*' даёт всё, иначе требуется точное право (или префикс `x:*`). */
export function hasPermission(
  principal: Pick<Principal, 'permissions'>,
  required: string,
): boolean {
  const perms = principal.permissions ?? [];
  if (perms.includes('*')) return true;
  if (perms.includes(required)) return true;
  const [group] = required.split(':');
  return perms.includes(`${group}:*`);
}

export function isKnownPermission(value: string): value is Permission {
  return (ALL_PERMISSIONS as readonly string[]).includes(value);
}
