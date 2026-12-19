# Доменная модель HowMuchIsTheFish

Источник: `stopfish-recon/05_data_model.md` (сущности, связи, enum'ы, триггеры StopPhish) и `10_tech_debt_security.md`; очищено и приведено к целевой модели v1. Актуальная реализация — `backend/prisma/schema.prisma` и миграции `backend/prisma/migrations/`.

## 1. Принципы

- **PostgreSQL 16**, Prisma ORM, UUID v4 в качестве PK, все временные метки — `timestamptz` (Prisma `DateTime`, UTC).
- **Сотрудник (`Employee`) и администратор (`User`) — разные сущности.** В StopPhish это была одна таблица `users` с ролями `student/super/...`; разделение исключает вход сотрудников в админку и смешение PII с учётными записями (источник: `05 §4.1`).
- **RBAC fail-closed**: роль пользователя (`ADMIN`, `OPERATOR`, `VIEWER`, `AUDITOR`) определяет набор прав на уровне действий; права проверяются guard'ом на каждом маршруте. API-токены несут собственные scopes.
- **Секреты только в зашифрованном виде**: пароли SMTP, секреты вебхуков, пароли LDAP/OData, TOTP-секреты шифруются `APP_MASTER_KEY` (AES-256-GCM, ключ через HKDF); захваченные значения форм — отдельным `CREDENTIAL_ENCRYPTION_KEY`. В БД и логах открытых секретов нет.
- **Единая модель аудитории**: цели кампании (`CampaignTarget`) — материализованный снимок получателей, собранный из сотрудников/групп/сегментов/случайной выборки с исключениями и чёрным списком.
- **Один конвейер доставки**: `EmailDispatch` (состояние на получателя) + pg-boss задачи; события трекинга пишутся идемпотентно.
- **Аудит — единая таблица** `audit_logs` (вместо `log_records` + файлов аудита StopPhish).
- **Retention**: события/аудит/захваченные значения/сессии/nonce чистятся по расписанию (настраиваемые дни, по умолчанию 30 дней для захваченных значений и 365 для аудита).

## 2. Перечисления (enum)

| Enum | Значения | Назначение |
|---|---|---|
| `Role` | `ADMIN`, `OPERATOR`, `VIEWER`, `AUDITOR` | Роли пользователей админки (было `super/admin/observer/lms_admin/student` + `EDITOR` в v0.4) |
| `CampaignStatus` | `DRAFT`, `SCHEDULED`, `RUNNING`, `PAUSED`, `FINISHED`, `FAILED` | Жизненный цикл кампании |
| `CampaignEventType` | `EMAIL_SENT`, `EMAIL_OPENED`, `LINK_CLICKED`, `FORM_SUBMITTED`, `REPORTED_PHISHING`, `COURSE_VIEWED` | События трекинга |
| `DispatchState` | `PENDING`, `QUEUED`, `SENDING`, `SENT`, `SKIPPED`, `FAILED`, `UNCERTAIN` | Состояние доставки письма получателю |
| `DeliveryOutcome` | `ACCEPTED`, `NOT_ACCEPTED`, `UNKNOWN`, `SKIPPED` | Классификация исхода SMTP-попытки |
| `FollowUpAudience` | `COMPROMISED`, `NON_OPENERS`, `ALL` | Аудитория follow-up |
| `FollowUpStatus` | `PENDING`, `DONE`, `CANCELLED`, `FAILED` | Состояние правила follow-up |
| `TrainingType` | `LINK`, `ATTACHMENT`, `ARCHIVE`, `CREDENTIAL` | Тип обучающей страницы («квантовый курс») |
| `SyncSourceType` | `LDAP`, `ODATA` | Тип источника синхронизации сотрудников |
| `SyncRunStatus` | `SUCCESS`, `PARTIAL`, `FAILED` | Итог запуска синхронизации |
| `CustomFieldType` | `STRING`, `NUMBER`, `BOOLEAN`, `ENUM` | Тип пользовательского поля сотрудника |
| `SegmentCondition` | `EMAIL_OPENED`, `LINK_CLICKED`, `FORM_SUBMITTED`, `NOT_OPENED` | Условие сегмента по прошлой кампании |
| `DomainVerificationStatus` | `PENDING`, `VERIFIED`, `FAILED` | Статус TXT-верификации домена |

## 3. Сущности

### 3.1 Доступ и аудит

**`User`** (`users`) — администратор/аналитик.
Поля: `id`, `email` (unique), `passwordHash?` (bcrypt 12; null при входе только через OIDC), `firstName`, `lastName`, `role` (`VIEWER` по умолчанию), `mfaEnabled` (bool), `mfaSecret?` (TOTP-секрет, шифруется), `isActive`, `lastLoginAt?`, `createdAt`, `updatedAt`.
Связи: `sessions[]`, `passwordResetTokens[]`, `auditLogs[]`.

**`Session`** (`sessions`) — refresh-сессия.
Поля: `id`, `userId` (FK → User, CASCADE), `refreshTokenHash` (unique, sha256), `previousTokenHash?`, `rotatedAt?`, `version` (int), `expiresAt`, `revokedAt?`, `revokedReason?`, `ip?`, `userAgent?`, `createdAt`, `lastUsedAt`. Индекс `userId`.
Правило: при предъявлении токена, совпадающего с `previousTokenHash`, сессия отзывается (`reuse_detected`); при смене пароля/роли/деактивации/сбросе TOTP все сессии пользователя отзываются.

**`PasswordResetToken`** (`password_reset_tokens`) — одноразовая ссылка сброса пароля.
Поля: `id`, `userId` (FK CASCADE), `tokenHash` (unique, sha256), `expiresAt`, `usedAt?`, `createdBy?` (userId администратора или null для self-service), `createdAt`.

**`ApiToken`** (`api_tokens`) — машинный токен.
Поля: `id`, `name`, `prefix` (unique, отображаемая часть), `tokenHash` (unique, sha256), `scopes` (`String[]`, значения из матрицы прав), `createdBy?`, `expiresAt?`, `lastUsedAt?`, `revokedAt?`, `createdAt`.

**`AuditLog`** (`audit_logs`) — журнал действий.
Поля: `id`, `userId?` (FK → User, SET NULL при удалении), `action` (например `http:POST /api/campaigns`, `auth.login`, `export.audit`), `entityType`, `entityId?`, `metadata` (Json, без секретов), `ipAddress?`, `createdAt`. Индексы: `createdAt`, `userId`, `action`.

### 3.2 Сотрудники, группы, синхронизация

**`Employee`** (`employees`) — сотрудник-цель.
Поля: `id`, `email` (unique), `firstName`, `lastName`, `department?`, `position?`, `customFields` (Json, ключи из `CustomFieldDef`), `isActive`, `source` (`manual|csv|ldap|odata`), `sourceId?`, `tags` (`String[]`), `importedAt`, `updatedAt`. Индекс `(source, sourceId)`.
Связи: `groups[]` (через `EmployeeGroup`), `targets[]`, `history[]`.

**`CustomFieldDef`** (`custom_field_defs`) — описание дополнительного поля (`key` unique, `label`, `type`, `options?`, `defaultValue?`).

**`EmployeeHistory`** (`employee_history`) — история изменений сотрудника (`employeeId` FK CASCADE, `changedBy?`, `changeType`, `diff`, `createdAt`).

**`Group`** (`groups`) — иерархическая группа.
Поля: `id`, `name` (unique), `description?`, `parentGroupId?` (самоссылка, SET NULL), `source`, `sourceId?`, `createdAt`, `updatedAt`. Циклы запрещены в сервисе (`groups.service.ts`). Транзитивное членство вычисляется рекурсивно (BFS/CTE в коде).

**`EmployeeGroup`** (`employee_groups`) — M2M `(employeeId, groupId)`, оба FK CASCADE.

**`SyncSource`** (`sync_sources`) — источник синхронизации сотрудников.
Поля: `id`, `name`, `type` (`LDAP|ODATA`), `config` (Json: URL/база/фильтры/маппинг полей; без секретов), `secretEnc?` (зашифрованный пароль/токен), `isActive`, `lastRunAt?`, `lastStatus?`, `lastError?`, `createdAt`, `updatedAt`.
Несекретные ключи `config`: для LDAP — `url`, `baseDn`, `userFilter`, `emailAttribute`, `firstNameAttribute`, `lastNameAttribute`, `departmentAttribute`, `positionAttribute`, `groupAttribute`, `bindDn`; для OData — `url`, `emailField`, `firstNameField`, `lastNameField`, `departmentField`, `positionField`, `groupField`. Секрет: `password` (LDAP bind) или `token` (OData Bearer).

**`SyncRun`** (`sync_runs`) — журнал запусков синхронизации.
Поля: `id`, `sourceId` (FK CASCADE), `status`, `stats` (Json: `created`, `updated`, `groupsCreated`, `total`, `errors[]`), `startedAt`, `finishedAt?`.

**`BlocklistEntry`** (`blocklist_entries`) — чёрный список получателей.
Поля: `id`, `email` (unique, lower-case), `reason?`, `createdBy?`, `createdAt`.

### 3.3 Контент и инфраструктура кампаний

**`MailTemplate`** (`mail_templates`) — почтовый шаблон.
Поля: `id`, `name`, `subject`, `mjmlSource`, `htmlCache`, `variables` (Json), `isArchived`, `createdAt`, `updatedAt`.

**`LandingPage`** (`landing_pages`) — учебная страница.
Поля: `id`, `name`, `slug` (unique, публичный путь `/lp/{slug}`), `htmlSource`, `formEnabled`, `capturesCredentials` (opt-in захват значений, по умолчанию false), `screenshotPath?`, `sourceUrl?`, `domainId?` (FK → Domain), `isArchived`, `createdAt`, `updatedAt`.

**`Domain`** (`domains`) — домен для публикации страниц.
Поля: `id`, `hostname` (unique), `verificationToken`, `verificationStatus`, `lastCheckedAt?`, `lastCheckError?`, `createdAt`, `updatedAt`. TLS выпускается Caddy on-demand после проверки домена (внешний прокси / `internal/tls-ask`).

**`SmtpConfig`** (`smtp_configs`) — SMTP-подключение.
Поля: `id`, `name`, `host`, `port`, `secure` (TLS/STARTTLS; `true` по умолчанию; без TLS отправка запрещена), `username?`, `passwordEnc?`, `fromAddress`, `isDefault`, `lastTestAt?`, `lastTestOk?`, `createdAt`, `updatedAt`.

**`TrainingCourse`** (`training_courses`) — обучающая страница (упрощённый «квантовый курс»).
Поля: `id`, `name`, `type`, `title`, `bodyHtml`, `isDefault`, `createdAt`, `updatedAt`.
Связь: `campaigns[]`.

### 3.4 Кампании, доставка, события

**`Campaign`** (`campaigns`).
Поля: `id`, `name`, `status` (`DRAFT`), `templateId` (FK RESTRICT), `pageId` (FK RESTRICT), `smtpConfigId` (FK RESTRICT), `trainingCourseId?` (FK SET NULL), `scheduledAt?`, `startedAt?`, `finishedAt?`, `archivedAt?`, `deletedAt?`, `sendRateLimit` (писем/мин, default 10), `allowedDomainsOverride` (Json?), `postActions` (Json, default `[]`), `createdAt`, `updatedAt`.
`postActions` — массив правил: `{trigger: "click"|"submit", type: "redirect"|"training"|"blocklist"|"tag", url?, courseId?, tag?}`.
Связи: `targets[]`, `events[]`, `dispatches[]` (через цели), `followUpRules[]` (родительские), `followUpChildOf?`.

**`CampaignTarget`** (`campaign_targets`) — снимок получателя.
Поля: `id`, `campaignId` (FK CASCADE), `employeeId?` (FK), `groupId?` (FK), `trackingToken` (unique, случайный UUID), `sourceKind` (`manual|group|segment|random`), `sourceCampaignId?`, `createdAt`.
Ограничения: `UNIQUE(campaignId, employeeId)`.
Связи: `events[]`, `dispatch?`.

**`EmailDispatch`** (`email_dispatches`) — durable-доставка на получателя.
Поля: `id`, `campaignId` (FK CASCADE), `targetId` (unique, FK CASCADE), `state` (`PENDING`), `outcome?`, `attemptCount` (0), `lastError?`, `messageId?`, `claimedAt?`, `sentAt?`, `createdAt`, `updatedAt`. Индекс `(campaignId, state)`.
Правила: создаётся при постановке кампании в очередь (`PENDING`), переходит `QUEUED → SENDING → SENT | SKIPPED | FAILED | UNCERTAIN`; при исчерпании 3 попыток — `FAILED`; ручной retry переводит `FAILED/UNCERTAIN` в `PENDING` и переставляет задачу; `SENT` не отправляется повторно.

**`FollowUpRule`** (`follow_up_rules`) — правило цепочки follow-up.
Поля: `id`, `parentCampaignId` (FK CASCADE), `audience`, `delayHours` (default 24), `contentMode` (`same|empty`), `autoStart` (bool), `status` (`PENDING`), `runAt`, `createdCampaignId?` (unique, FK SET NULL), `createdBy?`, `createdAt`, `executedAt?`, `lastError?`. Индекс `(status, runAt)`.
Правило создаёт дочернюю кампанию (DRAFT или SCHEDULED при `autoStart`), копируя шаблон/страницу/SMTP и набирая цели по событиям родительской кампании:
`COMPROMISED` — `LINK_CLICKED` или `FORM_SUBMITTED`; `NON_OPENERS` — есть `EMAIL_SENT` и нет `EMAIL_OPENED`; `ALL` — есть `EMAIL_SENT`.

**`CampaignEvent`** (`campaign_events`) — событие трекинга.
Поля: `id`, `campaignId` (FK CASCADE), `targetId` (FK CASCADE), `type`, `isSuspiciousAutomated` (bool), `userAgent?`, `ipAddress?`, `createdAt`.
Индексы: `(campaignId, type)`, `(campaignId, type, createdAt)`, `(targetId, type)`.
Дедупликация: `EMAIL_OPENED` и `LINK_CLICKED` — не более одного события на цель; `FORM_SUBMITTED` — не чаще одного в 30 секунд (в EventsService).

**`CapturedCredential`** (`captured_credentials`) — зашифрованное значение поля формы (только при `capturesCredentials=true`).
Поля: `id`, `eventId` (FK CASCADE), `fieldName`, `valueEnc` (AES-256-GCM отдельным ключом), `valueHash` (HMAC-SHA256 с серверным ключом — для дедупликации без расшифровки и без офлайн-перебора по дампу), `createdAt`. Индекс `eventId`.

**`UsedSubmitNonce`** (`used_submit_nonces`) — одноразовые nonce submit-token (защита от replay).
Поля: `jti` (PK), `expiresAt`, `createdAt`. Индекс `expiresAt`; чистка maintenance по TTL.

### 3.5 Отчёты, интеграции, настройки

**`ReportJob`** (`report_jobs`) — задача отчёта.
Поля: `id`, `type` (раздел), `format` (`csv|xlsx|pdf`), `filters` (Json), `status` (`pending|running|done|failed`), `filePath?`, `errorMessage?`, `requestedBy?`, `createdAt`, `finishedAt?`.

**`WebhookEndpoint`** (`webhook_endpoints`) — подписка на события.
Поля: `id`, `name`, `url`, `secretEnc` (HMAC-секрет, шифруется), `events` (`String[]`, `["*"]` — все, либо `campaign.started`, `campaign.finished`, `event.opened`, `event.clicked`, `event.submitted`, `event.reported`), `isActive`, `createdAt`, `updatedAt`.

**`WebhookDelivery`** (`webhook_deliveries`) — история доставки вебхуков.
Поля: `id`, `endpointId` (FK CASCADE), `event`, `payload` (Json), `status` (`pending|delivered|failed`), `attempts`, `lastStatusCode?`, `lastError?`, `createdAt`, `deliveredAt?`.

**`Setting`** (`settings`) — key/value настройки (Json).
Ключи: `branding` (`{title, primaryColor}`), `retention` (`{eventsDays, auditDays, credentialsDays}`), `security` (`{requireMfaForAdmins?}` — переопределяется env).

**`Backup`** (`backups`) — метаданные резервных копий (используется скриптами backup/restore).

## 4. ER-диаграмма

```mermaid
erDiagram
  USER ||--o{ SESSION : has
  USER ||--o{ PASSWORD_RESET_TOKEN : has
  USER ||--o{ AUDIT_LOG : initiates
  USER ||--o{ API_TOKEN : creates

  EMPLOYEE }o--o{ GROUP : member_of
  GROUP ||--o{ GROUP : parent_of
  EMPLOYEE ||--o{ EMPLOYEE_HISTORY : has
  SYNC_SOURCE ||--o{ SYNC_RUN : runs

  CAMPAIGN }o--|| MAIL_TEMPLATE : uses
  CAMPAIGN }o--|| LANDING_PAGE : targets_page
  CAMPAIGN }o--|| SMTP_CONFIG : sends_via
  CAMPAIGN }o--o| TRAINING_COURSE : educates_with
  CAMPAIGN ||--o{ CAMPAIGN_TARGET : snapshots
  EMPLOYEE ||--o{ CAMPAIGN_TARGET : receives
  CAMPAIGN_TARGET ||--o| EMAIL_DISPATCH : delivers
  CAMPAIGN_TARGET ||--o{ CAMPAIGN_EVENT : produces
  CAMPAIGN_EVENT ||--o{ CAPTURED_CREDENTIAL : may_capture
  CAMPAIGN ||--o{ FOLLOW_UP_RULE : parent_of
  FOLLOW_UP_RULE |o--o| CAMPAIGN : creates

  LANDING_PAGE }o--o| DOMAIN : published_on
  BLOCKLIST_ENTRY }o--o{ CAMPAIGN_TARGET : excluded_from

  WEBHOOK_ENDPOINT ||--o{ WEBHOOK_DELIVERY : delivers
  REPORT_JOB }o--|| USER : requested_by
```

## 5. Ключевые инварианты и триггеры

| Правило | Где реализовано |
|---|---|
| Переходы статусов кампании только по FSM (`DRAFT→SCHEDULED/RUNNING`, `SCHEDULED→RUNNING/DRAFT`, `RUNNING→PAUSED/FINISHED/FAILED`, `PAUSED→RUNNING/FINISHED`, `FAILED→DRAFT`); архив и мягкое удаление — только для `FINISHED` | `campaign-state-machine.ts`, `campaigns.service.ts` |
| Кампания стартует только при наличии целей; письма не отправляются для `PAUSED`/`FINISHED`/`DRAFT`/архивных/удалённых кампаний | `mailer-queue.service.ts`, `campaigns.service.ts` |
| Заблокированные адреса исключаются при наборе целей и повторно перед отправкой (`SKIPPED`) | `campaigns.service.ts`, `mailer-queue.service.ts` |
| `EMAIL_SENT` пишется идемпотентно (не более одного на цель), только после успешной отправки | `mailer-queue.service.ts`, `EventsService` |
| Публичные трекинг-маршруты принимают только подписанный токен `t1.<token>.<hmac>`; события пишутся только после проверки подписи | `TrackingSigner`, `TrackingController` |
| `EMAIL_OPENED` и `LINK_CLICKED` дедуплицируются на цель; `FORM_SUBMITTED` — окно 30 с | `EventsService` |
| Захваченные значения формы сохраняются только при `LandingPage.capturesCredentials=true`; расшифровка — по праву `secrets:reveal` с записью в `audit_logs`; экспорт значений исключён | `EventsService`, `EventsController` |
| Смена/сброс пароля, смена роли, деактивация, сброс TOTP отзывают все сессии пользователя | `AuthService`, `UsersService` |
| При удалении пользователя-администратора его `audit_logs.userId` обнуляется (SET NULL), записи аудита сохраняются | схема БД |
| Чистка по retention: захваченные значения (30 дн.), события старше `eventsDays` (365 дн.), аудит (365 дн.), истёкшие сессии/токены/nonce | `MaintenanceService` + планировщик |
| Все мутации через API пишут запись в `audit_logs` (кроме технических служебных) | `AuditInterceptor` |

## 6. Сопоставление с моделью StopPhish

| StopPhish (`05`) | HowMuchIsTheFish | Причина |
|---|---|---|
| `users` (студенты+админы), `role super/admin/observer/lms_admin/student` | `User` (админы, 4 роли) + `Employee` (цели) | Разделение доступа и PII |
| `auth_sessions`, `auth_session_tokens` | `Session` | Ротация refresh, reuse-detection |
| `campaign_mail_dispatches`, `campaign_mail_delivery_attempts`, `..._reconciliations`, `..._retry_requests` | `EmailDispatch` (+ история в `audit_logs`) | Один простой конвейер без дублей v0/v1 |
| `campaign_track_records` + `data jsonb` (форма) | `CampaignEvent` + `CapturedCredential` | Разделение факта и зашифрованных значений |
| `campaigns.audience`, `campaign_involved_groups`, `campaign_segments` | `CampaignTarget` (+ DTO целей/исключений) | Единый снимок получателей |
| `hosting_websites` | `LandingPage` | Одна сущность вместо сайт+страница |
| `hosting_domains`, `hosting_routes` | `Domain` + привязка `LandingPage.domainId` | Упрощение v1 |
| `quantum_courses` (418 КБ HTML) | `TrainingCourse` (компактный HTML) | Компактность и поддержка |
| `playbook_themes` (38 колонок) | — | Drop (P3) |
| `communication_blacklist_entries` | `BlocklistEntry` | Упрощено до email |
| `user_sync_changes` | `SyncRun` | Журнал запусков с итогами |
| `log_records` + `audit/*.log` | `AuditLog` + pino | Единый аудит + структурные логи |
| `settings` (namespace/key) | `Setting` (key/Json) | Проще |
| `campaign_tracker_secrets` | HMAC-ключ из `JWT_SECRET`/`TRACKING_SECRET` через HKDF | Секреты не в БД |
| `mail_smtps` | `SmtpConfig` | Пароль шифруется |
| `files`, вложения шаблонов | — (v1.1) | Отложено |

## 10. Дополнения v1.1 (GeoIP, проверка, предупреждение, уведомления)

- **CampaignEvent:** добавлены гео-колонки `geoCountry`, `geoRegion`, `geoCity`, `geoLat`, `geoLon`, `geoTimezone` (nullable) и `geoInternal Boolean @default(false)`; индексы `(campaignId, geoCountry)`, `(campaignId, geoCity)`. Новые значения enum `CampaignEventType`: `WARNING_VIEWED`, `NOTIFICATION_SENT`.
- **CampaignTarget:** `reviewStatus String @default("UNREVIEWED")` (`UNREVIEWED` | `ACTIVE` | `INACTIVE` — ручная проверка владельцем), `reviewedAt DateTime?`, `notifiedAt DateTime?` (идемпотентность пост-кампанийного письма).
- **Campaign:** `trainingCourseUrl String?` (переопределение URL курса), `warningTemplateId String?` (FK на `WarningTemplate`, `ON DELETE SET NULL`), `postCampaignNotify Boolean @default(true)`, `postCampaignAudience String @default("SUBMITTED")` (`SUBMITTED` | `CLICKED`), `notificationsSentAt DateTime?`.
- **WarningTemplate** (`warning_templates`): `id`, `name`, `title`, `bodyHtml`, `isDefault`, `isArchived`, `createdAt`, `updatedAt`; связь `Campaign[]`; дефолтный шаблон (`id=00000000-0000-4000-8000-000000000001`) создаётся миграцией/seed и гарантируется `WarningsService.ensureDefault()`.
- **Setting (новые ключи):** `training` → `{courseUrl: string}`; `postCampaignNotification` → `{subject: string, bodyHtml: string}` (дефолты — в `SettingsService.DEFAULT_POST_CAMPAIGN_NOTIFICATION`).
- **Миграция:** `20261219150000_v1_1_geo_dashboards_notifications` (идемпотентна: `ADD COLUMN IF NOT EXISTS`, `ADD VALUE IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`, FK в `DO $$ ... EXCEPTION duplicate_object`, индексы `IF NOT EXISTS`).
