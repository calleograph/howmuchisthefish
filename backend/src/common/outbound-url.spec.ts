import {
  allowedHostsFromEnv,
  assertOutboundHttpUrl,
  isAllowedHost,
  isForbiddenHostname,
  isPrivateAddress,
  OutboundUrlError,
  resolveOutboundTarget,
} from './outbound-url';

const ip = (...parts: number[]) => parts.join('.');

const publicLookup = jest.fn(async () => [
  { address: '203.0.113.10', family: 4 },
]);
const privateLookup = jest.fn(async () => [{ address: '10.0.0.5', family: 4 }]);

describe('outbound-url (V12-09, SSRF-политика)', () => {
  beforeEach(() => {
    publicLookup.mockClear();
    privateLookup.mockClear();
  });

  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.1',
    ip(169, 254, 169, 254),
    ip(100, 64, 0, 1),
    '0.0.0.0',
    ip(224, 0, 0, 1),
    '::1',
    '::',
    'fc00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    'not-an-ip',
    '',
  ])('isPrivateAddress(%j) = true', (ip) => {
    expect(isPrivateAddress(ip)).toBe(true);
  });

  it.each([
    '203.0.113.11',
    '198.51.100.20',
    ip(172, 32, 0, 1),
    '2606:4700:4700::1111',
  ])('isPrivateAddress(%j) = false', (ip) => {
    expect(isPrivateAddress(ip)).toBe(false);
  });

  it('запрещает localhost/metadata и не http(s)', async () => {
    expect(isForbiddenHostname('localhost')).toBe(true);
    expect(isForbiddenHostname('foo.localhost')).toBe(true);
    expect(isForbiddenHostname('metadata.google.internal')).toBe(true);
    await expect(
      assertOutboundHttpUrl('ftp://example.com/file'),
    ).rejects.toBeInstanceOf(OutboundUrlError);
    await expect(assertOutboundHttpUrl('not a url')).rejects.toBeInstanceOf(
      OutboundUrlError,
    );
  });

  it.each([
    'http://127.0.0.1/hook',
    'http://localhost/hook',
    `http://${ip(169, 254, 169, 254)}/latest/meta-data`,
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://[::1]/hook',
    'http://10.0.0.1/hook',
  ])('отклоняет приватный/служебный URL %s', async (url) => {
    await expect(assertOutboundHttpUrl(url)).rejects.toThrow(OutboundUrlError);
  });

  it('отклоняет хост, DNS которого указывает на приватный адрес', async () => {
    await expect(
      assertOutboundHttpUrl('https://internal.example/hook', {
        lookup: privateLookup,
      }),
    ).rejects.toThrow(/непубличный адрес/);
    expect(privateLookup).toHaveBeenCalledWith('internal.example', {
      all: true,
      verbatim: true,
    });
  });

  it('пропускает публичный хост и точный allowlist внутреннего хоста', async () => {
    const parsed = await assertOutboundHttpUrl('https://public.example/hook', {
      lookup: publicLookup,
      allowedHosts: [],
    });
    expect(parsed.hostname).toBe('public.example');
    expect(publicLookup).toHaveBeenCalled();

    await expect(
      assertOutboundHttpUrl('http://odata.corp.local/api', {
        lookup: jest.fn(),
        allowedHosts: ['odata.corp.local'],
      }),
    ).resolves.toBeInstanceOf(URL);
  });

  it('resolveOutboundTarget возвращает проверенный IP для пиннинга соединения', async () => {
    const target = await resolveOutboundTarget('https://public.example/hook', {
      lookup: publicLookup,
      allowedHosts: [],
    });
    expect(target.address).toBe('203.0.113.10');
    expect(target.family).toBe(4);
    const allow = await resolveOutboundTarget('http://127.0.0.1/hook', {
      allowedHosts: ['127.0.0.1'],
    });
    expect(allow.address).toBeNull();
  });

  it('allowlist из env — точное совпадение hostname, без суффиксов', () => {
    const hosts = allowedHostsFromEnv({
      INTEGRATIONS_ALLOWED_HOSTS: ' OData.Corp.Local., 10.0.0.5 ',
    } as NodeJS.ProcessEnv);
    expect(hosts).toEqual(['odata.corp.local', '10.0.0.5']);
    expect(isAllowedHost('odata.corp.local', hosts)).toBe(true);
    expect(isAllowedHost('evil.odata.corp.local', hosts)).toBe(false);
    expect(isAllowedHost('10.0.0.5', hosts)).toBe(true);
  });
});
