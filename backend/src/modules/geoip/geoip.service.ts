import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { existsSync, readFileSync } from 'fs';
import { isIP } from 'net';
import { Reader, type CityResponse } from 'maxmind';

export interface GeoLocation {
  internal: boolean;
  country?: string;
  countryCode?: string;
  region?: string;
  city?: string;
  lat?: number;
  lon?: number;
  timezone?: string;
  isp?: string;
}

/**
 * Offline GeoIP (ADR-0012): читает DB-IP Lite City .mmdb (формат MaxMind).
 * Если база не скачана/недоступна — события сохраняются без гео (graceful
 * degradation), приватные IP всегда помечаются internal без обращения к базе.
 */
@Injectable()
export class GeoipService implements OnModuleInit {
  private readonly logger = new Logger(GeoipService.name);
  private reader: Reader<CityResponse> | null = null;
  private readonly dbPath: string;

  constructor(private readonly config: ConfigService) {
    this.dbPath = this.config.get<string>(
      'GEOIP_DB_PATH',
      '/data/geoip/dbip-city-lite.mmdb',
    );
  }

  onModuleInit() {
    this.open(this.dbPath);
  }

  /** Явная загрузка базы (используется в тестах и при обновлении файла). */
  open(path: string): boolean {
    try {
      if (!path || !existsSync(path)) {
        this.reader = null;
        this.logger.warn(
          `GeoIP база не найдена: ${path} — геообогащение отключено`,
        );
        return false;
      }
      this.reader = new Reader<CityResponse>(readFileSync(path));
      this.logger.log(`GeoIP база загружена: ${path}`);
      return true;
    } catch (err) {
      this.reader = null;
      this.logger.warn(
        `Не удалось открыть GeoIP базу ${path}: ${(err as Error).message}`,
      );
      return false;
    }
  }

  get available(): boolean {
    return !!this.reader;
  }

  lookup(ip: string | null | undefined): GeoLocation | null {
    const normalized = normalizeIp(ip);
    if (!normalized) return null;
    if (isPrivateIp(normalized)) return { internal: true };
    if (!this.reader) return null;
    try {
      const res = this.reader.get(normalized);
      if (!res) return { internal: false };
      const pick = (
        names?: { ru?: string; en?: string } | null,
        fallback?: string,
      ) => names?.ru || names?.en || fallback;
      const countryCode = res.country?.iso_code;
      return {
        internal: false,
        country: pick(res.country?.names, countryCode),
        countryCode,
        region: pick(res.subdivisions?.[0]?.names),
        city: pick(res.city?.names),
        lat: res.location?.latitude,
        lon: res.location?.longitude,
        timezone: res.location?.time_zone,
        isp:
          (
            res as unknown as {
              traits?: {
                isp?: string;
                autonomous_system_organization?: string;
              };
            }
          ).traits?.isp ??
          (
            res as unknown as {
              traits?: { autonomous_system_organization?: string };
            }
          ).traits?.autonomous_system_organization,
      };
    } catch (err) {
      this.logger.debug(
        `GeoIP lookup failed for ${normalized}: ${(err as Error).message}`,
      );
      return null;
    }
  }
}

export function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let ip = raw.trim();
  if (!ip) return null;
  if (ip.startsWith('[')) {
    const end = ip.indexOf(']');
    if (end > 0) ip = ip.slice(1, end);
  } else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) {
    ip = ip.split(':')[0];
  }
  if (ip.toLowerCase().startsWith('::ffff:')) {
    const tail = ip.slice(7);
    if (isIP(tail) === 4) {
      ip = tail;
    } else {
      // IPv4-mapped IPv6 в hex-форме: ::ffff:7f00:1 → 127.0.0.1
      const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(tail);
      if (hex) {
        const hi = parseInt(hex[1], 16);
        const lo = parseInt(hex[2], 16);
        ip = `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
      }
    }
  }
  return isIP(ip) ? ip : null;
}

/** Приватные/служебные диапазоны IPv4/IPv6 — не геолоцируются. */
export function isPrivateIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    const parts = ip.split('.').map((p) => Number(p));
    if (
      parts.length !== 4 ||
      parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)
    )
      return true;
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 192 && b === 0 && parts[2] === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    const first = parseInt(lower.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true; // multicast
    return false;
  }
  return true;
}
