/**
 * E2E-сценарий HowMuchIsTheFish на реальном процессе backend + PostgreSQL +
 * pg-boss + локальный SMTP-приёмник + локальный webhook-приёмник.
 *
 * Запуск: TEST_DATABASE_URL=postgresql://... npm run test:e2e
 * (собирает dist и запускает node test/e2e.mjs). Очередь и планировщик
 * работают по-настоящему — проверяется сквозной путь кампании.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcrypt');

const backendDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('Укажите TEST_DATABASE_URL (PostgreSQL для e2e).');
  process.exit(1);
}

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const JWT_SECRET = 'e2e-jwt-secret-value-1234567890abcdef';
const MASTER_KEY = 'e2e-master-key-value-1234567890abcdef';
const CRED_KEY = 'e2e-credential-key-value-1234567890abcd';
const storageDir = mkdtempSync(join(tmpdir(), 'hmf-e2e-'));
const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });

let passed = 0;
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(
  fn,
  { timeout = 15000, interval = 150, label = 'condition' } = {},
) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    last = await fn();
    if (last) return last;
    await sleep(interval);
  }
  throw new Error(`Таймаут ожидания: ${label}`);
}

async function api(method, path, { token, body, cookie, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return {
    status: res.status,
    headers: res.headers,
    text,
    body: json,
    setCookies,
  };
}

function refreshCookieFrom(res) {
  const raw = res.setCookies.find((c) => c.startsWith('hmf_refresh=')) || '';
  return raw.split(';')[0];
}

// ---------- TOTP (RFC 6238) ----------
function base32Decode(input) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of input.replace(/=+$/g, '').toUpperCase()) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
function generateTotp(secret) {
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1000000).padStart(6, '0');
}
function signRedirect(rawToken, url) {
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(JWT_SECRET),
      Buffer.from('hmf-tracking-v1'),
      Buffer.from('redirect'),
      32,
    ),
  );
  return createHmac('sha256', key)
    .update(`redirect:${rawToken}:${url}`)
    .digest('base64url');
}

// ---------- Локальный SMTP-приёмник ----------
const smtpMessages = [];
function startFakeSmtp() {
  return new Promise((resolve) => {
    const server = createNetServer((socket) => {
      socket.write('220 localhost ESMTP ready\r\n');
      let buffer = '';
      let inData = false;
      let data = '';
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        while (true) {
          if (inData) {
            const end = buffer.indexOf('\r\n.\r\n');
            if (end === -1) break;
            data += buffer.slice(0, end);
            buffer = buffer.slice(end + 5);
            smtpMessages.push(data);
            data = '';
            inData = false;
            socket.write('250 2.0.0 OK queued\r\n');
            continue;
          }
          const idx = buffer.indexOf('\r\n');
          if (idx === -1) break;
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const cmd = line.slice(0, 4).toUpperCase();
          if (cmd === 'EHLO' || cmd === 'HELO')
            socket.write('250-localhost\r\n250 SIZE 10485760\r\n');
          else if (cmd === 'MAIL' || cmd === 'RCPT')
            socket.write('250 2.1.0 OK\r\n');
          else if (cmd === 'DATA') {
            inData = true;
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          } else if (cmd === 'QUIT') {
            socket.write('221 Bye\r\n');
            socket.end();
          } else if (cmd === 'RSET' || cmd === 'NOOP')
            socket.write('250 OK\r\n');
          else socket.write('250 OK\r\n');
        }
      });
      socket.on('error', () => undefined);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

// ---------- Локальный webhook-приёмник ----------
const webhookRequests = [];
function startWebhookReceiver() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        webhookRequests.push({
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ok');
      });
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function cleanDatabase() {
  await prisma.$executeRawUnsafe('DROP SCHEMA IF EXISTS pgboss CASCADE');
  const tables = await prisma.$queryRawUnsafe(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`,
  );
  if (tables.length) {
    await prisma.$executeRawUnsafe(
      `TRUNCATE TABLE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`,
    );
  }
}

async function main() {
  console.log('E2E HowMuchIsTheFish: подготовка окружения…');
  const smtpServer = await startFakeSmtp();
  const webhookServer = await startWebhookReceiver();
  const smtpPort = smtpServer.address().port;
  const webhookPort = webhookServer.address().port;
  await cleanDatabase();

  const serverLogs = [];
  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: backendDir,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(PORT),
      DATABASE_URL: databaseUrl,
      JWT_SECRET,
      APP_MASTER_KEY: MASTER_KEY,
      CREDENTIAL_ENCRYPTION_KEY: CRED_KEY,
      PUBLIC_BASE_URL: BASE,
      STORAGE_ROOT: storageDir,
      LOG_LEVEL: 'warn',
      RATE_LIMIT_MAX: '100000',
      SMTP_ALLOW_INSECURE: 'true',
      SCHEDULER_INTERVAL_MS: '400',
      // Allowlist внутренних хостов для локального webhook-приёмника (V12-09).
      INTEGRATIONS_ALLOWED_HOSTS: '127.0.0.1',
      COOKIE_SECURE: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => serverLogs.push(d.toString()));
  child.stderr.on('data', (d) => serverLogs.push(d.toString()));

  const cleanup = async () => {
    child.kill('SIGTERM');
    await new Promise((r) => {
      child.once('exit', r);
      setTimeout(() => {
        child.kill('SIGKILL');
        r();
      }, 4000);
    });
    smtpServer.close();
    webhookServer.close();
    await prisma.$disconnect().catch(() => undefined);
    rmSync(storageDir, { recursive: true, force: true });
  };

  try {
    await waitFor(
      async () => {
        try {
          const r = await fetch(`${BASE}/health`);
          return r.ok;
        } catch {
          return false;
        }
      },
      { timeout: 45000, interval: 300, label: 'backend /health' },
    );

    // ---------- Пользователи и вход ----------
    const password = 'TestPassword123!';
    await prisma.user.create({
      data: {
        email: 'admin@example.org',
        firstName: 'Админ',
        lastName: 'Тест',
        role: 'ADMIN',
        passwordHash: await bcrypt.hash(password, 4),
      },
    });

    let adminToken = '';
    let adminCookie = '';
    let operatorToken = '';
    let viewerToken = '';
    let auditorToken = '';
    let viewerId = '';

    const login = async (email, pwd = password, totp) =>
      api('POST', '/api/auth/login', { body: { email, password: pwd, totp } });

    await step(
      'health и metrics публичны, версия не раскрывается',
      async () => {
        const health = await api('GET', '/health');
        assert.equal(health.status, 200);
        assert.deepEqual(health.body, {
          status: 'ok',
          checks: { app: 'ok', database: 'ok', queue: 'ok' },
        });
        const metrics = await api('GET', '/metrics');
        assert.equal(metrics.status, 200);
        assert.match(metrics.text, /hmf_campaigns_total/);
      },
    );

    await step(
      'вход администратора, refresh-cookie HttpOnly, создание ролей через API',
      async () => {
        const res = await login('admin@example.org');
        assert.equal(res.status, 200);
        adminToken = res.body.accessToken;
        adminCookie = refreshCookieFrom(res);
        assert.match(adminCookie, /^hmf_refresh=/);
        const rawCookie = res.setCookies.find((c) =>
          c.startsWith('hmf_refresh='),
        );
        assert.match(rawCookie, /HttpOnly/i);
        assert.match(rawCookie, /SameSite=Lax/i);
        assert.equal(res.body.refreshToken, undefined);

        for (const [email, role] of [
          ['operator@example.org', 'OPERATOR'],
          ['viewer@example.org', 'VIEWER'],
          ['auditor@example.org', 'AUDITOR'],
        ]) {
          const created = await api('POST', '/api/users', {
            token: adminToken,
            body: { email, firstName: role, lastName: 'Тест', role, password },
          });
          assert.equal(created.status, 201, JSON.stringify(created.body));
          if (role === 'VIEWER') viewerId = created.body.id;
        }
        operatorToken = (await login('operator@example.org')).body.accessToken;
        viewerToken = (await login('viewer@example.org')).body.accessToken;
        auditorToken = (await login('auditor@example.org')).body.accessToken;
        assert.ok(operatorToken && viewerToken && auditorToken);
      },
    );

    await step(
      'RBAC deny-by-default: роли не получают лишних прав',
      async () => {
        assert.equal((await api('GET', '/api/campaigns')).status, 401);
        assert.equal(
          (await api('GET', '/api/campaigns', { token: viewerToken })).status,
          200,
        );
        const forbidden = await api('POST', '/api/campaigns', {
          token: viewerToken,
          body: {
            name: 'x',
            templateId: '00000000-0000-4000-8000-000000000000',
            pageId: '00000000-0000-4000-8000-000000000000',
            smtpConfigId: '00000000-0000-4000-8000-000000000000',
          },
        });
        assert.equal(forbidden.status, 403);
        assert.equal(
          (await api('GET', '/api/audit-logs', { token: viewerToken })).status,
          403,
        );
        assert.equal(
          (await api('GET', '/api/users', { token: operatorToken })).status,
          403,
        );
        assert.equal(
          (await api('GET', '/api/audit-logs', { token: auditorToken })).status,
          200,
        );
        assert.equal(
          (await api('GET', '/api/users', { token: auditorToken })).status,
          200,
        );
      },
    );

    await step(
      'refresh: ротация, повтор старой cookie → reuse-detection и отзыв сессии',
      async () => {
        const l = await login('viewer@example.org');
        const cookie1 = refreshCookieFrom(l);
        const rot = await api('POST', '/api/auth/refresh', { cookie: cookie1 });
        assert.equal(rot.status, 200);
        const cookie2 = refreshCookieFrom(rot);
        assert.notEqual(cookie2, cookie1);
        const reuse = await api('POST', '/api/auth/refresh', {
          cookie: cookie1,
        });
        assert.equal(reuse.status, 401);
        const afterReuse = await api('POST', '/api/auth/refresh', {
          cookie: cookie2,
        });
        assert.equal(afterReuse.status, 401);
        // обычная сессия продолжает работать
        viewerToken = (await login('viewer@example.org')).body.accessToken;
      },
    );

    await step('API-токен: scopes, отзыв, отсутствие лишних прав', async () => {
      const created = await api('POST', '/api/api-tokens', {
        token: operatorToken,
        body: { name: 'ci', scopes: ['campaigns:read'] },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.tokenHash, undefined);
      const token = created.body.token;
      assert.match(token, /^hmf_/);
      assert.equal((await api('GET', '/api/campaigns', { token })).status, 200);
      const denied = await api('POST', '/api/campaigns', {
        token,
        body: {
          name: 'x',
          templateId: '00000000-0000-4000-8000-000000000000',
          pageId: '00000000-0000-4000-8000-000000000000',
          smtpConfigId: '00000000-0000-4000-8000-000000000000',
        },
      });
      assert.equal(denied.status, 403);
      assert.equal(
        (
          await api('DELETE', `/api/api-tokens/${created.body.id}`, {
            token: operatorToken,
          })
        ).status,
        200,
      );
      assert.equal((await api('GET', '/api/campaigns', { token })).status, 401);
      // нельзя выдать право, которого нет у создателя
      const escalate = await api('POST', '/api/api-tokens', {
        token: operatorToken,
        body: { name: 'bad', scopes: ['secrets:reveal'] },
      });
      assert.equal(escalate.status, 400);
    });

    await step(
      'TOTP: настройка, включение, обязательный код при входе, неверный код',
      async () => {
        const setup = await api('POST', '/api/auth/totp/setup', {
          token: viewerToken,
        });
        assert.equal(setup.status, 200);
        assert.match(setup.body.otpauthUrl, /^otpauth:\/\/totp\//);
        assert.match(setup.body.qrDataUrl, /^data:image\/png/);
        const enable = await api('POST', '/api/auth/totp/enable', {
          token: viewerToken,
          body: { code: generateTotp(setup.body.secret) },
        });
        assert.equal(enable.status, 200);
        const noCode = await login('viewer@example.org');
        assert.equal(noCode.status, 401);
        assert.equal(noCode.body.code, 'TOTP_REQUIRED');
        const badCode = await login('viewer@example.org', password, '000000');
        assert.equal(badCode.status, 401);
        const ok = await login(
          'viewer@example.org',
          password,
          generateTotp(setup.body.secret),
        );
        assert.equal(ok.status, 200);
        viewerToken = ok.body.accessToken;
        // сброс TOTP администратором возвращает вход без кода
        assert.equal(
          (
            await api('POST', `/api/users/${viewerId}/reset-totp`, {
              token: adminToken,
            })
          ).status,
          201,
        );
        viewerToken = (await login('viewer@example.org')).body.accessToken;
      },
    );

    await step(
      'сброс пароля: одноразовая ссылка, смена пароля, повтор ссылки отклоняется',
      async () => {
        const link = await api(
          'POST',
          `/api/users/${viewerId}/reset-password`,
          { token: adminToken },
        );
        assert.equal(link.status, 201);
        const token = new URL(link.body.resetUrl).searchParams.get('token');
        assert.ok(token);
        // старый пароль ещё работает до сброса
        const reset = await api('POST', '/api/auth/reset-password', {
          body: { token, newPassword: 'NewViewerPass123!' },
        });
        assert.equal(reset.status, 200, JSON.stringify(reset.body));
        assert.equal((await login('viewer@example.org')).status, 401);
        assert.equal(
          (await login('viewer@example.org', 'NewViewerPass123!')).status,
          200,
        );
        const reuse = await api('POST', '/api/auth/reset-password', {
          body: { token, newPassword: 'AnotherPass1234!' },
        });
        assert.equal(reuse.status, 400);
        const l = await login('viewer@example.org', 'NewViewerPass123!');
        viewerToken = l.body.accessToken;
      },
    );

    // ---------- Контент ----------
    let templateId = '';
    let pageId = '';
    let smtpId = '';
    let groupId = '';
    let childGroupId = '';
    let courseId = '';
    const employeeIds = [];
    const blockedEmail = 'blocked@example.org';

    await step(
      'контент: шаблон, страница, SMTP, группа с потомком, сотрудники, чёрный список, обучение',
      async () => {
        const tpl = await api('POST', '/api/templates', {
          token: operatorToken,
          body: {
            name: 'Сброс пароля',
            subject: '{{firstName}}, подтвердите аккаунт',
            mjmlSource:
              '<mjml><mj-body><mj-section><mj-column><mj-text>Привет {{firstName}}</mj-text><mj-button href="{{landingPageUrl}}">Войти</mj-button><mj-text>{{reportPhishingUrl}}</mj-text></mj-column></mj-section></mj-body></mjml>',
          },
        });
        assert.equal(tpl.status, 201, JSON.stringify(tpl.body));
        templateId = tpl.body.id;

        // Вложение шаблона: загрузка multipart, затем попадёт в письмо.
        const attForm = new FormData();
        attForm.append(
          'file',
          new Blob(['INVOICE-CONTENT-42'], { type: 'text/plain' }),
          'invoice.txt',
        );
        const attRes = await fetch(
          `${BASE}/api/templates/${templateId}/attachments`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${operatorToken}` },
            body: attForm,
          },
        );
        const attText = await attRes.text();
        assert.equal(attRes.status, 201, attText);
        const att = JSON.parse(attText);
        assert.equal(att.name, 'invoice.txt');

        const page = await api('POST', '/api/pages', {
          token: operatorToken,
          body: {
            name: 'Вход',
            slug: 'e2e-login',
            formEnabled: true,
            capturesCredentials: false,
            htmlSource:
              '<html><body><form><input name="login"><input name="password" type="password"><button>Войти</button></form></body></html>',
          },
        });
        assert.equal(page.status, 201, JSON.stringify(page.body));
        pageId = page.body.id;

        const smtp = await api('POST', '/api/smtps', {
          token: operatorToken,
          body: {
            name: 'Fake SMTP',
            host: '127.0.0.1',
            port: smtpPort,
            secure: false,
            fromAddress: 'training@example.org',
          },
        });
        assert.equal(smtp.status, 201, JSON.stringify(smtp.body));
        assert.equal(smtp.body.hasPassword, false);
        smtpId = smtp.body.id;

        const group = await api('POST', '/api/groups', {
          token: operatorToken,
          body: { name: 'Бухгалтерия' },
        });
        assert.equal(group.status, 201);
        groupId = group.body.id;
        const child = await api('POST', '/api/groups', {
          token: operatorToken,
          body: { name: 'Расчётный отдел', parentGroupId: groupId },
        });
        assert.equal(child.status, 201);
        childGroupId = child.body.id;

        for (const e of [
          { email: 'anna@example.org', firstName: 'Анна', lastName: 'Иванова' },
          {
            email: 'boris@example.org',
            firstName: 'Борис',
            lastName: 'Петров',
          },
          { email: blockedEmail, firstName: 'Блок', lastName: 'Список' },
        ]) {
          const r = await api('POST', '/api/employees', {
            token: operatorToken,
            body: e,
          });
          assert.equal(r.status, 201, JSON.stringify(r.body));
          employeeIds.push(r.body.id);
        }
        const assign = await api('POST', '/api/employees/bulk/assign-group', {
          token: operatorToken,
          body: { employeeIds: employeeIds.slice(0, 2), groupId: childGroupId },
        });
        assert.equal(assign.status, 201, JSON.stringify(assign.body));
        const blocked = await api('POST', '/api/blocklist', {
          token: operatorToken,
          body: { email: blockedEmail, reason: 'тест' },
        });
        assert.equal(blocked.status, 201);
        const course = await api('POST', '/api/training-courses', {
          token: operatorToken,
          body: {
            name: 'Разбор',
            type: 'CREDENTIAL',
            title: 'Что делать',
            bodyHtml: '<p>Смените пароль.</p>',
            isDefault: true,
          },
        });
        assert.equal(course.status, 201);
        courseId = course.body.id;
      },
    );

    // ---------- Кампания, доставка, трекинг ----------
    let campaignId = '';
    let mailRedirectUrl = '';
    let targetId = '';
    let signedToken = '';
    let provisioningEmail = '';

    await step(
      'кампания: группа с потомками, исключения и чёрный список; запуск и реальная доставка через pg-boss + SMTP',
      async () => {
        const created = await api('POST', '/api/campaigns', {
          token: operatorToken,
          body: {
            name: 'E2E-кампания',
            templateId,
            pageId,
            smtpConfigId: smtpId,
            trainingCourseId: courseId,
            groupIds: [groupId],
            excludeEmployeeIds: [employeeIds[1]],
            postActions: [
              { trigger: 'submit', type: 'training' },
              { trigger: 'click', type: 'tag', tag: 'clicked' },
            ],
            sendRateLimit: 600,
          },
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        campaignId = created.body.id;
        assert.equal(created.body.targets.length, 1);
        assert.equal(
          created.body.targets[0].employee.email,
          'anna@example.org',
        );
        targetId = created.body.targets[0].id;

        const started = await api(
          'POST',
          `/api/campaigns/${campaignId}/start`,
          { token: operatorToken },
        );
        assert.equal(started.status, 201, JSON.stringify(started.body));
        assert.equal(started.body.status, 'RUNNING');

        const dispatch = await waitFor(
          async () => {
            const d = await prisma.emailDispatch.findFirst({
              where: { campaignId },
            });
            return d && d.state === 'SENT' ? d : null;
          },
          { timeout: 20000, label: 'dispatch SENT' },
        );
        assert.equal(dispatch.outcome, 'ACCEPTED');
        assert.equal(
          await prisma.campaignEvent.count({
            where: { campaignId, type: 'EMAIL_SENT' },
          }),
          1,
        );

        await waitFor(() => smtpMessages.length >= 1, {
          timeout: 5000,
          label: 'SMTP message',
        });
        const rawMail = smtpMessages[smtpMessages.length - 1];
        // Nodemailer кодирует HTML в quoted-printable: декодируем мягкие переносы и =XX
        const mail = rawMail
          .replace(/=\r?\n/g, '')
          .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) =>
            String.fromCharCode(parseInt(hex, 16)),
          );
        provisioningEmail = mail;
        const tokenMatch = /\/t\/redirect\?token=(t1\.[^"&\s<]+)/.exec(mail);
        assert.ok(
          tokenMatch,
          'в письме должна быть подписанная ссылка /t/redirect',
        );
        signedToken = decodeURIComponent(tokenMatch[1]);
        const hrefMatch = /href="(http:\/\/[^"]*\/t\/redirect\?[^"]+)"/.exec(
          mail,
        );
        assert.ok(
          hrefMatch,
          'HTML-ссылка письма должна быть переписана на /t/redirect',
        );
        mailRedirectUrl = hrefMatch[1].replace(/&amp;/g, '&');
        const decodedTarget = decodeURIComponent(
          /[?&]to=([^&]+)/.exec(mailRedirectUrl)?.[1] ?? '',
        );
        assert.match(
          decodedTarget,
          /\/lp\/e2e-login\?token=t1\./,
          'цель редиректа — подписанный лендинг',
        );
        assert.match(mail, /\/t\/pixel\.gif\?token=t1\./);
        assert.match(mail, /\/t\/report\?token=t1\./);
        // вложение шаблона дошло до письма
        assert.match(mail, /invoice\.txt/);
        // содержимое вложения в base64 (INVOICE-CONTENT-42)
        assert.match(mail, /SU5WT0lDRS1DT05URU5ULTQy/);
      },
    );

    await step(
      'трекер: неподписанный токен игнорируется, подписанный пишет открытие один раз',
      async () => {
        const target = await prisma.campaignTarget.findUniqueOrThrow({
          where: { id: targetId },
        });
        const rawPixel = await fetch(
          `${BASE}/t/pixel.gif?token=${target.trackingToken}`,
        );
        assert.equal(rawPixel.status, 200);
        assert.equal(
          await prisma.campaignEvent.count({
            where: { campaignId, type: 'EMAIL_OPENED' },
          }),
          0,
        );
        await fetch(
          `${BASE}/t/pixel.gif?token=${encodeURIComponent(signedToken)}`,
        );
        await fetch(
          `${BASE}/t/pixel.gif?token=${encodeURIComponent(signedToken)}`,
        );
        assert.equal(
          await prisma.campaignEvent.count({
            where: { campaignId, type: 'EMAIL_OPENED' },
          }),
          1,
        );
      },
    );

    let pageToken = '';
    let pageNonce = '';

    await step(
      'учебная страница: CSP sandbox, подписанный токен и одноразовый nonce',
      async () => {
        const lp = await api(
          'GET',
          `/lp/e2e-login?token=${encodeURIComponent(signedToken)}`,
        );
        assert.equal(lp.status, 200);
        assert.match(
          lp.headers.get('content-security-policy') || '',
          /sandbox allow-scripts/,
        );
        const t = /var TRACKING_TOKEN = "([^"]+)"/.exec(lp.text);
        const n = /var NONCE = "([^"]+)"/.exec(lp.text);
        assert.ok(t && n, 'скрипт страницы должен содержать токен и nonce');
        pageToken = t[1];
        pageNonce = n[1];
        const unsigned = await api(
          'GET',
          '/lp/e2e-login?token=not-a-signed-token',
        );
        assert.equal(unsigned.status, 404);
        assert.doesNotMatch(unsigned.text, /var NONCE/);
        const noToken = await api('GET', '/lp/e2e-login');
        assert.equal(noToken.status, 404);
      },
    );

    await step(
      'редирект: неверная подпись → 400 без события; верная → 302 и LINK_CLICKED + post-action tag',
      async () => {
        const target = await prisma.campaignTarget.findUniqueOrThrow({
          where: { id: targetId },
        });
        const to = 'https://portal.example.org/';
        const bad = await api(
          'GET',
          `/t/redirect?token=${encodeURIComponent(signedToken)}&to=${encodeURIComponent(to)}&sig=wrong`,
        );
        assert.equal(bad.status, 400);
        assert.equal(
          await prisma.campaignEvent.count({
            where: { campaignId, type: 'LINK_CLICKED' },
          }),
          0,
        );
        // Клик без JS по ссылке из настоящего письма: прямой GET /t/redirect из письма → 302 на лендинг
        assert.ok(mailRedirectUrl, 'ссылка из письма сохранена');
        const mailClick = await api('GET', mailRedirectUrl.replace(BASE, ''));
        assert.equal(mailClick.status, 302);
        assert.match(
          mailClick.headers.get('location') || '',
          /\/lp\/e2e-login\?token=t1\./,
        );
        assert.equal(
          await prisma.campaignEvent.count({
            where: { campaignId, type: 'LINK_CLICKED' },
          }),
          1,
        );
        const anna = await prisma.employee.findFirstOrThrow({
          where: { email: 'anna@example.org' },
        });
        assert.ok(anna.tags.includes('clicked'));
        // Повторный (подписанный вручную) редирект не плодит клики (дедупликация)
        const sig = signRedirect(target.trackingToken, to);
        const ok = await api(
          'GET',
          `/t/redirect?token=${encodeURIComponent(signedToken)}&to=${encodeURIComponent(to)}&sig=${encodeURIComponent(sig)}`,
        );
        assert.equal(ok.status, 302);
        assert.equal(ok.headers.get('location'), to);
        assert.equal(
          await prisma.campaignEvent.count({
            where: { campaignId, type: 'LINK_CLICKED' },
          }),
          1,
        );
      },
    );

    await step(
      'форма: nonce одноразовый (replay → 409), post-action training, значение не сохранено',
      async () => {
        const first = await api('POST', '/t/credential', {
          body: {
            token: pageToken,
            nonce: pageNonce,
            fields: [{ name: 'password', value: 'not-saved' }],
          },
        });
        assert.equal(first.status, 201, JSON.stringify(first.body));
        assert.equal(first.body.recorded, true);
        assert.equal(first.body.captured, 0);
        assert.match(first.body.redirectUrl, /\/q\/t1\./);
        assert.match(first.body.redirectUrl, new RegExp(`course=${courseId}`));
        assert.equal(await prisma.capturedCredential.count(), 0);

        const replay = await api('POST', '/t/credential', {
          body: {
            token: pageToken,
            nonce: pageNonce,
            fields: [{ name: 'password', value: 'not-saved' }],
          },
        });
        assert.equal(replay.status, 409);

        const q = await api('GET', new URL(first.body.redirectUrl).pathname);
        assert.equal(q.status, 200);
        assert.match(q.text, /Учебная страница/);
        assert.equal(
          await prisma.campaignEvent.count({
            where: { campaignId, type: 'COURSE_VIEWED' },
          }),
          1,
        );
      },
    );

    await step(
      'воронка кампании: отправлено/открыто/клик/форма = 1',
      async () => {
        const res = await api('GET', `/api/campaigns/${campaignId}/funnel`, {
          token: viewerToken,
        });
        assert.equal(res.status, 200);
        assert.equal(res.body.totalTargets, 1);
        for (const [k, v] of Object.entries({
          sent: 1,
          opened: 1,
          clicked: 1,
          submitted: 1,
        })) {
          assert.equal(res.body[k], v, k);
        }
      },
    );

    await step(
      'планировщик запускает SCHEDULED-кампанию по времени',
      async () => {
        const created = await api('POST', '/api/campaigns', {
          token: operatorToken,
          body: {
            name: 'Запланированная',
            templateId,
            pageId,
            smtpConfigId: smtpId,
            employeeIds: [employeeIds[1]],
            sendRateLimit: 600,
          },
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        assert.equal(created.body.targets.length, 1);
        const id = created.body.id;
        const scheduled = await api('POST', `/api/campaigns/${id}/schedule`, {
          token: operatorToken,
          body: { scheduledAt: new Date(Date.now() + 3600_000).toISOString() },
        });
        assert.equal(scheduled.status, 201, JSON.stringify(scheduled.body));
        await prisma.campaign.update({
          where: { id },
          data: { scheduledAt: new Date(Date.now() - 1000) },
        });
        await waitFor(
          async () =>
            (await prisma.campaign.findUnique({ where: { id } })).status ===
            'RUNNING',
          { timeout: 12000, interval: 200, label: 'scheduled → RUNNING' },
        );
      },
    );

    await step(
      'V12-03: редактирование DRAFT, отмена/перенос расписания, тестовая отправка, дублирование',
      async () => {
        const created = await api('POST', '/api/campaigns', {
          token: operatorToken,
          body: {
            name: 'Черновик v12-03',
            templateId,
            pageId,
            smtpConfigId: smtpId,
            groupIds: [groupId],
            sendRateLimit: 600,
          },
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const id = created.body.id;
        assert.ok(created.body.targets.length >= 1);
        const sourceTargetTokens = created.body.targets.map(
          (t) => t.trackingToken,
        );

        // PATCH всех полей DRAFT и проверка, что изменения сохранились.
        const updated = await api('PATCH', `/api/campaigns/${id}`, {
          token: operatorToken,
          body: {
            name: 'Черновик v12-03 (изменён)',
            trainingCourseId: courseId,
            trainingCourseUrl: 'https://lms.example.org/course/v12-03',
            postCampaignNotify: false,
            postCampaignAudience: 'CLICKED',
            sendRateLimit: 120,
            sendWindow: {
              days: [1, 2, 3, 4, 5],
              timeFrom: '09:00',
              timeTo: '18:00',
              timezone: 'UTC',
            },
          },
        });
        assert.equal(updated.status, 200, JSON.stringify(updated.body));
        const reloaded = await api('GET', `/api/campaigns/${id}`, {
          token: viewerToken,
        });
        assert.equal(reloaded.status, 200);
        assert.equal(reloaded.body.name, 'Черновик v12-03 (изменён)');
        assert.equal(reloaded.body.trainingCourseId, courseId);
        assert.equal(
          reloaded.body.trainingCourseUrl,
          'https://lms.example.org/course/v12-03',
        );
        assert.equal(reloaded.body.postCampaignNotify, false);
        assert.equal(reloaded.body.postCampaignAudience, 'CLICKED');
        assert.equal(reloaded.body.sendRateLimit, 120);
        assert.equal(reloaded.body.sendWindow.timezone, 'UTC');
        assert.equal(reloaded.body.sendWindow.timeFrom, '09:00');

        // SCHEDULED → DRAFT (отмена расписания) + аудит; планировщик не запускает.
        const scheduled = await api('POST', `/api/campaigns/${id}/schedule`, {
          token: operatorToken,
          body: { scheduledAt: new Date(Date.now() + 3600_000).toISOString() },
        });
        assert.equal(scheduled.status, 201, JSON.stringify(scheduled.body));
        assert.equal(scheduled.body.status, 'SCHEDULED');
        const drafted = await api('POST', `/api/campaigns/${id}/draft`, {
          token: operatorToken,
        });
        assert.equal(drafted.status, 201, JSON.stringify(drafted.body));
        assert.equal(drafted.body.status, 'DRAFT');
        assert.equal(drafted.body.scheduledAt, null);
        assert.ok(
          await prisma.auditLog.findFirst({
            where: { action: 'campaign.drafted', entityId: id },
          }),
          'аудит campaign.drafted',
        );
        await prisma.campaign.update({
          where: { id },
          data: { scheduledAt: new Date(Date.now() - 1000) },
        });
        await sleep(1200);
        assert.equal(
          (await prisma.campaign.findUniqueOrThrow({ where: { id } })).status,
          'DRAFT',
          'отменённая кампания не запускается планировщиком',
        );

        // Перенос даты: снова планируем (новая дата сохраняется), затем отменяем.
        const newDate = new Date(Date.now() + 7200_000).toISOString();
        const rescheduled = await api('POST', `/api/campaigns/${id}/schedule`, {
          token: operatorToken,
          body: { scheduledAt: newDate },
        });
        assert.equal(rescheduled.status, 201, JSON.stringify(rescheduled.body));
        assert.equal(rescheduled.body.status, 'SCHEDULED');
        assert.equal(
          new Date(rescheduled.body.scheduledAt).toISOString(),
          newDate,
        );
        const draftedAgain = await api('POST', `/api/campaigns/${id}/draft`, {
          token: operatorToken,
        });
        assert.equal(
          draftedAgain.status,
          201,
          JSON.stringify(draftedAgain.body),
        );
        assert.equal(draftedAgain.body.status, 'DRAFT');

        // Тестовая отправка: валидация email, подстановка ссылок/вложений, аудит.
        const badEmail = await api('POST', '/api/campaigns/test/send', {
          token: operatorToken,
          body: { campaignId: id, toAddress: 'not-an-email' },
        });
        assert.equal(badEmail.status, 400);
        const before = smtpMessages.length;
        const testSend = await api('POST', '/api/campaigns/test/send', {
          token: operatorToken,
          body: { campaignId: id, toAddress: 'tester@example.org' },
        });
        assert.equal(testSend.status, 201, JSON.stringify(testSend.body));
        assert.equal(testSend.body.ok, true);
        assert.equal(testSend.body.attachments, 1);
        assert.match(
          testSend.body.links.landingPageUrl,
          /\/lp\/e2e-login\?token=t1\./,
        );
        assert.match(testSend.body.links.reportPhishingUrl, /\/t\/report$/);
        await waitFor(() => smtpMessages.length > before, {
          timeout: 5000,
          label: 'SMTP тестового письма',
        });
        const rawTest = smtpMessages[smtpMessages.length - 1];
        const testMail = rawTest
          .replace(/=\r?\n/g, '')
          .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) =>
            String.fromCharCode(parseInt(hex, 16)),
          );
        assert.match(testMail, /tester@example\.org/);
        assert.match(testMail, /\/lp\/e2e-login\?token=t1\./);
        assert.match(testMail, /\/t\/report/);
        assert.ok(
          !testMail.includes('/t/report?token='),
          'ссылка жалобы в тестовом письме не должна нести трекинг-токен',
        );
        assert.match(testMail, /invoice\.txt/);
        // содержимое вложения INVOICE-CONTENT-42 в base64
        assert.match(testMail, /SU5WT0lDRS1DT05URU5ULTQy/);
        // Тестовая ссылка открывает страницу на просмотр, без nonce/трекинга.
        const previewUrl = new URL(testSend.body.links.landingPageUrl);
        const preview = await api(
          'GET',
          `${previewUrl.pathname}${previewUrl.search}`,
        );
        assert.equal(preview.status, 200, preview.text);
        assert.ok(
          !preview.text.includes('var NONCE'),
          'тестовая ссылка не должна включать скрипт трекинга',
        );
        assert.ok(
          await prisma.auditLog.findFirst({
            where: { action: 'campaign.test_mail_sent', entityId: id },
          }),
          'доменный аудит тестовой отправки',
        );

        // v1.3.0: предпросмотр несохранённого MJML и архивация/восстановление шаблона.
        const tempTpl = await api('POST', '/api/templates', {
          token: operatorToken,
          body: {
            name: 'Временный шаблон v13',
            subject: 'Проверка предпросмотра',
            mjmlSource:
              '<mjml><mj-body><mj-section><mj-column><mj-text>ORIGINAL-PREVIEW-TEXT</mj-text></mj-column></mj-section></mj-body></mjml>',
          },
        });
        assert.equal(tempTpl.status, 201, JSON.stringify(tempTpl.body));
        const tempTplId = tempTpl.body.id;
        const overrideMjml =
          '<mjml><mj-body><mj-section><mj-column><mj-text>UNSAVED-PREVIEW-TEXT</mj-text></mj-column></mj-section></mj-body></mjml>';
        const previewOriginal = await api(
          'POST',
          `/api/templates/${tempTplId}/preview`,
          { token: operatorToken, body: { sampleData: {} } },
        );
        assert.equal(
          previewOriginal.status,
          201,
          JSON.stringify(previewOriginal.body),
        );
        assert.match(previewOriginal.body.html, /ORIGINAL-PREVIEW-TEXT/);
        assert.ok(!previewOriginal.body.html.includes('UNSAVED-PREVIEW-TEXT'));
        const previewOverride = await api(
          'POST',
          `/api/templates/${tempTplId}/preview`,
          {
            token: operatorToken,
            body: { sampleData: {}, mjmlSource: overrideMjml },
          },
        );
        assert.equal(
          previewOverride.status,
          201,
          JSON.stringify(previewOverride.body),
        );
        assert.match(previewOverride.body.html, /UNSAVED-PREVIEW-TEXT/);
        assert.ok(!previewOverride.body.html.includes('ORIGINAL-PREVIEW-TEXT'));
        const tempTplAfter = await api('GET', `/api/templates/${tempTplId}`, {
          token: operatorToken,
        });
        assert.equal(tempTplAfter.body.mjmlSource, tempTpl.body.mjmlSource);

        const archivedTpl = await api('PATCH', `/api/templates/${tempTplId}`, {
          token: operatorToken,
          body: { isArchived: true },
        });
        assert.equal(archivedTpl.status, 200, JSON.stringify(archivedTpl.body));
        assert.equal(archivedTpl.body.isArchived, true);
        const tplListDefault = await api('GET', '/api/templates', {
          token: operatorToken,
        });
        assert.ok(!tplListDefault.body.some((t) => t.id === tempTplId));
        const tplListAll = await api(
          'GET',
          '/api/templates?includeArchived=true',
          {
            token: operatorToken,
          },
        );
        assert.ok(tplListAll.body.some((t) => t.id === tempTplId));
        const restoredTpl = await api('PATCH', `/api/templates/${tempTplId}`, {
          token: operatorToken,
          body: { isArchived: false },
        });
        assert.equal(restoredTpl.status, 200, JSON.stringify(restoredTpl.body));
        assert.equal(restoredTpl.body.isArchived, false);
        const finalArchivedTpl = await api(
          'PATCH',
          `/api/templates/${tempTplId}`,
          { token: operatorToken, body: { isArchived: true } },
        );
        assert.equal(finalArchivedTpl.body.isArchived, true);

        // v1.3.0: тестовая отправка из мастера без кампании (templateId+smtpConfigId+pageId).
        const beforeWizard = smtpMessages.length;
        const wizardSend = await api('POST', '/api/campaigns/test/send', {
          token: operatorToken,
          body: {
            templateId,
            smtpConfigId: smtpId,
            pageId,
            toAddress: 'wizard@example.org',
          },
        });
        assert.equal(wizardSend.status, 201, JSON.stringify(wizardSend.body));
        assert.equal(wizardSend.body.ok, true);
        assert.match(
          wizardSend.body.links.landingPageUrl,
          /\/lp\/e2e-login\?token=t1\.test%3Apreview%3A/,
        );
        assert.match(wizardSend.body.links.reportPhishingUrl, /\/t\/report$/);
        await waitFor(() => smtpMessages.length > beforeWizard, {
          timeout: 5000,
          label: 'SMTP тестового письма из мастера',
        });
        const rawWizard = smtpMessages[smtpMessages.length - 1]
          .replace(/=\r?\n/g, '')
          .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) =>
            String.fromCharCode(parseInt(hex, 16)),
          );
        assert.match(rawWizard, /wizard@example\.org/);
        assert.match(
          rawWizard,
          /\/lp\/e2e-login\?token=t1\.test(%3A|:)preview(%3A|:)/,
        );
        assert.match(rawWizard, /\/t\/report/);
        assert.match(rawWizard, /invoice\.txt/);
        const wizardUrl = new URL(wizardSend.body.links.landingPageUrl);
        const wizardPage = await api(
          'GET',
          `${wizardUrl.pathname}${wizardUrl.search}`,
        );
        assert.equal(wizardPage.status, 200, wizardPage.text);
        assert.ok(
          !wizardPage.text.includes('var NONCE'),
          'preview-ссылка мастера не должна включать скрипт трекинга',
        );
        const wizardAudit = await prisma.auditLog.findFirst({
          where: { action: 'campaign.test_mail_sent' },
          orderBy: { createdAt: 'desc' },
        });
        assert.ok(wizardAudit, 'аудит тестовой отправки из мастера');
        assert.equal(wizardAudit.metadata.pageId, pageId);

        // Дублирование: DRAFT, копия полей/целей, новые токены, без событий/доставок/дат.
        const dup = await api('POST', `/api/campaigns/${id}/duplicate`, {
          token: operatorToken,
        });
        assert.equal(dup.status, 201, JSON.stringify(dup.body));
        assert.notEqual(dup.body.id, id);
        assert.equal(dup.body.status, 'DRAFT');
        assert.match(dup.body.name, /копия/);
        assert.equal(dup.body.templateId, templateId);
        assert.equal(dup.body.pageId, pageId);
        assert.equal(dup.body.smtpConfigId, smtpId);
        assert.equal(dup.body.trainingCourseId, courseId);
        assert.equal(
          dup.body.trainingCourseUrl,
          'https://lms.example.org/course/v12-03',
        );
        assert.equal(dup.body.postCampaignNotify, false);
        assert.equal(dup.body.postCampaignAudience, 'CLICKED');
        assert.equal(dup.body.sendRateLimit, 120);
        assert.equal(dup.body.scheduledAt, null);
        assert.equal(dup.body.targets.length, created.body.targets.length);
        const dupTokens = dup.body.targets.map((t) => t.trackingToken);
        assert.ok(dupTokens.every((t) => !sourceTargetTokens.includes(t)));
        const dupTargetIds = dup.body.targets.map((t) => t.id);
        assert.equal(
          await prisma.campaignEvent.count({
            where: {
              OR: [
                { campaignId: dup.body.id },
                { targetId: { in: dupTargetIds } },
              ],
            },
          }),
          0,
        );
        assert.equal(
          await prisma.emailDispatch.count({
            where: { campaignId: dup.body.id },
          }),
          0,
        );
        assert.ok(
          await prisma.auditLog.findFirst({
            where: { action: 'campaign.duplicated', entityId: dup.body.id },
          }),
          'аудит campaign.duplicated',
        );
      },
    );

    await step(
      'ручной retry FAILED-доставки: сброс попыток, повторная отправка, аудит',
      async () => {
        const dispatch = await prisma.emailDispatch.findFirstOrThrow({
          where: { campaignId },
        });
        await prisma.emailDispatch.update({
          where: { id: dispatch.id },
          data: {
            state: 'FAILED',
            outcome: 'NOT_ACCEPTED',
            attemptCount: 3,
            lastError: 'SMTP 550',
          },
        });
        const before = smtpMessages.length;
        const retry = await api(
          'POST',
          `/api/campaigns/${campaignId}/dispatches/${dispatch.id}/retry`,
          { token: operatorToken },
        );
        assert.equal(retry.status, 201, JSON.stringify(retry.body));
        await waitFor(
          async () => {
            const d = await prisma.emailDispatch.findUnique({
              where: { id: dispatch.id },
            });
            return d.state === 'SENT' && d.attemptCount === 1;
          },
          { timeout: 15000, label: 'retry → SENT' },
        );
        await waitFor(() => smtpMessages.length > before, {
          timeout: 5000,
          label: 'повторное письмо',
        });
        assert.equal(
          await prisma.campaignEvent.count({
            where: { campaignId, type: 'EMAIL_SENT' },
          }),
          1,
          'EMAIL_SENT не дублируется',
        );
        assert.ok(
          await prisma.auditLog.findFirst({
            where: { action: 'campaign.dispatch_retried' },
          }),
        );
      },
    );

    await step(
      'V12-02: пакетный retry идемпотентен по requestId; ручная сверка sent с evidence и историей',
      async () => {
        const dispatch = await prisma.emailDispatch.findFirstOrThrow({
          where: { campaignId },
        });
        // 1) пакетный retry: FAILED → повтор, повтор с тем же requestId возвращает сохранённый результат
        await prisma.emailDispatch.update({
          where: { id: dispatch.id },
          data: {
            state: 'FAILED',
            outcome: 'NOT_ACCEPTED',
            attemptCount: 3,
            lastError: 'SMTP 550',
          },
        });
        const requestId = crypto.randomUUID();
        const before = smtpMessages.length;
        const firstBatch = await api(
          'POST',
          `/api/campaigns/${campaignId}/dispatches/retry`,
          {
            token: operatorToken,
            body: { requestId, evidence: 'e2e batch retry' },
          },
        );
        assert.equal(firstBatch.status, 201, JSON.stringify(firstBatch.body));
        assert.equal(firstBatch.body.retried, 1);
        const replayBatch = await api(
          'POST',
          `/api/campaigns/${campaignId}/dispatches/retry`,
          {
            token: operatorToken,
            body: { requestId, evidence: 'e2e batch retry' },
          },
        );
        assert.equal(replayBatch.status, 201, JSON.stringify(replayBatch.body));
        assert.deepEqual(replayBatch.body, firstBatch.body);
        assert.equal(
          await prisma.auditLog.count({
            where: { action: 'campaign.dispatches_retried' },
          }),
          1,
          'идемпотентный повтор не пишет второй аудит',
        );
        const conflict = await api(
          'POST',
          `/api/campaigns/${campaignId}/dispatches/retry`,
          {
            token: operatorToken,
            body: {
              requestId,
              evidence: 'other params',
              dispatchIds: [dispatch.id],
            },
          },
        );
        assert.equal(conflict.status, 409);
        await waitFor(
          async () => {
            const d = await prisma.emailDispatch.findUnique({
              where: { id: dispatch.id },
            });
            return d.state === 'SENT' && d.attemptCount === 1;
          },
          { timeout: 15000, label: 'batch retry → SENT' },
        );
        await waitFor(() => smtpMessages.length > before, {
          timeout: 5000,
          label: 'письмо после batch retry',
        });
        const attemptsAfterRetry = await prisma.emailDispatchAttempt.findMany({
          where: { dispatchId: dispatch.id },
        });
        assert.ok(attemptsAfterRetry.length >= 1, 'история попыток записана');

        // 2) ручная сверка sent: UNCERTAIN → SENT с evidence, без дубля EMAIL_SENT
        const sentBefore = await prisma.campaignEvent.count({
          where: { campaignId, type: 'EMAIL_SENT' },
        });
        await prisma.emailDispatch.update({
          where: { id: dispatch.id },
          data: {
            state: 'UNCERTAIN',
            outcome: 'UNKNOWN',
            attemptCount: 3,
            lastError: 'timeout',
          },
        });
        const shortEvidence = await api(
          'POST',
          `/api/campaigns/${campaignId}/dispatches/${dispatch.id}/reconcile`,
          {
            token: operatorToken,
            body: { outcome: 'sent', evidence: 'x' },
          },
        );
        assert.equal(shortEvidence.status, 400);
        const reconciled = await api(
          'POST',
          `/api/campaigns/${campaignId}/dispatches/${dispatch.id}/reconcile`,
          {
            token: operatorToken,
            body: {
              outcome: 'sent',
              evidence: 'SMTP log: 250 OK, message accepted',
            },
          },
        );
        assert.equal(reconciled.status, 201, JSON.stringify(reconciled.body));
        assert.equal(reconciled.body.outcome, 'sent');
        const after = await prisma.emailDispatch.findUniqueOrThrow({
          where: { id: dispatch.id },
        });
        assert.equal(after.state, 'SENT');
        assert.equal(
          await prisma.campaignEvent.count({
            where: { campaignId, type: 'EMAIL_SENT' },
          }),
          sentBefore,
          'EMAIL_SENT не дублируется',
        );
        const manualAttempt = await prisma.emailDispatchAttempt.findFirst({
          where: { dispatchId: dispatch.id, outcome: 'MANUAL_SENT' },
        });
        assert.ok(manualAttempt && manualAttempt.comment?.includes('250 OK'));
        assert.ok(
          await prisma.auditLog.findFirst({
            where: { action: 'campaign.dispatch_reconciled' },
          }),
        );

        // 3) фильтр/поиск/пагинация в API доставок
        const filtered = await api(
          'GET',
          `/api/campaigns/${campaignId}/dispatches?state=SENT&search=anna&page=1&pageSize=10`,
          { token: viewerToken },
        );
        assert.equal(filtered.status, 200);
        assert.ok(filtered.body.total >= 1);
        assert.ok(filtered.body.rows.every((r) => r.state === 'SENT'));
        assert.ok(
          filtered.body.rows[0].attempts?.length >= 1,
          'attempts включены в список',
        );
        const failedFiltered = await api(
          'GET',
          `/api/campaigns/${campaignId}/dispatches?state=FAILED&search=zzz-no-match`,
          { token: viewerToken },
        );
        assert.equal(failedFiltered.body.total, 0);
      },
    );

    // Follow-up материализуется только после завершения родителя (v1.4.2), поэтому
    // шаг перенесён после всех проверок, требующих RUNNING у campaignId.
    await step(
      'follow-up: правило ждёт завершения родителя и материализуется в дочернюю кампанию; архив/возврат из архива',
      async () => {
        const fin = await api('POST', `/api/campaigns/${campaignId}/finish`, {
          token: operatorToken,
        });
        assert.ok(
          fin.status === 200 || fin.status === 201,
          JSON.stringify(fin.body),
        );
        const rule = await api(
          'POST',
          `/api/campaigns/${campaignId}/follow-up`,
          {
            token: operatorToken,
            body: { audience: 'COMPROMISED', delayHours: 0, autoStart: false },
          },
        );
        assert.equal(rule.status, 201, JSON.stringify(rule.body));
        const rules = await waitFor(
          async () => {
            const r = await api(
              'GET',
              `/api/campaigns/${campaignId}/follow-ups`,
              { token: viewerToken },
            );
            return r.body && r.body[0] && r.body[0].status === 'DONE'
              ? r.body
              : null;
          },
          { timeout: 10000, label: 'follow-up DONE после FINISHED' },
        );
        const childCampaignId = rules[0].createdCampaignId;
        assert.ok(childCampaignId);
        const child = await api('GET', `/api/campaigns/${childCampaignId}`, {
          token: viewerToken,
        });
        assert.equal(child.body.name, 'Follow-up: E2E-кампания');
        assert.deepEqual(
          child.body.targets.map((t) => t.employee.email),
          ['anna@example.org'],
        );

        // Архив кампании и возврат из архива (v1.4.2).
        const arch = await api('POST', `/api/campaigns/${campaignId}/archive`, {
          token: operatorToken,
        });
        assert.ok(
          arch.status === 200 || arch.status === 201,
          JSON.stringify(arch.body),
        );
        const archGet = await api('GET', `/api/campaigns/${campaignId}`, {
          token: viewerToken,
        });
        assert.ok(archGet.body.archivedAt, 'archivedAt выставлен');
        const unarch = await api(
          'POST',
          `/api/campaigns/${campaignId}/unarchive`,
          {
            token: operatorToken,
          },
        );
        assert.ok(
          unarch.status === 200 || unarch.status === 201,
          JSON.stringify(unarch.body),
        );
        const unarchGet = await api('GET', `/api/campaigns/${campaignId}`, {
          token: viewerToken,
        });
        assert.equal(
          unarchGet.body.archivedAt,
          null,
          'archivedAt сброшен после unarchive',
        );
      },
    );

    await step(
      'follow-up SUBMITTED: аудитория только введших данные + onlySubmitted в /targets (не клики)',
      async () => {
        const emps = await prisma.employee.findMany({
          where: { email: { in: ['anna@example.org', 'boris@example.org'] } },
          select: { id: true, email: true },
        });
        const annaId = emps.find((e) => e.email === 'anna@example.org')?.id;
        const borisId = emps.find((e) => e.email === 'boris@example.org')?.id;
        assert.ok(annaId && borisId);

        const created = await api('POST', '/api/campaigns', {
          token: operatorToken,
          body: {
            name: 'E2E-followup-SUBMITTED',
            templateId,
            pageId,
            smtpConfigId: smtpId,
            employeeIds: [annaId, borisId],
            sendRateLimit: 10,
          },
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const subCampId = created.body.id;
        const targets = await prisma.campaignTarget.findMany({
          where: { campaignId: subCampId },
          include: { employee: { select: { email: true } } },
        });
        assert.equal(targets.length, 2);
        const annaTarget = targets.find(
          (t) => t.employee.email === 'anna@example.org',
        );
        const borisTarget = targets.find(
          (t) => t.employee.email === 'boris@example.org',
        );
        // Анна только кликнула, Борис ввёл данные — множества COMPROMISED и SUBMITTED различны.
        await prisma.campaignEvent.createMany({
          data: [
            {
              campaignId: subCampId,
              targetId: annaTarget.id,
              type: 'EMAIL_SENT',
            },
            {
              campaignId: subCampId,
              targetId: annaTarget.id,
              type: 'LINK_CLICKED',
            },
            {
              campaignId: subCampId,
              targetId: borisTarget.id,
              type: 'EMAIL_SENT',
            },
            {
              campaignId: subCampId,
              targetId: borisTarget.id,
              type: 'LINK_CLICKED',
            },
            {
              campaignId: subCampId,
              targetId: borisTarget.id,
              type: 'FORM_SUBMITTED',
            },
          ],
        });
        await prisma.campaign.update({
          where: { id: subCampId },
          data: { status: 'FINISHED', finishedAt: new Date() },
        });

        const subTargets = await api(
          'GET',
          `/api/campaigns/${subCampId}/targets?onlySubmitted=true`,
          { token: operatorToken },
        );
        assert.equal(subTargets.status, 200, JSON.stringify(subTargets.body));
        assert.equal(subTargets.body.total, 1);
        assert.equal(subTargets.body.submittedTotal, 1);
        assert.equal(subTargets.body.caughtTotal, 2);
        assert.equal(
          subTargets.body.items[0].employee.email,
          'boris@example.org',
        );
        assert.equal(subTargets.body.items[0].activity.submitted, true);

        const caughtTargets = await api(
          'GET',
          `/api/campaigns/${subCampId}/targets?onlyCaught=true`,
          { token: operatorToken },
        );
        assert.equal(caughtTargets.body.total, 2);

        // Невалидный audience отклоняется 400 с русским сообщением валидации.
        const badRule = await api(
          'POST',
          `/api/campaigns/${subCampId}/follow-up`,
          {
            token: operatorToken,
            body: { audience: 'WRONG_AUDIENCE', delayHours: 0 },
          },
        );
        assert.equal(badRule.status, 400, JSON.stringify(badRule.body));
        assert.ok(Array.isArray(badRule.body.message));
        assert.ok(
          badRule.body.message.some((m) => m.includes('допустимые')),
          JSON.stringify(badRule.body.message),
        );

        const rule = await api(
          'POST',
          `/api/campaigns/${subCampId}/follow-up`,
          {
            token: operatorToken,
            body: { audience: 'SUBMITTED', delayHours: 0, autoStart: false },
          },
        );
        assert.equal(rule.status, 201, JSON.stringify(rule.body));
        const rules = await waitFor(
          async () => {
            const r = await api(
              'GET',
              `/api/campaigns/${subCampId}/follow-ups`,
              { token: viewerToken },
            );
            const found = r.body?.find((x) => x.id === rule.body.id);
            return found?.status === 'DONE' ? found : null;
          },
          { timeout: 10000, label: 'SUBMITTED follow-up DONE' },
        );
        assert.ok(rules.createdCampaignId, 'createdCampaignId не задан');
        const child = await api(
          'GET',
          `/api/campaigns/${rules.createdCampaignId}`,
          { token: viewerToken },
        );
        assert.deepEqual(
          child.body.targets.map((t) => t.employee.email),
          ['boris@example.org'],
        );
      },
    );

    await step(
      'чёрный список: массовое добавление /blocklist/bulk, поиск, русские ошибки валидации и очистка',
      async () => {
        const forbidden = await api('POST', '/api/blocklist/bulk', {
          token: viewerToken,
          body: { text: 'nope@example.org' },
        });
        assert.equal(forbidden.status, 403);

        const badEmail = await api('POST', '/api/blocklist', {
          token: operatorToken,
          body: { email: 'not-an-email' },
        });
        assert.equal(badEmail.status, 400);
        assert.ok(Array.isArray(badEmail.body.message));
        assert.ok(
          badEmail.body.message.some((m) => m.includes('email-адресом')),
        );

        const padded = await api('POST', '/api/blocklist', {
          token: operatorToken,
          body: { email: '  Padded-Block@Example.ORG  ', reason: 'пробелы' },
        });
        assert.equal(padded.status, 201, JSON.stringify(padded.body));
        assert.equal(padded.body.email, 'padded-block@example.org');

        const bulk = await api('POST', '/api/blocklist/bulk', {
          token: operatorToken,
          body: {
            text: 'Bulk-One@Example.org, bulk-two@example.org\nbulk-one@example.org invalid-email',
            reason: 'e2e bulk',
          },
        });
        assert.equal(bulk.status, 201, JSON.stringify(bulk.body));
        assert.deepEqual(bulk.body, { created: 2, skipped: 2, total: 4 });

        const found = await api('GET', '/api/blocklist?search=BULK-ONE', {
          token: viewerToken,
        });
        assert.equal(found.status, 200);
        assert.equal(found.body.length, 1);
        assert.equal(found.body[0].email, 'bulk-one@example.org');

        const again = await api('POST', '/api/blocklist/bulk', {
          token: operatorToken,
          body: { text: 'bulk-one@example.org bulk-two@example.org' },
        });
        assert.deepEqual(again.body, { created: 0, skipped: 2, total: 2 });

        // Удаляем созданные в шаге записи, чтобы не влиять на последующие сценарии.
        for (const id of [padded.body.id, ...found.body.map((x) => x.id)]) {
          const del = await api('DELETE', `/api/blocklist/${id}`, {
            token: operatorToken,
          });
          assert.equal(del.status, 200, JSON.stringify(del.body));
        }
        const rest = await api('GET', '/api/blocklist?search=bulk-two', {
          token: viewerToken,
        });
        for (const row of rest.body) {
          await api('DELETE', `/api/blocklist/${row.id}`, {
            token: operatorToken,
          });
        }
        const after = await api('GET', '/api/blocklist?search=example.org', {
          token: viewerToken,
        });
        assert.ok(
          !after.body.some((r) =>
            [
              'bulk-one@example.org',
              'bulk-two@example.org',
              'padded-block@example.org',
            ].includes(r.email),
          ),
        );
      },
    );

    await step(
      'аудит: мутации записаны, экспорт CSV доступен AUDITOR',
      async () => {
        const list = await api('GET', '/api/audit-logs?pageSize=100', {
          token: auditorToken,
        });
        assert.equal(list.status, 200);
        assert.ok(list.body.total > 10);
        assert.ok(
          list.body.rows.some((r) => r.action === 'http:POST /api/campaigns'),
        );
        // IP в аудите: AUDITOR (без secrets:reveal) видит маску, ADMIN — полный.
        const auditorRows = list.body.rows;
        assert.ok(
          auditorRows.some((r) => (r.ipAddress || '').endsWith('.x')),
          'AUDITOR должен видеть маскированные IP',
        );
        assert.ok(
          auditorRows.every(
            (r) =>
              !r.ipAddress ||
              r.ipAddress.endsWith('.x') ||
              r.ipAddress.endsWith(':x'),
          ),
          'AUDITOR не должен видеть полный IP в аудите',
        );
        const adminList = await api('GET', '/api/audit-logs?pageSize=100', {
          token: adminToken,
        });
        assert.equal(adminList.status, 200);
        assert.ok(
          adminList.body.rows.some(
            (r) =>
              typeof r.ipAddress === 'string' &&
              r.ipAddress.endsWith('127.0.0.1'),
          ),
          'ADMIN видит полный IP в аудите',
        );
        const csv = await api('GET', '/api/audit-logs/export', {
          token: auditorToken,
        });
        assert.equal(csv.status, 200);
        assert.match(csv.headers.get('content-type') || '', /text\/csv/);
        assert.match(csv.text, /createdAt,action/);
        assert.ok(
          !csv.text.includes('::ffff:127.0.0.1'),
          'CSV аудита для AUDITOR без полного IP',
        );
        assert.ok(
          csv.text.includes('::ffff:127.0.0.x'),
          'CSV аудита для AUDITOR содержит маску IP',
        );
        // V1.4: отчёт по журналу — только с audit:read, учитывает фильтры и маскирует IP.
        const auditPreview = await api('POST', '/api/report-jobs/preview', {
          token: auditorToken,
          body: {
            type: 'audit-log',
            filters: { action: 'http:POST /api/campaigns' },
          },
        });
        assert.ok(
          [200, 201].includes(auditPreview.status),
          JSON.stringify(auditPreview.body),
        );
        assert.ok(auditPreview.body.totalRows >= 1);
        assert.ok(
          auditPreview.body.rows.every((r) =>
            String(r[0]).includes('http:POST /api/campaigns'),
          ),
          'предпросмотр отчёта учитывает фильтр action',
        );
        assert.ok(
          auditPreview.body.rows.every(
            (r) => !String(r[4] ?? '').includes('127.0.0.1'),
          ),
          'отчёт по журналу не раскрывает полный IP',
        );
        const viewerAuditPreview = await api(
          'POST',
          '/api/report-jobs/preview',
          {
            token: viewerToken,
            body: { type: 'audit-log', filters: {} },
          },
        );
        assert.equal(
          viewerAuditPreview.status,
          403,
          'без audit:read отчёт по журналу запрещён',
        );
        const auditReport = await api('POST', '/api/report-jobs', {
          token: auditorToken,
          body: {
            type: 'audit-log',
            format: 'csv',
            filters: {
              action: 'http:POST /api/campaigns',
              from: '2000-01-01T00:00:00.000Z',
              to: '2099-12-31T23:59:59.999Z',
            },
          },
        });
        assert.equal(auditReport.status, 201, JSON.stringify(auditReport.body));
        await waitFor(
          async () => {
            const check = await api(
              'GET',
              `/api/report-jobs/${auditReport.body.id}`,
              { token: auditorToken },
            );
            if (check.body.status === 'failed')
              throw new Error(check.body.errorMessage);
            return check.body.status === 'done' ? check.body : null;
          },
          { timeout: 10000, label: 'audit report done' },
        );
        const viewerJobs = await api('GET', '/api/report-jobs', {
          token: viewerToken,
        });
        assert.equal(viewerJobs.status, 200);
        assert.ok(
          !viewerJobs.body.some((j) => j.type === 'audit-log'),
          'audit-log задания скрыты от ролей без audit:read',
        );
        const viewerAuditJob = await api(
          'GET',
          `/api/report-jobs/${auditReport.body.id}`,
          { token: viewerToken },
        );
        assert.equal(viewerAuditJob.status, 403);
        const viewerAuditDl = await fetch(
          `${BASE}/api/report-jobs/${auditReport.body.id}/download`,
          { headers: { Authorization: `Bearer ${viewerToken}` } },
        );
        assert.equal(viewerAuditDl.status, 403);
        const auditorAuditDl = await fetch(
          `${BASE}/api/report-jobs/${auditReport.body.id}/download`,
          { headers: { Authorization: `Bearer ${auditorToken}` } },
        );
        assert.equal(auditorAuditDl.status, 200);
        const auditReportCsv = await auditorAuditDl.text();
        assert.ok(
          auditReportCsv
            .split('\n')
            .slice(1)
            .filter(Boolean)
            .every((line) => line.includes('http:POST /api/campaigns')),
          'CSV-отчёт учитывает фильтр action',
        );
        assert.ok(
          !auditReportCsv.includes('::ffff:127.0.0.1') &&
            auditReportCsv.includes('::ffff:127.0.0.x'),
          'CSV-отчёт по журналу маскирует IP',
        );
        assert.ok(
          await prisma.auditLog.findFirst({
            where: { action: 'export.report', entityId: auditReport.body.id },
          }),
          'скачивание отчёта по журналу пишется в аудит',
        );
        assert.ok(
          await prisma.auditLog.findFirst({
            where: { action: 'audit.viewed' },
          }),
        );
      },
    );

    await step(
      'PDF-отчёт: фоновая генерация, скачивание, сигнатура %PDF, аудит экспорта',
      async () => {
        const job = await api('POST', '/api/report-jobs', {
          token: operatorToken,
          body: { type: 'campaigns', format: 'pdf', filters: {} },
        });
        assert.equal(job.status, 201, JSON.stringify(job.body));
        const done = await waitFor(
          async () => {
            const check = await api('GET', `/api/report-jobs/${job.body.id}`, {
              token: operatorToken,
            });
            if (check.body.status === 'failed')
              throw new Error(check.body.errorMessage);
            return check.body.status === 'done' ? check.body : null;
          },
          { timeout: 10000, label: 'PDF report done' },
        );
        assert.equal(done.format, 'pdf');
        const dl = await fetch(
          `${BASE}/api/report-jobs/${job.body.id}/download`,
          { headers: { Authorization: `Bearer ${operatorToken}` } },
        );
        assert.equal(dl.status, 200);
        assert.match(dl.headers.get('content-type') || '', /application\/pdf/);
        const buf = Buffer.from(await dl.arrayBuffer());
        assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
        assert.ok(
          await prisma.auditLog.findFirst({
            where: { action: 'export.report' },
          }),
        );
      },
    );

    await step(
      'настройки: брендинг публичен, менять может только ADMIN',
      async () => {
        assert.equal((await api('GET', '/api/settings/public')).status, 200);
        const denied = await api('PUT', '/api/settings', {
          token: operatorToken,
          body: { branding: { title: 'Hack' } },
        });
        assert.equal(denied.status, 403);
        const upd = await api('PUT', '/api/settings', {
          token: adminToken,
          body: {
            branding: { title: 'Учебный портал', primaryColor: '#0f766e' },
            retention: { eventsDays: 180, auditDays: 400, credentialsDays: 14 },
          },
        });
        assert.equal(upd.status, 200, JSON.stringify(upd.body));
        const pub = await api('GET', '/api/settings/public');
        assert.deepEqual(pub.body, {
          title: 'Учебный портал',
          primaryColor: '#0f766e',
        });
        const bad = await api('PUT', '/api/settings', {
          token: adminToken,
          body: { branding: { primaryColor: 'red' } },
        });
        assert.equal(bad.status, 400);
      },
    );

    await step(
      'вебхуки: доставка campaign.started с валидной HMAC-подписью',
      async () => {
        const secret = 'very-secret-webhook-key';
        const hook = await api('POST', '/api/webhooks', {
          token: operatorToken,
          body: {
            name: 'SIEM',
            url: `http://127.0.0.1:${webhookPort}/hook`,
            secret,
          },
        });
        assert.equal(hook.status, 201, JSON.stringify(hook.body));
        assert.equal(hook.body.secretEnc, undefined);
        const created = await api('POST', '/api/campaigns', {
          token: operatorToken,
          body: {
            name: 'Webhook-кампания',
            templateId,
            pageId,
            smtpConfigId: smtpId,
            employeeIds: [employeeIds[1]],
            sendRateLimit: 600,
          },
        });
        assert.equal(created.status, 201);
        const started = await api(
          'POST',
          `/api/campaigns/${created.body.id}/start`,
          { token: operatorToken },
        );
        assert.equal(started.status, 201, JSON.stringify(started.body));
        const req = await waitFor(
          () =>
            webhookRequests.find(
              (r) => r.headers['x-hmf-event'] === 'campaign.started',
            ),
          { timeout: 10000, label: 'webhook campaign.started' },
        );
        const ts = req.headers['x-hmf-timestamp'];
        const expected = `sha256=${createHmac('sha256', secret).update(`${ts}.${req.body}`).digest('hex')}`;
        assert.equal(req.headers['x-hmf-signature'], expected);
        const parsed = JSON.parse(req.body);
        assert.equal(parsed.event, 'campaign.started');
        assert.equal(parsed.data.campaignId, created.body.id);
      },
    );

    await step(
      'internal/tls-ask вне /api; неизвестный домен не разрешён',
      async () => {
        const res = await api(
          'GET',
          '/internal/tls-ask?domain=unknown.example.org',
        );
        assert.ok([200, 403, 404].includes(res.status));
        const viaApi = await api(
          'GET',
          '/api/internal/tls-ask?domain=unknown.example.org',
        );
        assert.equal(viaApi.status, 404);
      },
    );

    await step('CSV-импорт: доп. поля по типам и несколько групп', async () => {
      const cf = await api('POST', '/api/custom-fields', {
        token: operatorToken,
        body: { key: 'officeCity', label: 'Город офиса', type: 'STRING' },
      });
      assert.equal(cf.status, 201, JSON.stringify(cf.body));
      const csv = [
        'email,firstName,lastName,groupName,officeCity',
        'csv.one@example.org,Пётр,Импортов,Импорт-группа; Вторая группа,Казань',
        'csv.two@example.org,Мария,Импортова,Импорт-группа,Москва',
      ].join('\n');
      const form = new FormData();
      form.append(
        'file',
        new Blob([csv], { type: 'text/csv' }),
        'employees.csv',
      );
      const res = await fetch(`${BASE}/api/employees/import-csv`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${operatorToken}` },
        body: form,
      });
      const body = await res.json();
      assert.equal(res.status, 201, JSON.stringify(body));
      assert.equal(body.created, 2);
      assert.equal(body.groupsCreated, 2);
      assert.equal(body.errors.length, 0);
      const emp = await prisma.employee.findUniqueOrThrow({
        where: { email: 'csv.one@example.org' },
      });
      assert.equal(emp.customFields.officeCity, 'Казань');
      const groupsOfEmp = await prisma.employeeGroup.findMany({
        where: { employeeId: emp.id },
      });
      assert.equal(groupsOfEmp.length, 2);
    });

    await step(
      'расширенная аудитория: preview и материализация целей, окно рассылки сохраняется',
      async () => {
        const preview = await api('POST', '/api/campaigns/audience/preview', {
          token: operatorToken,
          body: {
            mode: 'selected',
            includedGroupIds: [groupId],
            excludedGroupIds: [],
          },
        });
        assert.equal(preview.status, 201, JSON.stringify(preview.body));
        assert.equal(preview.body.counts.final, 2);
        assert.ok(preview.body.counts.base >= 5);
        assert.equal(preview.body.rows.length, 2);

        const conflict = await api('POST', '/api/campaigns', {
          token: operatorToken,
          body: {
            name: 'Конфликт',
            templateId,
            pageId,
            smtpConfigId: smtpId,
            groupIds: [groupId],
            audience: { mode: 'all' },
          },
        });
        assert.equal(conflict.status, 400);

        const created = await api('POST', '/api/campaigns', {
          token: operatorToken,
          body: {
            name: 'Аудитория и окно',
            templateId,
            pageId,
            smtpConfigId: smtpId,
            audience: {
              mode: 'selected',
              includedGroupIds: [groupId],
              excludedGroupIds: [],
            },
            sendWindow: {
              days: [1, 2, 3, 4, 5],
              timeFrom: '09:00',
              timeTo: '18:00',
              timezone: 'Asia/Yekaterinburg',
            },
          },
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        assert.equal(created.body.targets.length, 2);
        assert.equal(created.body.sendWindow.timezone, 'Asia/Yekaterinburg');
        assert.equal(created.body.sendWindow.timeFrom, '09:00');

        // PATCH audience с исключением пользователя пересобирает цели
        const patched = await api(
          'PATCH',
          `/api/campaigns/${created.body.id}`,
          {
            token: operatorToken,
            body: {
              audience: {
                mode: 'selected',
                includedGroupIds: [groupId],
                excludedUserIds: [employeeIds[1]],
              },
            },
          },
        );
        assert.equal(patched.status, 200, JSON.stringify(patched.body));
        assert.equal(patched.body.targets.length, 1);
        assert.equal(
          patched.body.targets[0].employee.email,
          'anna@example.org',
        );

        const badWindow = await api('POST', '/api/campaigns', {
          token: operatorToken,
          body: {
            name: 'Плохое окно',
            templateId,
            pageId,
            smtpConfigId: smtpId,
            employeeIds: [employeeIds[1]],
            sendWindow: {
              days: [1],
              timeFrom: '18:00',
              timeTo: '09:00',
              timezone: 'UTC',
            },
          },
        });
        assert.equal(badWindow.status, 400);
      },
    );

    await step(
      'ZIP-архивы: импорт с вложенными файлами, раздача, экспорт, zip-slip отклоняется',
      async () => {
        const AdmZip = require('adm-zip');
        const zip = new AdmZip();
        zip.addFile(
          'index.html',
          Buffer.from(
            '<html><head><link rel="stylesheet" href="css/app.css"></head><body><form action="https://evil.example" method="get"><input name="login"></form></body></html>',
          ),
        );
        zip.addFile('css/app.css', Buffer.from('body{color:red}'));
        const form = new FormData();
        form.append(
          'file',
          new Blob([zip.toBuffer()], { type: 'application/zip' }),
          'site.zip',
        );
        form.append('name', 'Архивная страница');
        form.append('slug', 'e2e-archive');
        form.append('formEnabled', 'true');
        form.append('capturesCredentials', 'false');
        const imp = await fetch(`${BASE}/api/pages/import-archive`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${operatorToken}` },
          body: form,
        });
        const imported = await imp.json();
        assert.equal(imp.status, 201, JSON.stringify(imported));

        const css = await fetch(`${BASE}/lp/e2e-archive/css/app.css`);
        assert.equal(css.status, 200);
        assert.match(css.headers.get('content-type') || '', /text\/css/);
        assert.match(
          css.headers.get('content-security-policy') || '',
          /sandbox/,
        );
        assert.doesNotMatch(
          css.headers.get('cache-control') || '',
          /immutable/,
        );
        assert.equal(await css.text(), 'body{color:red}');

        const noToken = await api('GET', '/lp/e2e-archive');
        assert.equal(
          noToken.status,
          404,
          'HTML страницы без токена недоступен',
        );
        const badToken = await api('GET', '/lp/e2e-archive?token=bad');
        assert.equal(badToken.status, 404);

        const exp = await fetch(
          `${BASE}/api/pages/${imported.id}/export-archive`,
          {
            headers: { Authorization: `Bearer ${operatorToken}` },
          },
        );
        assert.equal(exp.status, 200);
        const back = new AdmZip(Buffer.from(await exp.arrayBuffer()));
        assert.deepEqual(
          back
            .getEntries()
            .map((e) => e.entryName)
            .sort(),
          ['css/app.css', 'index.html'],
        );

        // zip-slip: подменяем имя файла в архиве на ../evil.txt
        const bad = new AdmZip();
        bad.addFile('index.html', Buffer.from('<html></html>'));
        bad.addFile('evil.txt', Buffer.from('<html></html>'));
        bad.getEntries().find((e) => e.entryName === 'evil.txt').entryName =
          '../evil.txt';
        const badForm = new FormData();
        badForm.append(
          'file',
          new Blob([bad.toBuffer()], { type: 'application/zip' }),
          'bad.zip',
        );
        badForm.append('name', 'Плохая');
        badForm.append('slug', 'e2e-bad-archive');
        const badRes = await fetch(`${BASE}/api/pages/import-archive`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${operatorToken}` },
          body: badForm,
        });
        assert.equal(badRes.status, 400);
      },
    );

    await step(
      'syncTree: пользователи, иерархия групп, связи, стратегия replace',
      async () => {
        const res = await api('POST', '/api/sync-sources/tree', {
          token: operatorToken,
          body: {
            sourceId: 'e2e',
            groups: [
              { key: 'root', name: 'Sync Root' },
              { key: 'it', name: 'Sync IT', parentKey: 'root' },
            ],
            users: [
              {
                email: 'sync1@example.org',
                firstName: 'Синк',
                lastName: 'Один',
                groupKeys: ['it'],
              },
              {
                email: 'sync2@example.org',
                firstName: 'Синк',
                lastName: 'Два',
              },
            ],
            relations: [{ userEmail: 'sync2@example.org', groupKey: 'root' }],
            strategy: 'add',
          },
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        assert.equal(res.body.status, 'SUCCESS');
        assert.equal(res.body.stats.created, 2);
        assert.equal(res.body.stats.groupsCreated, 2);
        const root = await prisma.group.findUniqueOrThrow({
          where: { name: 'Sync Root' },
        });
        const it = await prisma.group.findUniqueOrThrow({
          where: { name: 'Sync IT' },
        });
        assert.equal(it.parentGroupId, root.id);
        assert.equal(
          await prisma.employeeGroup.count({
            where: { group: { name: { in: ['Sync Root', 'Sync IT'] } } },
          }),
          2,
        );

        const rep = await api('POST', '/api/sync-sources/tree', {
          token: operatorToken,
          body: {
            sourceId: 'e2e',
            users: [
              {
                email: 'sync1@example.org',
                firstName: 'Синк',
                lastName: 'Один',
              },
            ],
            strategy: 'replace',
          },
        });
        assert.equal(rep.status, 201, JSON.stringify(rep.body));
        assert.equal(rep.body.stats.deactivated, 1);
        const deactivated = await prisma.employee.findUniqueOrThrow({
          where: { email: 'sync2@example.org' },
        });
        assert.equal(deactivated.isActive, false);
      },
    );

    await step(
      'DB-backed throttle: после 5 неудачных попыток вход блокируется (429)',
      async () => {
        for (let i = 0; i < 5; i++) {
          const bad = await login('auditor@example.org', 'wrong-password');
          assert.equal(bad.status, 401);
        }
        const locked = await login('auditor@example.org', password);
        assert.equal(locked.status, 429, JSON.stringify(locked.body));
      },
    );

    let warnCampaignId = '';
    let warnTargetId = '';
    let warnToken = '';

    await step(
      'GeoIP/предупреждение: настройка курса, дефолтный редирект на /warning, шаблон, warning_viewed',
      async () => {
        const denied = await api('PUT', '/api/settings', {
          token: operatorToken,
          body: {
            training: {
              courseUrl: 'https://lms.example.org/course/phishing-101',
            },
          },
        });
        assert.equal(denied.status, 403);
        const badUrl = await api('PUT', '/api/settings', {
          token: adminToken,
          body: { training: { courseUrl: 'javascript:alert(1)' } },
        });
        assert.equal(badUrl.status, 400);
        const upd = await api('PUT', '/api/settings', {
          token: adminToken,
          body: {
            training: {
              courseUrl: 'https://lms.example.org/course/phishing-101',
            },
            postCampaignNotification: {
              subject: 'E2E: вы участвовали в «{{campaignName}}»',
              bodyHtml:
                '<p>{{firstName}}, немедленно смените пароль.</p><p>{{courseButton}}</p>',
            },
          },
        });
        assert.equal(upd.status, 200, JSON.stringify(upd.body));
        assert.equal(
          upd.body.training.courseUrl,
          'https://lms.example.org/course/phishing-101',
        );

        const templates = await api('GET', '/api/warning-templates', {
          token: operatorToken,
        });
        assert.equal(templates.status, 200);
        assert.ok(templates.body.some((t) => t.isDefault));
        const createdTpl = await api('POST', '/api/warning-templates', {
          token: adminToken,
          body: {
            name: 'E2E шаблон',
            title: 'Стоп, фишинг!',
            bodyHtml:
              '<p>{{employeeName}}, это учебная проверка.</p><p>{{courseButton}}</p>',
          },
        });
        assert.equal(createdTpl.status, 201, JSON.stringify(createdTpl.body));
        const patchedTpl = await api(
          'PATCH',
          `/api/warning-templates/${createdTpl.body.id}`,
          {
            token: adminToken,
            body: { title: 'Стоп, фишинг (обновлено)!' },
          },
        );
        assert.equal(patchedTpl.status, 200);
        assert.equal(patchedTpl.body.title, 'Стоп, фишинг (обновлено)!');

        await prisma.landingPage.update({
          where: { id: pageId },
          data: { capturesCredentials: true },
        });
        const created = await api('POST', '/api/campaigns', {
          token: operatorToken,
          body: {
            name: 'E2E-предупреждение',
            templateId,
            pageId,
            smtpConfigId: smtpId,
            employeeIds: [employeeIds[0]],
            sendRateLimit: 600,
            warningTemplateId: createdTpl.body.id,
          },
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        warnCampaignId = created.body.id;
        warnTargetId = created.body.targets[0].id;
        const started = await api(
          'POST',
          `/api/campaigns/${warnCampaignId}/start`,
          { token: operatorToken },
        );
        assert.equal(started.status, 201, JSON.stringify(started.body));
        await waitFor(
          async () => {
            const d = await prisma.emailDispatch.findFirst({
              where: { campaignId: warnCampaignId },
            });
            return d && d.state === 'SENT';
          },
          { timeout: 20000, label: 'warning dispatch SENT' },
        );
        await waitFor(() => smtpMessages.length >= 2, {
          timeout: 5000,
          label: 'warning email',
        });
        const raw = smtpMessages[smtpMessages.length - 1]
          .replace(/=\r?\n/g, '')
          .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) =>
            String.fromCharCode(parseInt(hex, 16)),
          );
        const tokenMatch = /\/t\/redirect\?token=(t1\.[^"&\s<]+)/.exec(raw);
        assert.ok(
          tokenMatch,
          'подписанная ссылка /t/redirect в письме warning-кампании',
        );
        warnToken = decodeURIComponent(tokenMatch[1]);
        const lp = await api(
          'GET',
          `/lp/e2e-login?token=${encodeURIComponent(warnToken)}`,
        );
        assert.equal(lp.status, 200);
        const pageTokenValue = /var TRACKING_TOKEN = "([^"]+)"/.exec(
          lp.text,
        )?.[1];
        const nonce = /var NONCE = "([^"]+)"/.exec(lp.text)?.[1];
        assert.ok(pageTokenValue && nonce);
        await fetch(
          `${BASE}/t/pixel.gif?token=${encodeURIComponent(warnToken)}`,
        );
        const clicked = await api('POST', '/t/event', {
          body: { token: pageTokenValue, nonce, type: 'link_clicked' },
        });
        assert.equal(clicked.status, 201, JSON.stringify(clicked.body));
        const submitted = await api('POST', '/t/credential', {
          body: {
            token: pageTokenValue,
            nonce,
            fields: [
              { name: 'login', value: 'anna@example.org' },
              { name: 'password', value: ['Secret', 'E2E', '123'].join('-') },
            ],
          },
        });
        assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
        assert.equal(submitted.body.recorded, true);
        assert.equal(submitted.body.captured, 2);
        assert.match(submitted.body.redirectUrl, /\/warning\/t1\./);

        const warningUrl = new URL(submitted.body.redirectUrl);
        const warningPage = await api('GET', warningUrl.pathname, {
          headers: { 'user-agent': 'E2E-browser' },
        });
        assert.equal(warningPage.status, 200);
        assert.match(warningPage.text, /Стоп, фишинг \(обновлено\)!/);
        assert.match(
          warningPage.text,
          /https:\/\/lms\.example\.org\/course\/phishing-101/,
        );
        assert.match(warningPage.text, /Анна/);
        // повторный просмотр не создаёт дубль warning_viewed
        await api('GET', warningUrl.pathname, {
          headers: { 'user-agent': 'E2E-browser' },
        });
        const wv = await prisma.campaignEvent.findMany({
          where: { campaignId: warnCampaignId, type: 'WARNING_VIEWED' },
        });
        assert.equal(wv.length, 1, 'warning_viewed дедуплицируется');
        assert.equal(wv[0].geoInternal, true, '127.0.0.1 — внутренняя сеть');
      },
    );

    await step(
      'timeline: маскирование IP/координат, reveal по праву, ручной статус, экспорт, аналитика',
      async () => {
        const tlOp = await api(
          'GET',
          `/api/campaigns/${warnCampaignId}/participants/${warnTargetId}/timeline`,
          {
            token: operatorToken,
          },
        );
        assert.equal(tlOp.status, 200, JSON.stringify(tlOp.body));
        assert.equal(tlOp.body.canReveal, false);
        const types = tlOp.body.events.map((e) => e.type);
        for (const t of [
          'EMAIL_SENT',
          'EMAIL_OPENED',
          'LINK_CLICKED',
          'FORM_SUBMITTED',
          'WARNING_VIEWED',
        ]) {
          assert.ok(types.includes(t), `в timeline нет ${t}`);
        }
        const submittedOp = tlOp.body.events.find(
          (e) => e.type === 'FORM_SUBMITTED',
        );
        assert.equal(submittedOp.credentials.length, 2);
        assert.match(submittedOp.ip, /x$/);
        assert.equal(submittedOp.geo.internal, true);
        assert.equal(submittedOp.geo.lat, undefined);

        const tlAdmin = await api(
          'GET',
          `/api/campaigns/${warnCampaignId}/participants/${warnTargetId}/timeline`,
          {
            token: adminToken,
          },
        );
        assert.equal(tlAdmin.body.canReveal, true);
        const submittedAdmin = tlAdmin.body.events.find(
          (e) => e.type === 'FORM_SUBMITTED',
        );
        const passwordCred = submittedAdmin.credentials.find(
          (c) => c.fieldName === 'password',
        );
        assert.ok(passwordCred);
        const revealDenied = await api(
          'GET',
          `/api/campaigns/${warnCampaignId}/events/credentials/${passwordCred.id}`,
          {
            token: operatorToken,
          },
        );
        assert.equal(revealDenied.status, 403);
        const reveal = await api(
          'GET',
          `/api/campaigns/${warnCampaignId}/events/credentials/${passwordCred.id}`,
          {
            token: adminToken,
          },
        );
        assert.equal(reveal.status, 200, JSON.stringify(reveal.body));
        assert.equal(reveal.body.value, ['Secret', 'E2E', '123'].join('-'));

        const revDenied = await api(
          'PATCH',
          `/api/campaigns/${warnCampaignId}/participants/${warnTargetId}/review`,
          {
            token: viewerToken,
            body: { reviewStatus: 'INACTIVE' },
          },
        );
        assert.equal(revDenied.status, 403);
        const rev = await api(
          'PATCH',
          `/api/campaigns/${warnCampaignId}/participants/${warnTargetId}/review`,
          {
            token: operatorToken,
            body: { reviewStatus: 'INACTIVE' },
          },
        );
        assert.equal(rev.status, 200, JSON.stringify(rev.body));
        assert.equal(rev.body.reviewStatus, 'INACTIVE');
        assert.ok(
          await prisma.auditLog.findFirst({
            where: { action: 'credential.review_status' },
          }),
        );

        const expAdmin = await api(
          'GET',
          `/api/campaigns/${warnCampaignId}/participants/${warnTargetId}/timeline/export?format=json`,
          {
            token: adminToken,
          },
        );
        assert.equal(expAdmin.status, 200);
        assert.ok(
          expAdmin.text.includes(['Secret', 'E2E', '123'].join('-')),
          'админ видит расшифрованное значение в экспорте',
        );
        const expOp = await api(
          'GET',
          `/api/campaigns/${warnCampaignId}/participants/${warnTargetId}/timeline/export?format=json`,
          {
            token: operatorToken,
          },
        );
        assert.equal(expOp.status, 200);
        assert.ok(!expOp.text.includes(['Secret', 'E2E', '123'].join('-')));
        assert.ok(expOp.text.includes('***'));
        assert.ok(
          await prisma.auditLog.findFirst({
            where: { action: 'export.timeline' },
          }),
        );

        const anna = await prisma.employee.findFirstOrThrow({
          where: { email: 'anna@example.org' },
        });
        const empTimeline = await api(
          'GET',
          `/api/employees/${anna.id}/timeline`,
          { token: operatorToken },
        );
        assert.equal(empTimeline.status, 200);
        assert.ok(empTimeline.body.events.length >= 4);
        assert.ok(
          empTimeline.body.campaigns.some((c) => c.targetId === warnTargetId),
        );

        const analytics = await api(
          'GET',
          `/api/analytics/campaigns/${warnCampaignId}`,
          { token: viewerToken },
        );
        assert.equal(analytics.status, 200, JSON.stringify(analytics.body));
        assert.equal(analytics.body.totalTargets, 1);
        assert.equal(analytics.body.actions.submitted, 1);
        assert.equal(analytics.body.actions.warningViewed, 1);
        assert.equal(
          analytics.body.stages.reduce((sum, s) => sum + s.value, 0),
          1,
        );
        assert.equal(analytics.body.compromised.length, 1);
        assert.equal(analytics.body.compromised[0].targetId, warnTargetId);
        assert.match(analytics.body.compromised[0].ip, /x$/);
        assert.ok(analytics.body.departments.some((d) => d.submitted === 1));
        const overview = await api('GET', '/api/analytics/overview', {
          token: viewerToken,
        });
        assert.equal(overview.status, 200);
        assert.ok(overview.body.totals.targets >= 1);
        assert.ok(Array.isArray(overview.body.points));

        // PDF-отчёт analitics с векторными диаграммами (PDFKit) скачивается
        const pdfJob = await api('POST', '/api/report-jobs', {
          token: operatorToken,
          body: { type: 'analytics', format: 'pdf', filters: {} },
        });
        assert.equal(pdfJob.status, 201, JSON.stringify(pdfJob.body));
        const pdfDone = await waitFor(
          async () => {
            const check = await api(
              'GET',
              `/api/report-jobs/${pdfJob.body.id}`,
              { token: operatorToken },
            );
            if (check.body.status === 'failed')
              throw new Error(check.body.errorMessage);
            return check.body.status === 'done' ? check.body : null;
          },
          { timeout: 10000, label: 'PDF analytics done' },
        );
        const pdfFile = await fetch(
          `${BASE}/api/report-jobs/${pdfDone.id}/download`,
          {
            headers: { Authorization: `Bearer ${operatorToken}` },
          },
        );
        assert.equal(pdfFile.status, 200);
        const pdfBuf = Buffer.from(await pdfFile.arrayBuffer());
        assert.equal(pdfBuf.subarray(0, 5).toString(), '%PDF-');
      },
    );

    await step(
      'пост-кампанийное письмо: триггер на FINISHED, ссылка на курс, идемпотентность и ручной запуск',
      async () => {
        const before = smtpMessages.length;
        const finished = await api(
          'POST',
          `/api/campaigns/${warnCampaignId}/finish`,
          { token: operatorToken },
        );
        assert.equal(finished.status, 201, JSON.stringify(finished.body));
        await waitFor(
          async () => {
            const t = await prisma.campaignTarget.findUnique({
              where: { id: warnTargetId },
            });
            return !!t.notifiedAt;
          },
          { timeout: 15000, label: 'notifiedAt установлен' },
        );
        await waitFor(() => smtpMessages.length > before, {
          timeout: 5000,
          label: 'пост-кампанийное письмо',
        });
        const notifyRow = await prisma.campaignTarget.findUnique({
          where: { id: warnTargetId },
        });
        assert.ok(notifyRow.notifiedAt, 'notifiedAt проставлен после отправки');
        assert.equal(
          notifyRow.notifyClaimedAt,
          null,
          'аренда notifyClaimedAt очищена после фиксации отправки',
        );
        const qpDecoded = smtpMessages[smtpMessages.length - 1]
          .replace(/=\r?\n/g, '')
          .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) =>
            String.fromCharCode(parseInt(hex, 16)),
          );
        const decoded = Buffer.from(qpDecoded, 'latin1').toString('utf8');
        assert.match(
          decoded,
          /https:\/\/lms\.example\.org\/course\/phishing-101/,
        );
        assert.match(decoded, /немедленно смените пароль/i);
        assert.equal(
          await prisma.campaignEvent.count({
            where: { campaignId: warnCampaignId, type: 'NOTIFICATION_SENT' },
          }),
          1,
        );
        assert.ok(
          await prisma.auditLog.findFirst({
            where: { action: 'campaign.notification_sent' },
          }),
        );

        const manual = await api(
          'POST',
          `/api/campaigns/${warnCampaignId}/notifications`,
          { token: operatorToken },
        );
        assert.equal(manual.status, 201, JSON.stringify(manual.body));
        assert.equal(
          manual.body.queued,
          0,
          'повторно уже уведомлённым не отправляем',
        );
        await new Promise((r) => setTimeout(r, 400));
        assert.equal(smtpMessages.length, before + 1);
      },
    );

    await step(
      'V12-01: персональные ссылки для каждого получателя — клик определяется по сотруднику',
      async () => {
        const created = await api('POST', '/api/campaigns', {
          token: operatorToken,
          body: {
            name: 'Персональные ссылки e2e',
            templateId,
            pageId,
            smtpConfigId: smtpId,
            employeeIds: [employeeIds[0], employeeIds[1]],
            postCampaignNotify: false,
            sendRateLimit: 600,
          },
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const cid = created.body.id;
        assert.equal(created.body.targets.length, 2);
        const targets = created.body.targets;
        const tokens = targets.map((t) => t.trackingToken);
        assert.equal(
          new Set(tokens).size,
          2,
          'у каждой цели свой trackingToken',
        );
        const targetA = targets.find(
          (t) => t.employee.email === 'anna@example.org',
        );
        const targetB = targets.find(
          (t) => t.employee.email === 'boris@example.org',
        );
        assert.ok(targetA && targetB);

        const beforeMails = smtpMessages.length;
        const started = await api('POST', `/api/campaigns/${cid}/start`, {
          token: operatorToken,
        });
        assert.equal(started.status, 201, JSON.stringify(started.body));
        await waitFor(
          async () => {
            const sent = await prisma.emailDispatch.count({
              where: { campaignId: cid, state: 'SENT' },
            });
            return sent === 2 && smtpMessages.length >= beforeMails + 2;
          },
          { timeout: 20000, label: 'персональные письма SENT' },
        );
        const decodeMail = (raw) =>
          raw
            .replace(/=\r?\n/g, '')
            .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) =>
              String.fromCharCode(parseInt(hex, 16)),
            );
        const mailByToken = new Map();
        for (const raw of smtpMessages.slice(beforeMails)) {
          const mail = decodeMail(raw);
          const tokenMatch = /\/t\/redirect\?token=(t1\.[^"&\s<]+)/.exec(mail);
          assert.ok(
            tokenMatch,
            'в письме есть персональная ссылка /t/redirect',
          );
          const signed = decodeURIComponent(tokenMatch[1]);
          const rawToken = signed.split('.')[1];
          mailByToken.set(rawToken, { mail, signed });
        }
        assert.ok(mailByToken.has(tokens[0]), 'письмо цели 1 найдено');
        assert.ok(mailByToken.has(tokens[1]), 'письмо цели 2 найдено');
        assert.notEqual(
          mailByToken.get(targetA.trackingToken).signed,
          mailByToken.get(targetB.trackingToken).signed,
          'подписанные ссылки разных сотрудников различаются',
        );

        // Клик без JS по ссылке Анны: должен записаться ровно её цели.
        const mailA = mailByToken.get(targetA.trackingToken).mail;
        const hrefMatch = /href="(http:\/\/[^"]*\/t\/redirect\?[^"]+)"/.exec(
          mailA,
        );
        assert.ok(hrefMatch, 'HTML-ссылка Анны переписана на /t/redirect');
        const redirectUrl = new URL(hrefMatch[1].replace(/&amp;/g, '&'));
        const redirected = await api(
          'GET',
          `${redirectUrl.pathname}${redirectUrl.search}`,
        );
        assert.equal(redirected.status, 302, redirected.text);
        assert.match(
          redirected.headers.get('location') || '',
          /\/lp\/e2e-login\?token=t1\./,
        );

        const clickedA = await prisma.campaignEvent.count({
          where: {
            campaignId: cid,
            targetId: targetA.id,
            type: 'LINK_CLICKED',
          },
        });
        const clickedB = await prisma.campaignEvent.count({
          where: {
            campaignId: cid,
            targetId: targetB.id,
            type: 'LINK_CLICKED',
          },
        });
        assert.equal(clickedA, 1, 'клик Анны записан на её цель');
        assert.equal(clickedB, 0, 'клик не записан на Бориса');
        const eventsApi = await api('GET', `/api/campaigns/${cid}/events`, {
          token: operatorToken,
        });
        assert.equal(eventsApi.status, 200);
        const clickEvents = eventsApi.body.filter(
          (e) => e.type === 'LINK_CLICKED',
        );
        assert.equal(clickEvents.length, 1);
        assert.equal(
          clickEvents[0].target?.employee?.email,
          'anna@example.org',
          'событие клика содержит сотрудника, который перешёл по ссылке',
        );
        // V1.4: лёгкий GET кампании и targetsCount без загрузки targets.
        const fullCampaign = await api('GET', `/api/campaigns/${cid}`, {
          token: operatorToken,
        });
        assert.equal(
          fullCampaign.status,
          200,
          JSON.stringify(fullCampaign.body),
        );
        assert.equal(fullCampaign.body.targetsCount, 2);
        assert.equal(fullCampaign.body.targets?.length, 2);
        const lightCampaign = await api(
          'GET',
          `/api/campaigns/${cid}?includeTargets=false`,
          { token: operatorToken },
        );
        assert.equal(
          lightCampaign.status,
          200,
          JSON.stringify(lightCampaign.body),
        );
        assert.equal(lightCampaign.body.targetsCount, 2);
        assert.ok(
          !Object.prototype.hasOwnProperty.call(lightCampaign.body, 'targets'),
          'includeTargets=false не возвращает targets',
        );
        // V1.4: /targets — пагинация, поиск, onlyCaught, activity.
        const targetsPage = await api(
          'GET',
          `/api/campaigns/${cid}/targets?page=2&pageSize=1`,
          { token: operatorToken },
        );
        assert.equal(targetsPage.status, 200, JSON.stringify(targetsPage.body));
        assert.equal(targetsPage.body.total, 2);
        assert.equal(targetsPage.body.page, 2);
        assert.equal(targetsPage.body.pageSize, 1);
        assert.equal(targetsPage.body.items.length, 1);
        assert.equal(targetsPage.body.caughtTotal, 1);
        assert.equal(
          typeof targetsPage.body.items[0].activity.clicked,
          'boolean',
        );
        const targetsSearch = await api(
          'GET',
          `/api/campaigns/${cid}/targets?search=anna&onlyCaught=true`,
          { token: operatorToken },
        );
        assert.equal(
          targetsSearch.status,
          200,
          JSON.stringify(targetsSearch.body),
        );
        assert.equal(targetsSearch.body.total, 1);
        assert.equal(targetsSearch.body.items.length, 1);
        assert.equal(
          targetsSearch.body.items[0].employee.email,
          'anna@example.org',
        );
        assert.deepEqual(
          (({ opened, clicked, submitted, reported }) => ({
            opened,
            clicked,
            submitted,
            reported,
          }))(targetsSearch.body.items[0].activity),
          {
            opened: true,
            clicked: true,
            submitted: false,
            reported: false,
          },
        );
        assert.equal(
          typeof targetsSearch.body.items[0].activity.sent,
          'boolean',
        );
        assert.equal(targetsSearch.body.caughtTotal, 1);
        const targetsFullName = await api(
          'GET',
          `/api/campaigns/${cid}/targets?search=${encodeURIComponent('Анна Иванова')}`,
          { token: operatorToken },
        );
        assert.equal(
          targetsFullName.status,
          200,
          JSON.stringify(targetsFullName.body),
        );
        assert.equal(targetsFullName.body.total, 1);
        assert.equal(
          targetsFullName.body.items[0].employee.email,
          'anna@example.org',
        );
        const targetsMiss = await api(
          'GET',
          `/api/campaigns/${cid}/targets?search=nobody@example.org`,
          { token: operatorToken },
        );
        assert.equal(targetsMiss.status, 200);
        assert.equal(targetsMiss.body.total, 0);
        assert.equal(targetsMiss.body.caughtTotal, 1);
        const targets404 = await api(
          'GET',
          '/api/campaigns/00000000-0000-4000-8000-000000000000/targets',
          { token: operatorToken },
        );
        assert.equal(targets404.status, 404);
        const eventsLimited = await api(
          'GET',
          `/api/campaigns/${cid}/events?limit=1`,
          { token: operatorToken },
        );
        assert.equal(eventsLimited.status, 200);
        assert.ok(Array.isArray(eventsLimited.body));
        assert.ok(eventsLimited.body.length <= 1);
        const eventsBadLimit = await api(
          'GET',
          `/api/campaigns/${cid}/events?limit=0`,
          { token: operatorToken },
        );
        assert.equal(eventsBadLimit.status, 400);
        const eventsBadLimitMax = await api(
          'GET',
          `/api/campaigns/${cid}/events?limit=201`,
          { token: operatorToken },
        );
        assert.equal(eventsBadLimitMax.status, 400);
        const eventsBadLimitText = await api(
          'GET',
          `/api/campaigns/${cid}/events?limit=abc`,
          { token: operatorToken },
        );
        assert.equal(eventsBadLimitText.status, 400);
        // v1.4.2: серверная пагинация и фильтр типа журнала событий кампании.
        const eventsPageRes = await api(
          'GET',
          `/api/campaigns/${cid}/events/page?limit=10&offset=0&type=LINK_CLICKED`,
          { token: operatorToken },
        );
        assert.equal(
          eventsPageRes.status,
          200,
          JSON.stringify(eventsPageRes.body),
        );
        assert.equal(eventsPageRes.body.total, 1);
        assert.equal(eventsPageRes.body.items.length, 1);
        assert.equal(eventsPageRes.body.items[0].type, 'LINK_CLICKED');
        assert.ok(Array.isArray(eventsPageRes.body.items[0].credentials));
        const eventsPageBadType = await api(
          'GET',
          `/api/campaigns/${cid}/events/page?type=NOT_A_TYPE`,
          { token: operatorToken },
        );
        assert.equal(eventsPageBadType.status, 400);
        const eventsPageBadOffset = await api(
          'GET',
          `/api/campaigns/${cid}/events/page?offset=-1`,
          { token: operatorToken },
        );
        assert.equal(eventsPageBadOffset.status, 400);
        const userStats = await api(
          'GET',
          `/api/reports/user-stats?from=2000-01-01&to=2099-12-31&search=anna@example.org`,
          { token: operatorToken },
        );
        assert.equal(userStats.status, 200);
        const annaStat = userStats.body.items.find(
          (u) => u.email === 'anna@example.org',
        );
        assert.ok(annaStat && annaStat.clicked >= 1 && annaStat.incidents >= 1);

        // Убираем тестовую кампанию.
        await api('POST', `/api/campaigns/${cid}/finish`, {
          token: operatorToken,
        });
        await api('DELETE', `/api/campaigns/${cid}`, { token: operatorToken });
        const targetsAfterDelete = await api(
          'GET',
          `/api/campaigns/${cid}/targets`,
          { token: operatorToken },
        );
        assert.equal(targetsAfterDelete.status, 404);
      },
    );

    await step(
      'V12-04: ручной CRUD сотрудников, группы, customFields, реактивация, история и источник',
      async () => {
        const fields = await api('GET', '/api/custom-fields', {
          token: operatorToken,
        });
        assert.equal(fields.status, 200);
        assert.ok(
          fields.body.some((f) => f.key === 'officeCity'),
          'доп. поле officeCity должно существовать (создано выше)',
        );
        const g1 = await api('POST', '/api/groups', {
          token: operatorToken,
          body: { name: 'V12-04 ручная группа' },
        });
        assert.equal(g1.status, 201);
        const g2 = await api('POST', '/api/groups', {
          token: operatorToken,
          body: { name: 'V12-04 группа 2' },
        });
        assert.equal(g2.status, 201);

        const badCf = await api('POST', '/api/employees', {
          token: operatorToken,
          body: {
            email: 'v12-04@example.org',
            firstName: 'Руч',
            lastName: 'Создал',
            customFields: { unknownKey: 'x' },
          },
        });
        assert.equal(badCf.status, 400);

        const created = await api('POST', '/api/employees', {
          token: operatorToken,
          body: {
            email: 'v12-04@example.org',
            firstName: 'Руч',
            lastName: 'Создал',
            department: 'ИТ',
            position: 'Инженер',
            groupIds: [g1.body.id],
            customFields: { officeCity: 'Казань' },
          },
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const empId = created.body.id;

        const dupEmail = await api('POST', '/api/employees', {
          token: operatorToken,
          body: {
            email: 'v12-04@example.org',
            firstName: 'Дубль',
            lastName: 'Почты',
          },
        });
        assert.equal(dupEmail.status, 409);

        const loaded = await api('GET', `/api/employees/${empId}`, {
          token: operatorToken,
        });
        assert.equal(loaded.status, 200);
        assert.deepEqual(
          loaded.body.groups.map((g) => g.group.id),
          [g1.body.id],
        );
        assert.equal(loaded.body.customFields.officeCity, 'Казань');

        const patched = await api('PATCH', `/api/employees/${empId}`, {
          token: operatorToken,
          body: {
            firstName: 'Руч2',
            department: 'ИБ',
            position: 'Аналитик',
            groupIds: [g2.body.id],
            customFields: { officeCity: 'Москва' },
          },
        });
        assert.equal(patched.status, 200, JSON.stringify(patched.body));
        assert.equal(patched.body.firstName, 'Руч2');
        const afterPatch = await api('GET', `/api/employees/${empId}`, {
          token: operatorToken,
        });
        assert.deepEqual(
          afterPatch.body.groups.map((g) => g.group.id),
          [g2.body.id],
        );
        assert.equal(afterPatch.body.customFields.officeCity, 'Москва');

        const emailConflict = await api('PATCH', `/api/employees/${empId}`, {
          token: operatorToken,
          body: { email: 'anna@example.org' },
        });
        assert.equal(emailConflict.status, 409);

        const deactivated = await api(
          'POST',
          `/api/employees/${empId}/deactivate`,
          { token: operatorToken },
        );
        assert.equal(deactivated.status, 201, JSON.stringify(deactivated.body));
        assert.equal(deactivated.body.isActive, false);
        const reactivated = await api('PATCH', `/api/employees/${empId}`, {
          token: operatorToken,
          body: { isActive: true },
        });
        assert.equal(reactivated.status, 200, JSON.stringify(reactivated.body));
        assert.equal(reactivated.body.isActive, true);

        const history = await api('GET', `/api/employees/${empId}/history`, {
          token: operatorToken,
        });
        assert.equal(history.status, 200);
        const types = history.body.map((h) => h.changeType);
        for (const t of ['created', 'updated', 'deactivated', 'reactivated']) {
          assert.ok(types.includes(t), `в истории нет ${t}`);
        }

        const detail = await api(
          'GET',
          `/api/reports/employees/${empId}/detail`,
          { token: operatorToken },
        );
        assert.equal(detail.status, 200);
        assert.equal(detail.body.isActive, true);
        assert.equal(detail.body.source, 'manual');
        assert.equal(detail.body.customFields.officeCity, 'Москва');

        // CSV-экспорт сотрудников: формульная инъекция + доменный аудит.
        const formula = await api('POST', '/api/employees', {
          token: operatorToken,
          body: {
            email: 'formula@example.org',
            firstName: '=HYPERLINK("http://x")',
            lastName: 'Инъекция',
          },
        });
        assert.equal(formula.status, 201, JSON.stringify(formula.body));
        const csvRes = await api('GET', '/api/employees/export.csv', {
          token: operatorToken,
        });
        assert.equal(csvRes.status, 200);
        assert.ok(
          csvRes.text.includes(`"'=HYPERLINK(""http://x"")"`),
          'CSV должен префиксовать формулу апострофом и экранировать кавычки',
        );
        // v1.4.2: экспорт содержит groupNames и isActive для кругового импорта.
        const csvHeader = (csvRes.text.split(/\r?\n/)[0] || '').replace(
          /^\uFEFF/,
          '',
        );
        assert.ok(
          csvHeader.includes('groupNames') && csvHeader.includes('isActive'),
          `в CSV-экспорте должны быть groupNames и isActive, получено: ${csvHeader}`,
        );
        assert.ok(
          await prisma.auditLog.findFirst({
            where: { action: 'export.employees' },
          }),
          'доменный аудит экспорта сотрудников',
        );

        const forbidden = await api('POST', '/api/employees', {
          token: viewerToken,
          body: {
            email: 'viewer-created@example.org',
            firstName: 'Нельзя',
            lastName: 'Создать',
          },
        });
        assert.equal(forbidden.status, 403);
      },
    );

    await step(
      'V12-06: дубль страницы с ассетами, replace-archive с откатом, архив/восстановление и удаление неиспользуемой',
      async () => {
        const AdmZip = require('adm-zip');
        const zip1 = new AdmZip();
        zip1.addFile(
          'index.html',
          Buffer.from(
            '<html><head><link rel="stylesheet" href="css/app.css"></head><body>v1</body></html>',
          ),
        );
        zip1.addFile('css/app.css', Buffer.from('body{color:blue}'));
        const form = new FormData();
        form.append(
          'file',
          new Blob([zip1.toBuffer()], { type: 'application/zip' }),
          'site.zip',
        );
        form.append('name', 'V12-06 страница');
        form.append('slug', 'e2e-v12-06');
        form.append('formEnabled', 'true');
        form.append('capturesCredentials', 'false');
        const imp = await fetch(`${BASE}/api/pages/import-archive`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${operatorToken}` },
          body: form,
        });
        const page = await imp.json();
        assert.equal(imp.status, 201, JSON.stringify(page));
        const pid = page.id;
        const patched = await api('PATCH', `/api/pages/${pid}`, {
          token: operatorToken,
          body: { formEnabled: false, capturesCredentials: true },
        });
        assert.equal(patched.status, 200, JSON.stringify(patched.body));

        const cssBefore = await fetch(`${BASE}/lp/e2e-v12-06/css/app.css`);
        assert.equal(cssBefore.status, 200);

        const dup = await api('POST', `/api/pages/${pid}/duplicate`, {
          token: operatorToken,
        });
        assert.equal(dup.status, 201, JSON.stringify(dup.body));
        assert.notEqual(dup.body.id, pid);
        assert.notEqual(dup.body.slug, 'e2e-v12-06');
        assert.equal(dup.body.formEnabled, false);
        assert.equal(dup.body.capturesCredentials, true);
        assert.match(dup.body.htmlSource, /css\/app\.css/);
        const dupCss = await fetch(`${BASE}/lp/${dup.body.slug}/css/app.css`);
        assert.equal(dupCss.status, 200);
        assert.equal(await dupCss.text(), 'body{color:blue}');

        // replace-archive: новые файлы, старые orphan-ассеты удалены, флаги/slug сохранены.
        const zip2 = new AdmZip();
        zip2.addFile(
          'index.html',
          Buffer.from(
            '<html><head><script src="js/new.js"></script></head><body><form action="https://evil.example" method="post">v2</form></body></html>',
          ),
        );
        zip2.addFile('js/new.js', Buffer.from('console.log("new")'));
        const form2 = new FormData();
        form2.append(
          'file',
          new Blob([zip2.toBuffer()], { type: 'application/zip' }),
          'new.zip',
        );
        const rep = await fetch(`${BASE}/api/pages/${pid}/replace-archive`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${operatorToken}` },
          body: form2,
        });
        const repBody = await rep.json();
        assert.equal(rep.status, 201, JSON.stringify(repBody));
        assert.equal(repBody.slug, 'e2e-v12-06');
        assert.equal(repBody.formEnabled, false);
        assert.equal(repBody.capturesCredentials, true);
        assert.match(repBody.htmlSource, /js\/new\.js/);
        const dbPage = await prisma.landingPage.findUniqueOrThrow({
          where: { id: pid },
        });
        assert.match(dbPage.htmlSource, /<base href="\/lp\/e2e-v12-06\/">/);
        assert.match(dbPage.htmlSource, /js\/new\.js/);
        const newJs = await fetch(`${BASE}/lp/e2e-v12-06/js/new.js`);
        assert.equal(newJs.status, 200);
        assert.equal(await newJs.text(), 'console.log("new")');
        const oldCss = await fetch(`${BASE}/lp/e2e-v12-06/css/app.css`);
        assert.equal(oldCss.status, 404);

        // Ошибка replace-archive (zip-slip) оставляет прежние HTML и ассеты.
        const bad = new AdmZip();
        bad.addFile('index.html', Buffer.from('<html>bad</html>'));
        bad.addFile('evil.txt', Buffer.from('x'));
        bad.getEntries().find((e) => e.entryName === 'evil.txt').entryName =
          '../evil.txt';
        const form3 = new FormData();
        form3.append(
          'file',
          new Blob([bad.toBuffer()], { type: 'application/zip' }),
          'bad.zip',
        );
        const badRes = await fetch(`${BASE}/api/pages/${pid}/replace-archive`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${operatorToken}` },
          body: form3,
        });
        assert.equal(badRes.status, 400);
        const dbAfterBad = await prisma.landingPage.findUniqueOrThrow({
          where: { id: pid },
        });
        assert.match(dbAfterBad.htmlSource, /js\/new\.js/);
        const stillNewJs = await fetch(`${BASE}/lp/e2e-v12-06/js/new.js`);
        assert.equal(stillNewJs.status, 200);

        const exp = await fetch(`${BASE}/api/pages/${pid}/export-archive`, {
          headers: { Authorization: `Bearer ${operatorToken}` },
        });
        assert.equal(exp.status, 200);
        const back = new AdmZip(Buffer.from(await exp.arrayBuffer()));
        const names = back
          .getEntries()
          .map((e) => e.entryName)
          .sort();
        assert.ok(names.includes('index.html'));
        assert.ok(names.includes('js/new.js'));
        assert.ok(!names.includes('css/app.css'));
        assert.ok(
          await prisma.auditLog.findFirst({
            where: { action: 'page.archive_replaced', entityId: pid },
          }),
        );

        // Архив/восстановление.
        const archived = await api('POST', `/api/pages/${pid}/archive`, {
          token: operatorToken,
        });
        assert.equal(archived.status, 201, JSON.stringify(archived.body));
        assert.equal(archived.body.isArchived, true);
        const listDefault = await api('GET', '/api/pages', {
          token: operatorToken,
        });
        assert.ok(!listDefault.body.some((p) => p.id === pid));
        const listAll = await api('GET', '/api/pages?includeArchived=true', {
          token: operatorToken,
        });
        assert.ok(listAll.body.some((p) => p.id === pid));
        const restored = await api('PATCH', `/api/pages/${pid}`, {
          token: operatorToken,
          body: { isArchived: false },
        });
        assert.equal(restored.status, 200, JSON.stringify(restored.body));
        assert.equal(restored.body.isArchived, false);

        // Удаление неиспользуемой страницы; используемая в кампании → 409.
        const unused = await api('POST', '/api/pages', {
          token: operatorToken,
          body: {
            name: 'Удаляемая страница',
            slug: 'e2e-v12-06-unused',
            htmlSource: '<html><body>bye</body></html>',
            formEnabled: false,
          },
        });
        assert.equal(unused.status, 201, JSON.stringify(unused.body));
        const deleted = await api('DELETE', `/api/pages/${unused.body.id}`, {
          token: operatorToken,
        });
        assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
        const gone = await api('GET', `/api/pages/${unused.body.id}`, {
          token: operatorToken,
        });
        assert.equal(gone.status, 404);
        const deleteUsed = await api('DELETE', `/api/pages/${pageId}`, {
          token: operatorToken,
        });
        assert.equal(deleteUsed.status, 409);
      },
    );

    await step(
      'V12-11: период аналитики, срезы групп/сотрудников, метрики и экспорт FINISHED-кампаний',
      async () => {
        const wide = 'from=2000-01-01&to=2099-12-31';
        const empty = 'from=2000-01-01&to=2000-01-02';

        const badDate = await api(
          'GET',
          '/api/analytics/overview?from=not-a-date',
          { token: operatorToken },
        );
        assert.equal(badDate.status, 400);
        const badRange = await api(
          'GET',
          '/api/analytics/overview?from=2026-01-02&to=2026-01-01',
          { token: operatorToken },
        );
        assert.equal(badRange.status, 400);

        const overview = await api('GET', `/api/analytics/overview?${wide}`, {
          token: operatorToken,
        });
        assert.equal(overview.status, 200, JSON.stringify(overview.body));
        assert.ok(overview.body.period);
        assert.ok(Array.isArray(overview.body.sentSeries.points));
        assert.ok(
          ['week', 'month'].includes(overview.body.sentSeries.granularity),
        );
        assert.equal(overview.body.sentSeries.granularity, 'month');
        assert.ok(overview.body.sentSeries.points.length >= 1);
        assert.equal(typeof overview.body.responseTime, 'object');
        assert.ok('clickMedianMinutes' in overview.body.responseTime);
        assert.ok(Array.isArray(overview.body.repeatOffenders));
        assert.ok(overview.body.coverage.activeEmployees >= 1);
        assert.ok(overview.body.coverage.sentTargets >= 1);

        const emptyOverview = await api(
          'GET',
          `/api/analytics/overview?${empty}`,
          { token: operatorToken },
        );
        assert.equal(
          emptyOverview.status,
          200,
          JSON.stringify(emptyOverview.body),
        );
        assert.equal(emptyOverview.body.actions.sent, 0);
        assert.equal(emptyOverview.body.actions.clicked, 0);
        assert.equal(emptyOverview.body.sentSeries.points.length, 0);
        assert.equal(emptyOverview.body.responseTime.clickMedianMinutes, null);
        assert.equal(emptyOverview.body.coverage.sentTargets, 0);

        assert.ok(overview.body.coverage.percent <= 100);
        const reportsOverviewWide = await api(
          'GET',
          `/api/reports/overview?${wide}`,
          { token: operatorToken },
        );
        assert.equal(reportsOverviewWide.status, 200);
        assert.ok(
          Number.isInteger(
            reportsOverviewWide.body.events.submittedEmployees,
          ) && reportsOverviewWide.body.events.submittedEmployees >= 1,
          'submittedEmployees — целое число уникальных сотрудников',
        );
        const reportsOverview = await api(
          'GET',
          `/api/reports/overview?${empty}`,
          { token: operatorToken },
        );
        assert.equal(reportsOverview.status, 200);
        assert.equal(reportsOverview.body.events.sent, 0);
        assert.equal(reportsOverview.body.events.submittedEmployees, 0);
        const timelineEmpty = await api(
          'GET',
          `/api/reports/timeline?${empty}`,
          { token: operatorToken },
        );
        assert.equal(timelineEmpty.status, 200);
        assert.deepEqual(timelineEmpty.body, []);

        // Группы (транзитивно: Бухгалтерия → Расчётный отдел).
        const gs = await api(
          'GET',
          `/api/reports/group-stats?${wide}&sortBy=rate&sortDir=desc&page=1&pageSize=2`,
          { token: operatorToken },
        );
        assert.equal(gs.status, 200, JSON.stringify(gs.body));
        assert.equal(gs.body.page, 1);
        assert.equal(gs.body.pageSize, 2);
        assert.ok(gs.body.items.length <= 2);
        assert.ok(gs.body.total >= 1);
        assert.ok(gs.body.totalIncidents >= 1);
        assert.ok(gs.body.items[0].groupId);
        for (const k of [
          'activeMembers',
          'incidentTargets',
          'incidents',
          'rate',
          'prevRate',
          'delta',
          'share',
        ]) {
          assert.equal(
            typeof gs.body.items[0][k],
            'number',
            `group-stats.${k}`,
          );
        }

        const gsSearch = await api(
          'GET',
          `/api/reports/group-stats?${wide}&search=${encodeURIComponent('Бухгалтерия')}`,
          { token: operatorToken },
        );
        assert.equal(gsSearch.status, 200);
        assert.equal(gsSearch.body.items.length, 1);
        const buh = gsSearch.body.items[0];
        assert.equal(buh.groupName, 'Бухгалтерия');
        assert.ok(buh.activeMembers >= 2, 'вложенная группа учитывается');
        assert.ok(buh.incidents >= 1, 'инциденты участников вложенной группы');
        assert.ok(buh.rate > 0);
        assert.ok(buh.rate <= 100 && buh.prevRate <= 100);
        assert.ok(buh.incidentTargets <= buh.activeMembers);
        assert.ok(buh.share > 0);

        const gsEmpty = await api(
          'GET',
          `/api/reports/group-stats?${wide}&search=no-such-group-xyz`,
          { token: operatorToken },
        );
        assert.equal(gsEmpty.status, 200);
        assert.equal(gsEmpty.body.total, 0);
        assert.deepEqual(gsEmpty.body.items, []);

        const gsDefault = await api('GET', '/api/reports/group-stats', {
          token: operatorToken,
        });
        assert.equal(gsDefault.status, 200);
        assert.ok(gsDefault.body.period.from && gsDefault.body.period.to);

        // V1.4: all=1 — всё время, без предыдущего периода (delta=0).
        const gsAll = await api(
          'GET',
          `/api/reports/group-stats?all=1&search=${encodeURIComponent('Бухгалтерия')}`,
          { token: operatorToken },
        );
        assert.equal(gsAll.status, 200, JSON.stringify(gsAll.body));
        assert.equal(gsAll.body.period.from, null);
        assert.equal(gsAll.body.period.to, null);
        assert.ok(gsAll.body.items[0].incidents >= 1);
        assert.equal(gsAll.body.items[0].prevRate, 0);
        assert.equal(gsAll.body.items[0].delta, 0);
        assert.ok(gsAll.body.items[0].rate > 0);
        assert.ok(gsAll.body.items[0].share > 0);

        // Сотрудники: инциденты/доля/rate, поиск, сортировка, фильтр.
        const us = await api(
          'GET',
          `/api/reports/user-stats?${wide}&search=anna&sortBy=incidents&sortDir=desc`,
          { token: operatorToken },
        );
        assert.equal(us.status, 200, JSON.stringify(us.body));
        const anna = us.body.items.find((u) => u.email === 'anna@example.org');
        assert.ok(anna, 'anna должна быть в user-stats');
        for (const k of [
          'sent',
          'opened',
          'clicked',
          'submitted',
          'reportedPhishing',
          'incidents',
          'prevIncidents',
          'delta',
          'share',
          'rate',
          'campaignsReceived',
        ]) {
          assert.equal(typeof anna[k], 'number', `user-stats.${k}`);
        }
        assert.ok(anna.incidents >= 1);
        assert.ok(anna.share > 0);
        assert.ok(anna.campaignsReceived >= 1);
        assert.ok(anna.rate > 0);

        const usFiltered = await api(
          'GET',
          `/api/reports/user-stats?${wide}&filter=submitted&pageSize=100`,
          { token: operatorToken },
        );
        assert.equal(usFiltered.status, 200, JSON.stringify(usFiltered.body));
        assert.ok(usFiltered.body.items.length >= 1);
        assert.ok(usFiltered.body.items.every((u) => u.submitted > 0));
        assert.ok(
          usFiltered.body.items.some((u) => u.email === 'anna@example.org'),
        );
        const usAll = await api(
          'GET',
          '/api/reports/user-stats?all=1&search=anna@example.org',
          { token: operatorToken },
        );
        assert.equal(usAll.status, 200, JSON.stringify(usAll.body));
        assert.equal(usAll.body.period.from, null);
        assert.equal(usAll.body.period.to, null);
        const annaAll = usAll.body.items.find(
          (u) => u.email === 'anna@example.org',
        );
        assert.ok(annaAll);
        assert.equal(annaAll.prevIncidents, 0);
        assert.equal(annaAll.delta, 0);
        assert.ok(annaAll.incidents >= 1);

        // V1.4: compare-campaigns — только не удалённые кампании.
        const tempCmp = await api('POST', '/api/campaigns', {
          token: operatorToken,
          body: {
            name: 'V1.4 compare deleted',
            templateId,
            pageId,
            smtpConfigId: smtpId,
            employeeIds: [employeeIds[0]],
          },
        });
        assert.equal(tempCmp.status, 201, JSON.stringify(tempCmp.body));
        const delCmp = await api(
          'DELETE',
          `/api/campaigns/${tempCmp.body.id}`,
          { token: operatorToken },
        );
        assert.equal(delCmp.status, 200);
        const compare = await api('GET', '/api/reports/compare-campaigns', {
          token: operatorToken,
        });
        assert.equal(compare.status, 200, JSON.stringify(compare.body));
        assert.ok(Array.isArray(compare.body));
        assert.ok(
          !compare.body.some((c) => c.campaignId === tempCmp.body.id),
          'удалённая кампания не попадает в compare-campaigns',
        );
        assert.ok(
          compare.body.some((c) => c.campaignId === warnCampaignId),
          'FINISHED-кампания попадает в compare-campaigns',
        );
        for (const c of compare.body) {
          for (const k of [
            'totalTargets',
            'sent',
            'opened',
            'clicked',
            'submitted',
            'reportedPhishing',
            'submissionRate',
          ]) {
            assert.equal(typeof c[k], 'number', `compare-campaigns.${k}`);
          }
        }

        // exportStats: только FINISHED-кампании за период + аудит.
        const statsCsv = await api(
          'GET',
          `/api/campaigns/export/stats?${wide}`,
          { token: operatorToken },
        );
        assert.equal(statsCsv.status, 200, statsCsv.text);
        assert.match(statsCsv.headers.get('content-type') || '', /text\/csv/);
        assert.match(statsCsv.text, /^id,name,status,/);
        assert.ok(
          statsCsv.text.includes(warnCampaignId),
          'FINISHED-кампания в CSV',
        );
        assert.ok(statsCsv.text.includes('FINISHED'));
        assert.ok(
          statsCsv.text
            .split('\n')
            .slice(1)
            .every((line) => !line || line.includes(',FINISHED,')),
        );
        assert.ok(
          await prisma.auditLog.findFirst({
            where: { action: 'export.campaign_stats' },
          }),
          'доменный аудит export.campaign_stats',
        );
        const statsEmpty = await api(
          'GET',
          `/api/campaigns/export/stats?${empty}`,
          { token: operatorToken },
        );
        assert.equal(statsEmpty.status, 200);
        assert.ok(!statsEmpty.text.includes(warnCampaignId));
      },
    );

    await step('сессии: список и отзыв чужой (не текущей) сессии', async () => {
      const l1 = await login('operator@example.org');
      const l2 = await login('operator@example.org');
      const sessions = await api('GET', '/api/auth/sessions', {
        token: l2.body.accessToken,
      });
      assert.equal(sessions.status, 200);
      const other = sessions.body.find((s) => !s.current);
      assert.ok(other);
      const rev = await api('DELETE', `/api/auth/sessions/${other.id}`, {
        token: l2.body.accessToken,
      });
      assert.equal(rev.status, 200);
      const after = await api('GET', '/api/auth/sessions', {
        token: l2.body.accessToken,
      });
      assert.ok(!after.body.some((s) => s.id === other.id));
      void l1;
    });

    console.log(`\nE2E пройдено: ${passed} сценариев.`);
  } catch (err) {
    console.error('\nE2E FAILED:', err);
    console.error('\n--- логи backend (последние 80 строк) ---');
    console.error(serverLogs.join('').split('\n').slice(-80).join('\n'));
    process.exitCode = 1;
  } finally {
    await cleanup();
  }
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
