# Журнал улучшений v1.1.0

Дата: 19.12.2026. Ветка: `feat/geoip-dashboards-post-campaign` (от `main` v1.0.0, `5a42a39`).
План — `docs/improvement-plan.md`, ревизия полноты — `docs/completeness-audit.md`, решения — ADR-0012…0015.

## Этап 0. Ревизия полноты миграции с StopPhish

- Изучены `docs/deviations.md`, `feature-matrix.md`, `requirements.md`, `roadmap.md`, `risk-register.md`, схема Prisma, модули backend и страницы frontend, а также разделы разведки `stopfish-recon/00, 03, 04, 06, 07, 08, 09`.
- Созданы `docs/completeness-audit.md` (таблица «функция StopPhish → статус у нас → решение») и `docs/improvement-plan.md` (P0/P1/P2, этапы, критерии приёмки).
- Подтверждены как осознанные drop-ы: playbooks, LMS/SCORM/iSpring/Эквио, лицензия/тарифы/реестр/data-пакеты, периодический повтор, XLSX-импорт, WYSIWYG, fingerprint, маршруты `domain+path_prefix`/UA-антибот, legacy-mailserver, NATS/Redis/K8s/Helm, файловый аудит, надстройки Outlook/Thunderbird/Р7, Яндекс 360 (см. `deviations.md`, раздел «Подтверждение drop-ов после ревизии v1.1»).
- Выявлены и запланированы улучшения: GeoIP, timeline, дашборды/карта, страница предупреждения + URL курса, пост-кампанийные письма, ручной статус проверки пароля, маскирование IP/координат.

## Этап 1. GeoIP и геолокация (ADR-0012)

- Зависимость backend: `maxmind@5.1.1`. Новый глобальный модуль `backend/src/modules/geoip` (`GeoipService`): `Reader` над DB-IP Lite City `.mmdb`, нормализация IPv4/IPv6/`::ffff:`/порт, приватные диапазоны → `geoInternal=true` без запроса к базе, при отсутствии/битой базе — graceful degradation (`null`), lookup не бросает исключений.
- Схема: `CampaignEvent.geoCountry`, `geoRegion`, `geoCity`, `geoLat`, `geoLon`, `geoTimezone`, `geoInternal` + индексы `(campaignId, geoCountry)`, `(campaignId, geoCity)`; миграция `20261219150000_v1_1_geo_dashboards_notifications` (идемпотентна, проверена на чистой PostgreSQL 16 и поверх v1.0.0).
- Обогащение: `EventsService.record` и `recordCredentials` пишут гео из `ipAddress`; IP определяется `req.ip` с настраиваемым `TRUST_PROXY` (по умолчанию 1 — один доверенный reverse-proxy).
- Загрузка базы: `scripts/update-geoip.sh` (DB-IP Lite City, проверка gzip/размера, идемпотентно раз в 30 дней, `--force`; атрибуция DB-IP CC BY 4.0), этап `geoip` в `install.sh` (не фатальный), том `deployment/geoip` в compose, `GEOIP_DB_PATH`, `TRUST_PROXY` в `.env.example`. База в `.gitignore`.
- Приватность: `maskIp` в событиях/timeline (полный IP только при `secrets:reveal`), координаты в timeline/событиях только при `secrets:reveal`; аналитика отдаёт агрегированные точки для карты.
- Тесты: `geoip.service.spec.ts` (парсинг, приватные диапазоны, mock-reader, отсутствие базы), тесты `events.service.spec.ts` на обогащение (публичный/приватный), `timeline.service.spec.ts` на маскирование; e2e проверяет `geoInternal` для 127.0.0.1 и отсутствие базы (graceful degradation). Живая проверка на dev-стенде: DB-IP база 120 МБ загружена, Reader возвращает страну/город/координаты (на публичных адресах), backend лог «GeoIP база загружена».

## Этап 2. Расширенный трекинг и timeline (ADR-0013/0014)

- Новые типы событий: `WARNING_VIEWED` (дедуплицируется), `NOTIFICATION_SENT`.
- API (`TimelineController`): `GET /api/campaigns/:campaignId/participants/:targetId/timeline?page=&pageSize=`, `GET /api/employees/:id/timeline`, `PATCH /api/campaigns/:campaignId/participants/:targetId/review` (`UNREVIEWED/ACTIVE/INACTIVE`, право `campaigns:manage`, аудит `credential.review_status`), `GET .../timeline/export?format=json|csv` (право `reports:export`, полные IP/координаты/значения только при `secrets:reveal`, аудит `export.timeline`).
- `CampaignTarget.reviewStatus/reviewedAt/notifiedAt`; в `ReportsService.employeeDetail` добавлены `targetId`, `reviewStatus`, гео и маскирование IP/новые типы действий; `EventsService.listForCampaign` маскирует IP и координаты без `secrets:reveal`.
- UI: страница `/campaigns/:campaignId/participants/:targetId` (`ParticipantTimelinePage`) — ключевые моменты, ручной статус проверки (Select, с пояснением «автопроверка не выполняется»), лента событий с иконками, гео, маскированным IP, раскрытием/копированием полей по праву (`Показать` → reveal с аудитом → `Копировать`), экспорт JSON/CSV; ссылки «Активность» из таблицы участников, событий кампании и карточки сотрудника; в карточке сотрудника — общая лента по всем кампаниям, гео и маскированный IP.
- Тесты: `timeline.service.spec.ts` (порядок, маскирование, reveal, review+аудит, экспорт, employee timeline), e2e — timeline, маскирование, reveal (403 для OPERATOR, 200 для ADMIN), review, экспорт, employee timeline.

## Этап 3. Дашборды, диаграммы, карта (ADR-0013)

- Backend: модуль `analytics` (`AnalyticsService`, `AnalyticsController`): `GET /api/analytics/overview`, `GET /api/analytics/campaigns/:id` (право `analytics:read`): стадии (взаимоисключающие, сумма = числу целей), воронка, действия, подразделения, страны, города, точки с координатами, сводка гео (internal/located/unlocated), попавшиеся (маска IP, имена полей), горячие точки. In-memory TTL-кэш 30 с. Подразделение берётся из `Employee.department` (мапится LDAP/OData/CSV; fallback «Не определено»).
- PDF: `ReportTable.charts`; `ReportDataService.buildAnalytics()` включает действия/подразделения и диаграммы, `serializePdf` рисует векторные столбцы/круговую диаграмму PDFKit без сети и картинок. E2E проверяет PDF-отчёт `analytics`.
- Frontend: `components/analytics/DonutChart` (Recharts PieChart, легенда, проценты, tooltip, пустое состояние), `WorldMap` (offline SVG: `world-atlas` countries-110m + `topojson-client` + `d3-geo`, маркеры по координатам, размер = события, красные — ввели данные, легенда, пустое состояние), `CampaignAnalyticsSection` (дашборд кампании: 2 доната, карта, города/страны, подразделения, таблица «Попавшиеся» со статусом проверки и ссылкой на активность). Общий обзор (`DashboardPage`) дополнен блоком «География и подразделения» (2 доната, карта, топ городов/подразделений). Маршруты страниц и модальные окна сохраняют ритм и выравнивание v1.0.0.
- Тесты: `analytics.service.spec.ts` (агрегации, стадии, маскирование, кэш, 404), e2e (аналитика кампании/обзор, стадии, compromised, точки).

## Этап 4. Страница предупреждения и URL курса (ADR-0014)

- Схема: `warning_templates` (`name`, `title`, `bodyHtml`, `isDefault`, `isArchived`), `Campaign.warningTemplateId`, `Campaign.trainingCourseUrl`; дефолтный шаблон создаётся миграцией/seed и гарантируется сервисом.
- Backend: модуль `warnings` (`WarningsController` CRUD `/api/warning-templates` с правами `content:read/manage` и аудитом; `PublicWarningController` `GET /warning/:token` — вне `/api`, проверка подписанного токена, выбор шаблона кампании/по умолчанию, URL курса (кампания → глобальный), плейсхолдеры `{{employeeName}}` (экранируется), `{{campaignName}}`, `{{courseUrl}}`, `{{courseButton}}`, CSP без скриптов, брендинг, запись `warning_viewed`).
- Настройки: `SettingsService` — `training.courseUrl` (валидация http/https), `postCampaignNotification`, `PUT /api/settings`; валидация URL/пустых полей. Post-action `warning` в DTO/`EventsService`; для `form_submitted` без явного redirect/training/warning возвращается URL `/warning/:token` (дефолт для новых кампаний). В `main.ts` `/warning/*path` исключён из `/api`; nginx/vite/Caddy проксируют `/warning/`.
- UI: вкладка «Курс и предупреждение» в настройках (`LearningTab`): курс обучения, тема/HTML письма после кампании, список шаблонов предупреждения с бейджами и действиями (изменить, сделать основным, архив, удалить), диалог редактирования (`sm:max-w-[720px]`); в мастере кампании и Post-actions — ссылка на курс и выбор шаблона; в настройках кампании — уведомления.
- Тесты: `public-warning.controller.spec.ts` (рендер, курс, 404, экранирование), e2e (CRUD шаблонов, дефолтный редирект на `/warning`, переопределение URL кампании, `WARNING_VIEWED` дедупликация).

## Этап 5. Пост-кампанийные уведомления (ADR-0015)

- Схема: `Campaign.postCampaignNotify` (default true), `postCampaignAudience` (`SUBMITTED`/`CLICKED`), `notificationsSentAt`; `CampaignTarget.notifiedAt`.
- Backend: очередь pg-boss `campaign-post-notify` в `MailerQueueService`: `enqueuePostCampaignNotifications` (аудитория, пропуск уже уведомлённых, `notificationsSentAt`), `handlePostNotify` (проверка `FINISHED`, throttling `maxPerMinute` с перестановкой задачи, SMTP-транспорт кампании с TLS, рендер темы/HTML из `postCampaignNotification` с экранированием и кнопкой курса, событие `NOTIFICATION_SENT`, аудит `campaign.notification_sent`, `notifiedAt` последним — без гонки наблюдателей). `CampaignsService.finish` запускает рассылку при `postCampaignNotify=true`; ручной запуск `POST /api/campaigns/:id/notifications` (только `FINISHED`, возвращает `{queued,total}`); `stats` дополнен `submittedTargets`, `notifiedTargets`, `warningViewed`, `courseViewed`, `notificationsSent`; в `finish` также пишутся поля кампании.
- UI: карточка «Пост-кампанийные уведомления» в `CampaignDetailPage` (статус, «Отправлено X из Y», дата последнего запуска, кнопка «Отправить уведомления» для завершённой кампании), поля `postCampaignNotify`/`postCampaignAudience`/`trainingCourseUrl` в Post-actions и мастере кампании, отображение событий `NOTIFICATION_SENT` (с обновлением подписей).
- Тесты: `mailer-queue.service.spec.ts` (enqueue по аудиториям, отправка, идемпотентность, содержимое письма/курс), e2e (триггер на FINISHED, письмо со ссылкой на курс, `NOTIFICATION_SENT`, аудит, ручной повтор → `queued: 0`).

## Этап 6. Дизайн-полировка и проверки

- Новые экраны выдержаны в дизайн-системе v1.0.0: `PageHeader`, карточки/таблицы/бейджи, 3-колоночная сетка карточек, адаптив; проверено в Chromium 1440×900 и 390×844 (agent-browser): все маршруты и диалоги, 0 ошибок консоли, горизонтального скролла нет; страница предупреждения проверена визуально.
- Проверки (будут дополнены итогами релиза): backend `tsc`/lint/unit (27 сьютов, 238 тестов), e2e (31 сценарий), frontend build/oxlint, screenshot-service 17 тестов, `private_data_scan.sh`, `gitleaks`, `npm audit --omit=dev` (high/critical 0), compose smoke.

## Этап 6 (фактические проверки)

- Backend: `tsc --noEmit` — чисто; `npm run lint` — чисто; `jest --runInBand` — **27 сьютов, 238 тестов passed** (новые: `geoip.service.spec.ts`, `analytics.service.spec.ts`, `public-warning.controller.spec.ts`, `timeline.service.spec.ts`, дополнены `events.service.spec.ts`, `mailer-queue.service.spec.ts`).
- E2E: `TEST_DATABASE_URL=... npm run test:e2e` — **31 сценарий passed** (добавлены GeoIP/предупреждение, timeline/reveal/review/экспорт/аналитика, PDF analytics с диаграммами, пост-кампанийное письмо/идемпотентность).
- Frontend: `tsc -b --force`, `npm run build` (WorldMap — отдельный чанк ~148 КБ gzip), `oxlint` — без ошибок. Screenshot-service: 17/17.
- Аудит зависимостей: backend `npm audit --omit=dev` — high 0 / critical 0 (49 moderate — прежние, R-04); frontend — 0.
- Сканеры: `scripts/ci/private_data_scan.sh` — пройден; `gitleaks 8.24.3` — no leaks.
- Живые контейнеры (dev-стек, чистый `docker compose down -v && up -d`): `tests/live/compose-smoke.mjs` — **9/9**, `tests/live/v11-smoke.mjs` — **7/7** (настройка курса, страница с захватом, кампания без post-actions → `/warning/:token` с кнопкой курса и `WARNING_VIEWED`/`geoInternal`, timeline + reveal + review + экспорт + аналитика, `FINISHED` → пост-кампанийное письмо со ссылкой на курс в Mailpit + `NOTIFICATION_SENT` + ручной запуск `queued:0`).
- GeoIP live: DB-IP Lite City база 120 МБ скачана `scripts/update-geoip.sh` и смонтирована; backend лог «GeoIP база загружена»; Reader возвращает страну/регион/город/координаты для публичных IP; на dev-стенде с тестовыми гео-данными проверены карта мира, топ городов и диаграммы (скриншоты 1440×900 и 390×844).
- UI-проверка (agent-browser): обзор, дашборд кампании, активность участника, настройки «Курс и предупреждение» (сохранение URL, диалог шаблона), мастер кампании (шаги 1–7, новые поля), страница предупреждения; 1440×900 и 390×844 — `scrollWidth == innerWidth`, 0 ошибок консоли.
- Независимое ревью (read-only): 4 minor-замечания — IPv4-mapped IPv6 в hex-форме (`::ffff:7f00:1`), CSV formula injection в экспорте timeline, доля подразделения считалась от всех участников, подавление ошибки аудита при `credential.reveal`; все исправлены (коммит `e1f99b2`), unit-тесты дополнены.

## Этап 7. Публикация и обновление стенда (фактически)

- Ветка `feat/geoip-dashboards-post-campaign`: PR **#2** (коммиты backend/UI/docs/фиксов ревью/скриптов), все проверки CI зелёные (backend, e2e, frontend, Docker, install.sh на Debian 12/13 и Ubuntu 22.04/24.04, gitleaks, приватные данные, GitGuardian, версия). Смержен в `main` (`81858bf`), тег **`v1.1.0`**, GitHub Release: https://github.com/calleograph/howmuchisthefish/releases/tag/v1.1.0 ; образы GHCR `ghcr.io/calleograph/howmuchisthefish-backend:1.1.0`, `...-frontend:1.1.0` (+ `:latest`), публичный доступ проверен `docker manifest inspect`; `check_update.sh` видит `1.1.0`.
- При обновлении стенда найден и исправлен баг: `COOKIE_SECURE=false` не отключал `Secure` у refresh-cookie при `NODE_ENV=production` (сессия терялась после перезагрузки страницы на HTTP-стенде в LAN). Выпущен патч **v1.1.1** (PR #3, merge `faeebce`, тег `v1.1.1`, Release https://github.com/calleograph/howmuchisthefish/releases/tag/v1.1.1, образы GHCR `:1.1.1`); добавлен `cookies.spec.ts`, значение по умолчанию в production осталось `Secure=true`. `check_update.sh` видит `1.1.1`.
- **Стенд заказчика `192.168.1.107`** (`ubuntu@`, `~/howmuchisthefish`, был 0.4.0 / `f5ecbd4`, контейнеры `sap-*`, локальный override `deployment/compose.demo-lan.yml` для LAN-портов):
  - очищен Docker build cache и неиспользуемые образы (освобождено ~10 ГБ, свободно 16 ГБ);
  - создан ключ бэкапа `~/.hmf-backup.key` (600), снят шифрованный бэкап `backups/pre-v1.1.0.tar.gz.enc` (БД + storage + .env) новым `scripts/backup.sh` (TLS_MODE=external для выбора compose-файлов);
  - `git fetch --tags && git checkout v1.1.1`; в `deployment/.env` добавлены `COOKIE_SECURE=false` (HTTP-стенд LAN), `REQUIRE_MFA_FOR_ADMINS=false` (администратор без TOTP; включить после настройки TOTP), `TRUST_PROXY=1`, `GEOIP_DB_PATH=/data/geoip/dbip-city-lite.mmdb`;
  - скачана GeoIP база `./scripts/update-geoip.sh` в `deployment/geoip/dbip-city-lite.mmdb` (120 МБ);
  - образы backend/frontend 1.1.1 получены из GHCR и протегированы как локальные; `prisma migrate deploy` применил миграции `20261219090000_recon_application_v1`, `20261219120000_finalization_v1_1`, `20261219150000_v1_1_geo_dashboards_notifications` поверх БД 0.4.0 без ошибок;
  - `docker compose -f compose.yml -f compose.demo-lan.yml up -d postgres backend frontend` — контейнеры пересозданы на 1.1.1, порты `0.0.0.0:8080/3000` сохранены; `screenshot-service` пересобран из исходников v1.1.1 (актуальный `safe-proxy.js`) и перезапущен, healthy;
  - проверки на стенде: `/health` — ok; вход `admin@example.local` с прежним паролем работает, после полной перезагрузки страницы сессия сохраняется (`/api/auth/refresh` 200, Set-Cookie без `Secure`); `GET /api/settings` содержит `training`/`postCampaignNotification`, `GET /api/warning-templates` возвращает дефолтный шаблон, `GET /api/analytics/overview` и `GET /api/analytics/campaigns/:id` — 200 (стадии/подразделения/точки), `/warning/:token` по подписанному токену отдаёт страницу предупреждения (200), `/warning/invalid` — 404; UI (agent-browser): дашборд с блоком «География и подразделения»/картой, карточка кампании с «Дашборд кампании», «Попавшиеся», «Пост-кампанийные уведомления», вкладка «Курс и предупреждение» в настройках — 0 ошибок консоли;
  - после обновления `docker image prune` / `docker builder prune` — свободно 16 ГБ; root-helper timer продолжает работать.
- Остаточные шаги владельцу на стенде: указать URL курса и при необходимости отредактировать шаблоны в «Настройки → Курс и предупреждение», настроить TOTP администратору и вернуть `REQUIRE_MFA_FOR_ADMINS=true`, настроить cron `scripts/update-geoip.sh` (Q-09); локальный `deployment/compose.demo-lan.yml` — демонстрационный (для production использовать Caddy/external-proxy, см. `OPERATIONS.md §9`).
