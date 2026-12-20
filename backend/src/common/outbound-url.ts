import * as dns from 'dns';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';

/**
 * Политика исходящих HTTP(S)-запросов (V12-09, INF-17): порт isPrivateAddress
 * из screenshot-service/url-policy.js. Запрещает SSRF на private/loopback/
 * link-local/CGNAT/metadata/localhost. Явный allowlist внутренних хостов —
 * env INTEGRATIONS_ALLOWED_HOSTS (точное совпадение hostname через запятую).
 */
export class OutboundUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OutboundUrlError';
  }
}

export type LookupAddress = { address: string; family?: number };
export type LookupFn = (
  hostname: string,
  options: { all: true; verbatim: boolean },
) =>
  | Promise<LookupAddress[] | LookupAddress | string>
  | LookupAddress[]
  | LookupAddress
  | string;

function parseIPv4(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((part) =>
    /^\d{1,3}$/.test(part) ? Number(part) : NaN,
  );
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function parseIPv6(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf('%');
  if (zone !== -1) s = s.slice(0, zone);
  if (s.includes('.')) {
    const idx = s.lastIndexOf(':');
    if (idx === -1) return null;
    const v4 = parseIPv4(s.slice(idx + 1));
    if (!v4) return null;
    s =
      s.slice(0, idx + 1) +
      ((v4[0] << 8) | v4[1]).toString(16) +
      ':' +
      ((v4[2] << 8) | v4[3]).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (part === '') return [];
    const out: number[] = [];
    for (const group of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      out.push(parseInt(group, 16));
    }
    return out;
  };
  const head = parsePart(halves[0]);
  const tail = halves.length === 2 ? parsePart(halves[1]) : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

function isPrivateIPv4(nums: number[]): boolean {
  const [a, b] = nums;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

/** true для любого непубличного (или невалидного — fail closed) адреса. */
export function isPrivateAddress(ip: unknown): boolean {
  if (typeof ip !== 'string') return true;
  let addr = ip.trim();
  if (addr.startsWith('[') && addr.endsWith(']')) addr = addr.slice(1, -1);

  if (net.isIPv4(addr)) {
    const nums = parseIPv4(addr);
    return !nums || isPrivateIPv4(nums);
  }

  const groups = parseIPv6(addr);
  if (!groups) return true;

  const allZero = groups.every((g) => g === 0);
  if (allZero) return true;
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true;
  if ((groups[0] & 0xfe00) === 0xfc00) return true;
  if ((groups[0] & 0xffc0) === 0xfe80) return true;
  if ((groups[0] & 0xff00) === 0xff00) return true;

  const prefixZero = groups.slice(0, 5).every((g) => g === 0);
  if (prefixZero && (groups[5] === 0xffff || groups[5] === 0)) {
    const v4 = [
      groups[6] >> 8,
      groups[6] & 0xff,
      groups[7] >> 8,
      groups[7] & 0xff,
    ];
    return isPrivateIPv4(v4);
  }
  return false;
}

export function isForbiddenHostname(hostname: string): boolean {
  const bare = hostname.replace(/\.+$/, '').toLowerCase();
  if (!bare) return true;
  if (bare === 'localhost' || bare.endsWith('.localhost')) return true;
  if (
    bare === 'metadata.google.internal' ||
    bare.endsWith('.metadata.google.internal')
  )
    return true;
  return false;
}

export function normalizeHost(hostname: string): string {
  let h = hostname.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  return h.replace(/\.+$/, '');
}

export function allowedHostsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return (env.INTEGRATIONS_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((h) => normalizeHost(h))
    .filter(Boolean);
}

export function isAllowedHost(
  hostname: string,
  allowedHosts: string[] = allowedHostsFromEnv(),
): boolean {
  const h = normalizeHost(hostname);
  return allowedHosts.some((a) => normalizeHost(a) === h);
}

export interface OutboundUrlOptions {
  lookup?: LookupFn;
  allowedHosts?: string[];
}

export interface ResolvedOutboundTarget {
  url: URL;
  /** Проверенный IP для пиннинга соединения; null — allowlist-хост (доверенный). */
  address: string | null;
  family: number | null;
}

/**
 * Проверяет URL и резолвит хост ровно один раз. Возвращает проверенный IP,
 * который затем пиннится в сокет (защита от DNS rebinding между проверкой и
 * соединением). Для точного allowlist-хоста address=null (доверенный хост).
 */
export async function resolveOutboundTarget(
  urlString: string,
  opts: OutboundUrlOptions = {},
): Promise<ResolvedOutboundTarget> {
  let parsed: URL;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new OutboundUrlError('Некорректный URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new OutboundUrlError('Разрешены только http/https');
  }
  const hostname = normalizeHost(parsed.hostname);
  if (!hostname) throw new OutboundUrlError('В URL отсутствует хост');

  const allowedHosts = opts.allowedHosts ?? allowedHostsFromEnv();
  if (isAllowedHost(hostname, allowedHosts)) {
    return { url: parsed, address: null, family: null };
  }

  if (isForbiddenHostname(hostname)) {
    throw new OutboundUrlError(`Запрещённый хост: ${hostname}`);
  }
  if (net.isIP(hostname)) {
    if (isPrivateAddress(hostname)) {
      throw new OutboundUrlError(`Адрес ${hostname} не является публичным`);
    }
    const fam = net.isIP(hostname);
    return { url: parsed, address: hostname, family: fam || null };
  }

  const lookup: LookupFn = opts.lookup ?? (dns.promises.lookup as LookupFn);
  let result: Awaited<ReturnType<LookupFn>>;
  try {
    result = await lookup(hostname, { all: true, verbatim: true });
  } catch (err) {
    throw new OutboundUrlError(
      `Не удалось разрешить хост ${hostname}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const entries = Array.isArray(result) ? result : result ? [result] : [];
  if (entries.length === 0) {
    throw new OutboundUrlError(
      `Хост ${hostname} не разрешился ни в один адрес`,
    );
  }
  let pinnedAddress: string | null = null;
  let pinnedFamily: number | null = null;
  for (const entry of entries) {
    const address = typeof entry === 'string' ? entry : entry?.address;
    if (
      typeof address !== 'string' ||
      !net.isIP(address) ||
      isPrivateAddress(address)
    ) {
      throw new OutboundUrlError(
        `Хост ${hostname} указывает на непубличный адрес`,
      );
    }
    if (!pinnedAddress) {
      pinnedAddress = address;
      pinnedFamily = net.isIP(address) || null;
    }
  }
  return { url: parsed, address: pinnedAddress, family: pinnedFamily };
}

export async function assertOutboundHttpUrl(
  urlString: string,
  opts: OutboundUrlOptions = {},
): Promise<URL> {
  return (await resolveOutboundTarget(urlString, opts)).url;
}

function createPinnedLookup(address: string, family: number | null) {
  const fam = family || (net.isIP(address) === 6 ? 6 : 4);
  return (
    _hostname: string,
    options: unknown,
    callback: (err: Error | null, addr?: unknown, fam?: number) => void,
  ) => {
    if (
      options &&
      typeof options === 'object' &&
      (options as { all?: boolean }).all
    ) {
      callback(null, [{ address, family: fam }]);
    } else {
      callback(null, address, fam);
    }
  };
}

export interface PinnedFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

/**
 * HTTP(S)-запрос с пиннингом проверенного IP (V12-09 hardening): резолвит и
 * валидирует адрес самостоятельно через resolveOutboundTarget и передаёт
 * pinned lookup в http(s).request, поэтому повторного DNS-запроса нет.
 * Редиректы не следуются (HTTP 3xx возвращается вызывающему коду).
 */
export async function pinnedFetch(
  urlString: string,
  init: PinnedFetchInit = {},
  opts: OutboundUrlOptions = {},
): Promise<Response> {
  const target = await resolveOutboundTarget(urlString, opts);
  const url = target.url;
  const transport = url.protocol === 'https:' ? https : http;
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (!Object.keys(headers).some((h) => h.toLowerCase() === 'host')) {
    headers.Host = url.host;
  }
  const body = init.body;
  if (
    body !== undefined &&
    !Object.keys(headers).some((h) => h.toLowerCase() === 'content-length')
  ) {
    headers['Content-Length'] = String(Buffer.byteLength(body));
  }
  const bareHost = url.hostname.replace(/^\[|\]$/g, '');
  const lookup = target.address
    ? (createPinnedLookup(target.address, target.family) as never)
    : undefined;

  return await new Promise<Response>((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reject(err);
    };
    const timer = init.timeoutMs
      ? setTimeout(() => {
          fail(new Error('Таймаут запроса'));
          req.destroy();
        }, init.timeoutMs)
      : null;
    timer?.unref?.();
    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: bareHost,
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: init.method ?? 'GET',
        headers,
        lookup,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) =>
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)),
        );
        res.on('end', () => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          const buf = Buffer.concat(chunks);
          const text = buf.toString('utf8');
          const rawHeaders = res.headers;
          const headersObj = {
            get: (name: string) => {
              const v = rawHeaders[name.toLowerCase()];
              return Array.isArray(v) ? v.join(', ') : (v ?? null);
            },
          } as unknown as Headers;
          const status = res.statusCode ?? 0;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            headers: headersObj,
            text: async () => text,
            json: async () => JSON.parse(text),
            arrayBuffer: async () =>
              buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
          } as unknown as Response);
        });
        res.on('error', (err) => fail(err));
      },
    );
    req.on('error', (err) => fail(err));
    if (body !== undefined) req.write(body);
    req.end();
  });
}
