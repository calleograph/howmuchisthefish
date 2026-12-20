# Установка HowMuchIsTheFish v1.2

## Вариант 1. Локально / демо (Docker Compose)

Требования: Docker Engine 24+ с Docker Compose v2, ~2 ГБ RAM (сборка образов — больше), свободные порты 8080 (приложение), 1025/8025 (Mailpit).

```bash
cd product
docker compose up -d --build
```

- Приложение: http://localhost:8080
- Mailpit: http://localhost:8025
- Демо-вход: `admin@example.local` / `DevAdmin12345!` (переопределяется `SEED_ADMIN_PASSWORD`); роли `operator@`, `viewer@`, `auditor@example.local` — тот же пароль.
- Backend при старте выполняет `prisma migrate deploy`, `prisma/seed.js` (идемпотентно) и запускает планировщик и очередь pg-boss.
- Данные: тома `pgdata` и `storage`; удалить: `docker compose down -v`.

> В корневом compose `NODE_ENV=development`, `COOKIE_SECURE=false`, `REQUIRE_MFA_FOR_ADMINS=false`, `SMTP_ALLOW_INSECURE=true` — только для локального http и Mailpit. Для production используйте вариант 2.

## Вариант 2. Production на сервере (Docker Compose)

Требования: Ubuntu 22.04/24.04 (или аналог с systemd), 2 CPU / 4 ГБ RAM / 20 ГБ диска, Docker + Compose, открытые 80/443 (режим Caddy) или внешний reverse-proxy.

```bash
git clone <repo-url> howmuchisthefish
cd howmuchisthefish
./scripts/install.sh                       # Caddy + Let's Encrypt
# или
./scripts/install.sh --proxy external      # backend/frontend на 127.0.0.1:3000/8080
```

Что делает установщик (этапы `prerequisites → dirs → secrets → build → database → migrations → seed → geoip → services → healthcheck → proxy → backup → root_helper → done`):

1. Проверяет/ставит пакеты, добавляет пользователя в группу docker.
2. Создаёт `deployment/.env` из `.env.example` и генерирует `DB_PASSWORD`, `JWT_SECRET`, `APP_MASTER_KEY`, `SEED_ADMIN_PASSWORD`, `SCREENSHOT_INTERNAL_TOKEN` (обязателен для профиля `screenshots`, проверяется `preflight.sh`); прописывает `TLS_MODE`.
   - **Заполните вручную** `DOMAIN` и `PUBLIC_BASE_URL` (и при необходимости `OIDC_*`, `SEED_ADMIN_EMAIL`, `INTEGRATIONS_ALLOWED_HOSTS`).
3. Собирает образы (backend, frontend, screenshot-service).
4. Поднимает PostgreSQL, применяет миграции, создаёт первого администратора (`admin@example.local` + пароль из `SEED_ADMIN_PASSWORD`).
5. Запускает сервисы, ждёт `/health`, настраивает ключ бэкапа `/var/lib/howmuchisthefish/backup.key` (root, `600`, не перезаписывает существующий) и systemd-таймер автобэкапа `howmuchisthefish-backup.timer` (ежедневно 03:15, `Persistent=true`, `--keep 14`); без systemd этап `backup` пропускается.
6. Настраивает root-helper (systemd, каталог обмена `/var/lib/howmuchisthefish/updater` с правами 700).

Продолжить после сбоя: `./scripts/install.sh --from <этап>`. Проверить план: `--dry-run`.

Первый вход: `https://<DOMAIN>` → `admin@example.local` → пароль из `deployment/.env` (`SEED_ADMIN_PASSWORD`). При `REQUIRE_MFA_FOR_ADMINS=true` (по умолчанию) администратор сразу попадёт на страницу «Безопасность» и должен включить TOTP, после чего перелогиниться. Затем смените пароль.

> `SCREENSHOT_INTERNAL_TOKEN` обязателен для профиля `screenshots` (пустой токен — отказ запуска и ошибка `preflight.sh`/compose). `CHROMIUM_NO_SANDBOX` по умолчанию `false`; включайте `true` только если sandbox Chromium недоступен на хосте (ADR-0018).

### Режим external-proxy

- Backend: `127.0.0.1:3000` (REST `/api/`, публичные страницы `/lp/*`, `/t/*`, `/q/*`, `/warning/*`, `/health`, `/metrics`, `/internal/tls-ask`).
- Frontend: `127.0.0.1:8080` (SPA; уже проксирует `/api`, `/lp`, `/t`, `/q`, `/warning`, `/health`, `/metrics` на backend).
- Внешний proxy должен проксировать всё на frontend (или `/api`, `/lp`, `/t`, `/q`, `/warning` на backend, остальное на frontend) и передавать `Host`/`X-Forwarded-*`. TLS-сертификаты для учебных страниц настраиваются на стороне внешнего proxy (Caddy on-demand доступен только в режиме `caddy`).

## SMTP

После входа: «Настройки → SMTP» → добавьте релей (порт 465 или 587, TLS обязателен, проверка сертификата включена), «Тест» отправит проверочное письмо. Для локальной разработки используйте Mailpit (SMTP `mailpit:1025`, без TLS, допустимо только в dev).

Проверка SMTP с STARTTLS на стенде (тестовый релей с доверенным и самоподписанным сертификатом):

```bash
./tests/live/smtp-tls-certs.sh
docker compose -f docker-compose.yml -f docker-compose.smtp-tls.yml up -d
# В UI: профиль smtp-tls:587 (TLS) — тест проходит; smtp-tls:588 (самоподписанный) — отклоняется.
```

## OIDC (корпоративный SSO)

В production задайте в `deployment/.env`: `OIDC_ENABLED=true`, `OIDC_ISSUER_URL=https://<idp>/realms/<realm>` (или другой issuer), `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_REDIRECT_URI=https://<DOMAIN>/api/auth/oidc/callback`, при необходимости `OIDC_DEFAULT_ROLE` (по умолчанию `VIEWER`) и перезапустите backend. На странице входа появится кнопка «Войти через корпоративный IdP (OIDC)»; новый пользователь создаётся при первом входе с ролью `OIDC_DEFAULT_ROLE`.

Локальная проверка на тестовом IdP (Dex, профиль `docker-compose.oidc.yml`):

```bash
docker compose -f docker-compose.yml -f docker-compose.oidc.yml up -d
# Для браузера на хосте добавьте в /etc/hosts: 127.0.0.1 dex
# Вход: кнопка OIDC → oidc.user@example.local / Password123! (роль VIEWER)
```

SAML 2.0 в v1.0 не входит (ADR-0009): OIDC покрывает корпоративные IdP (Keycloak, Entra ID, Google Workspace, Okta).

## GeoIP и настройки после фишинга (v1.1)

- `install.sh` на этапе `geoip` пытается скачать offline-базу DB-IP Lite City (~120 МБ) в `deployment/geoip/dbip-city-lite.mmdb` (том монтируется в backend read-only). Если сети нет — установка продолжится, геообогащение можно включить позже: `./scripts/update-geoip.sh && docker compose ... restart backend`. Источник данных: DB-IP (https://db-ip.com), лицензия CC BY 4.0; обновление — раз в месяц (см. `OPERATIONS.md §7a`).
- В `deployment/.env` при необходимости задайте `GEOIP_DB_PATH=/data/geoip/dbip-city-lite.mmdb` и `TRUST_PROXY=1` (число доверенных reverse-proxy; для нескольких прокси — увеличить).
- После входа: «Настройки → Курс и предупреждение» — укажите URL курса обучения, при необходимости отредактируйте текст письма после кампании и шаблон страницы предупреждения `/warning/:token`. Новые кампании без post-actions после отправки формы ведут на страницу предупреждения.

## Проверка после установки

```bash
curl -fsS https://<DOMAIN>/health
curl -fsS https://<DOMAIN>/api/auth/methods
docker compose -f deployment/compose.yml -f deployment/compose.caddy.yml logs --tail=50 backend
```

## Резервные копии и обновление

- Автобэкап: systemd-таймер `howmuchisthefish-backup.timer` (ежедневно 03:15, 14 копий, ключ `/var/lib/howmuchisthefish/backup.key`, root `600`) ставится `install.sh` при наличии systemd; журнал — `journalctl -u howmuchisthefish-backup.service`.
- Бэкап вручную: `./scripts/backup.sh` (шифрованный архив БД + storage + `.env` в `backups/`, пароль печатается один раз) или `--password-file /var/lib/howmuchisthefish/backup.key` (или env `BACKUP_PASSWORD_FILE`). Опциональный offsite-хук — `BACKUP_OFFSITE_CMD`.
- Проверка архива: `./scripts/verify-backup.sh backups/<файл>.tar.gz.enc --password-file /var/lib/howmuchisthefish/backup.key`.
- Восстановление: `./scripts/restore.sh backups/<файл>.tar.gz.enc` (интерактивно) или `--force --password-file /var/lib/howmuchisthefish/backup.key` (автоматически). Runbook restore-drill на отдельном стенде — в `OPERATIONS.md §3`.
- Обновление: «Настройки → Обновление» (root-helper) или вручную `git checkout vX && docker compose ... build && migrate deploy && up -d`.

## Удаление

`docker compose ... down` (данные в томах сохраняются) или `down -v` (удалить данные). Каталог обмена/бэкапы удалите вручную.
