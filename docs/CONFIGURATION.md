# Конфигурация

Актуально для v1.2 (20.12.2026). Все настройки развёртывания — в `deployment/.env` (шаблон `deployment/.env.example`). Backend читает те же значения как переменные окружения контейнера — отдельного файла конфигурации для приложения нет. Секреты, которые вводятся через UI (SMTP-пароли, вебхуки, TOTP и т.п.), хранятся в БД зашифрованными `APP_MASTER_KEY`.

## Обязательные переменные

| Переменная | Назначение |
|---|---|
| `COMPOSE_PROJECT_NAME` | Имя проекта Docker Compose (например `sap`) — изолирует тома/сети при нескольких инсталляциях на одном сервере |
| `TLS_MODE` | `caddy` (встроенный HTTPS Caddy + Let's Encrypt on-demand) или `external` (за внешним reverse-proxy) |
| `DOMAIN` | Домен для встроенного HTTPS (Caddy) |
| `PUBLIC_BASE_URL` | Публичный адрес приложения (`https://домен`) — используется в ссылках писем, трекинг-пикселе, `/lp`/`/warning` |
| `DB_PASSWORD` | Пароль PostgreSQL — генерируется установщиком |
| `JWT_SECRET` | Ключ подписи JWT-токенов и (если не задан `TRACKING_SECRET`) вывода ключа трекинга — генерируется установщиком |
| `APP_MASTER_KEY` | Ключ шифрования секретов в БД (SMTP-пароли, TOTP, вебхуки) — генерируется установщиком. **Храните отдельно от резервных копий**: без него зашифрованные значения не восстановить. Смена ключа без перешифровки делает их нечитаемыми (см. ниже) |
| `SCREENSHOT_INTERNAL_TOKEN` | Обязателен при включённом профиле `screenshots` (в `deployment/compose.yml` — `:?`): внутренний токен backend↔screenshot-service. Генерируется `install.sh`, проверяется `preflight.sh`; сервис fail-closed не стартует с пустым токеном |

## Опциональные переменные

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `CORS_ALLOWED_ORIGINS` | пусто (same-origin) | Список разрешённых origins через запятую. При пустом значении CORS **не включается** — API доступен только same-origin (фронтенд проксирует `/api`); см. раздел CORS ниже |
| `CREDENTIAL_ENCRYPTION_KEY` | пусто (захват выключен) | Отдельный от `APP_MASTER_KEY` ключ AES-256-GCM для значений учебных форм (опционален; `compose.yml` допускает пустое значение). Без него захват значений недоступен, остальная система работает |
| `TRACKING_SECRET` | выводится из `JWT_SECRET` | Отдельный ключ подписи трекинг-токенов/редиректов/nonce |
| `OIDC_ENABLED` | `false` | Включить вход через OIDC (SAML не поддерживается — D-03/ADR-0009) |
| `OIDC_ISSUER_URL` | — | URL OIDC-провайдера (HTTPS в production) |
| `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | — | Данные OIDC-клиента |
| `OIDC_REDIRECT_URI` | — | Redirect URI, зарегистрированный у провайдера (`https://<DOMAIN>/api/auth/oidc/callback`) |
| `OIDC_DEFAULT_ROLE` | `VIEWER` | Роль, назначаемая JIT-пользователю при первом входе через OIDC (`VIEWER`/`OPERATOR`/`AUDITOR`) |
| `OIDC_ALLOW_INSECURE` | `false` | Разрешить http-issuer только для локального стенда/Dex |
| `REQUIRE_MFA_FOR_ADMINS` | `true` | Обязательный TOTP для роли `ADMIN` (в production рекомендуется `true`) |
| `COOKIE_SECURE` | `true` | Флаг `Secure` для refresh-cookie; `false` допустим только на HTTP-стенде в LAN |
| `LOG_LEVEL` | `info` | Уровень логирования backend (`debug`/`info`/`warn`/`error`) |
| `BACKEND_PORT` / `FRONTEND_PORT` | `3000`/`8080` | Порты на loopback (только режим `external-proxy`) |
| `TRUST_PROXY` | `1` | Число доверенных reverse-proxy для `X-Forwarded-For` (`false`/`0` — не доверять, `true` — всем) |
| `INTEGRATIONS_ALLOWED_HOSTS` | пусто | Точный allowlist hostname через запятую для OData-синхронизации и вебхуков (V12-09); по умолчанию запрещены private/loopback/link-local/CGNAT/metadata/localhost, остальные публичные хосты разрешены после DNS-проверки |
| `GEOIP_DB_PATH` | `/data/geoip/dbip-city-lite.mmdb` | Путь к offline-базе GeoIP внутри контейнера (монтируется read-only; без файла геообогащение отключено) |
| `METRICS_TOKEN` | пусто (метрики публичны) | Bearer-токен для `GET /metrics` |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | `admin@example.local` / — | Первый администратор (только seed/`install.sh`); пароль задаётся установщиком |
| `BACKEND_IMAGE` / `FRONTEND_IMAGE` / `SCREENSHOT_SERVICE_IMAGE` | пусто (локальная сборка) | Явный тег образа из GHCR (установка готового релиза) |
| `CHROMIUM_NO_SANDBOX` | `false` | Opt-in `--no-sandbox` для Chromium в screenshot-service (только если sandbox недоступен в конкретном окружении; по умолчанию sandbox включён, ADR-0018) |
| `SMTP_ALLOW_INSECURE` | `false` | Разрешить `secure=false`/непроверяемый TLS только в dev (Mailpit); в production TLS обязателен |
| `TLS_MODE`/`DOMAIN`/`PUBLIC_BASE_URL` | см. выше | Переменной `ACME_EMAIL` нет: Caddy on-demand TLS использует `ask`-эндпоинт `/internal/tls-ask`, отдельный ACME-аккаунт/email в compose не настраивается |

SAML-переменных (`SAML_ENABLED`, `SAML_IDP_METADATA_URL`, `SAML_ENTITY_ID`) нет — SAML не реализован (DROP, D-03/ADR-0009); осиротевший ключ `saml.idpMetadataUrl` удалён из `config-registry.ts`. Вход SSO — OIDC.

## Резервное копирование (переменные скриптов на хосте)

Переменные ниже читают `scripts/backup.sh`, `restore.sh`, `verify-backup.sh` из окружения хоста (не из `deployment/.env`; для systemd-таймера задаются в `/etc/default/howmuchisthefish-backup`).

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `BACKUP_PASSWORD_FILE` | — (`verify-backup.sh` сам берёт `/var/lib/howmuchisthefish/backup.key`, если файл читается) | Путь к файлу пароля/ключа (аналог `--password-file`) для `backup.sh`, `restore.sh`, `verify-backup.sh`; без него `backup.sh` генерирует пароль и печатает один раз, `restore.sh` спрашивает интерактивно |
| `BACKUP_OFFSITE_CMD` | — (выгрузка выключена) | Команда offsite-выгрузки архива; выполняется через `sh -c`, путь к архиву — в `$BACKUP_FILE` и `$1` (см. `OPERATIONS.md §3`) |

Ключ `/var/lib/howmuchisthefish/backup.key` (root, `600`) создаётся `scripts/install.sh` идемпотентно (существующий не перезаписывается) и используется systemd-таймером автобэкапа (`howmuchisthefish-backup.timer`, ежедневно 03:15, `--keep 14`, `Persistent=true`), `restore.sh`, `verify-backup.sh`, root-helper и `apply_update.sh`/автооткатом. Храните его отдельно от бэкапов.

## CORS: ограничение адресов доступа

По умолчанию `CORS_ALLOWED_ORIGINS` пуст, и backend **не включает CORS** — браузерные запросы к `/api` разрешены только same-origin (SPA и проксирование `/api` на том же origin). Это безопасный дефолт; для `/t/*` отдельно разрешён `Access-Control-Allow-Origin: *` без cookies (нужно sandbox-страницам `/lp/*`).

Если интерфейс открывается с другого origin (например, отдельный домен админки), задайте явный список:

```bash
cd deployment
nano .env
# CORS_ALLOWED_ORIGINS=https://sap.example,http://192.168.1.50:8080
docker compose up -d backend
```

## Здоровье, остановка и retention

- `GET /health` проверяет БД и готовность очереди pg-boss; при `degraded` возвращает **HTTP 503** с безопасным JSON `{status:"degraded",checks:{app,database,queue}}` (без версии). Docker healthcheck backend (`fetch('/health').then(r => r.ok)`) считает 503 unhealthy; `install.sh` ждёт 200.
- Backend включает `app.enableShutdownHooks()`; в `deployment/compose.yml` задан `stop_grace_period: 30s` — по SIGTERM backend перестаёт брать новые задачи, дожидается `pg-boss stop({graceful:true})` и выходит в пределах grace-периода.
- Retention (`maintenance.service.ts`, раз в час по настройкам «Настройки → Система») удаляет старые `CampaignEvent`/`CapturedCredential`/`AuditLog` по срокам, а также `EmailDispatch`, файлы `ReportJob` (в `STORAGE_ROOT/reports` с проверкой пути), `LoginAttempt` (30 дн.), `EmployeeHistory`, `SyncRun` (V12-10).

## Превью-скриншоты и граббер учебных страниц (опционально)

Профиль `screenshots` поднимает `screenshot-service` (headless Chromium, ~300+ МБ) — превью страниц и клонирование URL в редакторе. Без профиля backend сам определяет недоступность сервиса и работает без превью/клонирования.

- В `deployment/compose.yml` профиль требует непустой `SCREENSHOT_INTERNAL_TOKEN` (`${SCREENSHOT_INTERNAL_TOKEN:?}`); `screenshot-service/server.js` fail-closed не стартует с пустым `INTERNAL_TOKEN`, а HTTP-запросы без/с неверным `X-Internal-Token` получают 401.
- Контейнер изолирован: отдельная сеть `screenshots` (только backend↔скрапер), лимиты `mem_limit`/`cpus`/`pids_limit`/`shm_size`, `read_only` + tmpfs, `cap_drop: ALL`, `no-new-privileges`.
- По умолчанию Chromium работает в sandbox; `CHROMIUM_NO_SANDBOX=true` — только явный opt-in для окружений без userns/seccomp (ADR-0018). SSRF-пиннинг/проверка TLS — в `safe-proxy.js`; аудит `clone.preview` пишет URL/актора.
- Ограничения и правовые аспекты — [SECURITY.md](SECURITY.md) (раздел 5); для клонирования используйте только страницы с согласованными правами (см. `open-questions.md` Q-10).

## Захват учётных данных (опционально, по умолчанию выключено)

По умолчанию регистрируется только факт отправки формы без значений. Для проверки реальной компрометации захват включается явно на конкретной странице, если задан отдельный ключ:

```bash
openssl rand -hex 32
# deployment/.env:
# CREDENTIAL_ENCRYPTION_KEY=<ключ>
docker compose up -d backend
```

`CREDENTIAL_ENCRYPTION_KEY` опционален: пустое значение — переключатель захвата на странице не имеет эффекта, система работает; при заданном ключе значения шифруются AES-256-GCM, `valueHash` — HMAC-SHA256, экспорт значений исключён, раскрытие только с правом `secrets:reveal` + аудит, retention 30 дней. Храните ключ отдельно от `APP_MASTER_KEY` и резервных копий (политика `reset` в `BACKUP_RESTORE.md`).

## Изменение конфигурации и ключей после установки

```bash
cd deployment
nano .env
docker compose up -d   # пересоздаёт изменившиеся контейнеры
```

- Изменение `JWT_SECRET`/`TRACKING_SECRET` инвалидирует сессии и старые трекинг-ссылки.
- Изменение `APP_MASTER_KEY` **делает нечитаемыми сохранённые зашифрованные секреты** (SMTP-пароли, вебхуки, TOTP — нужно ввести заново).
- Изменение `CREDENTIAL_ENCRYPTION_KEY` делает старые захваченные значения нерасшифровываемыми (по умолчанию они и так удаляются через 30 дней).
- Смена `SCREENSHOT_INTERNAL_TOKEN` — в `.env` и перезапуск backend + screenshot-service.
- Версионирования/KMS и автоматической перешифровки ключей нет (D-22); ротация — отдельный этап v1.3. Подробнее — `OPERATIONS.md §6`.

## Секреты в базе данных

Отдельные от `.env` секреты (SMTP-пароли, секреты вебхуков/LDAP/OData, TOTP-секреты) хранятся в БД зашифрованными `APP_MASTER_KEY` (AES-256-GCM через HKDF) и не возвращаются в открытом виде ни через API, ни в резервных копиях. Политика переноса полей — `BACKUP_RESTORE.md` и `config-registry.ts`.
