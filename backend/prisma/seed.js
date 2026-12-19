/**
 * Идемпотентный seed.
 *
 * Production (без SEED_DEMO): создаёт первого администратора из
 * SEED_ADMIN_EMAIL/SEED_ADMIN_PASSWORD (пароль обязателен, дефолтного нет)
 * и 4 встроенные обучающие страницы.
 *
 * Демо (SEED_DEMO=true, запрещено при NODE_ENV=production без ALLOW_DEMO_SEED=true):
 * дополнительно создаёт operator/viewer/auditor, группы, сотрудников,
 * шаблон письма, учебную страницу, SMTP на Mailpit и черновик кампании.
 * Все данные синтетические (example.local / example.org).
 */
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcrypt');

const prisma = new PrismaClient();
const BCRYPT_ROUNDS = 12;

const BUILTIN_TRAINING = [
  {
    type: 'LINK',
    name: 'Фишинговые ссылки',
    title: 'Как распознать фишинговую ссылку',
    bodyHtml:
      '<p>Фишинговые письма часто содержат ссылку, которая выглядит знакомой, но ведёт на чужой сайт.</p><ul><li>Наведите курсор на ссылку и посмотрите реальный адрес: домен должен совпадать с официальным.</li><li>Не вводите пароль по ссылке из письма — откройте сервис через закладку.</li><li>Сомневаетесь — сообщите о письме в службу информационной безопасности.</li></ul><p>Это учебная страница: данные, которые вы ввели, не используются против вас.</p>',
  },
  {
    type: 'ATTACHMENT',
    name: 'Опасные вложения',
    title: 'Осторожно с вложениями в письмах',
    bodyHtml:
      '<p>Вложения — один из самых частых способов доставки вредоносного кода.</p><ul><li>Не открывайте неожиданные вложения, даже если отправитель выглядит знакомым.</li><li>Опасные расширения: .exe, .scr, .js, .vbs, .lnk, .iso, а также документы с просьбой «включить макросы».</li><li>При сомнении перешлите письмо в ИБ.</li></ul><p>Это учебная страница: файл не был настоящей полезной нагрузкой.</p>',
  },
  {
    type: 'ARCHIVE',
    name: 'Вредоносные архивы',
    title: 'Архивы с паролем — повод насторожиться',
    bodyHtml:
      '<p>Злоумышленники прячут опасные файлы в архивах, чтобы обойти почтовые фильтры.</p><ul><li>Архив с паролем в самом письме — типичный приём фишеров.</li><li>Внутри может быть исполняемый файл или ярлык с двойным расширением.</li><li>Сообщите о подозрительном письме в ИБ.</li></ul><p>Это учебная страница: вложение было безопасной имитацией.</p>',
  },
  {
    type: 'CREDENTIAL',
    name: 'Кража учётных данных',
    title: 'Что делать, если вы ввели пароль на фишинговом сайте',
    bodyHtml:
      '<p>Фишинговый сайт копирует форму входа, чтобы получить ваш логин и пароль.</p><ul><li>Немедленно смените пароль в этом сервисе с другого, доверенного устройства.</li><li>Включите двухфакторную аутентификацию.</li><li>Сообщите в службу информационной безопасности.</li></ul><p>Это учебная страница. Если вы ввели данные — считайте это тренировкой и смените пароль.</p>',
  },
];

async function ensureTrainingCourses() {
  for (const course of BUILTIN_TRAINING) {
    const existing = await prisma.trainingCourse.findFirst({ where: { type: course.type, isDefault: true } });
    if (!existing) {
      await prisma.trainingCourse.create({
        data: { ...course, isDefault: true },
      });
    }
  }
}

async function ensureWarningTemplate() {
  const existing = await prisma.warningTemplate.findFirst({ where: { isDefault: true } });
  if (existing) return;
  await prisma.warningTemplate.upsert({
    where: { id: '00000000-0000-4000-8000-000000000001' },
    update: {},
    create: {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'По умолчанию: предупреждение после фишинга',
      title: '⚠️ Вы попали на фишинг',
      bodyHtml:
        '<p>Вы ввели свои учётные данные на тестовой фишинговой странице.</p>' +
        '<p><strong>Немедленно смените пароль</strong> в сервисе, данные которого вы ввели, с другого доверенного устройства.</p>' +
        '<ul><li>Смените пароль и проверьте, не использовался ли он в других сервисах.</li><li>Включите двухфакторную аутентификацию (MFA).</li><li>Сообщите в службу информационной безопасности.</li></ul>' +
        '<p>{{courseButton}}</p>',
      isDefault: true,
    },
  });
}

async function ensureUser(email, password, firstName, lastName, role) {
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log(`Пользователь ${email} уже существует, пропускаю.`);
    return existing;
  }
  return prisma.user.create({
    data: {
      email,
      firstName,
      lastName,
      role,
      passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
    },
  });
}

async function seedDemo(password) {
  await ensureUser('operator@example.local', password, 'Оператор', 'Демо', 'OPERATOR');
  await ensureUser('viewer@example.local', password, 'Наблюдатель', 'Демо', 'VIEWER');
  await ensureUser('auditor@example.local', password, 'Аудитор', 'Демо', 'AUDITOR');

  const root = await prisma.group.upsert({
    where: { name: 'Бухгалтерия' },
    update: {},
    create: { name: 'Бухгалтерия', description: 'Финансовый блок', source: 'manual' },
  });
  const child = await prisma.group.upsert({
    where: { name: 'Расчётный отдел' },
    update: {},
    create: { name: 'Расчётный отдел', parentGroupId: root.id, source: 'manual' },
  });
  const dev = await prisma.group.upsert({
    where: { name: 'Разработка' },
    update: {},
    create: { name: 'Разработка', description: 'ИТ-команда', source: 'manual' },
  });

  const demoEmployees = [
    { email: 'anna.ivanova@example.org', firstName: 'Анна', lastName: 'Иванова', department: 'Бухгалтерия', position: 'Бухгалтер', groupId: child.id },
    { email: 'boris.petrov@example.org', firstName: 'Борис', lastName: 'Петров', department: 'Бухгалтерия', position: 'Старший бухгалтер', groupId: child.id },
    { email: 'vera.sidorova@example.org', firstName: 'Вера', lastName: 'Сидорова', department: 'Бухгалтерия', position: 'Экономист', groupId: root.id },
    { email: 'gleb.orlov@example.org', firstName: 'Глеб', lastName: 'Орлов', department: 'Разработка', position: 'Разработчик', groupId: dev.id },
    { email: 'daria.volkova@example.org', firstName: 'Дарья', lastName: 'Волкова', department: 'Разработка', position: 'Тестировщик', groupId: dev.id },
    { email: 'egor.sokolov@example.org', firstName: 'Егор', lastName: 'Соколов', department: 'Разработка', position: 'Тимлид', groupId: dev.id },
  ];
  const employeeIds = [];
  for (const e of demoEmployees) {
    const employee = await prisma.employee.upsert({
      where: { email: e.email },
      update: {},
      create: {
        email: e.email,
        firstName: e.firstName,
        lastName: e.lastName,
        department: e.department,
        position: e.position,
        source: 'manual',
      },
    });
    employeeIds.push(employee.id);
    await prisma.employeeGroup.upsert({
      where: { employeeId_groupId: { employeeId: employee.id, groupId: e.groupId } },
      update: {},
      create: { employeeId: employee.id, groupId: e.groupId },
    });
  }

  let template = await prisma.mailTemplate.findFirst({ where: { name: 'Демо: сброс пароля' } });
  if (!template) {
    const mjml = `<mjml><mj-body><mj-section><mj-column>
<mj-text font-size="16px">Здравствуйте, {{firstName}}!</mj-text>
<mj-text>По данным службы безопасности, срок действия вашего пароля истекает сегодня. Подтвердите учётную запись по кнопке ниже.</mj-text>
<mj-button href="{{landingPageUrl}}">Подтвердить учётную запись</mj-button>
<mj-text font-size="12px" color="#6b7280">Если вы не ожидали это письмо — сообщите о нём: {{reportPhishingUrl}}</mj-text>
</mj-column></mj-section></mj-body></mjml>`;
    const { default: mjml2html } = await import('mjml');
    const compiled = await mjml2html(mjml, { validationLevel: 'soft' });
    template = await prisma.mailTemplate.create({
      data: { name: 'Демо: сброс пароля', subject: '{{firstName}}, подтвердите учётную запись', mjmlSource: mjml, htmlCache: compiled.html, variables: ['firstName', 'landingPageUrl', 'reportPhishingUrl'] },
    });
  }

  let page = await prisma.landingPage.findUnique({ where: { slug: 'demo-login' } });
  if (!page) {
    page = await prisma.landingPage.create({
      data: {
        name: 'Демо: страница входа',
        slug: 'demo-login',
        formEnabled: true,
        capturesCredentials: false,
        htmlSource: `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Корпоративный портал</title><style>body{margin:0;font-family:system-ui,sans-serif;background:#f1f5f9;display:flex;min-height:100vh;align-items:center;justify-content:center}.card{background:#fff;padding:32px;border-radius:12px;box-shadow:0 8px 24px rgba(15,23,42,.08);width:340px}h1{font-size:20px;margin:0 0 16px}input{width:100%;box-sizing:border-box;padding:10px;margin-bottom:12px;border:1px solid #cbd5e1;border-radius:8px}button{width:100%;padding:10px;border:0;border-radius:8px;background:#2563eb;color:#fff;font-size:15px}</style></head><body><div class="card"><h1>Вход в корпоративный портал</h1><form method="post" action="#"><input name="login" autocomplete="username" placeholder="Рабочий email"><input name="password" type="password" autocomplete="current-password" placeholder="Пароль"><button type="submit">Войти</button></form><p id="sap-thank-you" hidden style="color:#166534">Спасибо! Это учебная страница.</p></div></body></html>`,
      },
    });
  }

  let smtp = await prisma.smtpConfig.findFirst({ where: { name: 'Mailpit (dev)' } });
  if (!smtp) {
    smtp = await prisma.smtpConfig.create({
      data: {
        name: 'Mailpit (dev)',
        host: process.env.SMTP_HOST || 'mailpit',
        port: Number(process.env.SMTP_PORT || 1025),
        secure: false,
        fromAddress: 'training@example.local',
        isDefault: true,
      },
    });
  }

  const existingCampaign = await prisma.campaign.findFirst({ where: { name: 'Демо: проверка бдительности' } });
  if (!existingCampaign) {
    await prisma.campaign.create({
      data: {
        name: 'Демо: проверка бдительности',
        status: 'DRAFT',
        templateId: template.id,
        pageId: page.id,
        smtpConfigId: smtp.id,
        sendRateLimit: 60,
        postActions: [{ trigger: 'submit', type: 'training' }],
        targets: {
          create: employeeIds.map((employeeId) => ({ employeeId, sourceKind: 'manual' })),
        },
      },
    });
  }
}

async function main() {
  const demo = process.env.SEED_DEMO === 'true';
  const isProd = process.env.NODE_ENV === 'production';
  if (demo && isProd && process.env.ALLOW_DEMO_SEED !== 'true') {
    console.error('SEED_DEMO=true запрещён при NODE_ENV=production (используйте ALLOW_DEMO_SEED=true только для стенда).');
    process.exit(1);
  }
  const email = (process.env.SEED_ADMIN_EMAIL || 'admin@example.local').trim().toLowerCase();
  let password = process.env.SEED_ADMIN_PASSWORD;
  if (!password) {
    if (demo) {
      password = 'DevAdmin12345!';
    } else {
      console.error('SEED_ADMIN_PASSWORD не задан. Укажите пароль администратора (минимум 10 символов) через переменную окружения.');
      process.exit(1);
    }
  }
  if (password.length < 10) {
    console.error('SEED_ADMIN_PASSWORD должен быть не короче 10 символов.');
    process.exit(1);
  }

  await ensureTrainingCourses();
  await ensureWarningTemplate();
  const existingAdmin = await prisma.user.findUnique({ where: { email } });
  if (existingAdmin) {
    console.log(`Администратор ${email} уже существует, пропускаю.`);
  } else {
    await ensureUser(email, password, 'Администратор', 'Системы', 'ADMIN');
    console.log(`Создан администратор: ${email}`);
  }

  if (demo) {
    await seedDemo(password);
    console.log('Демо-данные созданы: admin/operator/viewer/auditor@example.local, пароль из SEED_ADMIN_PASSWORD (или DevAdmin12345!).');
    console.log('SMTP указывает на Mailpit (веб-интерфейс http://localhost:8025).');
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
