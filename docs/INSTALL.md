# Установка HowMuchIsTheFish 1.4.1

**Актуально для v1.4.1 (23.12.2026).** Штатный профиль — одна виртуальная машина с Docker Compose. После установки сервер отдаёт интерфейс по HTTPS (через встроенный Caddy или прокси организации), содержит первого администратора, базу, GeoIP, ежедневный таймер резервного копирования и службу обновлений на хосте.

## Требования

- **ОС:** Ubuntu 22.04/24.04 или Debian 12/13, доступ по SSH под пользователем с правами `sudo`.
- **Пакеты:** Git, Docker Engine 24+, Docker Compose v2, curl, OpenSSL. Недостающие `docker.io`, `docker-compose-v2`, `docker-buildx`, `curl` и `openssl` установщик ставит через `apt-get`.
- **Ресурсы:** для пилота до 100 сотрудников — 2 CPU, 2–4 ГБ RAM, 10 ГБ диска без профиля `screenshots`; на время первой сборки лучше 2–4 CPU и 4 ГБ RAM (при 2 ГБ возможны медленная сборка и OOM на `npm ci`); для рабочей нагрузки — 4 CPU, 4–8 ГБ RAM, 20+ ГБ диска плюс запас под резервные копии. Подробнее — в [SYSTEM_REQUIREMENTS.md](SYSTEM_REQUIREMENTS.md).
- **Сеть:** встроенный HTTPS требует DNS A-запись домена на сервер и открытые входящие 80/443. Внешний режим требует доступности только со стороны прокси организации. Нужен исходящий доступ к GitHub (клонирование и обновления), Docker Hub (базовые образы и `alpine` для бэкапа), вашему SMTP-релею и `download.db-ip.com` для GeoIP.
- **Почта:** SMTP-релей с TLS (порт 587/STARTTLS или 465) и доверенным сертификатом. Собственный почтовый сервер платформа не поднимает.

Руководство с тем же порядком действий и пояснениями по сопровождению — [Установка на чистый сервер](https://github.com/calleograph/howmuchisthefish/wiki/Установка-на-чистый-сервер).

## Установка на сервер

### 1. Репозиторий и выпуск

```bash
sudo mkdir -p /opt/howmuchisthefish
sudo chown "$USER" /opt/howmuchisthefish
git clone https://github.com/calleograph/howmuchisthefish.git /opt/howmuchisthefish
cd /opt/howmuchisthefish
git checkout v1.4.1
```

Устанавливайте в постоянный каталог: путь подставляется в `ExecStart` systemd-служб автобэкапа и помощника обновлений. После переноса каталога эти службы нужно перенастроить (`./scripts/install.sh --from backup` и `--from root_helper`).

### 2. Подготовка deployment/.env

Секреты `DB_PASSWORD`, `JWT_SECRET`, `APP_MASTER_KEY`, `SCREENSHOT_INTERNAL_TOKEN` и `SEED_ADMIN_PASSWORD` установщик генерирует сам. До запуска достаточно скопировать шаблон и указать домен:

```bash
cp deployment/.env.example deployment/.env
chmod 600 deployment/.env
nano deployment/.env
```

Замените заглушки:

```dotenv
DOMAIN=hmf.example.org
PUBLIC_BASE_URL=https://hmf.example.org
```

`DOMAIN` и `PUBLIC_BASE_URL` заполняются и в режиме внешнего прокси: проверка `CHANGE_ME_*` выполняется при любом `--proxy`, а `PUBLIC_BASE_URL` (внешний адрес со схемой) используется в ссылках писем и трекинге. При желании сразу задайте `TRACKING_SECRET` (`openssl rand -hex 32`) отдельно от `JWT_SECRET`, `SEED_ADMIN_EMAIL`, `OIDC_*` и `INTEGRATIONS_ALLOWED_HOSTS`. Полное описание переменных — в [CONFIGURATION.md](CONFIGURATION.md) и [справочнике Wiki](https://github.com/calleograph/howmuchisthefish/wiki/Конфигурация-и-эксплуатация).

Другой рабочий порядок: запустить установщик без подготовки `.env`, дождаться остановки на этапе `secrets` со списком `CHANGE_ME_*`, заполнить файл и продолжить `./scripts/install.sh --from build` (или снова полный запуск с тем же `--proxy`). Если продолжать с `--from secrets` в режиме `external`, передайте `--proxy external`, иначе `TLS_MODE` перезапишется на `caddy`.

### 3. Запуск установщика

Установщик запускается **от обычного пользователя**, не через `sudo`:

```bash
./scripts/install.sh                 # встроенный HTTPS: Caddy + Let's Encrypt
./scripts/install.sh --proxy external  # за внешним reverse proxy организации
```

Скрипт сам вызывает `sudo`, где нужны права root, и проверяет членство в группе `docker`. Если он только что добавил пользователя в группу `docker`, установка остановится с просьбой войти заново: выйдите из SSH-сессии, зайдите снова и продолжите `./scripts/install.sh --from dirs` (для внешнего режима — с `--proxy external`).

Параметры:

| Параметр | Действие |
| --- | --- |
| `--proxy caddy` | Встроенный HTTPS (`compose.caddy.yml`); по умолчанию. |
| `--proxy external` | Без Caddy (`compose.external-proxy.yml`), backend/frontend только на `127.0.0.1`. |
| `--from <этап>` | Продолжить с указанного этапа. |
| `--dry-run` | Показать план этапов без изменений. |

Этапы идут в фиксированном порядке:

`prerequisites → dirs → secrets → build → database → migrations → seed → geoip → services → healthcheck → proxy → backup → root_helper → done`

Что происходит:

1. **prerequisites** — установка недостающих apt-пакетов, проверка ОС/диска/портов/`.env` через `scripts/preflight.sh` (предупреждает при <15 ГБ свободного места, отказывает при <5 ГБ, подсказывает команды расширения LVM). При необходимости добавляет пользователя в группу `docker`.
2. **dirs, secrets** — создаёт `deployment/.env`, генерирует `DB_PASSWORD`, `JWT_SECRET`, `APP_MASTER_KEY`, `SCREENSHOT_INTERNAL_TOKEN` (64 hex) и `SEED_ADMIN_PASSWORD` (24 hex), записывает `TLS_MODE`.
3. **build** — локальная сборка образов из исходников с профилем `screenshots`. На медленных виртуальных дисках `chown`/копирование `node_modules` в overlay2 занимает долго (это не зависание; проверка прогресса — в [диагностике](https://github.com/calleograph/howmuchisthefish/wiki/Диагностика)).
4. **database, migrations, seed** — запуск PostgreSQL, ожидание `pg_isready`, `npx prisma migrate deploy`, `node prisma/seed.js`: первый администратор, четыре встроенные обучающие страницы и шаблон страницы предупреждения. Демо-данные не создаются, если `SEED_DEMO` не задан как `true`.
5. **geoip** — попытка скачать DB-IP Lite City (~120 МБ) в `deployment/geoip/dbip-city-lite.mmdb`; ошибка сети не фатальна.
6. **services, healthcheck** — `docker compose ... up -d` (без профиля `screenshots`) и ожидание `/health` до 60 секунд.
7. **proxy** — сообщение о режиме публикации.
8. **backup** — ключ `/var/lib/howmuchisthefish/backup.key` (root:root, `600`, одна base64-строка; существующий не перезаписывается) и systemd-таймер `howmuchisthefish-backup.timer` (`OnCalendar=*-*-* 03:15:00`, `Persistent=true`, `--keep 14`).
9. **root_helper** — каталог обмена `/var/lib/howmuchisthefish/updater` (uid 10001, `700`) и systemd-служба/таймер `howmuchisthefish-updater` для обновления и бэкапа из интерфейса.

В окружении без `systemd` этапы `backup` и `root_helper` пропускаются с сообщением (ключ и таймер не создаются, обновление и бэкап остаются в CLI).

`services` не запускает `screenshot-service`. Чтобы включить превью и клонирование страниц после установки:

```bash
cd /opt/howmuchisthefish/deployment
docker compose -f compose.yml -f compose.caddy.yml --profile screenshots up -d
# для внешнего режима:
# docker compose -f compose.yml -f compose.external-proxy.yml --profile screenshots up -d
```

`SCREENSHOT_INTERNAL_TOKEN` уже сгенерирован. Без профиля редактор страниц работает без превью и клонирования.

### 4. Первый вход

1. Откройте `PUBLIC_BASE_URL` (например, `https://hmf.example.org`).
2. Войдите под `SEED_ADMIN_EMAIL` (по умолчанию `admin@example.local`) и паролем `SEED_ADMIN_PASSWORD` из `deployment/.env`.
3. При `REQUIRE_MFA_FOR_ADMINS=true` (по умолчанию) администратор без TOTP получает ограниченный токен `mfaPending` и попадает на страницу «Безопасность аккаунта» (`/security`). Нажмите «Настроить TOTP», отсканируйте QR-код или скопируйте секрет, введите шестизначный код и нажмите «Включить». Страница обновляет сессию через refresh-токен, признак `mfaPending` снимается; при следующем входе потребуется код TOTP.
4. В блоке «Смена пароля» укажите текущий и новый пароль (минимум 10 символов, не менее 4 различных символов). Остальные сессии отзываются.
5. Добавьте SMTP в «Настройки → SMTP» → «Новое подключение», заполните поля, сохраните и проверьте кнопкой «Тест». Самоподписанный сертификат релея отклоняется (`rejectUnauthorized: true`), TLS обязателен.

`COOKIE_SECURE=false` нужно только для HTTP-стенда в LAN — без него браузер не сохранит refresh-cookie по HTTP. В production с HTTPS оставляйте `true`.

## Внешний reverse proxy

В режиме `--proxy external` Caddy не запускается. Публикуются только loopback-порты: backend `127.0.0.1:${BACKEND_PORT:-3000}`, frontend `127.0.0.1:${FRONTEND_PORT:-8080}`. PostgreSQL наружу не публикуется.

`frontend/nginx.conf` уже проксирует на backend `/api/` (`client_max_body_size 10m`), `= /health`, `/lp/`, `/t/`, `/q/`, `/warning/`, `= /metrics`. Поэтому внешний nginx может направлять всё на frontend:

```nginx
server {
    listen 443 ssl;
    server_name hmf.example.org;

    # сертификаты и параметры TLS — ваши

    client_max_body_size 20m;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Лимит загрузки на внешнем прокси не должен быть меньше лимита backend (10 МБ); значение `20m` оставляет запас для заголовков и больших HTML/ZIP. Можно также направлять `/api/*`, `/lp/*`, `/t/*`, `/q/*`, `/warning/*`, `/health`, `/metrics` прямо на `127.0.0.1:3000`, а остальное — на `127.0.0.1:8080`.

`TRUST_PROXY` должен равняться числу доверенных прокси между клиентом и backend на пути API-запросов:

- режим `caddy` (Caddy → backend для `/api/*`) — `1`;
- внешний прокси → frontend → backend — `2`;
- внешний прокси → backend напрямую для API-путей — `1`;
- без прокси — `0` или `false`.

Если значение меньше, в аудите и трекинге будет адрес прокси; если больше — возможна подмена `X-Forwarded-For`.

TLS для собственных доменов учебных страниц во внешнем режиме настраивается на вашем прокси. On-demand TLS через `/internal/tls-ask` работает только в режиме `caddy`: Caddy выпускает сертификат для домена только со статусом `VERIFIED` и обслуживает на таком домене `/lp/*` и `/t/*`.

## SMTP и почтовая доставка

После входа: «Настройки → SMTP» → «Новое подключение». Поля: название, хост, порт, «TLS/STARTTLS» (включено), пользователь и пароль (опционально), адрес отправителя, лимит писем в минуту через профиль. Кнопка «Тест» отправляет проверочное письмо и обновляет статус профиля. Профиль можно изменить («Изменить») или удалить («Удалить»), если он не используется кампаниями.

Проверка TLS на тестовом релее (только для разработки/стенда):

```bash
./tests/live/smtp-tls-certs.sh
docker compose -f docker-compose.yml -f docker-compose.smtp-tls.yml up -d
# В UI: smtp-tls:587 (TLS) — тест проходит; smtp-tls:588 (самоподписанный) — отклоняется.
```

Подробнее — [SMTP_SETUP.md](SMTP_SETUP.md) и [SMTP и доставка писем](https://github.com/calleograph/howmuchisthefish/wiki/SMTP-и-доставка-писем).

## OIDC (корпоративный SSO)

В `deployment/.env` задайте:

```dotenv
OIDC_ENABLED=true
OIDC_ISSUER_URL=https://idp.example.org/realms/company
OIDC_CLIENT_ID=howmuchisthefish
OIDC_CLIENT_SECRET=<секрет клиента>
OIDC_REDIRECT_URI=https://hmf.example.org/api/auth/oidc/callback
OIDC_DEFAULT_ROLE=VIEWER
```

`OIDC_REDIRECT_URI` должен совпадать с зарегистрированным в IdP (если оставить пустым, backend соберёт адрес из `PUBLIC_BASE_URL` и `/api/auth/oidc/callback`). После изменения `.env` пересоздайте backend: `cd deployment && docker compose -f compose.yml -f compose.caddy.yml up -d backend` (или `compose.external-proxy.yml`). На странице входа появится кнопка «Войти через корпоративный IdP (OIDC)»; новый пользователь создаётся при первом входе с ролью `OIDC_DEFAULT_ROLE`.

Вход реализован через OIDC Authorization Code + PKCE. SAML 2.0 не поддерживается — используйте OIDC-совместимый провайдер (Keycloak, Microsoft Entra ID, Okta, AD FS с OIDC). Локальная проверка с тестовым Dex:

```bash
docker compose -f docker-compose.yml -f docker-compose.oidc.yml up -d
# Добавьте в /etc/hosts на машине браузера: 127.0.0.1 dex
# Вход: кнопка OIDC → oidc.user@example.local / Password123! (роль VIEWER)
```

Dev-override использует `OIDC_ALLOW_INSECURE=true` только для HTTP-issuer тестового Dex; в production issuer должен работать по HTTPS. Подробнее — [Интеграции и SSO](https://github.com/calleograph/howmuchisthefish/wiki/Интеграции-и-SSO).

## GeoIP, курс и страница предупреждения

Этап `geoip` скачивает offline-базу DB-IP Lite City (~120 МБ) в `deployment/geoip/dbip-city-lite.mmdb`; в контейнере файл доступен по `GEOIP_DB_PATH=/data/geoip/dbip-city-lite.mmdb`. Если сети не было, установка продолжается без геообогащения. Загрузить или обновить базу позже:

```bash
./scripts/update-geoip.sh
cd deployment && docker compose -f compose.yml -f compose.caddy.yml restart backend
```

Скрипт не скачивает свежий файл чаще 30 дней без `--force`, проверяет gzip и размер. Атрибуция: **IP Geolocation by DB-IP (https://db-ip.com), CC BY 4.0**. Без базы события сохраняются без гео; приватные IP помечаются как внутренняя сеть и не геолоцируются. Следите, чтобы `TRUST_PROXY` соответствовал числу прокси (см. выше).

После входа в «Настройки → Курс и предупреждение» укажите URL курса, при необходимости отредактируйте письмо после завершения кампании и шаблон страницы предупреждения `/warning/:token`. Для отправки формы без явных post-actions сотрудник попадает на эту страницу (без скриптов по CSP). Права: глобальные настройки требуют `settings:manage`, шаблоны предупреждения — `content:manage`. Подробнее — [Первоначальная настройка](https://github.com/calleograph/howmuchisthefish/wiki/Первоначальная-настройка).

## Проверка после установки

```bash
cd /opt/howmuchisthefish/deployment
docker compose -f compose.yml -f compose.caddy.yml ps
curl -fsS https://hmf.example.org/health
curl -fsS https://hmf.example.org/api/auth/methods
systemctl list-timers howmuchisthefish-backup.timer howmuchisthefish-updater.timer
sudo ls -l /var/lib/howmuchisthefish/backup.key
```

Ожидается `/health` с кодом 200 и `{"status":"ok","checks":{"app":"ok","database":"ok","queue":"ok"}}`, активные таймеры и ключ бэкапа `root:root` с правами `600`. Для внешнего режима подставьте `compose.external-proxy.yml` и проверяйте публичный адрес через ваш прокси.

## Резервные копии и обновление

- Автобэкап: `howmuchisthefish-backup.timer` (ежедневно 03:15 по локальному времени, `Persistent=true`, `--keep 14`), ключ `/var/lib/howmuchisthefish/backup.key` (root, `600`). Журнал — `journalctl -u howmuchisthefish-backup.service`. Без `systemd` таймер и ключ не создаются.
- Ручной бэкап: `sudo ./scripts/backup.sh --label pre-change --password-file /var/lib/howmuchisthefish/backup.key`; без ключа пароль генерируется и печатается один раз. Offsite-хук — `BACKUP_OFFSITE_CMD` (для таймера — `/etc/default/howmuchisthefish-backup`).
- Проверка архива: `sudo ./scripts/verify-backup.sh backups/<файл>.tar.gz.enc` (сам берёт читаемый канонический ключ; можно передать `--password-file`).
- Восстановление: `sudo ./scripts/restore.sh backups/<файл>.tar.gz.enc` интерактивно или `--force --password-file /var/lib/howmuchisthefish/backup.key`; подробности и учебный restore-drill — в [BACKUP_RESTORE.md](BACKUP_RESTORE.md).
- Обновление из интерфейса: «Настройки → Обновление» (`admin:update`, по умолчанию `ADMIN`) — «Проверить обновления», «Обновить до …», автоматический бэкап и откат. Помощник устанавливается этапом `root_helper`; без `systemd` вкладка сообщает «Помощник не отвечает».
- Ручное обновление: бэкап и `verify-backup.sh`, `git checkout vX.Y.Z`, сборка с `-f compose.yml -f compose.caddy.yml` (или `compose.external-proxy.yml`), обязательный шаг `docker compose ... run --rm backend npx prisma migrate deploy`, затем `up -d` и проверка `/health`. Простое `up -d --build` миграции не применяет. Подробная процедура и откат — в [UPDATE.md](UPDATE.md).

## Локальное демо (dev)

Для локального стенда без production-настроек и внешнего SMTP в корне репозитория есть dev-композиция с Mailpit и сервисом превью:

```bash
docker compose up -d --build
```

- Приложение: <http://localhost:8080>; вход `admin@example.local` / `DevAdmin12345!` (переопределяется `SEED_ADMIN_PASSWORD`). Созданы также `operator@example.local`, `viewer@example.local`, `auditor@example.local` с тем же паролем.
- Mailpit: <http://localhost:8025> (SMTP `127.0.0.1:1025`), письма никуда не уходят наружу.
- Данные: тома `pgdata`, `storage`; удалить: `docker compose down -v`.
- В dev-композиции `NODE_ENV=development`, `COOKIE_SECURE=false`, `REQUIRE_MFA_FOR_ADMINS=false`, `SMTP_ALLOW_INSECURE=true`, `SEED_DEMO=true` — это только для локальной машины. Для сервера используйте `scripts/install.sh`.

## Удаление

```bash
cd /opt/howmuchisthefish/deployment
docker compose -f compose.yml -f compose.caddy.yml down
# удалить данные томов:
# docker compose -f compose.yml -f compose.caddy.yml down -v
# затем вручную удалить /var/lib/howmuchisthefish и backups/, если они больше не нужны
```

Для внешнего режима подставьте `compose.external-proxy.yml`. Каталог `/var/lib/howmuchisthefish` (ключ бэкапа, каталог обмена) и `backups/` скрипт `down` не удаляет.

## Если что-то пошло не так

Коротко:

- установка остановилась после добавления в группу `docker` — выйдите из SSH, войдите заново, продолжите `./scripts/install.sh --from dirs`;
- остались `CHANGE_ME_*` — заполните `deployment/.env` и продолжайте `./scripts/install.sh --from build`;
- первая сборка долго идёт — проверьте рост `write_bytes` в `/proc/<pid>/io`, дождитесь завершения (подробнее — в Wiki «Диагностика»);
- мало места или LVM не выделен целиком — `scripts/preflight.sh` печатает команды `lvextend`/`resize2fs`;
- `/health` 503 — проверьте `postgres`, логи backend и `/health` из контейнера.

Полный разбор по симптомам — [Диагностика](https://github.com/calleograph/howmuchisthefish/wiki/Диагностика); эксплуатационный runbook — [OPERATIONS.md](OPERATIONS.md).
