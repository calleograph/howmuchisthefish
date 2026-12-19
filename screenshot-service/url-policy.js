'use strict';

/**
 * Проверка URL для screenshot-service: запрет SSRF на приватные,
 * loopback, link-local, CGNAT, multicast и служебные адреса (ADR-0006).
 */
const dns = require('dns');
const net = require('net');

function parseIPv4(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function parseIPv6(ip) {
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
  const parsePart = (part) => {
    if (part === '') return [];
    const out = [];
    for (const group of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      out.push(parseInt(group, 16));
    }
    return out;
  };
  const head = parsePart(halves[0]);
  const tail = halves.length === 2 ? parsePart(halves[1]) : [];
  if (!head || !tail) return null;
  if (halves.length === 1) {
    return head.length === 8 ? head : null;
  }
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array(missing).fill(0), ...tail];
}

function isPrivateIPv4(nums) {
  const [a, b] = nums;
  if (a === 0) return true; // 0.0.0.0/8 — unspecified
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // loopback 127.0.0.0/8
  if (a === 169 && b === 254) return true; // link-local 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a >= 224) return true; // multicast 224.0.0.0/4, reserved 240.0.0.0/4, broadcast
  return false;
}

/**
 * true для любого непубличного (или невалидного — fail closed) адреса.
 */
function isPrivateAddress(ip) {
  if (typeof ip !== 'string') return true;
  let addr = ip.trim();
  if (addr.startsWith('[') && addr.endsWith(']')) addr = addr.slice(1, -1);

  if (net.isIPv4(addr)) {
    const nums = parseIPv4(addr);
    return !nums || isPrivateIPv4(nums);
  }

  const groups = parseIPv6(addr);
  if (!groups) return true;

  // :: (unspecified) и ::1 (loopback)
  const allZero = groups.every((g) => g === 0);
  if (allZero) return true;
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true;

  // fc00::/7 unique local
  if ((groups[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10 link-local
  if ((groups[0] & 0xffc0) === 0xfe80) return true;
  // ff00::/8 multicast
  if ((groups[0] & 0xff00) === 0xff00) return true;

  // IPv4-mapped (::ffff:0:0/96) и IPv4-compatible (::/96) — проверяем вложенный IPv4
  const prefixZero = groups.slice(0, 5).every((g) => g === 0);
  if (prefixZero && (groups[5] === 0xffff || groups[5] === 0)) {
    const v4 = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
    return isPrivateIPv4(v4);
  }

  return false;
}

function isForbiddenHostname(hostname) {
  const bare = hostname.replace(/\.+$/, '');
  if (!bare) return true;
  if (bare === 'localhost' || bare.endsWith('.localhost')) return true;
  if (bare === 'metadata.google.internal' || bare.endsWith('.metadata.google.internal')) return true;
  return false;
}

/**
 * Проверяет, что URL — http/https, хост не служебный, а все IP-адреса
 * (литерал или результат DNS lookup) публичные. Возвращает нормализованный
 * объект URL. lookupImpl подменяется в тестах.
 */
async function assertPublicHttpUrl(urlString, lookupImpl) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new Error('Некорректный URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Разрешены только http/https');
  }

  let hostname = parsed.hostname.toLowerCase();
  if (hostname.startsWith('[') && hostname.endsWith(']')) hostname = hostname.slice(1, -1);
  if (!hostname) throw new Error('В URL отсутствует хост');

  const bareHost = hostname.replace(/\.+$/, '');
  if (isForbiddenHostname(hostname)) {
    throw new Error(`Запрещённый хост: ${bareHost || hostname}`);
  }

  if (net.isIP(bareHost)) {
    if (isPrivateAddress(bareHost)) {
      throw new Error(`Адрес ${bareHost} не является публичным`);
    }
    return parsed;
  }

  const lookup = lookupImpl || dns.promises.lookup;
  let result;
  try {
    result = await lookup(bareHost, { all: true, verbatim: true });
  } catch (err) {
    throw new Error(`Не удалось разрешить хост ${bareHost}: ${err && err.message ? err.message : err}`);
  }

  const entries = Array.isArray(result) ? result : result ? [result] : [];
  if (entries.length === 0) {
    throw new Error(`Хост ${bareHost} не разрешился ни в один адрес`);
  }

  for (const entry of entries) {
    const address = typeof entry === 'string' ? entry : entry && entry.address;
    if (typeof address !== 'string' || !net.isIP(address) || isPrivateAddress(address)) {
      throw new Error(`Хост ${bareHost} указывает на непубличный адрес`);
    }
  }

  return parsed;
}

module.exports = { isPrivateAddress, assertPublicHttpUrl };
