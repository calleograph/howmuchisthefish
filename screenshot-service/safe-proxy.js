'use strict';

/**
 * Локальный HTTP/HTTPS-прокси с пиннингом IP (ADR-0011): Chromium направляет
 * ВСЕ запросы через него, прокси сам резолвит хост, проверяет, что все адреса
 * публичные, и соединяется ТОЛЬКО с проверенным IP. Это закрывает DNS
 * rebinding: Chromium не резолвит DNS самостоятельно, а проверка и соединение
 * используют один и тот же адрес.
 */
const http = require('http');
const net = require('net');
const dns = require('dns');
const { isPrivateAddress } = require('./url-policy');

function bareHostname(hostname) {
  return String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
}

async function resolveAndValidateHost(hostname, lookupImpl) {
  const host = bareHostname(hostname);
  if (!host) throw new Error('Пустой хост');
  if (host === 'localhost' || host.endsWith('.localhost')) {
    throw new Error('localhost запрещён');
  }
  if (host === 'metadata.google.internal' || host.endsWith('.metadata.google.internal')) {
    throw new Error('metadata-сервис запрещён');
  }
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new Error('Приватный IP запрещён');
    return host;
  }
  const lookup = lookupImpl || dns.promises.lookup;
  const records = await lookup(host, { all: true, verbatim: true });
  const list = Array.isArray(records) ? records : [records];
  if (list.length === 0) throw new Error('DNS не вернул адресов');
  const normalized = list.map((r) => (typeof r === 'string' ? { address: r } : r));
  // Если среди ответов есть хотя бы один приватный адрес — отклоняем весь хост.
  if (normalized.some((r) => isPrivateAddress(r.address))) {
    throw new Error('Хост разрешается в приватный адрес');
  }
  return normalized[0].address;
}

function parseHostPort(target) {
  const s = String(target || '');
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end === -1) throw new Error('Некорректный адрес');
    const port = Number(s.slice(end + 2)) || 443;
    return [s.slice(1, end), port];
  }
  const idx = s.lastIndexOf(':');
  if (idx === -1) return [s, 443];
  return [s.slice(0, idx), Number(s.slice(idx + 1)) || 443];
}

function validPort(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function createSafeProxyServer(options = {}) {
  const lookupImpl = options.lookupImpl;
  const server = http.createServer((req, res) => {
    // Обычный HTTP-запрос через прокси: req.url — абсолютный URL.
    let url;
    try {
      url = new URL(req.url);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Bad Request');
      return;
    }
    if (url.protocol !== 'http:') {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Only http/https');
      return;
    }
    const port = Number(url.port) || 80;
    resolveAndValidateHost(url.hostname, lookupImpl)
      .then((ip) => {
        const proxyReq = http.request(
          {
            host: ip,
            port,
            method: req.method,
            path: `${url.pathname}${url.search}`,
            headers: { ...req.headers, host: url.host },
            setHost: false,
            timeout: 15000,
          },
          (proxyRes) => {
            res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
            proxyRes.pipe(res);
          },
        );
        proxyReq.on('timeout', () => proxyReq.destroy(new Error('timeout')));
        proxyReq.on('error', () => {
          if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
          res.end('Bad Gateway');
        });
        req.pipe(proxyReq);
      })
      .catch(() => {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
      });
  });

  server.on('connect', (req, clientSocket, head) => {
    clientSocket.on('error', () => {});
    let host;
    let port;
    try {
      [host, port] = parseHostPort(req.url);
    } catch {
      clientSocket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    if (!validPort(port)) {
      clientSocket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    resolveAndValidateHost(host, lookupImpl)
      .then((ip) => {
        const upstream = net.connect({ host: ip, port });
        upstream.setTimeout(20000, () => upstream.destroy());
        upstream.on('connect', () => {
          clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head && head.length) upstream.write(head);
          upstream.pipe(clientSocket);
          clientSocket.pipe(upstream);
        });
        upstream.on('error', () => {
          if (!clientSocket.destroyed) {
            clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
          }
        });
      })
      .catch(() => {
        if (!clientSocket.destroyed) {
          clientSocket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        }
      });
  });

  return server;
}

module.exports = {
  createSafeProxyServer,
  resolveAndValidateHost,
  parseHostPort,
};
