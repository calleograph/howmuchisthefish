# Ревизия полноты миграции с StopPhish (этап 0)

> **Статус реализации (19.12.2026, v1.1.0):** документ составлен на Этапе 0 как ревизия/план; фактические решения и имена полей/маршрутов зафиксированы в ADR-0012…0015 и `IMPROVEMENT_LOG.md`. Принятые ответы на вопросы плана: (1) маскирование IP/координат и полный доступ — через существующее право `secrets:reveal`; (2) выбрана DB-IP Lite City (CC BY 4.0, атрибуция в docs/скрипте); (3) пост-кампанийные письма — сотрудникам, введшим данные (по умолчанию `SUBMITTED`, опционально `CLICKED`), ручной запуск для завершённой кампании; (4) ручной статус проверки — `UNREVIEWED/ACTIVE/INACTIVE` с аудитом, автопроверка запрещена; (5) URL курса — глобальный + переопределение на кампанию; (6) страница предупреждения — дефолт после `form_submitted` (при отсутствии явного redirect/training). Остальные пункты плана реализованы в объёме, описанном в `IMPROVEMENT_LOG.md`; нереализованные nice-to-have (например, отдельные фильтры периода в timeline, `prefers-reduced-motion` для Recharts) — кандидаты в v1.2.


Дата: 19.12.2026. База сравнения: HowMuchIsTheFish **v1.0.0** (`HEAD`, ветка `feat/geoip-dashboards-post-campaign`, созданная от `main`). Незакоммиченные изменения рабочего дерева в ревизию не входят.

Источники сверки:
- наши документы и код: `README.md`, `docs/requirements.md`, `docs/feature-matrix.md`, `docs/deviations.md`, `docs/roadmap.md`, `docs/risk-register.md`, `docs/architecture.md`, `backend/prisma/schema.prisma`, `backend/src/modules/*`, `frontend/src/pages/*`;
- разведка StopPhish (только чтение): `stopfish-recon/00_overview.md`, `03_campaigns_mailer_tracking.md`, `04_hosting_scraper_quantum_mailserver.md`, `06_web_console_ui.md`, `07_workflows.md`, `08_integrations_and_external.md`, `09_api_reference.md`.

PII и секреты стенда StopPhish не копировались. Обоснования drop-решений ниже предназначены для переноса в `docs/deviations.md` (в этом этапе файл не редактируется).

Статусы: **есть** — реализовано; **частично** — есть основа, но набор/поведение уже StopPhish; **нет** — отсутствует; **drop** — осознанно не переносим.

## 1. Сверка функций StopPhish с v1.0.0

| Домен | Функция StopPhish | Статус у нас | Источник у нас (файл/модуль/страница) | Решение |
|---|---|---|---|---|
| Доступ | Вход email+пароль (bcrypt, throttle), TOTP, refresh-сессии с ротацией/reuse-detection | есть | `auth/auth.service.ts`, `auth/login-throttle.service.ts`, `auth/totp.ts`, `Session`/`LoginAttempt`; `SecurityPage.tsx` | оставить |
| Доступ | Сброс/смена пароля без возврата пароля в API | есть | `auth/auth.service.ts`, `ResetPasswordPage.tsx` | оставить (D-14) |
| Доступ | OIDC / SAML SSO | OIDC есть, SAML нет | `auth/oidc.service.ts`, `docs/adr/0009-saml-not-in-v1.md` | OIDC оставить; SAML подтвердить drop в v1 (ADR-0009): закрыто OIDC, вернуть только при IdP без OIDC |
| Доступ | Роли `super/admin/observer/lms_admin/student`, область видимости admin по группам | частично (роли заменены, scoping нет) | `auth/permissions.ts` (`ADMIN/OPERATOR/VIEWER/AUDITOR`); `deviations.md` D-01, D-25 | плоскую RBAC оставить; scoping по группам подтвердить drop/отложить (не в новом ТЗ) |
| Доступ | Внешние пользователи (`is_external`), `lms_admin`/`student` | drop | `docs/requirements.md` AUTH-10, AUTH-11 | подтвердить drop: внешних 0, LMS нет |
| Пользователи | CRUD администраторов, деактивация, сброс пароля/TOTP | есть | `users/*`, `UsersPage.tsx` | оставить |
| Сотрудники | CRUD, поиск, доп. поля, массовые операции, история изменений | есть | `employees/*`, `custom-fields/*`, `EmployeeHistory`, `EmployeesPage.tsx`, `EmployeeDetailPage.tsx` | оставить |
| Сотрудники | Группы: дерево, транзитивное членство, CRUD | есть | `groups/*`, `Group`/`EmployeeGroup` | оставить |
| Сотрудники | Импорт CSV/TSV/XLSX | частично (CSV/TSV есть, XLSX нет) | `employees/csv-import.service.ts`; `deviations.md` D-26 | XLSX подтвердить drop: CSV/TSV закрывает импорт; файл XLSX при необходимости сохраняется как CSV |
| Синхронизация | LDAP/AD | есть (базово) | `sync/ldap.adapter.ts`, `sync.service.ts`, `SyncSource`/`SyncRun`, `IntegrationsTab.tsx` | оставить; живой LDAP/AD не проверялся — проверить на пилоте (требует проверки) |
| Синхронизация | OData v2/v4 | есть (базово) | `sync/odata.adapter.ts`, `POST /sync-sources/:id/run` | оставить; реальный OData-источник не проверялся — проверить на пилоте (требует проверки) |
| Синхронизация | REST `syncTree` + журнал запусков/изменений | есть | `POST /sync-sources/tree`, `sync-tree.spec.ts`, `SyncRun`, `EmployeeHistory` | оставить |
| Сотрудники | Чёрный список получателей | есть | `blocklist/*`, `BlocklistEntry`, `BlocklistPage.tsx` | оставить |
| Кампании | CRUD, FSM, пауза/возобновление/завершение/архив/мягкое удаление | есть | `campaigns/campaigns.service.ts`, `campaign-state-machine.ts`, `CampaignsPage.tsx`, `CampaignDetailPage.tsx` | оставить |
| Кампании | Планировщик `SCHEDULED` | есть | `campaigns/campaign-scheduler.service.ts`, `CampaignScheduler` | оставить |
| Кампании | Аудитория: группы, сотрудники, исключения, домены, чёрный список | есть | `campaigns.service.ts` (resolveAudience), `Campaign.audience`/`allowedDomainsOverride`, `CampaignWizardPage.tsx` | оставить |
| Кампании | Сегменты по прошлой кампании (открыл/кликнул/форма/не открыл), случайная выборка | есть | `SegmentCondition`, `campaigns.service.ts`, `dto/campaign.dto.ts` | оставить |
| Кампании | Расширенная аудитория include/exclude + preview | есть | `Campaign.audience`, `POST /campaigns/audience/preview`, `CampaignWizardPage.tsx` (ADR-0011) | оставить |
| Кампании | Несколько SMTP на кампанию, циклический выбор, failover | частично: один основной SMTP + failover на резервные | `Campaign.smtpConfigId`, `mailer/mailer-queue.service.ts:sendWithFailover` | оставить: для v1 failover достаточно (CMP-05); циклический выбор не докопировать |
| Кампании | Пакетная отправка, rate limit, окна по дням/времени/TZ | есть | `Campaign.sendRateLimit`/`sendWindow`, `mailer/send-window.ts`, `mailer-queue.service.ts` | оставить |
| Кампании | Durable-доставка: `EmailDispatch`, статусы, ретраи, ручной retry, идемпотентность `EMAIL_SENT` | есть | `EmailDispatch`, `mailer-queue.service.ts`, `events.service.ts`, `CampaignDetailPage.tsx` | оставить |
| Кампании | Тестовая отправка | есть | `mailer/test-send.controller.ts`, мастер кампании | оставить |
| Кампании | Follow-up: compromised/non_openers/all, задержка, автоматический запуск, цепочки | есть (у нас автозапуск) | `FollowUpRule`, `campaigns.service.ts:materializeFollowUp`, `CampaignDetailPage.tsx` (D-12) | оставить |
| Кампании | Post-actions: редирект, обучение, блок-лист, тег | частично | `events/events.service.ts:applyPostActions`, `Campaign.postActions`, `CampaignWizardPage.tsx`, `CampaignDetailPage.tsx` (D-13) | оставить наши 4 типа; LMS-семантику (`lms.course.assign`, delay/deadline/maxAttempts) не тащить; расширить в этапе 4 (страница предупреждения/URL курса) |
| Кампании | Playbooks (5 пресетов, темы) | drop | `deviations.md` D-05; `requirements.md` CMP-12 | подтвердить drop: не установлены/выключены лицензией, 0 данных; сценарии закрываются нейтральными шаблонами |
| Кампании | Лицензия, тарифы, пакеты модулей, data-пакеты, реестр `get.stopphish.ru` | drop | `deviations.md` D-04; `requirements.md` CMP-13 | подтвердить drop: открытый продукт, вендор-лок и телеметрия недопустимы |
| Кампании | Периодический повтор кампании | drop | `requirements.md` CMP-14 | подтвердить drop: ручной запуск и follow-up достаточны |
| Шаблоны писем | MJML/HTML, тема, персонализация, preview | есть | `templates/*`, `mjml-render.service.ts`, `TemplatesPage.tsx`, `MailTemplate` | оставить |
| Шаблоны писем | Вложения (обычные, подстановка переменных в имя) | есть | `TemplateAttachment`, `templates.service.ts`, `mailer-queue.service.ts` | оставить |
| Шаблоны писем | Шаблонные вложения docx/pdf/lnk/odt с внедрением ссылок, ZIP с паролем, макросы `{{dmy}}`/`{{mdy}}` | drop | `deviations.md` D-19, D-24 | подтвердить drop: отдельный вектор злоупотреблений и объём; макросы дат — при явной просьбе дешёвая добавка |
| Шаблоны писем | WYSIWYG (TipTap/Monaco), репозиторий/внешние шаблоны `origin=package`, копирование в локальные | drop | `deviations.md` D-20; ADR-0010 | подтвердить drop: HTML/MJML-редактор, меньше бандл и зависимостей; пакетного каталога нет |
| Шаблоны писем | Произвольные заголовки письма и `placeholder_data` кампании | нет | `schema.prisma` (`MailTemplate`, `Campaign`), `mjml-render.service.ts` | подтвердить drop/не докопировать: стандартных переменных (`firstName`, `landingPageUrl`, `reportPhishingUrl`) достаточно для v1 |
| Страницы | Учебные HTML-страницы: CRUD, preview, публикация `/lp/:slug`, дублирование, архив | есть | `pages/*`, `LandingPage`, `PagesPage.tsx`, `PageEditorPage.tsx` | оставить |
| Страницы | Изоляция пользовательского контента (CSP sandbox), подписанные токены | есть | `pages/public-pages.controller.ts`, `pages/safe-form-injector.ts` (ADR-0006) | оставить; см. расхождение в §3 про доступ без token |
| Страницы | ZIP-архивы сайтов (импорт/экспорт, zip-slip, лимиты) | есть | `pages/archive.service.ts`, `pages.controller.ts`, `PagesPage.tsx` (ADR-0011) | оставить |
| Страницы | Скрапер URL (Chromium, локальные ассеты, SSRF-пиннинг, TLS, лимиты) | есть | `screenshot-service/server.js`, `safe-proxy.js`, `url-policy.js`; `pages.service.ts:clonePreview`; `PagesPage.tsx` | оставить (отдельный профиль compose); проверить на реальном внешнем сайте |
| Страницы | Захват форм (`capture_form/capture_login/capture_password`) | частично | `LandingPage.formEnabled`/`capturesCredentials`, `safe-form-injector.ts`, `form-rewriter.ts` | оставить: opt-in на страницу, раздельные флаги логина/пароля заменены общим opt-in и redaction; проверить достаточность |
| Домены/TLS | Домены: TXT-верификация, привязка к странице, TLS (Caddy on-demand `ask`) | есть (базово) | `domains/*`, `Domain`, `public-domains.controller.ts`, `DomainsPage.tsx`, `deployment/Caddyfile` | оставить; живой ACME/HTTP-01 не проверялся (R-09) — проверить на пилоте |
| Домены/TLS | Маршруты `domain+path_prefix`, антибот по UA | drop | `deviations.md` D-07 | подтвердить drop: один домен на страницу; трекинг/формы активируются подписанным токеном, UA-фильтр не нужен |
| Квантовые курсы | 4 типа курсов (`link/attachment/archive/credential`), курс по умолчанию на тип | есть (упрощено) | `TrainingCourse`, `training/training.service.ts`, `training/training-templates.ts`, `TrainingPage.tsx` | оставить |
| Квантовые курсы | Публичная `/quantum` с рендером письма и подсветкой ссылки (HTML ~418 КБ) | частично: `/q/:token` — компактная обучающая страница без рендера письма | `training/public-training.controller.ts` (D-06) | оставить замену; 418 КБ не тащить; страница предупреждения — этап 4 |
| Квантовые курсы | События `course_started`/`course_finished` | заменено `COURSE_VIEWED` | `CampaignEventType.COURSE_VIEWED`, `public-training.controller.ts` | подтвердить drop (без LMS достаточно `COURSE_VIEWED`) |
| Трекинг | Пиксель, клик, форма, жалоба «Сообщить о фишинге», просмотр курса | есть | `events/*`, `CampaignEventType`, `mailer-queue.service.ts` (pixel/ссылки), `tracking.controller.ts` (`/t/report`) | оставить |
| Трекинг | HMAC-токены, дедупликация, rate limit, одноразовый nonce, `/t/redirect` с проверкой до записи | есть | `auth/tracking-signer.service.ts`, `events/events.service.ts`, `tracking.controller.ts` (D-08) | оставить |
| Трекинг | Захват значений формы: opt-in, AES-256-GCM отдельным ключом, HMAC `valueHash`, reveal с правом и аудитом, retention | есть | `events.service.ts`, `crypto.service.ts`, `CapturedCredential`, `events.controller.ts`, `admin/maintenance/maintenance.service.ts` (D-09) | оставить; ручной статус проверки — этап 4 (новое ТЗ) |
| Трекинг | Fingerprint браузера | drop | ADR-0010; `deviations.md` D-18 | подтвердить drop: избыточные ПДн, не обязателен |
| Трекинг | Полный набор событий StopPhish (`campaign_assigned`, `macro_enabled`, `pdf_action_enabled`, `mail_send_failed/uncertain/retry_requested`, `course_started/finished`) | частично/нет | `schema.prisma` `CampaignEventType`; `EmailDispatch` (`state`/`attemptCount`/`lastError`) | `macro_enabled`/`pdf_action_enabled` — drop (нет шаблонных вложений/макросов); `mail_send_*` — drop как события (заменены состоянием `EmailDispatch`); `course_*` — drop (есть `COURSE_VIEWED`); `campaign_assigned` — не критично, при желании добавить в timeline этапа 2 |
| Трекинг | Экспорт трекинг-записей во внешнюю шину (`campaign.track-records.occurred`) | заменено вебхуками | `integrations/webhooks.service.ts` | оставить замену (вебхуки с HMAC и ретраями) |
| Аналитика | Дашборд, графики, срезы, воронка, сравнение кампаний | частично | `reports/reports.service.ts` (`overview`, `byEmployee`, `byGroup`, `timeline`, `compareCampaigns`), `DashboardPage.tsx` (Recharts, один линейный график), `ReportsPage.tsx`, `campaigns.service.ts:stats` | улучшить в этапах 2–3: GeoIP, timeline активности, диаграммы и offline-карта |
| Аналитика | Воронка кампании | есть | `GET /campaigns/:id/stats`/`funnel`, `CampaignDetailPage.tsx` | оставить |
| Аналитика | Response time, repeat offenders, coverage, training impact | нет | `requirements.md` ANL-03 | training impact подтвердить drop (нужен LMS); остальное — v1.1/вне этапов 1–6 |
| Отчёты | CSV/XLSX/PDF по 10 разделам, история, аудит экспорта | есть | `report-jobs/*` (`REPORT_TYPES`, `report-data.service.ts`, `report-serializer.ts`), `ReportsPage.tsx` | оставить |
| Отчёты | Экспорт по кампании CSV (события, сводка по сотрудникам) | есть | `reports/reports.controller.ts`, `CampaignDetailPage.tsx` | оставить |
| Отчёты | Отдельный модуль «Отчёты» (pivot, расписания, правила) | drop | `deviations.md` D-05; `requirements.md` INT-05 | подтвердить drop: не установлен; пост-кампанийные уведомления — этап 5 |
| Аудит | Аудит мутаций/входов/экспортов/раскрытий, просмотр, CSV, retention | есть | `audit/*`, `AuditLog`, `AuditLogPage.tsx`, `AuditInterceptor`, `maintenance.service.ts` (D-10) | оставить |
| Аудит | `log_records` + файловые аудит-логи с уровнями/модулями | заменено `AuditLog` + pino | `deviations.md` D-10; `requirements.md` LOG-02 | подтвердить drop (замена покрывает требования) |
| Настройки | Брендинг (название, цвет), retention, SMTP, интеграции, обслуживание, обновление | есть | `integrations/settings.service.ts`, `SettingsPage.tsx`, `settings/SystemTab.tsx`, `settings/IntegrationsTab.tsx`, `settings/UpdateTab.tsx` | оставить |
| Настройки | Логотип/фавикон, кастомный CSS, язык интерфейса | drop/отложено | `requirements.md` SET-02 | подтвердить drop/отложить: не входит в этапы 1–6, снижает поверхность загрузки файлов |
| Настройки | Health/metrics, бэкапы/восстановление, обновление из UI (root-helper) | есть | `health/*`, `scripts/backup.sh`/`restore.sh`, `admin/update/*`, `docs/OPERATIONS.md` | оставить |
| Интеграции | API-токены (scopes, отзыв, хэш) | есть | `integrations/api-tokens.controller.ts`, `ApiToken`, `IntegrationsTab.tsx` | оставить |
| Интеграции | Вебхуки (HMAC-подпись, ретраи, история доставок) | есть | `integrations/webhooks.service.ts`, `WebhookEndpoint`/`WebhookDelivery`, `IntegrationsTab.tsx` | оставить (у StopPhish вебхуков не было — наше расширение) |
| Интеграции | OpenAPI/Swagger | есть | `/api/docs`, `docs/openapi.json`, `docs/architecture.md` | оставить; обновлять при изменении API (этапы 1–5) |
| Интеграции | LMS (WebTutor/iSpring/Эквио), SCORM | drop | `deviations.md` D-05; `requirements.md` INT-05 | подтвердить drop: не установлены, кода нет, вендор-зависимости; учебный эффект закрыт `TrainingCourse` и post-action |
| Интеграции | Яндекс 360 | drop | `requirements.md` INT-05; recon `08 §1` | подтвердить drop: коннектор не установлен и не нужен; OIDC и SMTP закрывают сценарий |
| Интеграции | Надстройки Outlook/Thunderbird/Р7 | drop | `deviations.md` D-05; `requirements.md` INT-05 | подтвердить drop: жалоба покрыта ссылкой `/t/report`; надстройки — отдельные продукты |
| Инфраструктура | Встроенный legacy-mailserver (Postfix/Dovecot/Roundcube/PostfixAdmin/MySQL) | drop | `deviations.md` D-02; `requirements.md` INT-06; `docs/migration-plan.md` §3 | подтвердить drop: EOL-стек и критические риски (S-05, S-21, G-15); только внешний SMTP, Mailpit в dev |
| Инфраструктура | Входящая почта/ответы сотрудников (IMAP/POP3) | нет | `/t/report` (`tracking.controller.ts`), `mailer-queue.service.ts` | подтвердить drop: почта не читается; жалоба — кнопкой/ссылкой, ящик организации вне системы |
| Инфраструктура | NATS/Redis/Kubernetes API/cert-manager/6 микросервисов | заменено | `deviations.md` D-16, D-22, D-23; `docs/architecture.md` §2 | подтвердить drop замены: pg-boss + PostgreSQL + Compose + Caddy |

## 2. Что уже есть в v1.0.0, но требует улучшения по новому ТЗ

| Пункт нового ТЗ | Что есть в v1.0.0 | Чего не хватает | Этап плана |
|---|---|---|---|
| **GeoIP** | нет | В `CampaignEvent` только `ipAddress`/`userAgent`; нет геополей, mmdb-базы и модуля геолокации. Нужен offline lookup (DB-IP Lite/mmdb или альтернатива) без внешних HTTP-запросов | 1 |
| **Timeline активности** | `GET /api/reports/timeline` (агрегат по дням за всё время/`days`), график в `DashboardPage.tsx`; история по сотруднику в `GET /reports/employees/:id/detail` | Нет фильтров по кампании/группе/сотруднику/периоду и почасовой детализации; `timeline` грузит события в память и фильтрует по `createdAt` без отдельного индекса; нет `COURSE_VIEWED` и гео; нет единой ленты активности | 2 |
| **Дашборды с диаграммами/картой** | Recharts уже в `frontend/package.json`; на дашборде карточки метрик и один линейный график; воронка — в карточке кампании | Нет гео-разреза и карты (offline SVG/GeoJSON, без внешних тайлов), нет круговых/столбчатых/сравнительных диаграмм, выбора периода/кампании, пустых состояний для гео | 3 |
| **Страница предупреждения после фишинга** | Post-action `training` ведёт на `/q/:token`; есть 4 встроенных обучающих страницы | Нет отдельной страницы предупреждения после клика/отправки формы с настраиваемым текстом и кнопкой курса; нет события просмотра предупреждения | 4 |
| **URL курса обучения** | `/q/:token?course=...` (внутренняя обучающая страница); `TrainingCourse` без поля URL | Нет глобальной настройки URL курса и переопределения на кампании; некуда вести кнопку «Пройти курс» со страницы предупреждения/письма | 4 |
| **Пост-кампанийные письма** | `FollowUpRule` — автоматическая дочерняя кампания для compromised/non_openers/all; вебхук `campaign.finished` | Нет писем-предупреждений участникам после завершения кампании и нет шаблона/настройки такого письма (гипотеза о смысле термина — уточнить, см. `improvement-plan.md` §2.5) | 5 |
| **Ручной статус проверки пароля** | `CapturedCredential` хранит `valueEnc`/`valueHash`; UI показывает число уникальных вариантов и reveal по праву `secrets:reveal` | Нет поля статуса ручной проверки (например, не проверен/актуален/неактуален), нет API/UI/аудита изменения статуса | 4 |
| **Маскирование IP/координат** | IP хранится в `CampaignEvent`, `AuditLog`, `Session`, `LoginAttempt`; возвращается в событиях кампании, карточке сотрудника, CSV-экспортах и отчётах | Нет маскирования: `events.controller.ts` (`listForCampaign`), `reports.service.ts` (`employeeDetail`, экспорт CSV), `audit.service.ts` (list/export), `report-data.service.ts` (`buildAuditLog`) отдают полный IP; координат пока нет | 1 (хранение/хелперы и API), 3 (агрегаты карты), 6 (отображение) |
| **Дизайн-полировка** | Единые `PageHeader`/карточки/таблицы, адаптивная навигация, проверки 1280/390 px (R-10) | Новые экраны (карта, timeline, предупреждение, настройки уведомлений) нужно довести по адаптивности/доступности; устаревшие тексты: в `SettingsPage.tsx` (`MaintenanceTab`) написано «полноценная настраиваемая политика хранения появится позже», хотя retention уже в `SystemTab.tsx` и `maintenance.service.ts` | 6 |

## 3. Расхождения и риски, выявленные при сверке

1. **Доступ к `/lp/:slug` без токена.** `public-pages.controller.ts` отдаёт страницу и без `token` (токен лишь активирует скрипт трекинга/формы). Формулировка `docs/feature-matrix.md` «ссылка только по подписанному токену» неточна — уточнить в документации или закрыть доступ без токена в этапе 6 (требует решения).
2. **Устаревшие числа/тексты в документации.** `README.md` указывает 179 unit-тестов и 23 e2e-шага, `risk-register.md` R-17 — 209 unit-тестов и 28 e2e-сценариев; `docs/architecture.md` в §2 говорит про access-токен в `localStorage`, а в §5.1 — что он только в памяти. Актуализировать при обновлении документации после этапов.
3. **Производительность timeline.** В `CampaignEvent` нет индекса с ведущим `createdAt` (есть `[campaignId, type, createdAt]` и `[targetId, createdAt]`); `ReportsService.timeline()` выбирает все события с `createdAt >= since` и агрегирует в JS. Для этапа 2 желателен индекс и SQL-агрегация/ограничение диапазона.
4. **Конфиденциальность в экспортах.** Полные IP попадают в CSV отчётов и аудит-экспорт; после этапа 1 маскирование должно применяться и к ним, иначе оно обходится через экспорт.
5. **Живые интеграции не проверены на реальных контурах:** LDAP/AD, OData, Caddy ACME/HTTP-01 (R-09), реальный SMTP-релей (R-02) — статусы «есть (базово)» требуют проверки на пилоте, а не переписывания.
6. **Ручной статус проверки пароля** не должен подразумевать автоматическую проверку пароля по AD/SSO или хранение открытых значений: только ручная отметка уполномоченного лица с аудитом.
7. **GeoIP-база:** нужна проверка лицензии и атрибуции (DB-IP Lite распространяется с требованием указания источника; альтернатива MaxMind GeoLite2 требует аккаунта/EULA) и размера `.mmdb` в образе/томе; база не должна коммититься в git (требует проверки).

## 4. Итог этапа 0

**Подтверждаем как drop (обоснования выше):** SAML в v1.0 (ADR-0009, вернуть при IdP без OIDC); область видимости по группам и внешние пользователи/`lms_admin`/`student`; XLSX-импорт; playbooks; лицензия/тарифы/модули/data-пакеты/реестр; периодический повтор; шаблонные вложения и ZIP с паролем, макросы дат; WYSIWYG/пакетные шаблоны; произвольные заголовки/`placeholder_data`; маршруты `domain+path_prefix` и UA-антибот; `fingerprint`; `macro_enabled`/`pdf_action_enabled`/`course_started/finished`/`mail_send_*` как отдельные события; LMS/SCORM/iSpring/Эквио; Яндекс 360; надстройки; pivot/расписания; legacy-mailserver и входящая почта; NATS/Redis/K8s/cert-manager; файловый аудит/`log_records`; логотип/фавикон/CSS/язык.

**Оставляем без переделки:** ядро доступа (кроме новой страницы предупреждения), RBAC, сотрудники/группы/синхронизация, кампании/durable-доставка/окна/аудитория/follow-up, шаблоны/страницы/ZIP/скрапер, домены/TLS (с проверкой на пилоте), трекинг/подписи/захват, отчёты CSV/XLSX/PDF, аудит, настройки, API-токены/вебхуки, эксплуатация.

**Докопировать по новому ТЗ:** GeoIP offline и маскирование IP/координат (этап 1); timeline активности + API и фильтры (этап 2); дашборды с диаграммами и offline-картой (этап 3); страница предупреждения + URL курса + ручной статус проверки пароля (этап 4); пост-кампанийные письма/уведомления (этап 5); дизайн-полировка и актуализация текстов (этап 6). Детали — `docs/improvement-plan.md`.
