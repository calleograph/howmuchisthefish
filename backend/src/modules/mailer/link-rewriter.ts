/**
 * Переписывание HTML-ссылок письма на подписанный /t/redirect (ADR-0017).
 *
 * Переписываются только абсолютные http(s)-ссылки. Не трогаем:
 * - относительные URL без хоста, mailto:, tel:, cid:, javascript:, #;
 * - собственные трекерные маршруты (/t/*, /api/tracker/*) — особенно /t/report,
 *   иначе «Сообщить о фишинге» превратился бы в ложный клик;
 * - некорректные URL.
 */
export interface RewriteLinksContext {
  signedToken: string;
  rawToken: string;
  publicBaseUrl: string;
  signRedirect: (rawToken: string, url: string) => string;
}

const HREF_RE = /(<a\b[^>]*?\bhref\s*=\s*)(["'])(.*?)\2/gi;

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function isTrackableLink(
  rawHref: string,
  publicBaseUrl: string,
): string | null {
  const href = rawHref.trim().replace(/&amp;/gi, '&');
  if (!href) return null;
  // Только абсолютные http(s); относительные без хоста, mailto:, tel:, # и т.п. пропускаем.
  if (!/^https?:\/\//i.test(href)) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  // Собственные трекерные/служебные маршруты не оборачиваем.
  if (
    url.pathname.startsWith('/t/') ||
    url.pathname.startsWith('/api/tracker')
  ) {
    return null;
  }
  const base = publicBaseUrl.replace(/\/$/, '');
  if (base) {
    try {
      const baseUrl = new URL(base);
      if (
        url.origin === baseUrl.origin &&
        url.pathname.startsWith('/internal/')
      ) {
        return null;
      }
    } catch {
      // некорректный PUBLIC_BASE_URL не мешает проверке ссылки
    }
  }
  return href;
}

export function rewriteTrackingLinks(
  html: string,
  ctx: RewriteLinksContext,
): string {
  if (!html) return html;
  const publicBase = ctx.publicBaseUrl.replace(/\/$/, '');
  return html.replace(
    HREF_RE,
    (match, prefix: string, quote: string, rawHref: string) => {
      const href = isTrackableLink(rawHref, publicBase);
      if (!href) return match;
      const sig = ctx.signRedirect(ctx.rawToken, href);
      const redirectUrl =
        `${publicBase}/t/redirect?token=${encodeURIComponent(ctx.signedToken)}` +
        `&to=${encodeURIComponent(href)}&sig=${encodeURIComponent(sig)}`;
      return `${prefix}${quote}${escapeAttr(redirectUrl)}${quote}`;
    },
  );
}
