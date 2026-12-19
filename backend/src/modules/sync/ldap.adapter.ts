import { Client, type Entry } from 'ldapts';
import { AdapterResult, SyncedUser } from './sync.types';

export interface LdapAttributeMap {
  email?: string;
  firstName?: string;
  lastName?: string;
  department?: string;
  position?: string;
  group?: string;
}

export interface LdapConfig {
  url?: string;
  bindDn?: string;
  baseDn?: string;
  userFilter?: string;
  attributes?: LdapAttributeMap;
}

export interface LdapClientLike {
  bind: (dn: string, password: string) => Promise<unknown>;
  search: (
    baseDn: string,
    options: Record<string, unknown>,
  ) => Promise<{ searchEntries: any[] }>;
  unbind: () => Promise<unknown>;
}

const DEFAULT_ATTRS = {
  email: 'mail',
  firstName: 'givenName',
  lastName: 'sn',
  department: 'department',
  position: 'title',
};

function resolveAttributes(attributes?: LdapAttributeMap) {
  return {
    email: attributes?.email || DEFAULT_ATTRS.email,
    firstName: attributes?.firstName || DEFAULT_ATTRS.firstName,
    lastName: attributes?.lastName || DEFAULT_ATTRS.lastName,
    department: attributes?.department || DEFAULT_ATTRS.department,
    position: attributes?.position || DEFAULT_ATTRS.position,
    group: attributes?.group || undefined,
  };
}

export function validateLdapConfig(config: LdapConfig): void {
  const url = config?.url;
  if (typeof url !== 'string' || !url.trim()) {
    throw new Error('LDAP: в config.url должен быть указан адрес сервера');
  }
  if (!/^ldaps?:\/\//i.test(url)) {
    throw new Error('LDAP: адрес должен начинаться с ldap:// или ldaps://');
  }
  if (/^ldap:\/\//i.test(url) && process.env.ALLOW_INSECURE_LDAP !== 'true') {
    throw new Error(
      'LDAP: незашифрованное подключение ldap:// запрещено (разрешите через ALLOW_INSECURE_LDAP=true или используйте ldaps://)',
    );
  }
  if (!config.baseDn || typeof config.baseDn !== 'string') {
    throw new Error('LDAP: не задан baseDn');
  }
}

function firstString(raw: unknown): string | undefined {
  if (raw == null) return undefined;
  if (Array.isArray(raw)) return firstString(raw[0]);
  if (Buffer.isBuffer(raw)) {
    const text = raw.toString('utf8').trim();
    return text || undefined;
  }
  if (typeof raw === 'string') {
    const text = raw.trim();
    return text || undefined;
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
  return undefined;
}

/** Чистое преобразование записей LDAP в пользователей (тестируется без сервера). */
export function mapLdapEntries(
  entries: Array<Entry | Record<string, unknown>>,
  attributes?: LdapAttributeMap,
): { users: SyncedUser[]; errors: string[]; skipped: number } {
  const attrs = resolveAttributes(attributes);
  const users: SyncedUser[] = [];
  const errors: string[] = [];
  let skipped = 0;

  for (const entry of entries) {
    try {
      const lower = new Map<string, unknown>();
      for (const [key, value] of Object.entries(
        entry as Record<string, unknown>,
      )) {
        if (key === 'dn') continue;
        lower.set(key.toLowerCase(), value);
      }
      const dn = typeof (entry as any).dn === 'string' ? (entry as any).dn : '';
      if (dn) lower.set('dn', dn);
      const read = (name?: string) =>
        name ? firstString(lower.get(name.toLowerCase())) : undefined;

      const email = read(attrs.email)?.toLowerCase();
      if (!email) {
        skipped++;
        continue;
      }
      const user: SyncedUser = {
        email,
        firstName: read(attrs.firstName) ?? '',
        lastName: read(attrs.lastName) ?? '',
      };
      const department = read(attrs.department);
      const position = read(attrs.position);
      const group = read(attrs.group);
      if (department) user.department = department;
      if (position) user.position = position;
      if (group) user.groupName = group;
      users.push(user);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(
        `Запись LDAP${(entry as any)?.dn ? ` ${(entry as any).dn}` : ''}: ${message}`,
      );
    }
  }
  return { users, errors, skipped };
}

export async function fetchLdapUsers(
  config: LdapConfig,
  secret?: string,
  clientFactory: (options: Record<string, unknown>) => LdapClientLike = (
    options,
  ) => new Client(options as any) as unknown as LdapClientLike,
): Promise<AdapterResult> {
  validateLdapConfig(config);
  const attrs = resolveAttributes(config.attributes);
  const requested = Array.from(
    new Set(
      [
        attrs.email,
        attrs.firstName,
        attrs.lastName,
        attrs.department,
        attrs.position,
        attrs.group,
      ].filter(Boolean),
    ),
  ) as string[];

  const client = clientFactory({
    url: config.url,
    timeout: 15000,
    connectTimeout: 10000,
  });
  try {
    if (config.bindDn) {
      await client.bind(config.bindDn, secret ?? '');
    }
    const { searchEntries } = await client.search(config.baseDn!, {
      scope: 'sub',
      filter: config.userFilter || '(mail=*)',
      attributes: requested,
      paged: { pageSize: 500 },
      sizeLimit: 50000,
    });
    const mapped = mapLdapEntries(searchEntries, config.attributes);
    return {
      users: mapped.users,
      errors: mapped.errors,
      pages: 1,
      skipped: mapped.skipped,
    };
  } finally {
    try {
      await client.unbind();
    } catch {
      // закрытие соединения не должно маскировать исходную ошибку
    }
  }
}
