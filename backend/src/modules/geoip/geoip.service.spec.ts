jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));

import { GeoipService, isPrivateIp, normalizeIp } from './geoip.service';

describe('GeoIP helpers', () => {
  it('normalizeIp снимает ::ffff:, порт и скобки IPv6', () => {
    expect(normalizeIp('::ffff:203.0.113.10')).toBe('203.0.113.10');
    expect(normalizeIp('::ffff:7f00:1')).toBe('127.0.0.1');
    expect(normalizeIp('::ffff:cb00:710a')).toBe('203.0.113.10');
    expect(normalizeIp('203.0.113.10:1234')).toBe('203.0.113.10');
    expect(normalizeIp('[2001:db8::1]:443')).toBe('2001:db8::1');
    expect(normalizeIp('not-an-ip')).toBeNull();
    expect(normalizeIp(null)).toBeNull();
  });

  it('isPrivateIp распознаёт приватные, служебные и публичные адреса', () => {
    for (const ip of [
      '10.0.0.5',
      '172.16.1.1',
      '172.31.255.1',
      '192.168.1.7',
      '127.0.0.1',
      '::1',
      'fc00::1',
      'fe80::1',
    ]) {
      expect(isPrivateIp(ip)).toBe(true);
    }
    for (const ip of [
      '203.0.113.10',
      '198.51.100.8',
      '198.51.100.8',
      '2001:4860:4860::8888',
    ]) {
      expect(isPrivateIp(ip)).toBe(false);
    }
  });
});

describe('GeoipService', () => {
  const config = {
    get: (_k: string, fb?: string) => fb ?? '/nonexistent.mmdb',
  } as any;

  it('без базы: приватный IP помечается internal, публичный — null (graceful degradation)', () => {
    const svc = new GeoipService(config);
    expect(svc.available).toBe(false);
    expect(svc.lookup('192.168.1.10')).toEqual({ internal: true });
    expect(svc.lookup('203.0.113.10')).toBeNull();
    expect(svc.lookup(undefined)).toBeNull();
  });

  it('с reader: возвращает страну/регион/город/координаты и таймзону', () => {
    const svc = new GeoipService(config);
    (svc as any).reader = {
      get: jest.fn().mockReturnValue({
        country: { iso_code: 'DE', names: { en: 'Germany', ru: 'Германия' } },
        subdivisions: [{ names: { en: 'Bavaria', ru: 'Бавария' } }],
        city: { names: { en: 'Munich', ru: 'Мюнхен' } },
        location: {
          latitude: 48.137,
          longitude: 11.575,
          time_zone: 'Europe/Berlin',
        },
      }),
    };
    const geo = svc.lookup('203.0.113.10');
    expect(geo).toEqual({
      internal: false,
      country: 'Германия',
      countryCode: 'DE',
      region: 'Бавария',
      city: 'Мюнхен',
      lat: 48.137,
      lon: 11.575,
      timezone: 'Europe/Berlin',
      isp: undefined,
    });
  });

  it('с reader: неизвестный IP даёт internal=false без полей', () => {
    const svc = new GeoipService(config);
    (svc as any).reader = { get: jest.fn().mockReturnValue(null) };
    expect(svc.lookup('203.0.113.11')).toEqual({ internal: false });
  });
});
