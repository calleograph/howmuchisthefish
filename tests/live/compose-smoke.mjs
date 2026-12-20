/**
 * Живой smoke-тест поднятого стека `docker compose up -d --build` (порты 8080/8025).
 * Проверяет: вход, демо-кампанию, реальную отправку через Mailpit, трекинг по
 * ссылкам из письма, обучение, статусы доставки, воронку, PDF-отчёт и аудит.
 * Запуск: node tests/live/compose-smoke.mjs
 */
import assert from 'node:assert/strict';

const BASE = process.env.HMF_URL || 'http://localhost:8080';
const MAILPIT = process.env.MAILPIT_URL || 'http://localhost:8025';
const EMAIL = process.env.HMF_ADMIN_EMAIL || 'admin@example.local';
const PASSWORD = process.env.HMF_ADMIN_PASSWORD || 'DevAdmin12345!';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, { timeout = 90000, interval = 500, label = 'condition' } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await fn();
    if (value) return value;
    await sleep(interval);
  }
  throw new Error(`Таймаут ожидания: ${label}`);
}

async function api(method, path, { token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, text, body: json };
}


// V12-01/V12-05: ссылка письма переписана на /t/redirect?token=...&to=...&sig=...
// (to — URL-кодированный лендинг /lp/<slug>?token=<подписанный>); поддержим и прямой вариант.
function extractLandingToken(html, slug, base) {
  const cleaned = String(html || '').replace(/&amp;/g, '&');
  for (const m of cleaned.matchAll(/\/t\/redirect\?[^"'\s<>]+/g)) {
    try {
      const u = new URL(m[0], base);
      const to = u.searchParams.get('to');
      if (!to) continue;
      const landing = new URL(to, base);
      if (landing.pathname === `/lp/${slug}`) {
        return landing.searchParams.get('token');
      }
    } catch {
      // ignore malformed link
    }
  }
  const direct = new RegExp(`/lp/${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\?token=([^"&\\s<]+)`).exec(cleaned);
  return direct ? decodeURIComponent(direct[1]) : null;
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
  console.log(`Smoke ${BASE} + Mailpit ${MAILPIT}`);
  await waitFor(
    async () => {
      try {
        return (await fetch(`${BASE}/health`)).ok;
      } catch {
        return false;
      }
    },
    { label: 'frontend/backend /health', timeout: 120000 },
  );

  let token = '';
  await step('вход администратора через frontend (same-origin /api)', async () => {
    const res = await api('POST', '/api/auth/login', { body: { email: EMAIL, password: PASSWORD } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    token = res.body.accessToken;
    assert.ok(token);
    const me = await api('POST', '/api/auth/me', { token });
    assert.equal(me.status, 200);
    assert.equal(me.body.email, EMAIL);
    assert.equal(me.body.role, 'ADMIN');
  });

  await step('страница входа и SPA отдаются frontend, публичные настройки доступны', async () => {
    const login = await fetch(`${BASE}/login`);
    assert.equal(login.status, 200);
    assert.match(await login.text(), /<div id="root">/);
    const sp = await api('GET', '/api/settings/public');
    assert.equal(sp.status, 200);
    assert.ok(sp.body.title);
  });

  let campaignId = '';
  let beforeMail = 0;
  let startedNow = false;
  await step('демо-кампания существует, запускается; письма реально приходят в Mailpit', async () => {
    const list = await api('GET', '/api/campaigns', { token });
    assert.equal(list.status, 200);
    const demo = list.body.find((c) => c.name.includes('Демо: проверка бдительности'));
    assert.ok(demo, 'демо-кампания не найдена (seed не выполнен?)');
    campaignId = demo.id;
    const m0 = await fetch(`${MAILPIT}/api/v1/messages`).then((r) => r.json());
    beforeMail = m0.total ?? 0;
    if (demo.status === 'DRAFT') {
      const started = await api('POST', `/api/campaigns/${campaignId}/start`, { token });
      assert.equal(started.status, 201, JSON.stringify(started.body));
      assert.equal(started.body.status, 'RUNNING');
      startedNow = true;
    } else {
      assert.equal(demo.status, 'RUNNING', `демо-кампания уже в статусе ${demo.status}; для повторного прогона пересоздайте стенд (docker compose down -v)`);
    }
    await waitFor(
      async () => {
        const m = await fetch(`${MAILPIT}/api/v1/messages`).then((r) => r.json());
        return startedNow ? (m.total ?? 0) >= beforeMail + 1 : (m.total ?? 0) >= 1;
      },
      { timeout: 40000, interval: 700, label: 'письмо в Mailpit' },
    );
  });

  let expectedTargets = 0;
  await step('все доставки переходят в SENT, EMAIL_SENT записан', async () => {
    const campaign = await api('GET', `/api/campaigns/${campaignId}`, { token });
    expectedTargets = campaign.body.targets.length;
    assert.ok(expectedTargets >= 1);
    const rows = await waitFor(
      async () => {
        const r = await api('GET', `/api/campaigns/${campaignId}/dispatches?pageSize=50`, { token });
        return r.body.rows?.length === expectedTargets && r.body.rows.every((d) => d.state === 'SENT')
          ? r.body.rows
          : null;
      },
      { timeout: 60000, interval: 700, label: 'все dispatches SENT' },
    );
    assert.equal(rows.length, expectedTargets);
    const stats = await api('GET', `/api/campaigns/${campaignId}/stats`, { token });
    assert.equal(stats.body.sent, expectedTargets);
  });

  await step('ссылка из письма: лендинг с CSP sandbox, nonce, pixel, форма и обучение', async () => {
    const m = await fetch(`${MAILPIT}/api/v1/messages?limit=50`).then((r) => r.json());
    let html = '';
    let signedToken = '';
    for (const msg of m.messages || []) {
      const detail = await fetch(`${MAILPIT}/api/v1/message/${msg.ID}`).then((r) => r.json());
      const token = extractLandingToken(detail.HTML || '', 'demo-login', BASE);
      if (token && (detail.HTML || '').includes('/t/redirect?')) {
        html = detail.HTML;
        signedToken = token;
        break;
      }
    }
    assert.ok(signedToken, 'не найдена переписанная ссылка /t/redirect → /lp/demo-login в письмах Mailpit');
    assert.match(html, /\/t\/redirect\?.*to=/);
    assert.match(html, /\/t\/pixel\.gif\?token=t1\./);

    const pixel = await fetch(`${BASE}/t/pixel.gif?token=${encodeURIComponent(signedToken)}`);
    assert.equal(pixel.status, 200);
    assert.match(pixel.headers.get('content-type') || '', /image\/gif/);

    const lp = await api('GET', `/lp/demo-login?token=${encodeURIComponent(signedToken)}`);
    assert.equal(lp.status, 200);
    assert.match(lp.headers.get('content-security-policy') || '', /sandbox allow-scripts/);
    const nonce = /var NONCE = "([^"]+)"/.exec(lp.text)?.[1];
    const pageToken = /var TRACKING_TOKEN = "([^"]+)"/.exec(lp.text)?.[1];
    assert.ok(nonce && pageToken);

    const click = await api('POST', '/t/event', { body: { token: pageToken, nonce, type: 'link_clicked' } });
    assert.equal(click.status, 201, JSON.stringify(click.body));
    assert.equal(click.body.recorded, true);

    const submitted = await api('POST', '/t/credential', {
      body: { token: pageToken, nonce, fields: [{ name: 'password', value: 'not-stored' }] },
    });
    assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
    assert.equal(submitted.body.recorded, true);
    assert.match(submitted.body.redirectUrl, /\/q\/t1\./);
    const training = await api('GET', new URL(submitted.body.redirectUrl, BASE).pathname);
    assert.equal(training.status, 200);
    assert.match(training.text, /Учебная страница/);
  });

  await step('воронка и события отражают открытие/клик/форму/обучение', async () => {
    const stats = await api('GET', `/api/campaigns/${campaignId}/stats`, { token });
    assert.ok(stats.body.sent >= expectedTargets);
    assert.ok(stats.body.opened >= 1, `opened=${stats.body.opened}`);
    assert.ok(stats.body.clicked >= 1, `clicked=${stats.body.clicked}`);
    assert.ok(stats.body.submitted >= 1, `submitted=${stats.body.submitted}`);
    const events = await api('GET', `/api/campaigns/${campaignId}/events`, { token });
    const types = new Set(events.body.map((e) => e.type));
    for (const t of ['EMAIL_SENT', 'EMAIL_OPENED', 'LINK_CLICKED', 'FORM_SUBMITTED', 'COURSE_VIEWED']) {
      assert.ok(types.has(t), `нет события ${t}`);
    }
  });

  await step('PDF-отчёт формируется и скачивается', async () => {
    const job = await api('POST', '/api/report-jobs', { token, body: { type: 'campaigns', format: 'pdf', filters: {} } });
    assert.equal(job.status, 201, JSON.stringify(job.body));
    await waitFor(
      async () => {
        const check = await api('GET', `/api/report-jobs/${job.body.id}`, { token });
        if (check.body.status === 'failed') throw new Error(check.body.errorMessage);
        return check.body.status === 'done';
      },
      { timeout: 15000, interval: 400, label: 'PDF report' },
    );
    const dl = await fetch(`${BASE}/api/report-jobs/${job.body.id}/download`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(dl.status, 200);
    const buf = Buffer.from(await dl.arrayBuffer());
    assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
  });

  await step('аудит содержит запуск кампании, логин и экспорт', async () => {
    const audit = await api('GET', '/api/audit-logs?pageSize=100', { token });
    assert.equal(audit.status, 200);
    assert.ok(audit.body.total > 3);
    const actions = audit.body.rows.map((r) => r.action);
    assert.ok(actions.includes('auth.login'));
    assert.ok(actions.some((a) => a.startsWith('http:POST /api/campaigns/')));
    assert.ok(actions.includes('export.report'));
  });

  await step('health и metrics через frontend', async () => {
    const health = await fetch(`${BASE}/health`).then((r) => r.json());
    assert.deepEqual(health, {
      status: 'ok',
      checks: { app: 'ok', database: 'ok', queue: 'ok' },
    });
    const metrics = await fetch(`${BASE}/metrics`).then((r) => r.text());
    assert.match(metrics, /hmf_dispatches_total\{state="SENT"\}/);
  });

  console.log(`\nCompose smoke пройден: ${passed} сценариев.`);
}

main().catch((err) => {
  console.error('SMOKE FAILED:', err);
  process.exit(1);
});
