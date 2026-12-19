export const KNOWN_ROLES = ['ADMIN', 'OPERATOR', 'VIEWER', 'AUDITOR'] as const;
export type KnownRole = (typeof KNOWN_ROLES)[number];

export function isKnownRole(value: string): value is KnownRole {
  return (KNOWN_ROLES as readonly string[]).includes(value);
}
