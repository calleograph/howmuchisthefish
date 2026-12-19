import type { Request, Response } from 'express';

export function readCookie(req: Request, name: string): string | undefined {
  const raw = req.headers?.cookie;
  if (!raw) return undefined;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return undefined;
}

/**
 * Secure-флаг cookie: явное COOKIE_SECURE=false разрешает HTTP-стенд даже при
 * NODE_ENV=production (для HTTPS production значение по умолчанию true).
 */
export function isCookieSecure(): boolean {
  const explicit = process.env.COOKIE_SECURE;
  if (explicit === 'true') return true;
  if (explicit === 'false') return false;
  return process.env.NODE_ENV === 'production';
}

export function setRefreshCookie(
  res: Response,
  value: string,
  maxAgeMs: number,
) {
  const secure = isCookieSecure();
  res.cookie('hmf_refresh', value, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/api/auth',
    maxAge: maxAgeMs,
  });
}

export function clearRefreshCookie(res: Response) {
  const secure = isCookieSecure();
  res.clearCookie('hmf_refresh', {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/api/auth',
  });
}
