/**
 * Синтетический нагрузочный прогон V12-13 (UNK-05): 10 000 сотрудников,
 * 30 групп (иерархия), 3 кампании и 100 000 событий; замер p50/p95/max
 * ключевых аналитических API и RSS backend-процесса.
 *
 * Требует отдельную БД (не production!): LOAD_DATABASE_URL=postgresql://...
 * Запуск: LOAD_DATABASE_URL=... node tests/load/analytics-load.mjs
 * Перед запуском должен быть собран backend (npm run build).
 */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const backendDir = fileURLToPath(new URL('../../backend/', import.meta.url));
const requireBackend = createRequire(new URL('../../backend/package.json', import.meta.url));
const { PrismaClient } = requireBackend('@prisma/client');
const bcrypt = requireBackend('bcrypt');

const databaseUrl = process.env.LOAD_DATABASE_URL;
if (!databaseUrl) {
  console.error('Укажите LOAD_DATABASE_URL (отдельная тестовая БД PostgreSQL).');
  process.exit(1);
}
const PORT = Number(process.env.LOAD_PORT || 3998);
const BASE = `http://127.0.0.1:${PORT}`;
const EMPLOYEES = Number(process.env.LOAD_EMPLOYEES || 10000);
const EVENTS_TARGET = Number(process.env.LOAD_EVENTS || 100000);
const RUNS = Number(process.env.LOAD_RUNS || 12);
const JWT_SECRET = 'load-jwt-secret-value-1234567890abcdef';
const MASTER_KEY = 'load-master-key-value-1234567890abcdef';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHealth(timeoutMs = 90000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return;
    } catch {
      // not started yet
    }
    await sleep(300);
  }
  throw new Error('Backend не ответил /health');
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, idx)] * 10) / 10;
}

async function main() {
  console.log('Применяю миграции на load-БД…');
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: backendDir,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'pipe',
  });

  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE campaigns, employees, groups, users, mail_templates, landing_pages, smtp_configs, custom_field_defs, sessions, audit_logs, login_attempts CASCADE',
  );

  const now = new Date();
  const started = new Date(now.getTime() - 90 * 24 * 3600 * 1000);
  console.log(`Генерирую данные: ${EMPLOYEES} сотрудников, ${EVENTS_TARGET} событий…`);

  // Пользователь-администратор для входа.
  await prisma.user.create({
    data: {
      email: 'load-admin@example.org',
      passwordHash: await bcrypt.hash('LoadPassword123!', 4),
      role: 'ADMIN',
      firstName: 'Load',
      lastName: 'Admin',
    },
  });

  const smtp = await prisma.smtpConfig.create({
    data: {
      name: 'Load SMTP',
      host: '127.0.0.1',
      port: 2525,
      secure: false,
      fromAddress: 'load@example.org',
      isDefault: true,
    },
  });
  const template = await prisma.mailTemplate.create({
    data: {
      name: 'Load шаблон',
      subject: 'Load {{firstName}}',
      mjmlSource: '<mjml><mj-body><mj-section><mj-column><mj-text>{{firstName}}</mj-text></mj-column></mj-section></mj-body></mjml>',
      htmlCache: '<p>{{firstName}}</p>',
      variables: ['firstName'],
    },
  });
  const page = await prisma.landingPage.create({
    data: {
      name: 'Load страница',
      slug: `load-page-${randomBytes(3).toString('hex')}`,
      htmlSource: '<html><body><form><input name="login"><button>Войти</button></form></body></html>',
      formEnabled: true,
      capturesCredentials: false,
    },
  });

  // 30 групп с иерархией (10 корневых, по 2 дочерних).
  const rootIds = [];
  for (let i = 0; i < 10; i++) {
    const g = await prisma.group.create({ data: { name: `Load отдел ${i}` } });
    rootIds.push(g.id);
  }
  const groupIds = [...rootIds];
  for (let i = 0; i < 20; i++) {
    const g = await prisma.group.create({
      data: { name: `Load группа ${i}`, parentGroupId: rootIds[i % rootIds.length] },
    });
    groupIds.push(g.id);
  }

  const employeeRows = [];
  for (let i = 0; i < EMPLOYEES; i++) {
    employeeRows.push({
      id: randomUUID(),
      email: `load-${i}@example.org`,
      firstName: `Имя${i}`,
      lastName: `Фамилия${i % 977}`,
      department: `Подразделение ${i % 12}`,
      position: `Должность ${i % 7}`,
      customFields: { city: `Город ${i % 25}` },
      isActive: i % 20 !== 0,
      source: 'manual',
    });
  }
  for (let i = 0; i < employeeRows.length; i += 1000) {
    await prisma.employee.createMany({ data: employeeRows.slice(i, i + 1000) });
  }
  const memberships = employeeRows.map((e, i) => ({
    employeeId: e.id,
    groupId: groupIds[i % groupIds.length],
  }));
  for (let i = 0; i < memberships.length; i += 2000) {
    await prisma.employeeGroup.createMany({ data: memberships.slice(i, i + 2000) });
  }

  // 3 кампании × все сотрудники = 30 000 целей.
  const campaigns = [];
  for (let c = 0; c < 3; c++) {
    const campaign = await prisma.campaign.create({
      data: {
        name: `Load кампания ${c}`,
        status: 'FINISHED',
        templateId: template.id,
        pageId: page.id,
        smtpConfigId: smtp.id,
        sendRateLimit: 600,
        startedAt: new Date(started.getTime() + c * 24 * 3600 * 1000),
        finishedAt: new Date(started.getTime() + (c + 1) * 20 * 24 * 3600 * 1000),
        postCampaignNotify: false,
      },
    });
    campaigns.push(campaign);
  }
  const targetRows = [];
  for (const campaign of campaigns) {
    for (const e of employeeRows) {
      targetRows.push({
        id: randomUUID(),
        campaignId: campaign.id,
        employeeId: e.id,
        trackingToken: randomUUID(),
        sourceKind: 'group',
        createdAt: campaign.startedAt,
      });
    }
  }
  for (let i = 0; i < targetRows.length; i += 3000) {
    await prisma.campaignTarget.createMany({ data: targetRows.slice(i, i + 3000) });
  }

  // 100 000 событий: EMAIL_SENT/EMAIL_OPENED всем целям (60k),
  // LINK_CLICKED 12k, FORM_SUBMITTED 6k, REPORTED_PHISHING 10k, COURSE_VIEWED 12k.
  const typesPlan = [
    ['EMAIL_SENT', targetRows.length],
    ['EMAIL_OPENED', targetRows.length],
    ['LINK_CLICKED', 12000],
    ['FORM_SUBMITTED', 6000],
    ['REPORTED_PHISHING', 10000],
    ['COURSE_VIEWED', 12000],
  ];
  let eventIndex = 0;
  const eventBatch = [];
  async function flushEvents(force = false) {
    if (eventBatch.length >= 5000 || (force && eventBatch.length > 0)) {
      await prisma.campaignEvent.createMany({ data: eventBatch.splice(0, eventBatch.length) });
    }
  }
  const totalPlanned = typesPlan.reduce((s, [, n]) => s + n, 0);
  assert.equal(totalPlanned, EVENTS_TARGET, 'план событий должен совпадать с LOAD_EVENTS');
  let i0 = 0;
  for (const [type, count] of typesPlan) {
    for (let k = 0; k < count; k++) {
      const target = targetRows[i0++ % targetRows.length];
      const createdAt = new Date(started.getTime() + ((eventIndex * 37) % (85 * 24 * 3600)) * 1000);
      eventBatch.push({
        id: randomUUID(),
        campaignId: target.campaignId,
        targetId: target.id,
        type,
        ipAddress: `203.0.113.${(eventIndex % 250) + 1}`,
        geoCountry: 'RU',
        geoCity: eventIndex % 3 === 0 ? 'Москва' : 'Казань',
        geoInternal: false,
        createdAt,
      });
      eventIndex++;
      if (eventBatch.length >= 5000) await flushEvents();
    }
  }
  await flushEvents(true);
  console.log(`Данные готовы: сотрудников ${EMPLOYEES}, целей ${targetRows.length}, событий ${eventIndex}.`);

  // pg-boss стартует вместе с backend (для /health), поэтому чистим служебные
  // данные очереди не нужно — backend сам создаст схему pgboss.
  const storageDir = mkdtempSync(join(tmpdir(), 'hmf-load-'));
  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: backendDir,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(PORT),
      DATABASE_URL: databaseUrl,
      JWT_SECRET,
      APP_MASTER_KEY: MASTER_KEY,
      PUBLIC_BASE_URL: BASE,
      STORAGE_ROOT: storageDir,
      LOG_LEVEL: 'warn',
      RATE_LIMIT_MAX: '100000',
      SCHEDULER_INTERVAL_MS: '3600000',
      COOKIE_SECURE: 'false',
      REQUIRE_MFA_FOR_ADMINS: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let childLogs = '';
  child.stdout.on('data', (d) => (childLogs += d.toString()));
  child.stderr.on('data', (d) => (childLogs += d.toString()));

  try {
    await waitHealth();
    const loginRes = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'load-admin@example.org', password: 'LoadPassword123!' }),
    });
    const login = await loginRes.json();
    assert.equal(loginRes.status, 200, JSON.stringify(login));
    const token = login.accessToken;
    assert.ok(token);

    const wide = 'from=2020-01-01&to=2030-01-01';
    const pFrom = new Date(now.getTime() - 90 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const pTo = now.toISOString().slice(0, 10);
    const periodQuery = `from=${pFrom}&to=${pTo}`;
    const endpoints = [
      ['analytics/overview (all-time)', '/api/analytics/overview'],
      ['analytics/overview (90 дней)', `/api/analytics/overview?${periodQuery}`],
      ['reports/overview (90 дней)', `/api/reports/overview?${periodQuery}`],
      ['reports/timeline (period)', `/api/reports/timeline?${wide}`],
      ['reports/group-stats (25)', `/api/reports/group-stats?${wide}&sortBy=rate&sortDir=desc&page=1&pageSize=25`],
      ['reports/user-stats (25)', `/api/reports/user-stats?${wide}&sortBy=incidents&sortDir=desc&page=1&pageSize=25`],
      ['reports/user-stats (search)', `/api/reports/user-stats?${wide}&search=load-777@example.org&page=1&pageSize=25`],
      ['campaigns/export/stats CSV', `/api/campaigns/export/stats?${wide}`],
    ];
    const results = [];
    for (const [name, path] of endpoints) {
      // прогрев (кэш/соединения)
      const warm = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(warm.status, 200, `${name}: HTTP ${warm.status}`);
      await warm.arrayBuffer();
      const times = [];
      for (let r = 0; r < RUNS; r++) {
        const t0 = performance.now();
        const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } });
        const buf = await res.arrayBuffer();
        const ms = performance.now() - t0;
        assert.equal(res.status, 200, `${name}: HTTP ${res.status}`);
        assert.ok(buf.byteLength > 0);
        times.push(ms);
      }
      results.push({
        name,
        runs: RUNS,
        p50_ms: percentile(times, 50),
        p95_ms: percentile(times, 95),
        max_ms: Math.round(Math.max(...times) * 10) / 10,
      });
    }

    // Пиковый RSS процесса backend (VmHWM из /proc).
    let rssMb = null;
    let peakRssMb = null;
    try {
      const status = readFileSync(`/proc/${child.pid}/status`, 'utf8');
      const rss = /VmRSS:\s+(\d+) kB/.exec(status)?.[1];
      const hwm = /VmHWM:\s+(\d+) kB/.exec(status)?.[1];
      if (rss) rssMb = Math.round(Number(rss) / 1024);
      if (hwm) peakRssMb = Math.round(Number(hwm) / 1024);
    } catch {
      // ignore
    }

    const report = {
      dataset: { employees: EMPLOYEES, targets: targetRows.length, events: eventIndex },
      backend: { rssMb, peakRssMb },
      results,
    };
    console.log('\n=== Результаты нагрузочного прогона ===');
    console.table(results.map((r) => ({ API: r.name, 'p50, мс': r.p50_ms, 'p95, мс': r.p95_ms, 'max, мс': r.max_ms })));
    console.log(`RSS backend: ${rssMb} МБ (пик ${peakRssMb} МБ)`);
    console.log('JSON:', JSON.stringify(report));
  } catch (err) {
    console.error('LOAD FAILED:', err);
    console.error(childLogs.split('\n').slice(-60).join('\n'));
    process.exitCode = 1;
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => {
      child.once('exit', r);
      setTimeout(() => {
        child.kill('SIGKILL');
        r();
      }, 5000);
    });
    await prisma.$disconnect().catch(() => undefined);
    rmSync(storageDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
