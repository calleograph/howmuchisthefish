# Резервное копирование и восстановление

**Актуально для v1.4.1 (23.12.2026).**

Резервная копия сохраняет базу данных, файловое хранилище и `deployment/.env` в одном шифрованном архиве. Штатный таймер создаёт её ежедневно, проверка архива выполняется без остановки сервисов, а восстановление можно запустить интерактивно или неинтерактивно.

## Что входит в архив и как он защищён

| Файл внутри архива | Источник |
| --- | --- |
| `database.dump` | `pg_dump -U sap -Fc sap` (включая очередь pg-boss и сессии) |
| `storage.tar.gz` | Содержимое Docker-тома `app-storage`: отчёты, вложения, ассеты страниц, миниатюры |
| `env.backup` | `deployment/.env` с секретами, включая `APP_MASTER_KEY` |
| `manifest.json` | `label`, `createdAt`, `version` |

Архив `backups/<метка>.tar.gz.enc` шифруется `openssl enc -aes-256-cbc -salt -pbkdf2` (AES-256-CBC, PBKDF2). Пароль передаётся OpenSSL через stdin и не попадает в argv/`ps`. Каталог `backups/` имеет права `700`, архив — `600`.

Без ключа расшифровки архив не открыть. Без `.env` внутри архива или без корректного `APP_MASTER_KEY` зашифрованные значения в восстановленной базе (SMTP-пароли, секреты вебхуков и синхронизации, TOTP-секреты) останутся нечитаемыми. Копируйте `deployment/.env` и ключ бэкапа в защищённое место, отдельное от сервера.

## Канонический ключ

`scripts/install.sh` на этапе `backup` создаёт `/var/lib/howmuchisthefish/backup.key` (владелец `root:root`, права `600`, одна base64-строка; существующий файл не перезаписывается). Ключ используют:

- systemd-таймер ежедневного бэкапа;
- root-helper (кнопка «Сделать резервную копию» в «Настройки → Обновление»);
- `scripts/root-helper/apply_update.sh` и автоматический откат;
- вызовы `backup.sh`, `restore.sh`, `verify-backup.sh` с `--password-file`.

Храните копию ключа в менеджере паролей или сейфе отдельно от сервера и каталога `backups/`. Потеря ключа делает старые архивы нерасшифровываемыми.

Способы передать пароль:

- `backup.sh --password-file FILE` или `BACKUP_PASSWORD_FILE` — читает ключ из файла;
- `backup.sh` без ключа — генерирует случайный пароль и печатает его один раз (сохраните сразу);
- `restore.sh --password-file FILE` — неинтерактивно; без файла пароль запрашивается с терминала;
- `verify-backup.sh` без `--password-file` сам берёт читаемый `/var/lib/howmuchisthefish/backup.key` (при запуске от обычного пользователя нужен `sudo`).

При отсутствии `systemd` установщик пропускает этап `backup`: таймер и ключ не создаются. В этом случае используйте ручной запуск или cron и самостоятельно сохраните пароль/ключ.

## Автоматический бэкап

При наличии `systemd` установщик ставит:

- `howmuchisthefish-backup.timer`: `OnCalendar=*-*-* 03:15:00` (локальное время хоста), `Persistent=true`;
- `howmuchisthefish-backup.service` (oneshot, `User=root`): `ExecStart` с фактическим путём репозитория и аргументами `--keep 14 --password-file /var/lib/howmuchisthefish/backup.key`; `BACKUP_LABEL_PREFIX=scheduled`, `TimeoutStartSec=0`, `EnvironmentFile=-/etc/default/howmuchisthefish-backup`.

Проверка:

```bash
systemctl list-timers howmuchisthefish-backup.timer
systemctl status howmuchisthefish-backup.service
journalctl -u howmuchisthefish-backup.service -n 50
```

Альтернатива для окружения без `systemd` (cron от root):

```cron
15 3 * * * cd /opt/howmuchisthefish && BACKUP_PASSWORD_FILE=/var/lib/howmuchisthefish/backup.key ./scripts/backup.sh --label "scheduled-$(date +\%Y\%m\%d)" --keep 14 >> /var/log/hmf-backup.log 2>&1
```

## Offsite-выгрузка

`BACKUP_OFFSITE_CMD` — необязательная команда, которая выполняется через `sh -c` после создания и проверки архива. Путь к свежему архиву передаётся в переменной `BACKUP_FILE` и первым аргументом `$1`.

```bash
export BACKUP_OFFSITE_CMD='rclone copy "$BACKUP_FILE" remote:hmf-backups/'
export BACKUP_OFFSITE_CMD='rsync -a "$BACKUP_FILE" backup@backup.example.org:/srv/hmf-backups/'
```

Для systemd-таймера команда задаётся в `/etc/default/howmuchisthefish-backup` (файл подключён через `EnvironmentFile=-`):

```bash
sudo install -m 600 /dev/null /etc/default/howmuchisthefish-backup
sudo tee /etc/default/howmuchisthefish-backup >/dev/null <<'EOF'
BACKUP_OFFSITE_CMD='rclone copy "$BACKUP_FILE" remote:hmf-backups/'
EOF
```

Ошибка offsite-команды не удаляет локальный архив, но `backup.sh` печатает предупреждение и завершается с ненулевым кодом (служба systemd помечается failed). Если в команде есть секреты, держите файл с правами `600`.

## Создание копии вручную

Из интерфейса: «Настройки → Обновление» → «Сделать резервную копию» (вкладка доступна с правом `admin:update`, по умолчанию только `ADMIN`). Запрос выполняет root-helper с каноническим ключом.

Из командной строки:

```bash
cd /opt/howmuchisthefish
sudo ./scripts/backup.sh --label manual-$(date +%Y%m%d) --password-file /var/lib/howmuchisthefish/backup.key
# без ключа пароль печатается один раз:
./scripts/backup.sh --label pre-change --keep 20
```

Параметры `backup.sh`:

- `--label МЕТКА` — имя файла `backups/<МЕТКА>.tar.gz.enc` (по умолчанию `manual-<дата и время>`; при указании `--label` время не добавляется);
- `--keep N` — сколько последних `.tar.gz.enc` оставить (по умолчанию 10, таймер — 14; положительное целое);
- `--password-file FILE` — файл ключа (или переменная `BACKUP_PASSWORD_FILE`).

Скриптам нужны OpenSSL, `tar`, Docker Compose и `python3` на хосте: `backup.sh` определяет имя тома `app-storage` через конфигурацию Compose.

## Проверка архива без восстановления

```bash
cd /opt/howmuchisthefish
sudo ./scripts/verify-backup.sh backups/<файл>.tar.gz.enc
# или явно:
sudo ./scripts/verify-backup.sh backups/<файл>.tar.gz.enc --password-file /var/lib/howmuchisthefish/backup.key
```

Скрипт разворачивает архив во временный каталог (удаляется по `trap`) и проверяет:

1. расшифровку архива;
2. корректность `tar.gz`;
3. наличие `manifest.json` с непустыми `label`, `createdAt`, `version`;
4. наличие непустого `database.dump`;
5. целостность `storage.tar.gz`, если он присутствует;
6. читаемость дампа через `pg_restore --list` — через `pg_restore` на хосте или через контейнер `postgres` (`docker compose exec -T postgres pg_restore --list`).

При успехе печатаются manifest, имя БД, версия PostgreSQL и список таблиц; последняя строка — «Архив корректен», код выхода 0. Для проверки нужны `openssl`, `python3`, `tar` и `pg_restore` либо запущенный контейнер `postgres`.

## Восстановление

Восстановление заменяет текущую базу и файловое хранилище, а без `--keep-env` — ещё и `deployment/.env` копией из архива; изменения после снятия архива будут потеряны.

```bash
cd /opt/howmuchisthefish
# интерактивно: подтверждение именем COMPOSE_PROJECT_NAME и ввод пароля
sudo ./scripts/restore.sh backups/<файл>.tar.gz.enc

# неинтерактивно (например, для отката):
sudo ./scripts/restore.sh backups/<файл>.tar.gz.enc --force --password-file /var/lib/howmuchisthefish/backup.key
```

Флаги:

- `--force` — пропустить подтверждение именем проекта (не проверяет сервер, используйте осознанно);
- `--keep-env` — не восстанавливать `deployment/.env` из архива, а оставить текущий `.env` (обязателен для учебного стенда со своим `COMPOSE_PROJECT_NAME`/портами на одном хосте с рабочей системой);
- `--password-file FILE` — взять пароль из файла (также читается переменная `BACKUP_PASSWORD_FILE`).

Что делает `restore.sh`:

1. расшифровывает архив и проверяет наличие `database.dump`;
2. создаёт страховочную копию текущего состояния `pre-restore-<дата и время>` тем же `--password-file`; если его нет, но читается канонический ключ — использует его; иначе создаёт разовый пароль в `backups/.pre-restore.pass` (`600`);
3. восстанавливает `deployment/.env` из архива (`chmod 600`), кроме режима `--keep-env` (при `--keep-env` цель страховочной копии и цель восстановления гарантированно один и тот же compose-проект);
4. останавливает backend;
5. пересоздаёт базу `sap` (`DROP DATABASE ... WITH (FORCE)`, `CREATE DATABASE`) и загружает `database.dump` через `pg_restore --exit-on-error`;
6. восстанавливает содержимое тома `app-storage` из `storage.tar.gz`, если файл есть;
7. применяет миграции `npx prisma migrate deploy` (на случай архива со старой версией схемы);
8. поднимает сервисы `up -d` с override-файлом по `TLS_MODE` действующего `.env` (восстановленного или сохранённого при `--keep-env`).

Профиль `screenshots` командой `up -d` не запускается; включите его отдельно при необходимости. После восстановления проверьте `/health`, вход администратора, количество кампаний/сотрудников/событий и файлы в хранилище.

## RPO, RTO и учебное восстановление

Ориентиры из [OPERATIONS.md](OPERATIONS.md) — это оценки, а не SLA:

- **RPO** при ежедневном бэкапе в 03:15 — до 24 часов; при запуске каждые 4 часа — до 4 часов; offsite-копия отстаёт на время выгрузки/расписания.
- **RTO** при восстановлении на том же хосте — до 1–2 часов, целевой ориентир — не более 4 часов. Реальное время зависит от размера БД и тома `app-storage` и скорости диска.

Проверяйте восстановление на отдельном стенде (рекомендуется ежемесячно и после обновлений со сменой схемы):

> **Главное правило изоляции:** без `--keep-env` скрипт `restore.sh` **безусловно перезаписывает `deployment/.env` файлом `env.backup` из архива**. Поэтому просто поменять `COMPOSE_PROJECT_NAME` и порты в `.env` перед запуском без `--keep-env` недостаточно и **опасно**: после перезаписи `.env` скрипт выполнит `stop backend`, пересоздание БД `sap` и `up -d` уже по `COMPOSE_PROJECT_NAME` из архива — то есть в рабочем проекте, если он есть на этом хосте. Для стенда на одной машине с рабочей системой всегда используйте `--keep-env` и отдельный каталог проекта.

Порядок для учебного стенда в отдельном каталоге на том же хосте (или на отдельной ВМ — там схема тоже работает и дополнительно изолирует Docker):

1. **На исходном хосте:** выполните `./scripts/verify-backup.sh backups/<архив>.tar.gz.enc --password-file /var/lib/howmuchisthefish/backup.key` (код 0, «Архив корректен») и запишите из `manifest.json` поля `label`, `createdAt` и `version`. Ключ бэкапа (`/var/lib/howmuchisthefish/backup.key`) передавайте отдельно от архива.
2. **Скопируйте код и `.env` в отдельный каталог:** например, скопируйте проект в `/opt/hmf-restore-drill` (каталоги `scripts/` и `deployment/` — обязательны; `restore.sh` ищет `.env` и compose-файлы относительно своего `PROJECT_ROOT`). Сделайте `.env` учебного каталога копией **уже заполненного** рабочего `deployment/.env` — в нём уже есть все обязательные ключи (`SCREENSHOT_INTERNAL_TOKEN`, `JWT_SECRET`, `DB_PASSWORD` и т. д., без которых `docker compose` отказывается разбирать даже не запускаемые сервисы).
3. **Измените в `/opt/hmf-restore-drill/deployment/.env` ровно параметры публикации и сети** (оставив `DB_PASSWORD` без изменений, чтобы он совпал с паролем тома БД, который инициализируется на следующем шаге):
   - `COMPOSE_PROJECT_NAME=hmf-drill` — отдельные контейнеры, сеть и тома `hmf-drill_postgres-data` / `hmf-drill_app-storage`;
   - `TLS_MODE=external` — без Caddy и портов 80/443;
   - `BACKEND_PORT=13000` и `FRONTEND_PORT=18080` — свободные порты на loopback (`compose.external-proxy.yml` публикует их только на `127.0.0.1`; postgres портов на хост не публикует вовсе);
   - `COOKIE_SECURE=false` — для входа в браузере по `http://localhost:18080`;
   - `PUBLIC_BASE_URL=http://localhost:18080` — чтобы ссылки в тестовых письмах и страницах не вели на боевой домен.
4. **Поднимите БД учебного проекта и соберите/подтяните образы** (обязательно, потому что шаг страховочной копии `restore.sh` делает `pg_dump` из запущенного контейнера `postgres`, а пустой каталог ещё не имеет ни контейнеров, ни локальных образов):
   ```bash
   cd /opt/hmf-restore-drill/deployment
   sudo docker compose -f compose.yml -f compose.external-proxy.yml up -d postgres
   sudo docker compose -f compose.yml -f compose.external-proxy.yml build
   ```
5. **Запустите восстановление в режиме `--keep-env` с замером времени** — интерактивно (без `--force`), чтобы скрипт дополнительно попросил ввести `COMPOSE_PROJECT_NAME` (`hmf-drill`) и сверил его с `.env` учебного каталога:
   ```bash
   cd /opt/hmf-restore-drill
   time sudo ./scripts/restore.sh /путь/к/архиву.tar.gz.enc --keep-env
   ```
   Что вы увидите в выводе и что происходит под капотом: скрипт сначала делает страховочную копию `pre-restore-<дата>` в **`/opt/hmf-restore-drill/backups/`** (её расшифровывает пароль архива, который введёте вы), затем печатает «Режим --keep-env: текущий deployment/.env сохранён (COMPOSE_PROJECT_NAME из него, не из архива)», останавливает backend учебного проекта, пересоздаёт БД `sap` в учебном контейнере postgres, разворачивает дамп и `storage.tar.gz` в учебный том, запускает `npx prisma migrate deploy` и поднимает сервисы учебного проекта с файлами `compose.yml` + `compose.external-proxy.yml` по `TLS_MODE` из учебного `.env`. Предупреждение Compose `volume "hmf-drill_app-storage" already exists but was not created by Docker Compose` ожидаемо: том перед этим наполняется временным контейнером `alpine`.
6. **Проверьте результат:**
   - дождитесь ответа (после `up -d` backend стартует не мгновенно — обычно 10–20 секунд, опрашивайте до минуты): `curl -fsS http://127.0.0.1:18080/health` или `http://127.0.0.1:13000/health` → `{"status":"ok","checks":{"app":"ok","database":"ok","queue":"ok"}}` (`location = /health` есть и в nginx фронтенда, и в backend);
   - откройте `http://localhost:18080`, войдите администратором из бэкапа;
   - сверьте число записей в SQL (неудалённые кампании — как в списке интерфейса): `docker compose -p hmf-drill -f compose.yml -f compose.external-proxy.yml exec -T postgres psql -U sap -d sap -c 'SELECT count(*) FROM campaigns WHERE "deletedAt" IS NULL;'` (аналогично `employees`, `campaign_events`);
   - проверьте файлы в томе: `docker run --rm -v hmf-drill_app-storage:/data alpine ls -la /data`.
7. **Учтите безопасность учебного стенда.** В восстановленной БД остаются боевые SMTP-профили и адреса сотрудников: **не запускайте с drill-стенда кампании, тестовые рассылки и уведомления**, если не хотите отправить настоящие письма сотрудникам через ваш SMTP-релей. Удаляйте учебный стенд целиком вместе с каталогом — в нём остаются `.env` и страховочные архивы `backups/pre-restore-*.tar.gz.enc` с секретами.

**Очистка учебного стенда:**

```bash
cd /opt/hmf-restore-drill/deployment
sudo docker compose -p hmf-drill -f compose.yml -f compose.external-proxy.yml down -v --remove-orphans
cd /
sudo rm -rf /opt/hmf-restore-drill
```

В конце запишите в журнал эксплуатации: дату проверки, имя архива и `createdAt` из `manifest.json` (RPO = момент потери данных минус `createdAt`), фактическое время восстановления и проверок (RTO), результат и замечания.

> Проверено прогоном на Docker 23.12.2026: `restore.sh --keep-env` на отдельном каталоге и `COMPOSE_PROJECT_NAME` учебного стенда корректно игнорирует `env.backup` из архива (с другим `COMPOSE_PROJECT_NAME` и `TLS_MODE`), разворачивает дамп и хранилище в учебные контейнеры/том, применяет `prisma migrate deploy`, поднимает frontend и backend, и оба `/health` отвечают 200, тогда как соседний dev-проект остаётся нетронутым.

Подробный runbook — [OPERATIONS.md](OPERATIONS.md) (раздел 3); Wiki: [Резервное копирование и восстановление](https://github.com/calleograph/howmuchisthefish/wiki/Резервное-копирование-и-восстановление), [Диагностика](https://github.com/calleograph/howmuchisthefish/wiki/Диагностика).
