# Журнал финализации v1.0

> **Исторический журнал v1.0** (проверки 19.12.2026). Актуальные изменения и прогоны v1.2 — в `V1.2_LOG.md`; в V12-08 (20.12.2026) путь ключа бэкапа выровнен на `/var/lib/howmuchisthefish/backup.key`, добавлены systemd-таймер, `verify-backup.sh`, offsite-хук и runbook restore-drill (`OPERATIONS.md §3`). Записи §3.5 о живом backup/restore остаются в силе и снимают устаревшее «восстановление не тестировалось» из исторического `TESTING_REPORT.md`.

Дата: 19.12.2026. Ветка: `feat/recon-application` (база `f5b6eaa`, коммиты `70bd974`, `b4d8ba3` и финальный docs-коммит). План — `finalization-plan.md`; решения — ADR-0009…0011; риски — `risk-register.md`.

## 1. Окружение проверок

- Общий Linux-хост с Docker Compose (классический билдер; BuildKit/buildx недоступен, при сетевых сбоях `npm ci` внутри build использовались `DOCKER_BUILDKIT=0` и `--network host`).
- Node 24; временный PostgreSQL 16 (`hmf-test-pg`, `127.0.0.1:55432`, `sap/testpass`) для e2e.
- Dev-стенд: корневой `docker-compose.yml` (порты `8080`, Mailpit UI `8025`).
- Стенд установки: копия репозитория в `/tmp/opencode/hmf-install`, `--proxy external`, свободные порты `28080`/`23000` (порт `18080` был занят другим проектом хоста).

## 2. Реализованные функции (P1)

| Блок | Что сделано | Основные файлы | Проверка |
|---|---|---|---|
| Вложения писем | `TemplateAttachment`, `POST/GET/DELETE /templates/:id/attachments`, скачивание, до 10 МБ, подстановка переменных в имя файла, копирование при дублировании шаблона, UI-блок «Вложения письма» | `backend/src/modules/templates/*`, `prisma/schema.prisma`, `frontend/src/pages/TemplatesPage.tsx`, `mailer-queue.service.ts` | unit + e2e (base64 вложения `INVOICE-CONTENT-42` в SMTP) + UI |
| ZIP-архивы страниц | `POST /pages/import-archive`, `GET /pages/:id/export-archive`, раздача `/lp/:slug/*path`, zip-slip/расширения/лимиты (5 МБ файл, 20 МБ архив, 300 файлов), `<base>` и переписывание форм, UI «Импорт ZIP»/«ZIP» | `backend/src/modules/pages/archive.service.ts`, `public-pages.controller.ts`, `frontend/src/pages/PagesPage.tsx` | unit + e2e (вложенные файлы, zip-slip отклонён) + UI |
| Окна рассылки | `Campaign.sendWindow` (`days`, `timeFrom`, `timeTo`, `timezone`), `scheduleSendTimes` с переносом вне окна (выходные, DST), UI мастера | `backend/src/modules/mailer/send-window.ts`, `campaigns/*`, `CampaignWizardPage.tsx` | unit (таймзоны/DST) + e2e |
| Расширенная аудитория | `Campaign.audience` (include/exclude группы и сотрудники, лимиты, пересборка целей при запуске), `POST /campaigns/audience/preview`, вкладка мастера | `backend/src/modules/campaigns/audience.ts`, `campaigns.service.ts`, `CampaignWizardPage.tsx` | unit + e2e (preview, материализация) + UI |
| Per-SMTP throttling | `SmtpConfig.maxPerMinute`, эффективная скорость `min(sendRateLimit, maxPerMinute)`, скользящее окно в worker с перестановкой `startAfter`, поле в UI SMTP-профиля | `mailer-queue.service.ts`, `main.ts` (worker), `SettingsPage.tsx` | unit + e2e + UI |
| `syncTree` | `POST /sync-sources/tree` (`sync:manage`), `SyncSourceType.TREE`, add/replace, лимиты 5000/2000/50000, журнал `SyncRun` | `backend/src/modules/sync/*` | unit + e2e (иерархия групп, replace) |
| CSV-импорт | Группы через `;`/`|`, колонки `CustomFieldDef` с валидацией типов, отклонение строки с указанием поля | `backend/src/modules/employees/*` | unit + e2e |
| DB-backed throttle | Логин — таблица `login_attempts` (5/email и 50/IP за 5 мин, успех сбрасывает email); rate limit трекинга — подсчёт `campaign_events` за 60 с | `login-throttle.service.ts`, `events.service.ts`, миграция | unit + e2e (429 после 5 неудач) |
| SSRF-пиннинг скрапера | `safe-proxy.js` (HTTP/CONNECT): DNS без кэша, отклонение хоста при любом приватном адресе, соединение только с проверенным IP; Chromium через `proxy`; `Dockerfile` копирует файл | `screenshot-service/safe-proxy.js`, `server.js`, `Dockerfile` | 17 тестов `node --test` (включая rebinding и 403 на приватные) |
| Nonce для событий | `link_clicked`/`form_submitted` с публичной страницы требуют валидный nonce; `/t/redirect` проверяет подпись цели и пишет событие с `skipNonceCheck` | `events.service.ts`, `tracking.controller.ts` | unit + e2e + compose-smoke |
| Миграция | `20261219120000_finalization_v1_1` (идемпотентна), применена на чистом PostgreSQL 16 и поверх существующей БД | `prisma/migrations/20261219120000_finalization_v1_1/migration.sql` | `prisma migrate deploy` на тестовой БД и стенде |
| Документы | ADR-0009 (SAML), ADR-0010 (fingerprint/WYSIWYG), ADR-0011 (финализация), OPERATIONS.md, обновления deviations/risk-register/open-questions/roadmap/requirements/feature-matrix/SECURITY/architecture/INSTALL/README, `docs/openapi.json` (125 путей) | `docs/*` | ревью, `npm run openapi` |

## 3. Проверки

### 3.1 Статика, unit, сборка

- `backend`: `npx tsc --noEmit` — чисто; `npm run lint` — чисто; `npx jest --runInBand` — **23 сьюта, 209 тестов passed**.
- Покрытие (`jest --coverage`): **35.44% statements, 36.28% branches** — ниже цели ≥70% (R-17), зафиксировано честно; ключевые сквозные пути покрыты e2e/live.
- `frontend`: `npm run build` (`tsc -b && vite build`) — успешно; oxlint — чисто.
- `screenshot-service`: `node --test` — **17/17 passed**.

### 3.2 E2E на реальном PostgreSQL/pg-boss/SMTP/вебхуках

`TEST_DATABASE_URL='postgresql://sap:testpass@127.0.0.1:55432/sap' npm run test:e2e` — **28 сценариев passed**, включая новые: CSV (доп. поля/группы), расширенная аудитория + preview + окно, ZIP-архивы + zip-slip, syncTree (add/replace), DB-throttle (429), сессии.

### 3.3 Docker-сборка и `docker compose up`

- Собраны три образа: `howmuchisthefish-backend:local`, `howmuchisthefish-frontend:local`, `howmuchisthefish-dev-screenshot-service` (`screenshot-service`: Playwright v1.49.1). При сетевых сбоях BuildKit использовался классический билдер (`DOCKER_BUILDKIT=0 docker build --network host …`), затем `docker compose build` прошёл штатно.
- Корневой стек поднят с нуля (`docker compose down -v && docker compose up -d`), `tests/live/compose-smoke.mjs` — **9 сценариев passed**:
  1. вход администратора через frontend (same-origin `/api`);
  2. SPA `/login` и `/api/settings/public`;
  3. запуск демо-кампании, реальное письмо в Mailpit;
  4. все доставки `SENT`, `EMAIL_SENT`;
  5. лендинг `/lp/demo-login` (CSP `sandbox`, nonce, пиксель, `link_clicked` с nonce, форма, обучение);
  6. воронка: `opened/clicked/submitted ≥1`, события `EMAIL_SENT/EMAIL_OPENED/LINK_CLICKED/FORM_SUBMITTED/COURSE_VIEWED`;
  7. PDF-отчёт (`%PDF-`) и скачивание;
  8. аудит (`auth.login`, запуск кампании, `export.report`);
  9. `/health` и `/metrics` через frontend.

### 3.4 Живой `install.sh`

- Копия репозитория в `/tmp/opencode/hmf-install` (без `node_modules`, `.git`, `deployment/.env`, `deployment/certs`).
- Этапы: `dirs` создал `.env`; `secrets` сгенерировал `DB_PASSWORD`, `JWT_SECRET`, `APP_MASTER_KEY`, `SEED_ADMIN_PASSWORD` и потребовал заполнить `DOMAIN`/порты; `build` → `database` → `migrations` (9 миграций) → `seed` («Создан администратор: admin@example.local») → `services` → `healthcheck` («Backend готов») → `proxy` → `root_helper` → `done`. Код возврата 0.
- Найденные и исправленные баги:
  1. `scripts/lib/envlib.sh`: `grep '=CHANGE_ME_'` срабатывал на строку комментария `# ... CHANGE_ME_*` в `.env.example` и блокировал установку — теперь комментарии исключаются (`grep -vE '^[[:space:]]*#'`).
  2. `frontend/nginx.conf`: статический `proxy_pass http://backend:3000` кэшировал IP backend на старте nginx; после пересоздания backend (обновление/restore) frontend отдавал 502. Добавлены `resolver 127.0.0.11 valid=10s` и переменная `$hmf_backend`.
  3. `scripts/restore.sh`: см. 3.5.
- Root-helper: systemd-юниты установлены с `ExecStart` на путь копии, таймер запущен. После проверки тестовые юниты и `/var/lib/howmuchisthefish` удалены с хоста.

### 3.5 Живой backup/restore

- `./scripts/backup.sh --label live-test --password-file /tmp/opencode/hmf-backup.key` → `backups/live-test.tar.gz.enc` (шифрованный архив: `database.dump`, `storage.tar.gz`, `env.backup`, `manifest.json`).
- Мутация данных: вставлен маркер `employees.id='restore-marker'`, в том `app-storage` записан `storage/restore-marker.txt`.
- Первый запуск `restore.sh` выявил баг: `pg_restore --clean --if-exists` падал на секционированных таблицах pg-boss (`cannot drop inherited constraint "…_pkey"`) и из-за `set -e` прерывал восстановление после БД.
- Исправление: backend останавливается, БД пересоздаётся (`DROP DATABASE sap WITH (FORCE); CREATE DATABASE sap OWNER sap;`), затем `pg_restore --exit-on-error` в пустую БД без `--clean`.
- Повторный прогон `restore.sh backups/live-test.tar.gz.enc --force --password-file …`: exit 0, создана страховочная копия `pre-restore-*`; маркер `restore-marker` в БД отсутствует (0 строк), `storage/restore-marker.txt` удалён, `.env` восстановлен, `prisma migrate deploy` — «No pending migrations», `/health` через frontend — `{"status":"ok"}`.

### 3.6 Живой OIDC (Dex)

- `deployment/dex/config.yaml` (issuer `http://dex:5556/dex`, static client `hmf`, тестовый пользователь `oidc.user@example.local / Password123!`, роль `VIEWER`), оверрайд `docker-compose.oidc.yml` (`OIDC_ENABLED=true`, `OIDC_ISSUER_URL=http://dex:5556/dex`, `OIDC_ALLOW_INSECURE=true`).
- На хосте временно добавлено `127.0.0.1 dex` в `/etc/hosts` (после проверки удалено — инструкция в `docs/INSTALL.md`).
- Браузер (agent-browser): `/login` → кнопка «Войти через корпоративный IdP (OIDC)» → редирект на `http://dex:5556/dex/auth/...` → форма Dex → ввод тестового пользователя → возврат на `http://localhost:8080/` → дашборд HMF, пользователь `oidc.user@example.local` с ролью «Наблюдатель» (VIEWER), ошибок консоли нет.
- Побочно найден и исправлен баг nginx (502 после пересоздания backend — см. 3.4.2).

### 3.7 Живой SMTP с STARTTLS

- `tests/live/smtp-tls-certs.sh` сгенерировал тестовый CA, сертификат `smtp-tls` (SAN `smtp-tls`, `localhost`, `127.0.0.1`) и самоподписанный `untrusted` (каталог `deployment/certs/` в `.gitignore`).
- `tests/live/smtp-tls-server.js` + `docker-compose.smtp-tls.yml`: сервер на 587 (доверенный CA, проброшен в backend через `NODE_EXTRA_CA_CERTS=/certs/ca.crt`) и 588 (самоподписанный).
- API `POST /api/smtps/:id/test`:
  - профиль `smtp-tls:587`, `secure:true` → `201 {"ok":true}`; в `/data/accepted.log` запись `{"port":587,"tls":true,"rcpt":"RCPT TO:<test@example.org>",...}`, письмо в `/data/messages-587.eml`;
  - профиль `smtp-tls:588` → `201 {"ok":false,"error":"self-signed certificate"}` — недоверенный сертификат отклонён.

### 3.8 Визуальный прогон UI (agent-browser)

- Маршруты (1280×800): `/`, `/campaigns`, `/campaigns/new`, `/campaigns/:id`, `/employees`, `/employees/:id`, `/blocklist`, `/templates` (+ диалог редактирования, вложения, предпросмотр `201` с HTML), `/pages` (+ диалог импорта ZIP, карточка «ZIP»), `/pages/new`, `/pages/:id/edit` (редактор HTML и превью), `/training-courses`, `/domains`, `/reports`, `/users`, `/audit-logs`, `/settings` (вкладки Система/SMTP/Интеграции/Обслуживание/Обновление, форма SMTP с полем лимита в минуту), `/security`.
- Мастер кампании: шаг 1 → шаг 2, вкладка «Расширенная аудитория» присутствует.
- Узкий экран 390×844: `/`, `/campaigns/new`, `/settings`, `/pages` — `scrollWidth == innerWidth == 390` (горизонтального скролла нет), скриншот сохранён в `/tmp/opencode/final-mobile.png`.
- Ошибок в консоли браузера — 0.

### 3.9 Зависимости, секреты, OpenAPI

- До: `npm audit --omit=dev` backend — 6 high (`@prisma/config`, `deepmerge-ts`, `effect`, `exceljs`, `prisma`, `unzipper`), critical 0; frontend — 0.
- Добавлены `overrides`: `unzipper@0.12.5`, `effect@3.22.6`, `deepmerge-ts@8.0.2`; `prisma validate`/`generate`, `tsc`, unit-тесты — зелёные.
- После: backend `npm audit --omit=dev` — **high 0, critical 0, moderate 49** (транзитивные `glob`/`minimatch`/`css-what`/`cheerio`/`archiver`/`mjml`/`@nestjs/cli`; обоснование — R-04), frontend — 0.
- `scripts/ci/private_data_scan.sh` — пройден (в тесте `safe-proxy.test.js` адреса заменены на RFC 5737 и `10.0.0.5`). `gitleaks` на хосте не установлен — проверка не выполнялась (указано в чек-листе).
- `DEMO`-данные: seed идемпотентен, демо-кампания/шаблоны/страницы/сотрудники создаются в dev/стенде; в production seed создаёт только администратора.

### 3.10 Обновление и откат (root-helper)

- Тестовый стенд в `/tmp/opencode/hmf-install` превращён в локальный git-репозиторий с bare-remote: тег `v1.0.0` (рабочий код) и `v1.0.1` (битая миграция `20991231235959_broken` с `THIS IS NOT VALID SQL;`).
- Первый запуск `scripts/root-helper/apply_update.sh` выявил баг: строки 12–15 использовали `$PROJECT_ROOT` и `$BACKUP_KEY_FILE` до их определения — `git config safe.directory` и создание `backup.key` не выполнялись, обновление падало на этапе backup. Исправлено: определения перенесены выше, `set -euo pipefail` в начале; добавлено создание каталога ключа. В `updater.sh` исправлены права каталога обмена (`1777` → `700`, владелец `10001:10001`) и проброс `SAP_EXCHANGE_DIR` в стерильное окружение.
- Повторный запуск (`sudo env SAP_EXCHANGE_DIR=/var/lib/howmuchisthefish/updater bash scripts/root-helper/apply_update.sh`):
  - этап 1 backup — ок; этап 2 fetching (checkout `v1.0.1`) — ок; этап 3 building — ок; этап 4 migrating — ошибка `syntax error at or near "THIS"`;
  - автоматический откат: `git checkout v1.0.0`, пересборка, `restore.sh <pre-update backup> --force --password-file`, `compose up -d`;
  - `report.json`: `{"fromVersion":"1.0.0","toVersion":"1.0.1","outcome":{"update":"error","deploy":"rolled_back","healthcheck":"skipped"}}`; `history.ndjson` — запись `failed`; `VERSION` = `1.0.0`; `/health` через frontend — `ok`.
- Успешное обновление до реального GitHub Release не проверялось: релиз/тег ещё не опубликованы (Q-07, `check_update.sh` обращается к GitHub Releases API).

### 3.11 Уборка после проверок

- Удалены тестовый стек `hmfinstall` (volumes), `/var/lib/howmuchisthefish` (тестовый ключ/обмен), временные systemd-юниты root-helper, запись `127.0.0.1 dex` из `/etc/hosts`, тестовый контейнер `hmf-test-pg`.
- Dev-стенд (`localhost:8080`, Mailpit `localhost:8025`) оставлен запущенным с финальными образами для визуальной проверки; каталоги `/tmp/opencode/hmf-install` и `/tmp/opencode/hmf-backup.key` — временные артефакты проверок (в репозиторий не входят).

## 4. Коммиты

- `70bd974` — feat: вложения, ZIP-архивы, окна рассылки, расширенная аудитория, syncTree, per-SMTP throttling, DB-backed throttle, CSV, SSRF-пиннинг.
- `b4d8ba3` — fix: nonce для link_clicked/form_submitted, dynamic resolver nginx, пересоздание БД в restore, envlib/install, live-проверки OIDC/SMTP-TLS, ADR-0009…0011, OPERATIONS, документация.
- Финальный коммит — docs/финализация: FINALIZATION_LOG, RELEASE_CHECKLIST, FINAL_REPORT, обновление risk-register/open-questions/roadmap/requirements/feature-matrix/SECURITY/architecture/CHANGELOG/HISTORY/PROJECT, openapi.json, фиксы root-helper, safe-proxy.test.

## 5. Ограничения и что не проверялось

- Реальный корпоративный IdP (нужны параметры владельца, Q-01) — проверен только Dex.
- Реальный почтовый релей и доставляемость (SPF/DKIM/DMARC, репутация, Q-03) — проверен только тестовый STARTTLS-релей и Mailpit.
- Caddy on-demand TLS/ACME с публичным доменом и портами 80/443 — не проверялся (нет домена); логика `internal/tls-ask` и конфиги проверены тестами/`compose config`.
- Чистая ОС «с нуля» (apt-этап `prerequisites`) — не выполнялась: на хосте уже были Docker/Node/утилиты.
- Успешное самообновление через GitHub Releases (Q-07) — не выполнялось, проверен только сценарий сбоя миграции с откатом.
- Покрытие unit-тестами 35.4% (R-17); `gitleaks` не установлен; frontend не проверялся на реальных мобильных устройствах (только 390 px в Chromium).
- Не входит в v1.0 осознанно: SAML (ADR-0009), fingerprint и WYSIWYG (ADR-0010), ZIP с паролем и шаблонизация содержимого вложений (D-24), XLSX-импорт, HA/Helm.
