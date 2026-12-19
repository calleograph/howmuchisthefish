'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isPrivateAddress, assertPublicHttpUrl } = require('./url-policy');

test('isPrivateAddress: приватные и служебные IPv4', () => {
  for (const ip of [
    '127.0.0.1',
    '127.255.255.255',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.1',
    '169.254.169.254',
    '100.64.0.1',
    '100.127.255.255',
    '224.0.0.1',
    '239.255.255.255',
    '240.0.0.1',
    '255.255.255.255',
    '0.0.0.0',
    '0.1.2.3',
  ]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
});

test('isPrivateAddress: публичные IPv4', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '192.169.0.1']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('isPrivateAddress: IPv6 приватные и служебные', () => {
  for (const ip of [
    '::1',
    '::',
    'fc00::1',
    'fd12:3456:789a::1',
    'fe80::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '::ffff:192.168.1.1',
    '::ffff:169.254.169.254',
  ]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
});

test('isPrivateAddress: публичные IPv6 и IPv4-mapped публичные', () => {
  for (const ip of [
    '2001:4860:4860::8888',
    '2606:4700:4700::1111',
    '::ffff:8.8.8.8',
    '::ffff:808:808',
  ]) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('isPrivateAddress: невалидный адрес блокируется (fail closed)', () => {
  assert.equal(isPrivateAddress('example.com'), true);
  assert.equal(isPrivateAddress(''), true);
  assert.equal(isPrivateAddress('999.1.1.1'), true);
});

test('assertPublicHttpUrl: запрещённые протоколы', async () => {
  for (const url of [
    'ftp://example.com/file',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,hi',
  ]) {
    await assert.rejects(() => assertPublicHttpUrl(url), /http\/https|Некорректный/);
  }
});

test('assertPublicHttpUrl: localhost и metadata запрещены', async () => {
  const lookup = async () => {
    throw new Error('lookup не должен вызываться');
  };
  for (const url of [
    'http://localhost/',
    'http://LOCALHOST/',
    'http://localhost./',
    'http://foo.localhost/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://metadata.google.internal./',
  ]) {
    await assert.rejects(() => assertPublicHttpUrl(url, lookup), /Запрещённый хост/);
  }
});

test('assertPublicHttpUrl: IP-литералы проверяются без DNS', async () => {
  const lookup = async () => {
    throw new Error('lookup не должен вызываться');
  };
  for (const url of [
    'http://127.0.0.1/',
    'http://10.0.0.5/admin',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.1.1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[fd00::1]/',
  ]) {
    await assert.rejects(() => assertPublicHttpUrl(url, lookup), /не является публичным/);
  }

  const publicUrl = await assertPublicHttpUrl('http://8.8.8.8/x', lookup);
  assert.equal(publicUrl.href, 'http://8.8.8.8/x');

  const publicV6 = await assertPublicHttpUrl('https://[2606:4700:4700::1111]/', lookup);
  assert.equal(publicV6.href, 'https://[2606:4700:4700::1111]/');
});

test('assertPublicHttpUrl: DNS со всеми публичными адресами', async () => {
  let calledWith = null;
  const lookup = async (host, options) => {
    calledWith = { host, options };
    return [
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
    ];
  };
  const parsed = await assertPublicHttpUrl('HTTP://Example.COM:80/a/../b', lookup);
  assert.equal(parsed.href, 'http://example.com/b');
  assert.deepEqual(calledWith, { host: 'example.com', options: { all: true, verbatim: true } });
});

test('assertPublicHttpUrl: DNS с приватным адресом отклоняется', async () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '::1', '::ffff:192.168.0.1', 'fd00::1']) {
    const lookup = async () => [{ address, family: address.includes(':') ? 6 : 4 }];
    await assert.rejects(() => assertPublicHttpUrl('https://suspicious.example/', lookup), /непубличный адрес/);
  }
});

test('assertPublicHttpUrl: DNS с публичным и приватным адресом отклоняется', async () => {
  const lookup = async () => [
    { address: '8.8.8.8', family: 4 },
    { address: '192.168.1.10', family: 4 },
  ];
  await assert.rejects(() => assertPublicHttpUrl('https://mixed.example/', lookup), /непубличный адрес/);
});

test('assertPublicHttpUrl: пустой ответ DNS и сбой DNS отклоняются', async () => {
  await assert.rejects(
    () => assertPublicHttpUrl('https://empty.example/', async () => []),
    /не разрешился/,
  );
  await assert.rejects(
    () =>
      assertPublicHttpUrl('https://broken.example/', async () => {
        throw new Error('ENOTFOUND');
      }),
    /Не удалось разрешить хост/,
  );
});

test('assertPublicHttpUrl: некорректный URL отклоняется', async () => {
  await assert.rejects(() => assertPublicHttpUrl('not a url'), /Некорректный URL/);
});
