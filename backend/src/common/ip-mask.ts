/**
 * Единая маскировка IP для ленты событий, аналитики, CSV и журнала аудита.
 * Полный IP доступен только по праву secrets:reveal; иначе один стандарт:
 * IPv4 → первые 3 октета (.x), IPv6 → первые 2 группы (x), IPv4-mapped IPv6
 * (в т.ч. hex-запись ::ffff:7f00:1) распознаётся как IPv4.
 */
export function maskIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const clean = ip.trim();
  const mappedDotted =
    /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(clean);
  if (mappedDotted) {
    return `::ffff:${mappedDotted[1]}.${mappedDotted[2]}.${mappedDotted[3]}.x`;
  }
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(clean);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    return `::ffff:${hi >> 8}.${hi & 255}.${lo >> 8}.x`;
  }
  if (clean.includes('.')) {
    const parts = clean.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.x`;
  }
  if (clean.includes(':')) {
    const groups = clean.split(':').filter(Boolean);
    return groups.length ? `${groups.slice(0, 2).join(':')}:x` : 'x';
  }
  return 'x.x.x.x';
}
