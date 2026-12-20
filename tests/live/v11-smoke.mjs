/**
 * Живой smoke новых возможностей v1.1 на поднятом стеке (docker compose):
 * GeoIP/внутренняя сеть, форма с захватом → страница предупреждения → курс →
 * timeline/reveal/review → аналитика → FINISHED → пост-кампанийное письмо.
 *
 * Запуск: node tests/live/v11-smoke.mjs (HMF_URL, MAILPIT_URL, HMF_ADMIN_*).
 */
import assert from 'node:assert/strict';

const BASE = process.env.HMF_URL || 'http://localhost:8080';
const MAILPIT = process.env.MAILPIT_URL || 'http://localhost:8025';
const EMAIL = process.env.HMF_ADMIN_EMAIL || 'admin@example.local';
const PASSWORD = process.env.HMF_ADMIN_PASSWORD || 'DevAdmin12345!';
const COURSE_URL = 'https://lms.example.org/course/phishing-101';
const SECRET_VALUE = ['Smoke','Secret','111'].join('-');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, { timeout = 30000, interval = 500, label = 'condition' } = {}) {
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

async function waitHealth() {
  await waitFor(
    async () => {
      try {
        return (await fetch(`${BASE}/health`)).ok;
      } catch {
        return false;
      }
    },
    { label: 'health', timeout: 60000 },
  );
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
  console.log(`V1.1 smoke ${BASE} + Mailpit ${MAILPIT}`);
  await waitHealth();

  let token = '';
  await step('вход администратора', async () => {
    const res = await api('POST', '/api/auth/login', { body: { email: EMAIL, password: PASSWORD } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    token = res.body.accessToken;
    assert.ok(token);
  });

  const ts = Date.now();
  let pageId = '';
  let campaignId = '';
  let targetId = '';
  let signedToken = '';
  let credentialId = '';

  await step('настройка URL курса обучения', async () => {
    const settings = await api('GET', '/api/settings', { token });
    assert.equal(settings.status, 200);
    const upd = await api('PUT', '/api/settings', { token, body: { training: { courseUrl: COURSE_URL } } });
    assert.equal(upd.status, 200, JSON.stringify(upd.body));
    assert.equal(upd.body.training.courseUrl, COURSE_URL);
  });

  await step('учебная страница с захватом, кампания без post-actions и запуск', async () => {
    const [templates, smtps, employees] = await Promise.all([
      api('GET', '/api/templates', { token }),
      api('GET', '/api/smtps', { token }),
      api('GET', '/api/employees?pageSize=5', { token }),
    ]);
    assert.ok(templates.body.length > 0, 'нет шаблона письма');
    assert.ok(smtps.body.length > 0, 'нет SMTP-профиля');
    assert.ok(employees.body.items.length > 0, 'нет сотрудников');
    const slug = `v11-smoke-${ts}`;
    const page = await api('POST', '/api/pages', {
      token,
      body: {
        name: `V1.1 smoke ${ts}`,
        slug,
        formEnabled: true,
        capturesCredentials: true,
        htmlSource:
          '<!doctype html><html><head><meta charset="utf-8"><title>Вход</title></head><body><h1>Вход</h1><form method="post" action="#"><input name="login"><input name="password" type="password"><button type="submit">Войти</button></form></body></html>',
      },
    });
    assert.equal(page.status, 201, JSON.stringify(page.body));
    pageId = page.body.id;
    const created = await api('POST', '/api/campaigns', {
      token,
      body: {
        name: `V1.1 smoke ${ts}`,
        templateId: templates.body[0].id,
        pageId,
        smtpConfigId: smtps.body[0].id,
        employeeIds: [
          (employees.body.items.find((e) => e.isActive !== false) ?? employees.body.items[0]).id,
        ],
        sendRateLimit: 600,
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    campaignId = created.body.id;
    targetId = created.body.targets[0].id;
    const started = await api('POST', `/api/campaigns/${campaignId}/start`, { token });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    assert.equal(started.body.status, 'RUNNING');
  });

  await step('письмо в Mailpit → лендинг → nonce → клик → форма с захватом', async () => {
    const slug = `v11-smoke-${ts}`;
    const found = await waitFor(
      async () => {
        const list = await fetch(`${MAILPIT}/api/v1/messages?limit=50`).then((r) => r.json());
        for (const msg of list.messages || []) {
          const detail = await fetch(`${MAILPIT}/api/v1/message/${msg.ID}`).then((r) => r.json());
          const token = extractLandingToken(detail.HTML || '', slug, BASE);
          if (token) return token;
        }
        return null;
      },
      { timeout: 30000, interval: 500, label: 'письмо в Mailpit' },
    );
    signedToken = found;
    const lp = await api('GET', `/lp/${slug}?token=${encodeURIComponent(signedToken)}`);
    assert.equal(lp.status, 200);
    assert.match(lp.headers.get('content-security-policy') || '', /sandbox/);
    const pageToken = /var TRACKING_TOKEN = "([^"]+)"/.exec(lp.text)?.[1];
    const nonce = /var NONCE = "([^"]+)"/.exec(lp.text)?.[1];
    assert.ok(pageToken && nonce);
    await fetch(`${BASE}/t/pixel.gif?token=${encodeURIComponent(signedToken)}`);
    const click = await api('POST', '/t/event', { body: { token: pageToken, nonce, type: 'link_clicked' } });
    assert.equal(click.status, 201, JSON.stringify(click.body));
    const submitted = await api('POST', '/t/credential', {
      body: {
        token: pageToken,
        nonce,
        fields: [
          { name: 'login', value: 'smoke@example.org' },
          { name: 'password', value: SECRET_VALUE },
        ],
      },
    });
    assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
    assert.equal(submitted.body.captured, 2);
    assert.match(submitted.body.redirectUrl, /\/warning\/t1\./);
  });

  await step('страница предупреждения: заголовок, кнопка курса, событие warning_viewed (internal IP)', async () => {
    const warningUrl = new URL(
      `/warning/${encodeURIComponent(signedToken)}`,
      BASE,
    );
    const res = await fetch(warningUrl);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Вы попали на фишинг/);
    assert.match(html, new RegExp(COURSE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(html, /Пройти курс обучения/);
    assert.match(res.headers.get('content-security-policy') || '', /default-src 'none'/);
    const events = await api('GET', `/api/campaigns/${campaignId}/events`, { token });
    const warning = events.body.find((e) => e.type === 'WARNING_VIEWED');
    assert.ok(warning, 'нет события WARNING_VIEWED');
    assert.equal(warning.geo.internal, true, '127.0.0.1 должен быть internal');
  });

  await step('timeline, reveal, ручной статус проверки, экспорт, аналитика', async () => {
    const tl = await api('GET', `/api/campaigns/${campaignId}/participants/${targetId}/timeline`, { token });
    assert.equal(tl.status, 200, JSON.stringify(tl.body));
    assert.equal(tl.body.canReveal, true);
    const types = new Set(tl.body.events.map((e) => e.type));
    for (const t of ['EMAIL_SENT', 'EMAIL_OPENED', 'LINK_CLICKED', 'FORM_SUBMITTED', 'WARNING_VIEWED']) {
      assert.ok(types.has(t), `в timeline нет ${t}`);
    }
    const submitted = tl.body.events.find((e) => e.type === 'FORM_SUBMITTED');
    assert.equal(submitted.credentials.length, 2);
    const password = submitted.credentials.find((c) => c.fieldName === 'password');
    credentialId = password.id;
    const reveal = await api('GET', `/api/campaigns/${campaignId}/events/credentials/${credentialId}`, { token });
    assert.equal(reveal.status, 200, JSON.stringify(reveal.body));
    assert.equal(reveal.body.value, SECRET_VALUE);

    const review = await api('PATCH', `/api/campaigns/${campaignId}/participants/${targetId}/review`, {
      token,
      body: { reviewStatus: 'ACTIVE' },
    });
    assert.equal(review.status, 200, JSON.stringify(review.body));
    assert.equal(review.body.reviewStatus, 'ACTIVE');

    const exp = await api('GET', `/api/campaigns/${campaignId}/participants/${targetId}/timeline/export?format=json`, { token });
    assert.equal(exp.status, 200);
    assert.ok(exp.text.includes(SECRET_VALUE));

    const analytics = await api('GET', `/api/analytics/campaigns/${campaignId}`, { token });
    assert.equal(analytics.status, 200, JSON.stringify(analytics.body));
    assert.equal(analytics.body.totalTargets, 1);
    assert.equal(analytics.body.actions.submitted, 1);
    assert.equal(analytics.body.actions.warningViewed, 1);
    assert.equal(analytics.body.stages.reduce((s, x) => s + x.value, 0), 1);
    assert.equal(analytics.body.compromised.length, 1);
    assert.equal(analytics.body.compromised[0].reviewStatus, 'ACTIVE');
    const overview = await api('GET', '/api/analytics/overview', { token });
    assert.equal(overview.status, 200);
    assert.ok(Array.isArray(overview.body.points));
  });

  await step('завершение кампании → пост-кампанийное письмо со ссылкой на курс, идемпотентность', async () => {
    const before = await fetch(`${MAILPIT}/api/v1/messages?limit=1`).then((r) => r.json());
    const beforeTotal = before.total ?? 0;
    const finished = await api('POST', `/api/campaigns/${campaignId}/finish`, { token });
    assert.equal(finished.status, 201, JSON.stringify(finished.body));
    const mail = await waitFor(
      async () => {
        const list = await fetch(`${MAILPIT}/api/v1/messages?limit=50`).then((r) => r.json());
        if ((list.total ?? 0) <= beforeTotal) return null;
        for (const msg of list.messages || []) {
          const detail = await fetch(`${MAILPIT}/api/v1/message/${msg.ID}`).then((r) => r.json());
          const combined = `${detail.Subject || ''}\n${detail.HTML || ''}`;
          if (combined.includes(COURSE_URL) && /вы участвовали/i.test(combined)) return combined;
        }
        return null;
      },
      { timeout: 30000, interval: 500, label: 'пост-кампанийное письмо' },
    );
    assert.match(mail, /смените пароль/i);
    const stats = await api('GET', `/api/campaigns/${campaignId}/stats`, { token });
    assert.ok(stats.body.notifiedTargets >= 1);
    assert.ok(stats.body.notificationsSent >= 1);
    const manual = await api('POST', `/api/campaigns/${campaignId}/notifications`, { token });
    assert.equal(manual.status, 201, JSON.stringify(manual.body));
    assert.equal(manual.body.queued, 0, 'повторно уведомлённым не отправляем');
  });

  // Мягкая уборка тестовых сущностей со стенда
  await api('DELETE', `/api/campaigns/${campaignId}`, { token }).catch(() => undefined);
  await api('POST', `/api/pages/${pageId}/archive`, { token }).catch(() => undefined);

  console.log(`\nV1.1 smoke пройден: ${passed} сценариев.`);
}

main().catch((err) => {
  console.error('V1.1 SMOKE FAILED:', err);
  process.exit(1);
});
