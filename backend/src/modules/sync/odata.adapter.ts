import { AdapterResult, SyncedUser } from './sync.types';
import {
  allowedHostsFromEnv,
  assertOutboundHttpUrl,
  isAllowedHost,
  pinnedFetch,
  type OutboundUrlOptions,
} from '../../common/outbound-url';

export interface ODataConfig {
  url?: string;
  emailField?: string;
  firstNameField?: string;
  lastNameField?: string;
  departmentField?: string;
  positionField?: string;
  groupField?: string;
  /** Альтернативные имена: каноническое поле -> путь в записи (например { email: 'user.mail' }). */
  fieldMap?: Record<string, string>;
}

const MAX_PAGES = 50;

const DEFAULT_FIELDS: Record<string, string> = {
  email: 'email',
  firstName: 'firstName',
  lastName: 'lastName',
  department: 'department',
  position: 'position',
  group: 'groupName',
};

function resolveField(config: ODataConfig, canonical: string): string {
  const key = canonical === 'group' ? 'groupField' : `${canonical}Field`;
  return (
    config.fieldMap?.[canonical] ??
    (config as Record<string, unknown>)[key]?.toString() ??
    DEFAULT_FIELDS[canonical]
  );
}

function getPath(obj: unknown, path: string): unknown {
  if (!path) return undefined;
  let cur: any = obj;
  for (const part of path.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

function asText(value: unknown): string {
  if (value == null) return '';
  if (Array.isArray(value)) return asText(value[0]);
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  return '';
}

function mapItem(
  item: unknown,
  config: ODataConfig,
  result: { users: SyncedUser[]; errors: string[]; skipped: number },
) {
  const rawEmail = asText(
    getPath(item, resolveField(config, 'email')),
  ).toLowerCase();
  if (!rawEmail) {
    result.skipped++;
    return;
  }
  const user: SyncedUser = {
    email: rawEmail,
    firstName: asText(getPath(item, resolveField(config, 'firstName'))),
    lastName: asText(getPath(item, resolveField(config, 'lastName'))),
  };
  const department = asText(getPath(item, resolveField(config, 'department')));
  const position = asText(getPath(item, resolveField(config, 'position')));
  const group = asText(getPath(item, resolveField(config, 'group')));
  if (department) user.department = department;
  if (position) user.position = position;
  if (group) user.groupName = group;
  result.users.push(user);
}

export type ODataFetchOptions = OutboundUrlOptions;

export async function fetchODataUsers(
  config: ODataConfig,
  secret?: string,
  fetchImpl: typeof fetch = fetch,
  options: ODataFetchOptions = {},
): Promise<AdapterResult> {
  if (
    !config ||
    typeof config.url !== 'string' ||
    !/^https?:\/\//i.test(config.url)
  ) {
    throw new Error(
      'OData: в config.url должен быть указан http(s)-адрес сервиса',
    );
  }
  let initial: URL;
  try {
    initial = await assertOutboundHttpUrl(config.url, options);
  } catch (err) {
    throw new Error(
      `OData: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const allowedHosts = options.allowedHosts ?? allowedHostsFromEnv();
  const result: AdapterResult = { users: [], errors: [], pages: 0, skipped: 0 };
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (secret) headers.Authorization = `Bearer ${secret}`;

  let url: string | undefined = config.url;
  let page = 0;

  while (url && page < MAX_PAGES) {
    if (page > 0) {
      let nextUrl: URL;
      try {
        nextUrl = new URL(url);
      } catch {
        result.errors.push('OData: некорректная ссылка следующей страницы');
        url = undefined;
        break;
      }
      if (
        nextUrl.origin !== initial.origin &&
        !isAllowedHost(nextUrl.hostname, allowedHosts)
      ) {
        result.errors.push(
          'OData: ссылка следующей страницы ведёт на неразрешённый origin',
        );
        url = undefined;
        break;
      }
      try {
        await assertOutboundHttpUrl(nextUrl.toString(), options);
      } catch (err) {
        result.errors.push(
          `OData: ссылка следующей страницы отклонена — ${err instanceof Error ? err.message : String(err)}`,
        );
        url = undefined;
        break;
      }
    }
    page++;
    let res: Response;
    try {
      // В рабочем режиме (без подменённого fetchImpl в тестах) соединение
      // пиннится к проверенному IP — защита от DNS rebinding.
      const usePinned = fetchImpl === fetch;
      res = usePinned
        ? await pinnedFetch(
            url,
            { method: 'GET', headers, timeoutMs: 15_000 },
            options,
          )
        : await fetchImpl(url, {
            method: 'GET',
            headers,
            redirect: 'manual',
          });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (page === 1)
        throw new Error(`OData: не удалось подключиться — ${message}`);
      result.errors.push(
        `OData: сетевая ошибка на странице ${page} — ${message}`,
      );
      break;
    }
    if (res.status >= 300 && res.status < 400) {
      result.errors.push(
        `OData: редиректы не поддерживаются (HTTP ${res.status})`,
      );
      break;
    }
    if (!res.ok) {
      result.errors.push(`OData: HTTP ${res.status} на странице ${page}`);
      break;
    }
    let body: any;
    try {
      body = await res.json();
    } catch {
      result.errors.push(`OData: некорректный JSON на странице ${page}`);
      break;
    }
    result.pages = page;
    const items = body?.value;
    if (!Array.isArray(items)) {
      result.errors.push(
        `OData: ответ на странице ${page} не содержит массив value`,
      );
      break;
    }
    items.forEach((item: unknown, idx: number) => {
      try {
        mapItem(item, config, result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        result.errors.push(`Запись ${idx}: ${message}`);
      }
    });

    const next = body['@odata.nextLink'] ?? body['odata.nextLink'];
    if (!next) {
      url = undefined;
    } else {
      try {
        url = new URL(String(next), url).toString();
      } catch {
        result.errors.push(`OData: некорректная ссылка следующей страницы`);
        url = undefined;
      }
    }
    if (page === MAX_PAGES && url) {
      result.errors.push(
        `OData: достигнут лимит ${MAX_PAGES} страниц, данные неполные`,
      );
    }
  }

  return result;
}
