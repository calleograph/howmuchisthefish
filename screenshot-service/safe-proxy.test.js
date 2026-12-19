'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const { createSafeProxyServer, resolveAndValidateHost, parseHostPort } = require('./safe-proxy');

test('parseHostPort разбирает host:port, IPv6 и значение по умолчанию', () => {
  assert.deepEqual(parseHostPort('example.org:8443'), ['example.org', 8443]);
  assert.deepEqual(parseHostPort('example.org'), ['example.org', 443]);
  assert.deepEqual(parseHostPort('[2001:db8::1]:443'), ['2001:db8::1', 443]);
});

test('resolveAndValidateHost: публичный адрес возвращается (пиннинг), приватный/смешанный — отклоняются', async () => {
  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  assert.equal(await resolveAndValidateHost('example.org', publicLookup), '93.184.216.34');

  const privateLookup = async () => [{ address: '10.0.0.5', family: 4 }];
  await assert.rejects(() => resolveAndValidateHost('internal.example', privateLookup), /приватный/i);

  // DNS rebinding: и публичный, и приватный ответ — отклоняем
  const mixedLookup = async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '127.0.0.1', family: 4 },
  ];
  await assert.rejects(() => resolveAndValidateHost('rebind.example', mixedLookup), /приватный/i);

  await assert.rejects(() => resolveAndValidateHost('localhost', publicLookup), /localhost/);
  await assert.rejects(() => resolveAndValidateHost('metadata.google.internal', publicLookup), /metadata/);
  // IP-литералы проверяются без DNS
  await assert.rejects(() => resolveAndValidateHost('169.254.169.254', publicLookup), /Приватный IP/);
  assert.equal(await resolveAndValidateHost('8.8.8.8', publicLookup), '8.8.8.8');
});

test('прокси отклоняет CONNECT к приватному адресу (403) и не открывает соединение', async () => {
  const server = createSafeProxyServer({
    lookupImpl: async () => [{ address: '127.0.0.1', family: 4 }],
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const response = await new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.write('CONNECT internal.example:443 HTTP/1.1\r\nHost: internal.example:443\r\n\r\n');
      });
      let data = '';
      socket.on('data', (chunk) => {
        data += chunk.toString('utf8');
        if (data.includes('\r\n\r\n')) {
          socket.destroy();
          resolve(data);
        }
      });
      socket.on('error', reject);
      socket.setTimeout(5000, () => reject(new Error('timeout')));
    });
    assert.match(response, /^HTTP\/1\.1 403 Forbidden/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('прокси отклоняет обычный HTTP-запрос к приватному хосту (403)', async () => {
  const server = createSafeProxyServer({
    lookupImpl: async () => [{ address: '192.168.1.10', family: 4 }],
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const response = await new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.write('GET http://intranet.example/secret HTTP/1.1\r\nHost: intranet.example\r\nConnection: close\r\n\r\n');
      });
      let data = '';
      socket.on('data', (chunk) => (data += chunk.toString('utf8')));
      socket.on('end', () => resolve(data));
      socket.on('error', reject);
      socket.setTimeout(5000, () => reject(new Error('timeout')));
    });
    assert.match(response, /^HTTP\/1\.1 403/);
    assert.doesNotMatch(response, /secret/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
