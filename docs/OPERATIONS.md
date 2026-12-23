# Эксплуатация (runbook)

HowMuchIsTheFish v1.4.1 (актуализировано 23.12.2026). Штатная конфигурация — одна ВМ с Docker Compose (ADR-0001); рекомендации по масштабированию и HA — в конце. Статьи для читателя также опубликованы в [GitHub Wiki](https://github.com/calleograph/howmuchisthefish/wiki).

## 1. Состав и порты

| Сервис | Назначение | Порты (наружу) | Данные |
|---|---|---|---|
| `backend` | NestJS API + worker pg-boss + планировщик | нет (внутри сети compose; `3000` только в external-proxy на `127.0.0.1`) | том `app-storage` (`/data/storage`: отчёты, скриншоты, ассеты страниц, вложения шаблонов) + каталог обмена updater |
| `frontend` | nginx + SPA, проксирует `/api`, `/lp`, `/t`, `/q`, `/warning`, `/health`, `/metrics` | нет (в external-proxy `127.0.0.1:8080`) | — |
| `postgres` | PostgreSQL 16: данные, сессии, очередь pg-boss | нет | том `postgres-data` |
| `caddy` (режим `caddy`) | HTTPS (ACMECE on-demand для доменов страниц через `/internal/tls-ask`) | `80`, `443` | `caddy-data`, `caddy-config` |
| `screenshot-service` (профиль `screenshots`) | Playwright/Chromium: превью и клонирование страниц | нет | — |
| `mailpit` (только dev) | Тестовый SMTP и веб-интерфейс | `127.0.0.1:1025`, `127.0.0.1:8025` | — |

Проверка состояния (из каталога `deployment/`): `docker compose -f compose.yml -f compose.caddy.yml ps` при `TLS_MODE=caddy` или `docker compose -f compose.yml -f compose.external-proxy.yml ps` при `TLS_MODE=external`. Имена override-файлов выбираются по `TLS_MODE` в `deployment/.env` (`caddy` → `compose.caddy.yml`, `external` → `compose.external-proxy.yml`, а не `compose.external.yml`). Для профиля скрапера команды `up` выполняются с флагом `--profile screenshots`.

## 2. Обновление версии

### 2.1 Из веб-интерфейса (root-helper)

1. «Настройки → Обновление» → «Проверить обновления». Root-helper (`howmuchisthefish-updater.timer`, systemd) читает `version_info.json` из каталога обмена `/var/lib/howmuchisthefish/updater` (права `700`, владелец uid 10001) и сверяет с GitHub Releases (`SAP_GITHUB_REPO`).
2. «Обновить до …» (вкладка и кнопка видны роли `ADMIN` — право `admin:update`) → root-helper (`scripts/root-helper/apply_update.sh`) выполняет: шифрованный бэкап (`--password-file /var/lib/howmuchisthefish/backup.key`, root-only) → `git checkout vX` → `docker compose build` → `prisma migrate deploy` → `docker compose up -d` → healthcheck 60 с.
3. При сбое миграции или healthcheck — автоматический откат: `git checkout` предыдущей версии, пересборка, `restore.sh --force --password-file ...` (БД + storage + `.env`), повторный запуск и запись результата в `history.ndjson`/`report.json`.
4. Все шаги и результат видны в UI и в `update.log` каталога обмена.

### 2.2 Вручную (CLI)

```bash
cd /opt/howmuchisthefish/deployment    # каталог deployment установки
source ../scripts/lib/composelib.sh
COMPOSE=(docker compose $(hmf_compose_files "$PWD"))   # -f compose.yml + нужный override
sudo bash ../scripts/backup.sh --label "pre-update-$(cat ../VERSION)" --password-file /var/lib/howmuchisthefish/backup.key
sudo bash ../scripts/verify-backup.sh ../backups/<созданный-архив>.tar.gz.enc --password-file /var/lib/howmuchisthefish/backup.key
(cd .. && git fetch --tags && git checkout vX)        # например v1.4.1
"${COMPOSE[@]}" --profile screenshots build           # или без --profile, если скрапер не используется
"${COMPOSE[@]}" run --rm backend npx prisma migrate deploy   # обязательно: up -d --build миграции сам НЕ применяет
"${COMPOSE[@]}" up -d
"${COMPOSE[@]}" --profile screenshots up -d           # если используется скрапер
curl -fsS https://<DOMAIN>/health
```

Откат: `git checkout vOLD && build && migrate deploy && up -d`; при несовместимой схеме — `bash scripts/restore.sh backups/<pre-update>.tar.gz.enc` (интерактивно или `--force --password-file`).

## 3. Резервное копирование и восстановление

- **RPO** при ежедневном автобэкапе (03:15) — до 24 ч; при запуске каждые 4 часа — до 4 ч; offsite-копия отстаёт на время выгрузки/расписания владельца. **RTO** (восстановление на том же хосте) — до 1–2 ч, целевой ≤ 4 ч. Реальные цифры зависят от размера БД/тома и скорости диска.
- Что входит в бэкап: `pg_dump -Fc` (включая очередь pg-boss и сессии), tar тома `app-storage`, `deployment/.env`, `manifest.json` (`label`, `createdAt`, `version`). Архив шифруется AES-256-CBC/PBKDF2 (openssl), пароль — только через stdin/`--password-file`, не в argv.
- **Ключ шифрования:** `/var/lib/howmuchisthefish/backup.key` (владелец root, `chmod 600`, одна base64-строка). Создаётся идемпотентно установщиком (`scripts/install.sh`, этап `backup`; существующий не перезаписывается) и используется таймером, root-helper (кнопка «Бэкап» в UI), `apply_update.sh` и автооткатом. Храните копию ключа отдельно от бэкапов — без неё архивы не расшифровать.
- Ручной запуск: `./scripts/backup.sh --label manual-YYYYMMDD` (без ключа пароль генерируется и печатается один раз — обратная совместимость) или `./scripts/backup.sh --password-file /var/lib/howmuchisthefish/backup.key`; путь по умолчанию можно задать env `BACKUP_PASSWORD_FILE` (поддерживают `backup.sh`, `restore.sh`, `verify-backup.sh`).
- Хранение: `backups/` (права `700`); ротация `--keep N` (по умолчанию 10; таймер — 14). Локальные копии лежат на том же хосте — для защиты от потери ВМ настройте offsite-хук (ниже).
- **Автобэкап (systemd):** установщик ставит и включает `howmuchisthefish-backup.timer` (`OnCalendar=*-*-* 03:15:00`, `Persistent=true` — пропущенный запуск выполняется после включения хоста) и oneshot `howmuchisthefish-backup.service`: `backup.sh --keep 14 --password-file /var/lib/howmuchisthefish/backup.key`, метка `scheduled-*`, `TimeoutStartSec=0`. Проверка: `systemctl list-timers howmuchisthefish-backup.timer`, `systemctl status howmuchisthefish-backup.service`, `journalctl -u howmuchisthefish-backup.service`. Время 03:15 — локальное время хоста. В non-systemd окружении (контейнер/демо) этап `backup` пропускается, ручной запуск работает как раньше.
- **Offsite-хук `BACKUP_OFFSITE_CMD`:** необязательная команда; `backup.sh` выполняет её через `sh -c` после создания и проверки архива. Путь к свежему архиву передаётся в env `BACKUP_FILE` и как позиционный `$1` (примеры: `BACKUP_OFFSITE_CMD='rclone copy "$BACKUP_FILE" remote:hmf-backups/'`, `BACKUP_OFFSITE_CMD='rsync -a "$BACKUP_FILE" backup@host:/srv/hmf-backups/'`). Пусто/не задано — шаг пропускается. Ошибка хука не удаляет локальный архив, но печатает предупреждение и `backup.sh` завершается с ненулевым кодом (systemd покажет failed). Для таймера команду задают в `/etc/default/howmuchisthefish-backup` (`BACKUP_OFFSITE_CMD=...`; файл читается при каждом запуске сервиса; при секретах в команде — `chmod 600`). Пароли и ключи в лог не выводятся.
- **Проверка архива без восстановления:** `./scripts/verify-backup.sh backups/<имя>.tar.gz.enc --password-file /var/lib/howmuchisthefish/backup.key` (или env `BACKUP_PASSWORD_FILE`; без флага используется канонический ключ, если он читается). Скрипт расшифровывает архив во временный каталог (удаляется по `trap`), проверяет `tar -tzf`, `manifest.json` (`label`/`createdAt`/`version`), `storage.tar.gz` (если есть), наличие `database.dump` и его читаемость через `pg_restore --list` (host `pg_restore`, иначе `docker compose exec postgres pg_restore --list` — как в `restore.sh`). Печатает manifest/версию, имя БД, версию PostgreSQL и список таблиц; `exit 0` при успехе, ненулевой — при ошибке.
- Восстановление:

```bash
./scripts/restore.sh backups/<имя>.tar.gz.enc                    # интерактивно, подтверждение именем проекта
./scripts/restore.sh backups/<имя>.tar.gz.enc --force --password-file /var/lib/howmuchisthefish/backup.key
```
Восстанавливаются БД, `app-storage`, `deployment/.env`; перед заменой создаётся страховочная копия `pre-restore-*` тем же ключом, что передан в `--password-file` (или каноническим ключом, если он читается; иначе разовый пароль в `backups/.pre-restore.pass`, `600`); после — `prisma migrate deploy` и подъём сервисов с override-файлом согласно `TLS_MODE`.

### Автобэкап: альтернатива cron (если не используется systemd)

```cron
15 3 * * * cd /opt/howmuchisthefish && BACKUP_PASSWORD_FILE=/var/lib/howmuchisthefish/backup.key ./scripts/backup.sh --label "scheduled-$(date +\%Y\%m\%d)" --keep 14 >> /var/log/hmf-backup.log 2>&1
```

Ключ можно создать вручную (тот же формат и путь, что у `install.sh`): `sudo sh -c 'umask 077; openssl rand -base64 24 > /var/lib/howmuchisthefish/backup.key' && sudo chmod 600 /var/lib/howmuchisthefish/backup.key`. Тот же ключ используется для ручного restore/verify.

### Runbook: restore-drill на отдельном стенде

Восстановление проверяется регулярно (рекомендуется ежемесячно и после изменений схемы/обновлений) **не на production-хосте**, а на отдельной ВМ/стенде или изолированной копии проекта с другим `COMPOSE_PROJECT_NAME`, свободными портами и отдельными томами.

1. **Проверить архив на исходном хосте (без восстановления):** `./scripts/verify-backup.sh backups/<архив>.tar.gz.enc --password-file /var/lib/howmuchisthefish/backup.key` — `exit 0`, зафиксировать `manifest` (`label`/`createdAt`/`version`).
2. **Подготовить изолированный каталог и `.env` (для стенда на одном хосте с рабочей системой — обязательно отдельный каталог и флаг `--keep-env` ниже):** скопировать проект в `/opt/hmf-restore-drill` (`scripts/` и `deployment/`). Основой учебного `deployment/.env` сделать копию заполненного `.env` (в нём уже есть `SCREENSHOT_INTERNAL_TOKEN` и прочие обязательные переменные). Поменять в ней: `COMPOSE_PROJECT_NAME=hmf-drill`, `TLS_MODE=external`, свободные loopback-порты `BACKEND_PORT=13000` и `FRONTEND_PORT=18080`, `COOKIE_SECURE=false` (для входа по HTTP) и `PUBLIC_BASE_URL=http://localhost:18080` (чтобы тестовые ссылки не вели на боевой домен). `DB_PASSWORD` не менять — с ним инициализируется новый том БД учебного стенда. Скопировать архив и ключ защищённым каналом (не в репозиторий).
   - Почему нельзя без `--keep-env` просто поправить `.env`: `restore.sh` без этого флага перезаписывает `deployment/.env` файлом `env.backup` из архива **после** страховочной копии, и все последующие `docker compose stop backend`, `DROP DATABASE sap` и `up -d` уходят в проект по `COMPOSE_PROJECT_NAME` из архива (то есть в рабочую установку на этом хосте). С `--keep-env` `.env` не меняется и цель страховочной копии совпадает с целью восстановления.
3. **Поднять БД учебного проекта и образы (до запуска `restore.sh`):** из каталога `/opt/hmf-restore-drill/deployment` выполнить `docker compose -f compose.yml -f compose.external-proxy.yml up -d postgres` и `docker compose -f compose.yml -f compose.external-proxy.yml build`. Это нужно, потому что шаг страховочной копии `restore.sh` выполняет `pg_dump` в запущенном контейнере `postgres` учебного проекта — при незапущенной БД он остановится с ошибкой до восстановления (это защитное поведение, отключаемое только ручным запуском БД).
4. **Восстановить:** `cd /opt/hmf-restore-drill && time sudo ./scripts/restore.sh <архив>.tar.gz.enc --keep-env` — в интерактивном режиме (без `--force`) скрипт попросит ввести `COMPOSE_PROJECT_NAME` (`hmf-drill`), затем пароль расшифровки архива. Страховочный архив `pre-restore-*` создастся в `backups/` учебного каталога; `.env` останется с параметрами drill. Длительность шага фиксируем, но полный RTO считаем с учётом времени подъёма сервисов из п. 5.
5. **Проверить результат:** подождать 10–30 секунд и опросить `curl -fsS http://127.0.0.1:18080/health` (или backend напрямую `http://127.0.0.1:13000/health`) до `{"status":"ok","checks":{"app":"ok","database":"ok","queue":"ok"}}`; войти администратором на `http://localhost:18080`; сверить количество неудалённых кампаний, сотрудников и событий с моментом бэкапа (`docker compose -p hmf-drill -f deployment/compose.yml -f deployment/compose.external-proxy.yml exec -T postgres psql -U sap -d sap -c 'SELECT count(*) FROM campaigns WHERE "deletedAt" IS NULL;'`); проверить файлы в томе `app-storage` (`docker run --rm -v hmf-drill_app-storage:/data alpine ls -la /data`) и версию из manifest. На drill-стенде не запускать кампании/рассылки: в базе лежат настоящие адреса и рабочие SMTP-профили.
6. **Зафиксировать и убрать:** записать в журнал дату, имя архива, `createdAt` (RPO = время от `createdAt` до инцидента/восстановления), фактический RTO, результат проверок и замечания. Удалить стенд: `cd /opt/hmf-restore-drill/deployment && docker compose -p hmf-drill -f compose.yml -f compose.external-proxy.yml down -v --remove-orphans`, затем удалить весь каталог `rm -rf /opt/hmf-restore-drill` (в нём остаются `.env` и страховочные архивы с секретами) и временные копии архива/ключа. На отдельной чистой ВМ drill-стенда `--keep-env` тоже безопаснее, если `.env` был подготовлен вручную.

- Порядок с `--keep-env` проверен живым прогоном 23.12.2026 в изолированном compose-проекте на dev-хосте (восстановлены дамп, хранилище и `.env` стенда сохранён; соседний dev-проект не затронут). Рабочий production-стенд для drill не используется.

## 4. Мониторинг и алерты

- **`GET /health`** — liveness/readiness: `{status:"ok"|"degraded", checks:{app,database,queue}}`; при `degraded` возвращает **HTTP 503** (проверка БД/очереди pg-boss не прошла), Docker healthcheck (`r.ok`) и установщик считают контейнер unhealthy. Версия не раскрывается.
- **`GET /metrics`** — Prometheus-формат: `hmf_campaigns_total{status}`, `hmf_dispatches_total{state}`, `hmf_campaign_events_total`, `hmf_active_sessions`, `hmf_queue_jobs_pending` (из `pgboss.job`). Если задан `METRICS_TOKEN`, требуется `Authorization: Bearer <token>`.
- **Логи** — pino JSON в stdout Docker (`docker compose logs backend`), секреты/тела форм редактируются (`redact`). Рекомендуется сбор через journald/vector/loki.
- **Аудит** — таблица `audit_logs` + UI «Журнал аудита» (роль AUDITOR/ADMIN), экспорт CSV; retention настраивается (по умолчанию 365 дней). Очистка событий/захваченных значений выполняется планировщиком раз в час по настройкам `retention`.

Рекомендуемые алерты (пример Prometheus):

```yaml
groups:
  - name: hmf
    rules:
      - alert: HmfBackendDown
        expr: up{job="hmf"} == 0
        for: 2m
        labels: {severity: critical}
      - alert: HmfQueueBacklog
        expr: hmf_queue_jobs_pending > 1000
        for: 10m
        labels: {severity: warning}
      - alert: HmfDeliveryFailures
        expr: increase(hmf_dispatches_total{state="FAILED"}[15m]) > 10
        labels: {severity: warning}
      - alert: HmfDiskSpaceLow
        expr: (node_filesystem_avail_bytes{mountpoint="/"} / node_filesystem_size_bytes{mountpoint="/"}) < 0.15
        for: 15m
        labels: {severity: warning}
      - alert: HmfTlsCertExpiringSoon
        expr: probe_ssl_earliest_cert_expiry - time() < 14 * 86400
        labels: {severity: warning}
```

## 5. Типовые инциденты

| Симптом | Диагностика | Действия |
|---|---|---|
| Карта/гео пустые | лог backend `GeoIP база не найдена`; `ls deployment/geoip/` | `./scripts/update-geoip.sh`, перезапустить backend (R-21/Q-09) |
| Письма после кампании не уходят | статус кампании `FINISHED`; `audit_logs action=campaign.notification_sent`; логи backend/почтовой очереди; SMTP-профиль | проверить SMTP, нажать «Отправить уведомления» (дошлёт неуведомлённым), проверить `CampaignTarget.notifiedAt` |
| Сотрудник не видит значения полей | у пользователя нет права `secrets:reveal` (обычно только ADMIN) | войти администратором/выдать право, раскрытие пишется в аудит |

| Симптом | Диагностика | Действия |
|---|---|---|
| Кампания RUNNING, письма не уходят | `GET /api/campaigns/:id/dispatches`; `hmf_queue_jobs_pending`; логи backend (`pg-boss error`, `SMTP`) | Проверить SMTP-профиль («Настройки → SMTP → Тест»), лимит `maxPerMinute`, окно рассылки; при FAILED/UNCERTAIN — «Повторить» в карточке кампании (только RUNNING) |
| Письма отклоняются SMTP | Логи: `rejectUnauthorized`, `self-signed certificate`, `535` | Проверить TLS/сертификат релея (самоподписанные не принимаются), логин/пароль; обновить пароль в профиле |
| Кастомный домен не получает сертификат | `GET /api/domains`, `dig TXT _howmuchisthefish-challenge.<host>`; логи Caddy | Убедиться, что домен VERIFIED, DNS указывает на сервер, порт 80 доступен для HTTP-01; проверить `curl http://127.0.0.1:3000/internal/tls-ask?domain=<host>` (в режиме caddy) |
| Все входы отвечают 429 | Таблица `login_attempts` (email/IP за 5 мин) | Подождать 5 минут или очистить старые записи: `DELETE FROM login_attempts WHERE "createdAt" < now() - interval '5 minutes'` (не удаляя аудит `audit_logs`) |
| Растёт диск | `du -sh /var/lib/docker/volumes/*`; размер `audit_logs`, `campaign_events`, `pgboss.job` | Настроить retention в «Настройки → Система»; очистить старые бэкапы/логи; проверить `hmf_queue_jobs_pending` |
| Потеря доступа администратора | — | `docker compose exec -e RESET_EMAIL=... -e RESET_PASSWORD=... backend npm run reset-admin-password` (или `RESET_PASSWORD_STDIN=1`, пароль через stdin; сбрасывает TOTP и сессии) |
| Подозрение на утечку секретов | Аудит `credential.reveal`, `auth.login_failed`, сессии | Сменить `JWT_SECRET`/`APP_MASTER_KEY`/`CREDENTIAL_ENCRYPTION_KEY` (см. §6), отозвать всех пользователей (смена пароля/TOTP), проверить `audit_logs`, восстановить из чистого бэкапа при необходимости |

## 6. Секреты и ключи

| Переменная | Назначение | Ротация |
|---|---|---|
| `DB_PASSWORD` | Пароль PostgreSQL | Сменить в БД и `.env`, перезапустить backend/postgres (или пересоздать том) |
| `JWT_SECRET` | Подпись access-JWT; из него также выводится `TRACKING_SECRET`, если не задан | Смена инвалидирует все сессии и старые трекинг-ссылки (письма уже отправленных кампаний перестанут трекаться — выполнять между кампаниями) |
| `TRACKING_SECRET` | Подпись трекинг-ссылок/редиректов/nonce | То же; задайте отдельно, чтобы не зависеть от `JWT_SECRET` |
| `APP_MASTER_KEY` | Шифрование SMTP-паролей, секретов вебхуков/синхронизации, TOTP-секретов | Без перешифровки данных смена делает их нечитаемыми (потребуется перезаполнить SMTP/интеграции и перевыпустить TOTP) |
| `CREDENTIAL_ENCRYPTION_KEY` | Захваченные значения форм | Смена делает старые захваченные значения нерасшифровываемыми (по умолчанию они и так удаляются через 30 дней) |
| `SEED_ADMIN_PASSWORD` | Первый администратор (только seed) | Сменить пароль в UI после первого входа |
| `SCREENSHOT_INTERNAL_TOKEN` | Доступ backend → screenshot-service | Сменить в `.env` и перезапустить оба сервиса |
| `METRICS_TOKEN` | Защита `/metrics` | Сменить в `.env`, перезапустить backend, обновить scrape-конфиг |

Секреты хранятся только в `deployment/.env` (права `600`) или secret manager (Docker secrets/Vault) с пробросом в env; в репозиторий и образы не попадают (проверяется `gitleaks` и `scripts/ci/private_data_scan.sh`).

> **Важно (D-22):** KMS/Vault, версионирования и автоматической ротации/перешифровки ключей в v1.4.1 нет. Не меняйте `APP_MASTER_KEY`/`CREDENTIAL_ENCRYPTION_KEY`/`JWT_SECRET`/`TRACKING_SECRET` «на всякий случай»: без перешифровки секреты в БД/захваченные значения/сессии/старые трекинг-ссылки станут нечитаемыми; планируйте ротацию между кампаниями и с повторным вводом секретов.

## 7. Проверка OIDC и SMTP TLS на стенде

- **OIDC (Dex)**: `docker compose -f docker-compose.yml -f docker-compose.oidc.yml up -d`; добавить `127.0.0.1 dex` в `/etc/hosts` (dev-issuer `http://dex:5556/dex`); на странице входа появится кнопка «Войти через корпоративный IdP (OIDC)»; тестовый пользователь `oidc.user@example.local / Password123!` (роль `VIEWER`). В production — `OIDC_*` реального IdP с HTTPS.
- **SMTP TLS**: `./tests/live/smtp-tls-certs.sh`; `docker compose -f docker-compose.yml -f docker-compose.smtp-tls.yml up -d`; SMTP-профиль `smtp-tls:587` (STARTTLS, доверенный CA) проходит тест, `smtp-tls:588` (самоподписанный) — отклоняется.


## 7a. GeoIP-база (v1.1)

- Файл `deployment/geoip/dbip-city-lite.mmdb` (~120 МБ) монтируется в backend read-only (`/data/geoip/dbip-city-lite.mmdb`, env `GEOIP_DB_PATH`); в git/образ не входит.
- Загрузка/обновление: `./scripts/update-geoip.sh` (скачивает DB-IP Lite City за текущий/предыдущий месяц, проверяет gzip и размер, не скачивает повторно чаще 30 дней; `--force` — принудительно). Этап `geoip` в `install.sh` вызывает скрипт, но при отсутствии сети установка не прерывается.
- Cron-пример (раз в месяц, 04:30): `30 4 1 * * cd /opt/howmuchisthefish && ./scripts/update-geoip.sh >> /var/log/hmf-geoip.log 2>&1` (после обновления перезапустить backend: `docker compose ... restart backend`, чтобы Reader перечитал файл).
- Без базы backend пишет предупреждение в лог и работает без геообогащения (события сохраняются, `geoInternal=true` только для приватных IP). Атрибуция данных: **IP Geolocation by DB-IP (https://db-ip.com), CC BY 4.0**.
- `TRUST_PROXY` (env, по умолчанию `1`) — число доверенных reverse-proxy перед backend для корректного `X-Forwarded-For`; при прямой публикации backend задайте `TRUST_PROXY=false`.

## 7b. Страница предупреждения, курс обучения и пост-кампанийные уведомления

- «Настройки → Курс и предупреждение»: URL курса обучения (подставляется в `/warning/:token` и письмо после кампании; можно переопределить на кампании), тема/HTML письма «вы попали на фишинг», шаблоны страницы предупреждения (создать/изменить/сделать основным/архив; основной удалить нельзя).
- После отправки формы на учебной странице без явных post-actions сотрудник попадает на `/warning/:token` (событие `WARNING_VIEWED`); при post-action `training`/`redirect` поведение прежнее. Страница и письмо не содержат скриптов (CSP), значения плейсхолдеров экранируются.
- Пост-кампанийное письмо отправляется при завершении кампании (`FINISHED`), если `postCampaignNotify=true` (по умолчанию); аудитория — `SUBMITTED` (введшие данные) или `CLICKED` (также перешедшие по ссылке). Идемпотентность — по `CampaignTarget.notifiedAt`; ручной запуск — кнопка «Отправить уведомления» в карточке завершённой кампании или `POST /api/campaigns/:id/notifications` (дошлёт только ещё не уведомлённым; `{queued:0}`, если все уведомлены). Каждое письмо: событие `NOTIFICATION_SENT` + запись `audit_logs` (`campaign.notification_sent`).

## 8. Масштабирование и HA (рекомендации)

Для пилота принята одна ВМ (ADR-0001): простота, бэкапы, отсутствие распределённых систем. Для production с требованиями SLA:

1. **PostgreSQL** — вынести на управляемый/отдельный сервер с PITR (WAL-архивация), синхронной/асинхронной репликой; pg-boss и данные переезжают вместе (изменить `DATABASE_URL`).
2. **Backend** — можно запускать несколько реплик за балансировщиком: JWT stateless, сессии/refresh, throttle логина и rate limit трекинга хранятся в PostgreSQL; pg-boss поддерживает несколько worker-ов. Учесть: in-memory окно per-SMTP throttle действует в пределах инстанса (для строгого лимита на профиль задавайте `maxPerMinute` с запасом или запускайте один worker рассылки).
3. **Storage** — том `app-storage` должен быть общим для всех реплик (NFS/сетевой диск) либо backend-реплики без скрапера/вложений не поддерживаются — в v1.x используется локальный том. Для полноценного HA потребуется вынести файлы в S3-совместимое хранилище (изменение кода). Кэш аналитики — in-memory TTL 30 с на инстанс (R-25); GeoIP-база (~120 МБ) читается каждым инстансом.
4. **Reverse-proxy/TLS** — несколько инстансов Caddy/nginx с общим ACME-хранилищем или внешний балансировщик; `/health` для readiness.
5. **Очередь/воркеры** — при росте рассылок вынести worker в отдельный процесс/контейнер (тот же образ, другая команда) — pg-boss допускает несколько consumer-ов; ограничение скорости задаётся `sendRateLimit`/`maxPerMinute`.
6. **Мониторинг** — Prometheus + Alertmanager + централизованные логи; проверка restore минимум ежемесячно.

## 9. HTTP-стенд в локальной сети

Для демонстрационного стенда без HTTPS (например, `http://192.168.x.x:8080` с `compose.external-proxy.yml`/`compose.demo-lan.yml`) задайте в `deployment/.env`: `COOKIE_SECURE=false` (иначе браузер не сохранит refresh-cookie по HTTP) и при необходимости `REQUIRE_MFA_FOR_ADMINS=false` (если у администратора ещё не настроен TOTP; после настройки TOTP верните `true`). Для production с HTTPS оставляйте значения по умолчанию (`true`).
