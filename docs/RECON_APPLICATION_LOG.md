# Журнал применения разведки StopPhish

Дата: 19.12.2026. Ветка: `feat/recon-application` (ответвлена от `main`, коммит `f5ecbd4`, v0.4.0).  
Источник требований: `/srv/projects/!projects/howmutchisthefish/stopfish-recon/` (`00`–`12`, `README.md`, `RECON_LOG.md`, `artifacts/` и `screens/` — только чтение, PII/секреты не копировались).

## Этап 0. Изучение разведки

- Прочитаны все 15 MD-документов разведки (полные конспекты по `00`–`12`, включая `11_gaps_questions.md`, `12_summary_for_builder.md`, `10_tech_debt_security.md`, `05_data_model.md`), схема БД, API-таблицы, workflows, интеграции, UI-разделы.
- Ключевые выводы: функциональный минимум legacy-продукта, сильные стороны (refresh-сессии, durable-доставка, policy-proxy скрапера, AES-GCM-конверт) и критические антипаттерны (секреты в ConfigMap, cluster-admin, `AUTHORIZE_DEFAULT=log`, открытый показ паролей, legacy-mailserver, вендор-лок).
- Результаты: `docs/requirements.md`, `docs/domain-model.md`.

## Этап 1. Аудит текущего продукта (v0.4.0)

- Изучены backend (~6,8 тыс. строк TS, 19 модулей), frontend (~5,6 тыс. строк), deployment, CI, скрипты, документация, git-гигиена.
- Найдено: рабочий каркас NestJS/Prisma/pg-boss/React; сломаны `internal/tls-ask` (префикс /api), отсутствует планировщик, пауза не останавливает очередь, RBAC allow-by-default, JWT без отзыва, нет TOTP/OIDC/сброса пароля/users CRUD, трекер без подписи, нет аудита мутаций, LDAP/OData, follow-up, post-actions, квантовых, PDF, вебхуков, API-токенов, настроек, Mailpit; seed с дефолтным паролем; restore/apply_update без compose-override.
- Результаты: `docs/current-state.md`, `docs/feature-matrix.md`.

## Этап 2. Архитектура и план

- Стек сохранён: NestJS 11 + Prisma 6 + PostgreSQL 16 + pg-boss 12 (без Redis/NATS), React 19 + Vite 8, Caddy, Docker Compose; скрапер — отдельный контейнер (ADR-0001).
- Приняты ADR: 0001 стек/монолит, 0002 auth/сессии/TOTP/OIDC, 0003 RBAC/аудит, 0004 подписанный трекинг/формы, 0005 durable-доставка/планировщик/follow-up/вебхуки, 0006 изоляция контента/скрапер, 0007 отказ от legacy-mailserver/лицензий/LMS, 0008 PDF и dev-compose.
- Документы: `docs/architecture.md` (Mermaid C4/ER/sequence), `docs/roadmap.md`, `docs/deviations.md` (D-01…D-22), `docs/migration-plan.md`, `docs/open-questions.md`, `docs/risk-register.md`.

## Этап 3. Реализация

### Backend

- **Схема и миграция** `20261219090000_recon_application_v1`: роли `OPERATOR`/`AUDITOR` (rename/add), `COURSE_VIEWED`; таблицы `sessions`, `password_reset_tokens`, `api_tokens`, `sync_sources`, `sync_runs`, `blocklist_entries`, `training_courses`, `email_dispatches`, `follow_up_rules`, `used_submit_nonces`, `webhook_endpoints`, `webhook_deliveries`; поля `User.lastLoginAt`, `Employee.source/sourceId/tags`, `Group.source/sourceId`, `Campaign.trainingCourseId/postActions/archivedAt/deletedAt`, индексы. Проверено `prisma migrate deploy` на чистом PostgreSQL 16.
- **Auth**: сессии с ротацией и reuse-detection, access-JWT 15 мин, TOTP (RFC 6238, QR), `mfaPending` для ADMIN, OIDC (openid-client v6, PKCE, state-cookie), сброс/смена пароля, управление сессиями, API-токены.
- **RBAC и аудит**: `permissions.ts`, `PermissionsGuard` (deny-by-default), `@Permissions/@Authenticated/@AllowMfaPending`, глобальный `AuditInterceptor`, модуль `audit` (список/экспорт/очистка), все контроллеры размечены.
- **Пользователи**: CRUD администраторов, защита последнего ADMIN/себя, ссылки сброса, сброс TOTP.
- **Сотрудники/группы/синхронизация**: модуль `sync` (LDAP через ldapts, OData с nextLink и маппингом полей, журнал запусков), `SyncModule` в `AppModule`.
- **Кампании**: FSM + архивирование/мягкое удаление, исключения сотрудников/групп и чёрный список, планировщик `CampaignSchedulerService` (SCHEDULED, follow-up, retention раз в час), воронка, `postActions`, follow-up-правила и материализация, список доставок и ручной retry.
- **Доставка**: `MailerQueueService` на `QueueService` (pg-boss), `EmailDispatch`, проверка статуса/паузы, `singletonKey`, идемпотентный `EMAIL_SENT`, failover, персонализация темы.
- **Трекинг**: `TrackingSignerService` (HKDF/HMAC), подписанные `/t/*` и `/lp/*?token=`, дедупликация, `/t/redirect` с проверкой подписи до записи, одноразовые nonce (`used_submit_nonces`), HMAC `valueHash`, post-actions (redirect/training/blocklist/tag), право `secrets:reveal`, retention.
- **Контент**: обучающие страницы (`TrainingCourse`, `/q/:token`), CRUD, seed 4 встроенных; CSP sandbox для `/lp/*`, проверка Host; `ScreenshotService` шлёт `X-Internal-Token`; `screenshot-service` получил `url-policy.js` (SSRF), проверку TLS, лимиты, тесты (13).
- **Интеграции**: API-токены, вебхуки (HMAC-подпись, pg-boss ретраи, история), настройки (`branding`, `retention`), публичный `/settings/public`.
- **Отчёты**: PDF (`serializePdf`, DejaVu Sans), формат `pdf` в ReportJob, аудит скачивания.
- **Эксплуатация**: `/health` без версии, `/metrics` (Prometheus), retention-очистка, seed без дефолтного пароля + демо-сид, `reset-admin-password` без пароля в argv, OpenAPI-экспорт (`docs/openapi.json`, 117 путей), исправлен CORS, `internal/tls-ask` вне `/api`.

### Frontend

- `api.ts`: access-JWT в памяти, single-flight refresh через HttpOnly-cookie, обработка 401, typed `errorMessage`.
- `use-auth`: корректный boot через `useEffect`, `mfaPending`, `hasPermission`.
- Страницы: Login (TOTP, «Забыли пароль?», OIDC), ResetPassword, Security (TOTP, смена пароля, сессии), Users (CRUD/роли/ссылки сброса/TOTP), AuditLog (фильтр/экспорт), Training (CRUD), Blocklist, Settings (+ «Система», «Интеграции»: API-токены, вебхуки, синхронизация), CampaignDetail (действия жизненного цикла, post-actions, доставки+retry, follow-up, события), CampaignWizard (обучающая страница), ReportButton (PDF).
- Ленивые маршруты (code-splitting): первый бандл 289 КБ (gzip 92 КБ) + общий чанк; Dashboard с графиками грузится отдельно.

### Инфраструктура, CI, документация

- Корневой `docker-compose.yml` (Postgres, backend с migrate+seed, frontend, Mailpit, screenshot-service); `deployment/compose.yml` дополнен env (OIDC, TOTP, cookie, internal token, seed), `.env.example` обновлены.
- Dockerfile backend: Prisma CLI в dependencies (оффлайн-миграции), копирование шрифтов; nginx/Caddy: `/q/*`, `/metrics`.
- Скрипты: `lib/composelib.sh` (TLS_MODE), backup.sh (openssl обязателен, пароль через stdin/файл), restore.sh (compose-override, `.env`, неинтерактивный режим), apply_update.sh (compose-override, safe.directory, ключ бэкапа root-only), install.sh (seed-этап, TLS_MODE, права каталога обмена 700, `--profile screenshots build`).
- CI: lint без `--fix`, e2e-джоб на PostgreSQL, сборка screenshot-service, аудит зависимостей по critical, version-consistency по всем package.json; private-data-scan обновлён (legacy-название допускается только в docs).
- Документация: README, docs/00-README, requirements, domain-model, current-state, feature-matrix, architecture, roadmap, migration-plan, deviations, ADR×8, open-questions, risk-register, SECURITY, INSTALL, openapi.json, этот журнал; CHANGELOG 1.0.0; VERSION 1.0.0.

## Этап 4. Проверки

| Проверка | Результат |
|---|---|
| `backend`: `npm run lint` (eslint+prettier) | ✅ 0 ошибок |
| `backend`: `npx tsc --noEmit -p tsconfig.json` | ✅ 0 ошибок |
| `backend`: `npm test` (Jest, 18 сьютов) | ✅ 179 тестов |
| `backend`: `npm run test:e2e` (реальный процесс, PostgreSQL 16, pg-boss, SMTP-приёмник, webhook-приёмник) | ✅ 23 сценария |
| `backend`: `prisma migrate deploy` на чистом PostgreSQL (дважды) | ✅ идемпотентно |
| `frontend`: `oxlint` | ✅ 0 ошибок (только предупреждения fast-refresh) |
| `frontend`: `tsc -b && vite build` | ✅ собрано, code-splitting |
| `screenshot-service`: `node --test` | ✅ 13 тестов |
| `scripts`: `bash -n` всех скриптов | ✅ |
| `scripts/ci/private_data_scan.sh` | ✅ пройдено |
| `docker compose config` (root, caddy, external) | ✅ валидно |
| Браузерный smoke (agent-browser, dev-стенд): вход, обзор, кампании, карточка кампании, пользователи, настройки (вкладка «Интеграции»), безопасность (TOTP/сессии), страница входа 390×844 | ✅ выполнено; найден и исправлен баг скрытия блоков безопасности (authType в ответе логина), предупреждение Base UI `nativeButton` |
| Живой OIDC IdP, реальный SMTP-релей, чистый прогон install.sh | ⚠️ требуют окружения владельца (open-questions Q-01…Q-03, R-11) |

## Принятые решения по ходу (кратко)

- Не переписывать продукт с нуля: сохранён рабочий каркас и рабочие модули (crypto, employees/groups, pages/form-rewriter, MJML, report builders, backup-скрипты), переписаны auth/RBAC/трекинг/доставка/кампании.
- Вместо трёх таблиц durable-доставки legacy — одна `EmailDispatch` + pg-boss (достаточно для целевого масштаба, проще в эксплуатации).
- Legacy-название и внутренние сущности не попадают в код/конфиги (проверяется сканером); упоминания допустимы только в аналитических docs.
- PDF через PDFKit + встроенный DejaVu Sans (кириллица, лицензия в `backend/assets/fonts/DejaVu-LICENSE.txt`).
- E2E запускается как отдельный Node-скрипт против собранного сервера (обход ESM-несовместимости Jest с NestJS-зависимостями и полноценная проверка pg-boss/HTTP/SMTP).
