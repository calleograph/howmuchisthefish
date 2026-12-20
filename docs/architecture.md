# Архитектура HowMuchIsTheFish v1.2

Основано на разведке StopPhish (`stopfish-recon/01`, `12`) и аудите текущего продукта (`current-state.md`). Решения зафиксированы в `docs/adr/`.

## 1. Контекст (C4 Level 1)

```mermaid
flowchart LR
  Admin[Администратор / Оператор / Аудитор] -->|HTTPS, браузер| HMF[HowMuchIsTheFish]
  Target[Сотрудник-получатель] -->|письмо: лендинг, пиксель, редирект, обучение| HMF
  HMF -->|SMTP over TLS 587/465| Relay[Корпоративный SMTP-релей]
  HMF -->|HTTPS, TXT-проверка| DNS[DNS домена]
  HMF <-->|OIDC Authorization Code + PKCE| IdP[Корпоративный IdP]
  HMF -->|LDAPS / HTTPS OData| Dir[LDAP/AD или OData-каталог]
  HMF -->|HTTPS POST + HMAC| WH[Внешние вебхук-получатели]
  HMF -->|HTTPS + Bearer hmf_...| API[Внешние API-клиенты]
```

## 2. Контейнеры (C4 Level 2)

```mermaid
flowchart TB
  subgraph Host["Сервер организации (Docker Compose)"]
    Caddy[Caddy / внешний reverse-proxy<br/>TLS, ACME on-demand]
    FE[frontend<br/>nginx + React SPA]
    BE[backend<br/>NestJS modular monolith<br/>REST API + worker pg-boss + scheduler]
    PG[(PostgreSQL 16<br/>данные, очередь pg-boss)]
    SCR[screenshot-service<br/>Playwright/Chromium<br/>profile screenshots]
    ST[(storage volume<br/>отчёты, скриншоты, ассеты)]
  end
  Mailpit[Mailpit — только dev/test]
  Admin --> Caddy --> FE
  Caddy -->|/api, /lp, /t, /q, /warning, /health, /metrics, /internal/tls-ask| BE
  Caddy -->|/api/docs| BE
  BE --> PG
  BE --> ST
  BE -->|/clone, /screenshot с X-Internal-Token| SCR
  BE -->|SMTP TLS| Relay
  BE -. dev .-> Mailpit
  FE -->|same-origin /api| BE
```

- **Нет Redis и NATS**: очередь — pg-boss в PostgreSQL (ADR-0001), сессии, throttle логина (`login_attempts`) и rate limit трекинга (`campaign_events`) — PostgreSQL; in-memory осталось только локальное окно per-SMTP throttling в worker. Это сознательное упрощение относительно StopPhish (Redis + NATS + 6 микросервисов) для одной организации.
- **frontend** отдаёт SPA и проксирует `/api`, `/lp/`, `/t/`, `/q/`, `/warning/`, `/health`, `/metrics` на backend; статические страницы `/lp/*` не находятся на одном origin с админ-сессией в localStorage (access-токен хранится только в памяти, ADR-0002), а CSP `sandbox` дополнительно изолирует пользовательский HTML.
- **screenshot-service** опционален, изолирован (отдельная сеть, лимиты ресурсов, `read_only`/`cap_drop`), требует обязательный `X-Internal-Token` (fail-closed при пустом токене), проверяет URL (SSRF) и TLS; `--no-sandbox` только явным `CHROMIUM_NO_SANDBOX=true` (ADR-0018). Автобэкап — systemd-таймер хоста (`backup.sh --keep 14`) с ключом `/var/lib/howmuchisthefish/backup.key`, `verify-backup.sh` и опциональным `BACKUP_OFFSITE_CMD` (V12-08).

## 3. Компоненты backend (C4 Level 3)

```mermaid
flowchart LR
  subgraph API["HTTP слой"]
    AuthC[auth: login/refresh/TOTP/OIDC/reset]
    UsersC[users, employees, groups, custom-fields, sync]
    CampC[campaigns, follow-up, delivery, blocklist]
    ContentC[templates, pages, domains, training]
    TrackC["/t/*, /lp/*, /q/*, /warning/* (публичные)"]
    ReportsC[reports, report-jobs (CSV/XLSX/PDF), analytics]
    IntegC[api-tokens, webhooks, settings, audit-logs]
    OpsC[health, metrics, maintenance, update]
  end
  subgraph Core["Общие сервисы"]
    Guard["JwtAuthGuard → PermissionsGuard<br/>deny-by-default"]
    Audit[AuditInterceptor → audit_logs]
    Crypto[CryptoService:<br/>AES-256-GCM + HKDF]
    Signer[TrackingSigner: HMAC-токены]
    Sched[CampaignScheduler<br/>30 c: scheduled, follow-up, retention]
    Queue[pg-boss: campaign-send-email, webhook-deliver, campaign-post-notify]
  end
  AuthC --> Guard
  UsersC --> Guard
  CampC --> Guard
  ContentC --> Guard
  ReportsC --> Guard
  IntegC --> Guard
  CampC --> Queue
  Sched --> CampC
  IntegC --> Queue
  CampC --> Crypto
  AuthC --> Crypto
  TrackC --> Signer
  API --> Audit
```

### Модули (`backend/src/modules/`)

| Модуль | Ответственность |
|---|---|
| `auth` | Логин, сессии/refresh, TOTP, OIDC, сброс/смена пароля, guards, decorators, права, signer |
| `users` | Администраторы (CRUD, роли, сброс пароля/TOTP) |
| `employees`, `groups`, `custom-fields`, `sync` | Сотрудники-цели, дерево групп, доп. поля, CSV/LDAP/OData синхронизация, `SyncRun` |
| `campaigns` | CRUD, FSM, планировщик, аудитория/исключения, post-actions, follow-up, blocklist, воронка |
| `mailer` | Очереди pg-boss (`campaign-send-email`, `campaign-post-notify`), рендер письма, переписывание ссылок на `/t/redirect`, `EmailDispatch`/`EmailDispatchAttempt`/`EmailDispatchRetryRequest`, терминальные статусы, sweeper `SENDING→UNCERTAIN`, failover, блок-лист, вебхуки-события |
| `events` | Подписанные публичные маршруты `/t/*`, дедупликация, захват форм, nonce, redirect, reveal |
| `pages`, `domains`, `templates`, `training` | Учебные страницы (токен `/lp/:slug`, дубль с ассетами, `replace-archive`, архив/восстановление), домены/TLS-ask, MJML-шаблоны, обучающие страницы `/q/:token` |
| `smtp` | SMTP-профили, TLS, тест, шифрование пароля |
| `integrations` | API-токены, вебхуки (endpoint/delivery, HMAC), настройки системы |
| `audit` | Чтение/экспорт аудита, retention |
| `analytics`, `reports`, `report-jobs` | Аналитика периода/групп/сотрудников и методика, отчёты CSV/XLSX/PDF (единый CSV guard), история, `exportStats` |
| `admin` | Обслуживание/retention (включая `EmailDispatch`, файлы `ReportJob`, `LoginAttempt`, `EmployeeHistory`, `SyncRun`), обновление (root-helper), config-registry |
| `health` | `/health` (HTTP 503 при degraded: БД/очередь), `/metrics` |

Общие модули: `common/outbound-url.ts` (SSRF-guard OData/вебхуков + allowlist `INTEGRATIONS_ALLOWED_HOSTS`, V12-09), `common/csv.ts` (единое экранирование формул во всех CSV/XLSX-экспортерах).

### Поток запроса

1. `ThrottlerGuard` (общий лимит) → `JwtAuthGuard` (JWT в памяти SPA или API-токен `hmf_...`; для JWT проверяется активная сессия и актуальная роль в БД) → `PermissionsGuard` (требует явное `@Permissions(...)`/`@Roles(...)`/`@Authenticated()`; иначе 403 — fail-closed).
2. `ValidationPipe` (whitelist, forbidNonWhitelisted), `AuditInterceptor` пишет мутации в `audit_logs` (без тел запросов и секретов).
3. Публичные маршруты помечены `@Public()`: `/health`, `/metrics`, `/auth/login|refresh|...`, `/t/*`, `/lp/*`, `/q/*`, `/warning/*`, `/internal/tls-ask`, `/auth/methods`, `/settings/public`. `/warning/*` и `/internal/tls-ask` исключены из глобального префикса `/api` в `main.ts` и в экспорте OpenAPI.

## 4. Модель данных

ER-диаграмма и инварианты — в `docs/domain-model.md`. Кратко: `User/Session/ApiToken/AuditLog` (доступ), `Employee/Group/CustomFieldDef/SyncSource/SyncRun/BlocklistEntry` (люди), `Campaign/CampaignTarget/EmailDispatch/CampaignEvent/CapturedCredential/FollowUpRule` (кампании), `MailTemplate/LandingPage/Domain/SmtpConfig/TrainingCourse` (контент), `WebhookEndpoint/WebhookDelivery/ReportJob/Setting` (интеграции и сервис).

## 5. Ключевые сценарии (sequence)

### 5.1 Вход, TOTP, ротация refresh

```mermaid
sequenceDiagram
  participant B as Браузер (SPA)
  participant A as AuthController/AuthService
  participant DB as PostgreSQL
  B->>A: POST /api/auth/login {email,password,totp?}
  A->>DB: User + bcrypt + (TOTP если включён)
  alt TOTP включён, код не передан/неверен
    A-->>B: 401 TOTP_REQUIRED / TOTP_INVALID
  end
  A->>DB: Session(refreshHash, expiresAt)
  A-->>B: accessToken (15 мин, sid) + Set-Cookie hmf_refresh (HttpOnly, SameSite=Lax, Path=/api/auth)
  B->>A: POST /api/auth/refresh (cookie)
  A->>DB: Session по hash; если совпал previousHash → revoke(reuse_detected)
  A->>DB: ротация hash, version+1
  A-->>B: новый accessToken + новая cookie
```

Access-токен хранится только в памяти SPA (`frontend/src/lib/api.ts`), не в `localStorage`. При 401 интерцептор вызывает `/auth/refresh` и повторяет запрос.

### 5.2 Кампания: запуск → доставка → трекинг → форма

```mermaid
sequenceDiagram
  participant Op as Оператор
  participant C as CampaignsService
  participant Q as pg-boss
  participant W as MailerQueueService
  participant S as SMTP
  participant T as Сотрудник
  participant P as PublicPages/Tracking
  participant DB as PostgreSQL
  Op->>C: POST /campaigns/:id/start
  C->>DB: EmailDispatch(PENDING) для каждой цели (кроме blocklist)
  C->>Q: send(job, singletonKey, startAfter по sendRateLimit)
  C->>DB: Campaign RUNNING, startedAt
  Q->>W: job(campaignId,targetId)
  W->>DB: статус RUNNING? dispatch SENDING, attemptCount+1
  W->>S: sendMail (TLS, тема/HTML с подписанными URL)
  S-->>W: accepted
  W->>S: HTML-ссылки http(s) → /t/redirect (link-rewriter, кроме /t/*, mailto:, tel:, #, cid:)
  W->>DB: dispatch SENT, CampaignEvent EMAIL_SENT (идемпотентно)
  T->>P: GET /t/pixel.gif?token=t1.<raw>.<sig>
  P->>P: HMAC verify → target lookup → дедупликация
  P->>DB: EMAIL_OPENED (если первое)
  T->>P: GET /lp/:slug?token=t1... → проверка токена/привязки к pageId → HTML + JS (submit nonce); без/чужой токен → 404
  T->>P: GET /t/redirect?token=...&to=...&sig=... (ссылки письма переписаны) → 302 + LINK_CLICKED
  T->>P: POST /t/event (link_clicked) / POST /t/credential (form)
  P->>DB: LINK_CLICKED / FORM_SUBMITTED (dedup) + implicit EMAIL_OPENED, CapturedCredential (если opt-in)
  P->>DB: postActions: blocklist/tag
  P-->>T: redirectUrl (redirect/training) по postActions
```

### 5.3 Follow-up и планировщик

```mermaid
sequenceDiagram
  participant Sch as CampaignScheduler (30 c)
  participant DB as PostgreSQL
  participant C as CampaignsService
  participant Q as pg-boss
  loop каждый тик
    Sch->>DB: SCHEDULED && scheduledAt <= now()
    Sch->>C: start(id)
    Sch->>DB: FollowUpRule PENDING && runAt <= now()
    Sch->>C: materializeRule(rule)
    C->>DB: дочерняя кампания + цели по событиям родителя
    C->>DB: rule DONE / FAILED
    C->>Q: если autoStart — старт дочерней кампании
    Sch->>DB: retention-очистка раз в час
  end
```

### 5.4 Публичный submit формы

```mermaid
sequenceDiagram
  participant T as Браузер сотрудника
  participant J as JS на /lp/:slug
  participant A as TrackingController
  participant E as EventsService
  T->>J: submit формы
  J->>J: preventDefault, собрать поля (только если capturesCredentials)
  J->>A: POST /t/credential {token:t1..., nonce, fields?}
  A->>E: verify HMAC token + nonce (подпись, exp, jti не использован)
  A->>E: rate limit по токену/IP; дедупликация FORM_SUBMITTED (30 c)
  E->>E: HMAC valueHash, AES-256-GCM valueEnc (если захват включён)
  E->>E: postActions (redirect / training / warning / blocklist / tag)
  E-->>J: {recorded, redirectUrl?}
  J->>T: location = redirectUrl (если есть)
```

## 6. Безопасность (сводно)

- **Секреты**: только env/Secret; `APP_MASTER_KEY` и `JWT_SECRET` обязательны в production; `CREDENTIAL_ENCRYPTION_KEY` опционален (без него захват значений форм недоступен, остальная система работает; `compose.yml` допускает пустое значение); секреты в БД шифруются AES-256-GCM (HKDF-подключи по назначению). `SCREENSHOT_INTERNAL_TOKEN` обязателен при профиле screenshots (`:?` в compose, fail-closed в сервисе). В репозитории секретов нет; `compose` требует `:?` для обязательных; `.env` в `.gitignore`. Смена ключей без перешифровки делает данные нечитаемыми (D-22, `OPERATIONS.md §6`).
- **Пароли**: bcrypt 12; политика ≥10 символов; сброс — одноразовая ссылка (хэш токена, TTL 1 ч); пароли никогда не возвращаются в ответах API.
- **Сессии**: refresh-cookie HttpOnly/SameSite=Lax/Secure (в production), Path `/api/auth`; ротация и reuse-detection; отзыв при смене пароля/роли/TOTP/деактивации.
- **TOTP**: секрет шифруется; проверка ±1 шаг 30 с; обязательность для ADMIN — `REQUIRE_MFA_FOR_ADMINS` (production по умолчанию `true`, если явно не `false`).
- **RBAC**: deny-by-default; `@Public()` только для явно публичных маршрутов; права на уровне действий; API-токены со scopes; аудит всех мутаций, входов, экспортов, раскрытий.
- **Захват форм**: opt-in на страницу; значения не покидают браузер для обычных страниц; при включённом захвате — шифрование отдельным ключом, HMAC-хэш, раскрытие по праву `secrets:reveal` с аудитом, `Cache-Control: no-store`, retention 30 дней.
- **Трекер**: все публичные URL подписаны HMAC (`t1.<token>.<sig>`), redirect проверяет подпись до записи, дедупликация, одноразовый nonce в формах, строгие лимиты.
- **SMTP**: TLS обязателен (465 implicit / STARTTLS с `requireTLS`), `rejectUnauthorized: true`; профиль с `secure=false` не принимается API (кроме dev-исключения `SMTP_ALLOW_INSECURE=true` для Mailpit).
- **Контент**: `/lp/:slug` отдаётся только по валидному подписанному токену цели, привязанной к странице кампании (иначе 404), с CSP `sandbox allow-scripts allow-forms allow-popups`; ассеты `/lp/:slug/assets/*` и `/lp/:slug/*path` — по slug с проверкой Host; граббер проверяет URL (SSRF, только публичные адреса, http/https) и TLS, требует `X-Internal-Token` (fail-closed), ограничен лимитами/сетью; `CHROMIUM_NO_SANDBOX` по умолчанию `false`.
- **CORS**: по умолчанию same-origin; список origins — только через `CORS_ALLOWED_ORIGINS`; credentials не отражаются произвольно.
- **Сеть**: PostgreSQL не публикуется на хост; backend/frontend — только через reverse-proxy; в K8s (если используется) приложение не требует cluster-admin (нет Kubernetes API-интеграции).
- **Наблюдаемость**: `/health` (проверка БД и очереди, без версии; HTTP 503 при `degraded`), `/metrics` (Prometheus-текст, опционально защищён `METRICS_TOKEN`), pino JSON с redact секретов, `audit_logs`, retention, graceful shutdown (`enableShutdownHooks` + `stop_grace_period: 30s`).

## 7. Развёртывание

- **Локально**: корневой `docker-compose.yml` (Postgres, backend с `prisma migrate deploy` + demo seed, frontend, Mailpit, screenshot-service, Caddy опционально).
- **Production**: `deployment/compose.yml` + `compose.caddy.yml` (авто-HTTPS Caddy on-demand через `/internal/tls-ask`) или `compose.external-proxy.yml`; `scripts/install.sh`. Бэкапы: systemd-таймер `howmuchisthefish-backup.timer` (03:15, `--keep 14`), ключ `/var/lib/howmuchisthefish/backup.key`, `scripts/backup.sh`/`restore.sh`/`verify-backup.sh`, опциональный `BACKUP_OFFSITE_CMD`; обновление через root-helper; retention выполняется планировщиком раз в час.
- **Kubernetes**: не входит в v1 (ADR-0001); контейнеры stateless относительно тома storage, БД внешняя/StatefulSet — миграция возможна без изменения кода.

## 9. Модули и потоки v1.1

- **GeoipModule** (глобальный) — offline Reader DB-IP Lite `.mmdb`; `EventsService` обогащает `CampaignEvent` гео-полями; `TRUST_PROXY` регулирует `req.ip`.
- **EventsModule/TimelineController** — лента активности участника/сотрудника (`/campaigns/:campaignId/participants/:targetId/timeline`, `/employees/:id/timeline`, `/review`, `/export`); маскирование IP/координат по `secrets:reveal`; `WARNING_VIEWED`, `NOTIFICATION_SENT` в `CampaignEventType`.
- **WarningsModule** — CRUD `/api/warning-templates` и публичный `GET /warning/:token` (серверный HTML, CSP без скриптов, шаблон + URL курса, запись `WARNING_VIEWED`). `EventsService.applyPostActions` по умолчанию для `form_submitted` возвращает `/warning/:token`; post-action `warning` (ADR-0014).
- **AnalyticsModule** — агрегации `/api/analytics/overview` и `/api/analytics/campaigns/:id` (стадии, воронка, подразделения, гео-точки, попавшиеся), in-memory TTL-кэш 30 с. Frontend: `DonutChart` (Recharts), `WorldMap` (offline SVG world-atlas/d3-geo), `CampaignAnalyticsSection` и блок на `DashboardPage`.
- **Post-campaign notifications** — очередь pg-boss `campaign-post-notify` в `MailerQueueService`: при `finish` (если `postCampaignNotify`) и по `POST /api/campaigns/:id/notifications` ставит письма целям по аудитории (`SUBMITTED`/`CLICKED`), SMTP-профиль кампании с TLS/throttling, шаблон `postCampaignNotification`, `NOTIFICATION_SENT` + аудит, идемпотентность по `CampaignTarget.notifiedAt` (ADR-0015).
- **PDF-отчёты** — `ReportTable.charts` рисуются PDFKit в `serializePdf` (векторные диаграммы); отчёт `analytics` содержит действия/подразделения и диаграммы.
- **Прокси** — nginx/Caddy/vite проксируют `/warning/` на backend наряду с `/lp/`, `/t/`, `/q/`.


## 10. Модули и потоки v1.2

- **Доставка (V12-02, ADR-0016):** `EmailDispatch` хранит терминальный статус (`SENT/SKIPPED/FAILED/UNCERTAIN`); `EmailDispatchAttempt` — историю попыток; `EmailDispatchRetryRequest` — идемпотентность пакетного retry по `requestId`. pg-boss `retryLimit = RETRY_LIMIT - 1`, worker не переотправляет терминальные статусы и проверяет `attemptCount`. Sweeper в `CampaignSchedulerService` (`reconcileStaleDispatches`) переводит зависшие `SENDING` старше порога в `UNCERTAIN` с записью в историю/аудит. Ручная сверка `sent` (`POST /campaigns/:id/dispatches/:dispatchId/reconcile`) требует комментарий, не дублирует `EMAIL_SENT`, пишет аудит. UI кампании: фильтр по state, поиск, пагинация, массовый retry, диалог сверки.
- **Трекинг ссылок (V12-01, ADR-0017):** `mailer/link-rewriter.ts` после подстановки переменных переписывает абсолютные `http(s)`-ссылки HTML-письма на подписанный `/t/redirect` (исключения `/t/*`, `/api/tracker*`, `mailto:`, `tel:`, `#`, `cid:`, относительные/битые). `EventsService` добавляет implicit `EMAIL_OPENED` при клике/форме (однократно, с дедупликацией).
- **Доступ к `/lp/:slug` (V12-05, ADR-0019):** `PublicPagesController.serve` требует валидный подписанный токен и `target.campaign.pageId === page.id`; иначе 404. Ассеты `/:slug/assets/:filename` и `/:slug/*path` отдаются по slug с проверкой `Host` и выходом за каталог.
- **Кампании, сотрудники, страницы (V12-03/V12-04/V12-06):** редактирование `DRAFT` в UI, `POST /:id/draft` (`SCHEDULED→DRAFT`, аудит), дублирование `POST /:id/duplicate`, тестовая отправка UI/API с `campaignId`, `@IsEmail`, throttle и аудитом `campaign.test_mail_sent`; ручной CRUD сотрудников в UI (реактивация, customFields, история), hard DELETE сотрудников не добавляется; дубль страницы с ассетами, `POST /pages/:id/replace-archive` (staging → backup → swap → очистка старых ассетов, откат при ошибке), архив/восстановление, `DELETE /pages/:id` только для неиспользуемых (иначе 409).
- **Скрапер (V12-07, ADR-0018):** обязательный `INTERNAL_TOKEN` (fail-closed), `SCREENSHOT_INTERNAL_TOKEN:?` в production compose, генерация в `install.sh`/проверка в `preflight.sh`, лимиты `mem_limit/cpus/pids_limit/shm_size`, `read_only`+tmpfs, `cap_drop: ALL`, отдельная сеть `screenshots`; `CHROMIUM_NO_SANDBOX` opt-in; аудит `clone.preview` с URL/актором.
- **Бэкапы и надёжность (V12-08/V12-10):** systemd unit/таймер автобэкапа, `backup.sh` (`--password-file`, `--keep`, `BACKUP_OFFSITE_CMD`, путь архива в `$BACKUP_FILE`/`$1`), `verify-backup.sh` (расшифровка, `tar -tzf`, manifest/версия, `pg_restore --list`), единый ключ `/var/lib/howmuchisthefish/backup.key` в root-helper/`apply_update.sh`/`restore.sh`; `app.enableShutdownHooks()` + `stop_grace_period: 30s`; `/health` 503 при ошибке БД/очереди; retention расширен на `EmailDispatch`, файлы `ReportJob`, `LoginAttempt`, `EmployeeHistory`, `SyncRun`.
- **SSRF/CSV (V12-09):** `common/outbound-url.ts` проверяет OData `config.url` и каждый `@odata.nextLink`, URL вебхуков при создании/обновлении и перед доставкой (`redirect: 'manual'`, проверка каждого `Location`, максимум 4 хопа); запрещены private/loopback/link-local/CGNAT/metadata/localhost, разрешён точный allowlist `INTEGRATIONS_ALLOWED_HOSTS` по hostname. `common/csv.ts` (`csvCell`) экранирует `= + - @`, таб, CR/LF и ведущие пробелы во всех экспортерах; GET-экспорты пишут доменный аудит (`export.campaign_events`, `export.campaign_users`, `export.employees`).
- **Аналитика (V12-11):** период `from/to` в `/api/analytics/overview`, `/api/reports/*` и `exportStats` (`GET /api/campaigns/export/stats`, аудит экспорта); серверные срезы `/api/reports/group-stats` и `/api/reports/user-stats` с rate/долей/Δ к равному предыдущему периоду, поиск/сортировка/пагинация; расширенные метрики `sentSeries`, `responseTime` (медианы клика/жалобы), `repeatOffenders`, `coverage`; методика «Как считается» на UI; определения: инцидент = уникальная пара `target+campaign` с `LINK_CLICKED`/`FORM_SUBMITTED` в периоде, rate = цели с инцидентом / активные участники, Δ = равный предыдущий период, период по `CampaignEvent.createdAt` (UTC).
