/**
 * Живой smoke возможностей v1.2 на поднятом стеке docker compose:
 * доступ /lp только по токену, редактирование/дублирование кампании,
 * отмена расписания, тестовая отправка, CRUD сотрудников, дубль/замена
 * архива/архив страниц, аналитика периода и срезов, exportStats, SSRF вебхуков.
 *
 * Запуск: node tests/live/v12-smoke.mjs (HMF_URL, MAILPIT_URL, HMF_ADMIN_*).
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';

const requireBackend = createRequire(new URL('../../backend/package.json', import.meta.url));
const AdmZip = requireBackend('adm-zip');

const BASE = process.env.HMF_URL || 'http://localhost:8080';
const MAILPIT = process.env.MAILPIT_URL || 'http://localhost:8025';
const EMAIL = process.env.HMF_ADMIN_EMAIL || 'admin@example.local';
const PASSWORD = process.env.HMF_ADMIN_PASSWORD || 'DevAdmin12345!';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, { timeout = 30000, interval = 400, label = 'condition' } = {}) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    last = await fn();
    if (last) return last;
    await sleep(interval);
  }
  throw new Error(`Таймаут ожидания: ${label}`);
}

async function api(method, path, { token, body, raw = false } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (raw) return { status: res.status, headers: res.headers, text };
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, text, body: json };
}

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

async function main() {
  console.log(`V1.2 smoke ${BASE} + Mailpit ${MAILPIT}`);
  await waitFor(
    async () => {
      try {
        return (await fetch(`${BASE}/health`)).ok;
      } catch {
        return false;
      }
    },
    { label: 'health', timeout: 120000 },
  );

  let token = '';
  await step('вход администратора и health с проверкой очереди', async () => {
    const res = await api('POST', '/api/auth/login', { body: { email: EMAIL, password: PASSWORD } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    token = res.body.accessToken;
    assert.ok(token);
    const health = await api('GET', '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.body, {
      status: 'ok',
      checks: { app: 'ok', database: 'ok', queue: 'ok' },
    });
  });

  const ts = Date.now();
  const suffix = randomBytes(3).toString('hex');
  let groupId = '';
  let employeeId = '';
  let pageId = '';
  let campaignId = '';

  await step('сотрудники: группа, customField, создание/редактирование/деактивация/реактивация/история/источник', async () => {
    const group = await api('POST', '/api/groups', {
      token,
      body: { name: `V12 smoke группа ${ts}` },
    });
    assert.equal(group.status, 201, JSON.stringify(group.body));
    groupId = group.body.id;
    const cf = await api('POST', '/api/custom-fields', {
      token,
      body: { key: `v12Smoke${suffix}`, label: 'V12 smoke поле', type: 'STRING' },
    });
    assert.equal(cf.status, 201, JSON.stringify(cf.body));
    const email = `v12-smoke-${ts}@example.org`;
    const created = await api('POST', '/api/employees', {
      token,
      body: {
        email,
        firstName: 'V12',
        lastName: 'Smoke',
        department: 'ИТ',
        position: 'Инженер',
        groupIds: [groupId],
        customFields: { [`v12Smoke${suffix}`]: 'Казань' },
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    employeeId = created.body.id;
    const patched = await api('PATCH', `/api/employees/${employeeId}`, {
      token,
      body: { department: 'ИБ', customFields: { [`v12Smoke${suffix}`]: 'Москва' }, groupIds: [groupId] },
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    const deactivated = await api('POST', `/api/employees/${employeeId}/deactivate`, { token });
    assert.equal(deactivated.status, 201, JSON.stringify(deactivated.body));
    assert.equal(deactivated.body.isActive, false);
    const reactivated = await api('PATCH', `/api/employees/${employeeId}`, {
      token,
      body: { isActive: true },
    });
    assert.equal(reactivated.status, 200, JSON.stringify(reactivated.body));
    assert.equal(reactivated.body.isActive, true);
    const history = await api('GET', `/api/employees/${employeeId}/history`, { token });
    assert.equal(history.status, 200);
    const types = history.body.map((h) => h.changeType);
    for (const t of ['created', 'updated', 'deactivated', 'reactivated']) {
      assert.ok(types.includes(t), `в истории нет ${t}`);
    }
    const detail = await api('GET', `/api/reports/employees/${employeeId}/detail`, { token });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.source, 'manual');
    assert.equal(detail.body.customFields[`v12Smoke${suffix}`], 'Москва');
  });

  await step('страницы: /lp только по токену, дубль, replace-archive, архив/восстановление, удаление неиспользуемой', async () => {
    const slug = `v12-smoke-${ts}`;
    const zip1 = new AdmZip();
    zip1.addFile('index.html', Buffer.from('<html><head><link rel="stylesheet" href="css/a.css"></head><body>v1</body></html>'));
    zip1.addFile('css/a.css', Buffer.from('body{color:green}'));
    const form = new FormData();
    form.append('file', new Blob([zip1.toBuffer()], { type: 'application/zip' }), 'site.zip');
    form.append('name', `V12 smoke ${ts}`);
    form.append('slug', slug);
    form.append('formEnabled', 'true');
    form.append('capturesCredentials', 'false');
    const imp = await fetch(`${BASE}/api/pages/import-archive`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    const imported = await imp.json();
    assert.equal(imp.status, 201, JSON.stringify(imported));
    pageId = imported.id;

    const lpNoToken = await fetch(`${BASE}/lp/${slug}`);
    assert.equal(lpNoToken.status, 404);
    const asset = await fetch(`${BASE}/lp/${slug}/css/a.css`);
    assert.equal(asset.status, 200);

    const dup = await api('POST', `/api/pages/${pageId}/duplicate`, { token });
    assert.equal(dup.status, 201, JSON.stringify(dup.body));
    assert.notEqual(dup.body.slug, slug);
    const dupAsset = await fetch(`${BASE}/lp/${dup.body.slug}/css/a.css`);
    assert.equal(dupAsset.status, 200);
    assert.equal(await dupAsset.text(), 'body{color:green}');

    const zip2 = new AdmZip();
    zip2.addFile('index.html', Buffer.from('<html><body>v2 <script src="js/b.js"></script></body></html>'));
    zip2.addFile('js/b.js', Buffer.from('window.v12=1'));
    const form2 = new FormData();
    form2.append('file', new Blob([zip2.toBuffer()], { type: 'application/zip' }), 'new.zip');
    const rep = await fetch(`${BASE}/api/pages/${pageId}/replace-archive`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form2,
    });
    assert.equal(rep.status, 201, await rep.text());
    assert.equal((await fetch(`${BASE}/lp/${slug}/js/b.js`)).status, 200);
    assert.equal((await fetch(`${BASE}/lp/${slug}/css/a.css`)).status, 404);

    const archived = await api('POST', `/api/pages/${pageId}/archive`, { token });
    assert.equal(archived.status, 201, JSON.stringify(archived.body));
    assert.equal(archived.body.isArchived, true);
    const restored = await api('PATCH', `/api/pages/${pageId}`, { token, body: { isArchived: false } });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.equal(restored.body.isArchived, false);

    const unused = await api('POST', '/api/pages', {
      token,
      body: { name: `V12 unused ${ts}`, slug: `v12-unused-${ts}`, htmlSource: '<html></html>', formEnabled: false },
    });
    assert.equal(unused.status, 201, JSON.stringify(unused.body));
    const del = await api('DELETE', `/api/pages/${unused.body.id}`, { token });
    assert.equal(del.status, 200, JSON.stringify(del.body));
  });

  await step('кампания: DRAFT-редактирование, расписание/отмена, тестовая отправка, дублирование', async () => {
    const [templates, smtps] = await Promise.all([
      api('GET', '/api/templates', { token }),
      api('GET', '/api/smtps', { token }),
    ]);
    assert.ok(templates.body.length > 0, 'нет шаблона');
    assert.ok(smtps.body.length > 0, 'нет SMTP');
    const created = await api('POST', '/api/campaigns', {
      token,
      body: {
        name: `V12 smoke кампания ${ts}`,
        templateId: templates.body[0].id,
        pageId,
        smtpConfigId: smtps.body[0].id,
        employeeIds: [employeeId],
        sendRateLimit: 600,
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    campaignId = created.body.id;
    const patched = await api('PATCH', `/api/campaigns/${campaignId}`, {
      token,
      body: { name: `V12 smoke кампания ${ts} (изм.)`, postCampaignNotify: false, sendRateLimit: 120 },
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(patched.body.sendRateLimit, 120);
    const scheduled = await api('POST', `/api/campaigns/${campaignId}/schedule`, {
      token,
      body: { scheduledAt: new Date(Date.now() + 3600_000).toISOString() },
    });
    assert.equal(scheduled.status, 201, JSON.stringify(scheduled.body));
    assert.equal(scheduled.body.status, 'SCHEDULED');
    const drafted = await api('POST', `/api/campaigns/${campaignId}/draft`, { token });
    assert.equal(drafted.status, 201, JSON.stringify(drafted.body));
    assert.equal(drafted.body.status, 'DRAFT');

    const testSend = await api('POST', '/api/campaigns/test/send', {
      token,
      body: { campaignId, toAddress: 'v12-test@example.org' },
    });
    assert.equal(testSend.status, 201, JSON.stringify(testSend.body));
    assert.equal(testSend.body.ok, true);
    assert.match(testSend.body.links.landingPageUrl, new RegExp(`/lp/v12-smoke-${ts}\\?token=`));

    const dup = await api('POST', `/api/campaigns/${campaignId}/duplicate`, { token });
    assert.equal(dup.status, 201, JSON.stringify(dup.body));
    assert.equal(dup.body.status, 'DRAFT');
    assert.notEqual(dup.body.id, campaignId);
    assert.match(dup.body.name, /копия/);
    assert.equal(dup.body.sendRateLimit, 120);

    // Используемую в кампании страницу удалить нельзя.
    const delUsed = await api('DELETE', `/api/pages/${pageId}`, { token });
    assert.equal(delUsed.status, 409, JSON.stringify(delUsed.body));
  });

  await step('аналитика: период/срезы/методика/exportStats и SSRF вебхуков', async () => {
    const wide = 'from=2000-01-01&to=2099-12-31';
    const overview = await api('GET', `/api/analytics/overview?${wide}`, { token });
    assert.equal(overview.status, 200, JSON.stringify(overview.body));
    assert.ok(overview.body.sentSeries);
    assert.ok(overview.body.responseTime);
    assert.ok(overview.body.coverage);
    assert.ok(Array.isArray(overview.body.repeatOffenders));
    const bad = await api('GET', '/api/analytics/overview?from=bad', { token });
    assert.equal(bad.status, 400);

    const gs = await api(
      'GET',
      `/api/reports/group-stats?${wide}&search=${encodeURIComponent(`V12 smoke группа ${ts}`)}`,
      { token },
    );
    assert.equal(gs.status, 200, JSON.stringify(gs.body));
    assert.equal(gs.body.items.length, 1);
    assert.equal(gs.body.items[0].groupName, `V12 smoke группа ${ts}`);

    const us = await api(
      'GET',
      `/api/reports/user-stats?${wide}&search=${encodeURIComponent(`v12-smoke-${ts}`)}`,
      { token },
    );
    assert.equal(us.status, 200, JSON.stringify(us.body));
    assert.ok(us.body.items.some((u) => u.employeeId === employeeId));

    const csv = await api('GET', `/api/campaigns/export/stats?${wide}`, { token, raw: true });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type') || '', /text\/csv/);
    assert.match(csv.text, /^id,name,status,/);

    const hook = await api('POST', '/api/webhooks', {
      token,
      body: { name: 'V12 SSRF', url: 'http://127.0.0.1:9/hook', secret: 'v12-smoke-webhook-secret' },
    });
    assert.equal(hook.status, 400, JSON.stringify(hook.body));
  });

  // Уборка тестовых сущностей (страницы/кампании — мягко, сотрудник — деактивация).
  await api('DELETE', `/api/campaigns/${campaignId}`, { token }).catch(() => undefined);
  await api('POST', `/api/pages/${pageId}/archive`, { token }).catch(() => undefined);
  await api('POST', `/api/employees/${employeeId}/deactivate`, { token }).catch(() => undefined);

  console.log(`\nV1.2 smoke пройден: ${passed} сценариев.`);
}

main().catch((err) => {
  console.error('V1.2 SMOKE FAILED:', err);
  process.exit(1);
});
