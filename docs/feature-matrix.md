# Матрица функций: StopPhish → HowMuchIsTheFish

Актуально для v1.4 (22.12.2026); история v1.2–v1.3 — в `V1.2_LOG.md`, `V1.3_LOG.md`. Статусы: **есть** — реализовано и покрыто тестами; **есть (базово)** — реализовано, покрытие/проверка на пилоте частичные; **отложено** — сознательно вне v1.x; **drop** — осознанный отказ. Детали требований — `requirements.md`, отклонения — `deviations.md`.

| Домен | Функция StopPhish | У нас | Решение / где |
|---|---|---|---|
| Доступ | Вход email+пароль | есть | Сохранено; bcrypt 12, DB-throttle (`login_attempts`), аудит |
| Доступ | Refresh-сессии, ротация, reuse-detection, список/отзыв сессий | есть | Переделано: `Session`, access 15 мин, cookie HttpOnly |
| Доступ | TOTP (QR, вход, сброс) | есть | Реализовано (RFC 6238, `qrcode`); обязательность для ADMIN через `REQUIRE_MFA_FOR_ADMINS` |
| Доступ | OIDC | есть | Реализовано (`openid-client`, PKCE, JIT-пользователь, `OIDC_DEFAULT_ROLE`); проверен с живым Dex |
| Доступ | SAML 2.0 SP | drop | ADR-0009, D-03: OIDC покрывает корпоративные IdP; SAML остаётся drop в v1.2 |
| Доступ | Сброс/смена пароля | есть | Одноразовые токены (хэш, TTL), без возврата пароля в ответе |
| Доступ | Роли и права | есть | `ADMIN/OPERATOR/VIEWER/AUDITOR`, deny-by-default, `@Permissions`, scopes API-токенов |
| Доступ | Область видимости admin по группам | drop (v1.x) | Плоские роли; зафиксировано D-01/D-25 (подтверждено v1.2) |
| Пользователи | CRUD администраторов | есть | Модуль `users`: роли, деактивация, сброс пароля/TOTP |
| Сотрудники | CRUD, поиск, доп. поля, массовые операции, CSV-импорт/экспорт | есть | API + UI: ручное создание/редактирование/деактивация/реактивация (`PATCH isActive`), история (`EmployeeHistory`, `GET /employees/:id/history`), customFields, источник/даты в карточке; CSV: группы `;`/`|` и доп. поля по типам. Hard DELETE не добавляется — деактивация (V12-04) |
| Группы | Дерево, транзитивное членство, CRUD | есть (базово) | Сохранено |
| Синхронизация | LDAP/AD | есть | `SyncSource(LDAP)` через ldapts, ручной запуск, журнал `SyncRun` |
| Синхронизация | OData | есть | `SyncSource(ODATA)` (JSON feed, nextLink, маппинг полей); SSRF-guard URL и `@odata.nextLink` (V12-09) |
| Синхронизация | REST syncTree + журнал изменений | есть | `POST /sync-sources/tree` (add/replace, лимиты), `SyncSource(TREE)`, журнал `SyncRun` (ADR-0011) |
| Сотрудники | Чёрный список получателей | есть | `BlocklistEntry`, исключение при наборе целей и перед SMTP |
| Шаблоны | Письма MJML/HTML, персонализация, preview | есть (базово) | Сохранено + персонализация темы |
| Шаблоны | Вложения, шаблонные вложения, ZIP с паролем | есть (обычные вложения) | Вложения до 10 МБ, подстановка переменных в имя файла; шаблонизация содержимого и ZIP с паролем — drop (D-19) |
| SMTP | Профили, тест, шифрование пароля, TLS | есть | TLS обязателен, проверка сертификата; проверено с STARTTLS (доверенный CA / самоподписанный отклонён); per-SMTP `maxPerMinute`; TLS-флаги упрощены/ужесточены (D-34) |
| Кампании | CRUD, FSM, пауза/возобновление/завершение | есть | Архив, мягкое удаление, статус в worker; редактирование `DRAFT` в UI (`/campaigns/:id/edit`), отмена расписания `POST /:id/draft` (`SCHEDULED→DRAFT`), перенос даты, дублирование `POST /:id/duplicate` (V12-03) |
| Кампании | Планировщик SCHEDULED | есть | `CampaignSchedulerService` |
| Кампании | Аудитория: группы, сотрудники, сегмент, случайная выборка, домены | есть | + исключения сотрудников/групп, чёрный список |
| Кампании | Расширенная аудитория include/exclude + preview | есть | `Campaign.audience`, `POST /campaigns/audience/preview`, пересборка целей при запуске, UI-вкладка (ADR-0011) |
| Кампании | Пакетная отправка (rate limit) | есть | `sendRateLimit`, `startAfter` |
| Кампании | Окна по дням (`timeFrom..timeTo`) | есть | `Campaign.sendWindow` (дни недели, время, IANA-таймзона; перенос вне окна с DST/выходными) (ADR-0011) |
| Кампании | Durable-доставка (dispatch/attempt/состояния/retry) | есть | `EmailDispatch` (терминальные статусы блокируют повторный запуск), `EmailDispatchAttempt` (история попыток), `EmailDispatchRetryRequest` (`requestId`), pg-boss retry/backoff, sweeper зависших `SENDING→UNCERTAIN`, ручной и пакетный идемпотентный retry `FAILED/UNCERTAIN`, ручная сверка `sent` с аудитом, UI фильтра/поиска/пагинации/массового retry (ADR-0016, D-11) |
| Кампании | Идемпотентность `email_sent` | есть | Проверка в worker/событиях |
| Кампании | Тестовая отправка | есть | API + UI (мастер и карточка кампании): `campaignId`, подстановка `landingPageUrl`/`reportPhishingUrl` с подписанным токеном и вложений, `@IsEmail`, throttle, доменный аудит `campaign.test_mail_sent` (V12-03) |
| Кампании | Follow-up (compromised/non_openers/all, задержка, цепочки) | есть | `FollowUpRule` + планировщик + API/UI |
| Кампании | Post-actions (редирект, обучение, блокировка, тег) | есть | `postActions` (`redirect`/`training`/`warning`/`blocklist`/`tag`), выполнение на клиенте/сервере |
| Кампании | Несколько SMTP на кампанию, циклический выбор, failover | есть (базово) | Основной SMTP + failover на резервные на последней попытке; циклический выбор — drop D-35 |
| Кампании | Playbooks (пресеты/темы) | drop | P3, нейтральные демо-шаблоны |
| Кампании | Лицензия, тарифы, модули, data-пакеты, реестр | drop | Открытый продукт, настройки/feature flags |
| Кампании | Периодический повтор | drop | Не нужен для v1.x |
| Трекинг | Пиксель, клик, форма, жалоба | есть | Сохранено + подписанные токены + дедупликация; ссылки письма переписываются на подписанный `/t/redirect`, implicit `EMAIL_OPENED` при клике/форме (V12-01, ADR-0017) |
| Трекинг | Подписанные HMAC-токены | есть | `TrackingSigner` на всех публичных маршрутах |
| Трекинг | Редирект с проверкой подписи до записи | есть | `/t/redirect`; используется письмами для `http(s)`-ссылок (исключения `/t/*`, `mailto:`, `tel:`, `#`, `cid:`, относительные) |
| Трекинг | Захват значений формы (opt-in), шифрование, аудит раскрытия | есть | + HMAC valueHash, право `secrets:reveal`, retention, одноразовый submit nonce |
| Трекинг | Fingerprint браузера | drop | ADR-0010: избыточные ПДн, не обязателен для воронки |
| Трекинг | Обучающие страницы («квантовые курсы») | есть | `TrainingCourse` (4 типа), `/q/:token`, событие `COURSE_VIEWED` |
| Трекинг | Страница предупреждения `/warning/:token` | есть | Подписанный токен, настраиваемые шаблоны, CSP без скриптов, `WARNING_VIEWED`, дефолт после формы (ADR-0014) |
| Трекинг | Пост-кампанийные уведомления | есть | Очередь `campaign-post-notify`, шаблон, аудитория `SUBMITTED`/`CLICKED`, идемпотентность `notifiedAt`, ручной запуск (ADR-0015) |
| Хостинг | Страницы HTML, preview, публикация, дублирование/архив | есть | Дубль копирует поля/домен/флаги/`sourceUrl`/скриншот и рекурсивно ассеты; архив/восстановление (`PATCH isArchived`); `replace-archive` (ZIP, staging/backup/swap, откат, очистка старых ассетов, аудит); hard DELETE только неиспользуемых (409 при использовании в кампаниях) (V12-06, ADR-0023) |
| Хостинг | Доступ к `/lp/:slug` | есть | Только с валидным подписанным токеном цели и привязкой к странице кампании (иначе 404); ассеты `/lp/:slug/assets/*` и `/lp/:slug/*path` — по slug с проверкой Host (V12-05, D-07, ADR-0019) |
| Хостинг | Граббер URL | есть | SSRF-пиннинг через локальный прокси (DNS без кэша), TLS verify, лимиты, sandbox Chromium по умолчанию (`CHROMIUM_NO_SANDBOX` — opt-in), обязательный `SCREENSHOT_INTERNAL_TOKEN` fail-closed, лимиты ресурсов и отдельная сеть, аудит `clone.preview` с URL/актором (V12-07, ADR-0018) |
| Хостинг | ZIP-архив сайта | есть | Импорт/экспорт/replace ZIP с проверкой zip-slip/расширений/лимитов, раздача `/lp/:slug/*path` (ADR-0011, V12-06) |
| Хостинг | Домены: TXT-верификация, привязка, TLS | есть (базово) | исправлен `internal/tls-ask`; проверка Host; живой ACME/Caddy не проверялся (UNK-04) |
| Хостинг | Маршруты domain+prefix, антибот | drop | Один домен на страницу; ссылка только по подписанному токену (D-07) |
| Аналитика | Дашборд, графики, срезы, сравнение кампаний | есть | Период `from/to` в `/api/analytics/overview` и `/api/reports/*`, срезы групп/сотрудников (`/api/reports/group-stats`, `/api/reports/user-stats`), rate/доля/Δ к равному предыдущему периоду, `sentSeries`/`responseTime` (медианы)/`repeatOffenders`/`coverage`, «Как считается», `exportStats` (`GET /api/campaigns/export/stats`) за период, воронка кампании (V12-11) |
| Отчёты | CSV/XLSX по 10 разделам, история | есть | + PDF (PDFKit + DejaVu Sans), аудит экспорта; единый CSV formula guard во всех экспортерах и доменный аудит GET-экспортов (V12-09) |
| Аудит | Журнал действий, экспорт, retention | есть | `AuditInterceptor`, API/UI, CSV-экспорт, автоочистка (включая `EmailDispatch`, файлы `ReportJob`, `LoginAttempt`, `EmployeeHistory`, `SyncRun` — V12-10) |
| Настройки | Системные, брендинг, retention, SMTP, интеграции | есть | `/settings` + вкладки UI |
| Интеграции | API-токены | есть | `ApiToken` (хэш, scopes, отзыв) |
| Интеграции | Вебхуки | есть | `WebhookEndpoint/Delivery`, HMAC-подпись, pg-boss ретраи; SSRF-проверка URL и редиректов (`redirect: manual`, лимит 4 хопа), allowlist `INTEGRATIONS_ALLOWED_HOSTS` (V12-09) |
| Интеграции | LMS, SCORM, iSpring, Эквио, Яндекс 360, надстройки, pivot | drop | Не установлены, вендор-зависимости |
| Инфраструктура | Legacy mailserver | drop | Только внешний SMTP; Mailpit для разработки |
| Инфраструктура | Метрики/health/бэкапы | есть | `/metrics`, `/health` (HTTP 503 при degraded, проверка БД/очереди), graceful shutdown (`enableShutdownHooks`, `stop_grace_period: 30s`), автобэкап systemd-таймером + `verify-backup.sh` + опциональный `BACKUP_OFFSITE_CMD`, ключ `/var/lib/howmuchisthefish/backup.key` (V12-08, V12-10) |
| Инфраструктура | Локальный запуск `docker compose up` | есть | Корневой `docker-compose.yml`: Postgres, backend (миграции+сид), frontend, Mailpit, скрапер |
| API | OpenAPI/Swagger | есть | `/api/docs`, экспорт `docs/openapi.json` скриптом (`warning/*path` исключён из `/api`, публичный `/warning/{token}`) |

## Улучшения v1.1

| Домен | Функция | Статус | Решение / где |
|---|---|---|---|
| GeoIP | Геолокация событий offline (страна, регион, город, координаты), приватные IP, graceful degradation | есть | DB-IP Lite City `.mmdb` + `maxmind`, колонки `CampaignEvent.geo*`, `scripts/update-geoip.sh`, ADR-0012 |
| Приватность | Маскирование IP, координаты только по праву/в агрегатах, аудит экспорта | есть | `maskIp`, `secrets:reveal`, `export.timeline` |
| Трекинг | Timeline участника и сотрудника, раскрытие/копирование полей, ручной статус проверки | есть | `/campaigns/:id/participants/:targetId/timeline`, `/employees/:id/timeline`, `ParticipantTimelinePage`, ADR-0013 |
| Дашборды | Круговые диаграммы, подразделения, города/страны, offline-карта, PDF с диаграммами | есть | `/api/analytics/*`, Recharts `DonutChart`, `WorldMap` (world-atlas/d3-geo), PDFKit charts |
| Предупреждение | `/warning/:token`, шаблоны в админке, URL курса (глобально/кампания), post-action `warning`, дефолт | есть | `warning_templates`, `WarningsModule`, `training.courseUrl`, ADR-0014 |
| Уведомления | Пост-кампанийное письмо (FINISHED), шаблон, аудитория, идемпотентность, ручной запуск | есть | pg-boss `campaign-post-notify`, `MailerQueueService`, `postCampaignNotification`, ADR-0015 |
| Безопасность | Автопроверка активности паролей | нет (осознанно) | D-27: только ручная проверка владельцем, статус с аудитом |

## Улучшения v1.2

| Задача | Что реализовано | Где |
|---|---|---|
| V12-01 | Переписывание HTML-ссылок писем на `/t/redirect`, implicit open при клике/форме | `mailer/link-rewriter.ts`, `events.service.ts`, ADR-0017 |
| V12-02 | Терминальные статусы, фикс 4-й попытки, история попыток, sweeper, идемпотентный batch retry, ручная сверка, UI доставок | `mailer-queue.service.ts`, `campaigns/*`, `EmailDispatch*`, ADR-0016 |
| V12-03 | Редактирование DRAFT, отмена расписания, дублирование кампании, тестовая отправка UI/API | `campaigns/*`, `test-send.controller.ts`, `CampaignWizardPage`/`CampaignDetailPage` |
| V12-04 | Ручной CRUD сотрудников в UI, реактивация, история/источник/доп. поля в карточке | `employees/*`, `EmployeeDialog`, `EmployeeDetailPage` |
| V12-05 | Доступ `/lp/:slug` по подписанному токену цели и привязке к странице | `public-pages.controller.ts`, ADR-0019 |
| V12-06 | Дубль страницы с ассетами, `replace-archive`, архив/восстановление, hard DELETE только неиспользуемых (409) | `pages/*`, `PagesPage.tsx`, ADR-0023 |
| V12-07 | Обязательный токен скрапера (fail-closed), лимиты/изоляция контейнера, sandbox по умолчанию, аудит URL клонирования | `screenshot-service/*`, `deployment/compose.yml`, `install.sh`/`preflight.sh`, ADR-0018 |
| V12-08 | Systemd-таймер автобэкапа, ключ `/var/lib/howmuchisthefish/backup.key`, `verify-backup.sh`, offsite-хук, runbook restore-drill | `scripts/*`, `docs/OPERATIONS.md` |
| V12-09 | SSRF-guard OData/вебхуков, единый CSV formula guard, аудит GET-экспортов | `common/outbound-url.ts`, `common/csv.ts`, модули-экспортеры |
| V12-10 | Graceful shutdown, `/health` 503 при degraded, расширенный retention | `main.ts`, `health.controller.ts`, `maintenance.service.ts`, compose |
| V12-11 | Период `from/to`, серверные срезы групп/сотрудников (`group-stats`/`user-stats`), rate/доля/Δ, `sentSeries`/`responseTime`/`repeatOffenders`/`coverage`, методика «Как считается», `exportStats` за период | `analytics/*`, `reports/*`, `DashboardPage`/`ReportsPage` |

### UX-релиз v1.3

| ID | Изменение | Где |
|---|---|---|
| V13-01 | Групповая навигация, skip-link, role-aware скрытие действий (`*:manage`), guard-маршруты создания/редактирования | `AppLayout.tsx`, `App.tsx`, страницы |
| V13-02 | «Обзор»: CTA «Новая кампания», онбординг «С чего начать» при 0 кампаний; «Кампании»: поиск, фильтр статуса, счётчик, пустые состояния/ошибки, aria-подписи | `DashboardPage.tsx`, `CampaignsPage.tsx` |
| V13-03 | Мастер: закреплённый футер, скролл к шагу, тест-письмо на шаге проверки с `pageId` (preview-токен без событий); карточка кампании: участники/события выше, сворачиваемая доставка | `CampaignWizardPage.tsx`, `CampaignDetailPage.tsx`, `test-send.controller.ts`, `events.service.ts` |
| V13-04 | Сотрудники: пагинация 25/стр, фильтр по группе, видимая панель ошибок импорта, удаление групп; шаблоны: preview несохранённого MJML, дубль/архив/восстановление, вкладки; страницы: вкладки «Активные/Архив», «Заменить ZIP», read-only редактор | `EmployeesPage.tsx`, `TemplatesPage.tsx`, `PagesPage.tsx`, `PageEditorPage.tsx`, `templates.service.ts` |
| V13-05 | Настройки: `?tab=`, дефолт «Система», SMTP edit/delete, переключатели вебхуков/sync; домены: гейтинг и подтверждение удаления | `SettingsPage.tsx`, `IntegrationsTab.tsx`, `DomainsPage.tsx` |

### Самоанализ и релиз v1.4

| ID | Изменение | Где |
|---|---|---|
| V14-01 | SQL-агрегации отчётов и индексы: `user-stats`, `group-stats`, `timeline`, `compare-campaigns` в PostgreSQL; миграция `v1_4_perf_indexes`; ограниченный кэш `AnalyticsService` | `reports.service.ts`, `analytics.service.ts`, `prisma/migrations/20261222090000_v1_4_perf_indexes` |
| V14-02 | Лёгкие выборки кампании: `GET /campaigns/:id?includeTargets=false` (+`targetsCount`), `GET /campaigns/:id/targets` (поиск/onlyCaught/пагинация/activity/caughtTotal), `events?limit`, лёгкие `stats`/`listDispatches`, `exportStatsCsv` через `groupBy` | `campaigns.service.ts`, `campaigns.controller.ts`, `events.service.ts`, `events.controller.ts` |
| V14-03 | Единый период `all=1`/«Всё время», чистка «Аналитики» (вкладки `?tab=`, один фильтр, понятные подписи/история отчётов), «Обзор» и дашборд кампании без дублей, ленивая карта мира, `keepPreviousData`, закреплённые колонки таблиц | `period.ts`, `ReportsPage.tsx`, `DashboardPage.tsx`, `CampaignAnalyticsSection.tsx`, `WorldMap.tsx`, `UserStatsTable.tsx`, `GroupStatsTable.tsx` |
| V14-04 | «Кампании»: результативность из `compare-campaigns`; карточка кампании: меню «Ещё», серверные участники, «Показать ещё» в событиях, русские статусы, сводка доставок | `CampaignsPage.tsx`, `CampaignDetailPage.tsx` |
| V14-05 | Сотрудники/аудит/интеграции: действия по вкладкам, сворачиваемая и листаемая лента, детали аудита и фильтр дат, отчёт по журналу (audit:read, маска IP), история sync/ошибки вебхуков | `EmployeesPage.tsx`, `EmployeeDetailPage.tsx`, `AuditLogPage.tsx`, `IntegrationsTab.tsx`, `report-data.service.ts`, `report-jobs.controller.ts` |

## Не реализовано в v1.x (честно)

SAML 2.0 (DROP, ADR-0009), fingerprint браузера и WYSIWYG-редакторы (DROP, ADR-0010), шаблонизация содержимого вложений и шифрованные ZIP с паролем (DROP, D-19), макросы дат `{{dmy}}`/`{{mdy}}`, XLSX-импорт сотрудников (D-26), маршруты `domain+path_prefix` (D-07), playbooks, LMS/SCORM/Яндекс 360/надстройки (DROP), кастомный CSS/логотип/язык (D-29), внешние пользователи/шаблоны/заголовки (D-31…D-33), TLS-флаги/мультиSMTP-циклический выбор/события TRK-08 (D-34…D-36), Helm-чарт/HA (D-23), KMS/ротация ключей (D-22, v1.3).
