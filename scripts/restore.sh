#!/bin/bash
# Восстановление из резервной копии (БД + файловое хранилище + .env).
# Использование:
#   ./scripts/restore.sh <архив.tar.gz.enc> [--force] [--keep-env] [--password-file FILE]
# --keep-env: не перезаписывать текущий deployment/.env копией из архива (для
# учебного восстановления / drill в отдельном COMPOSE_PROJECT_NAME на одном хосте).
# Без --password-file/BACKUP_PASSWORD_FILE пароль запрашивается интерактивно;
# для автоматического отката (root-helper) передавайте --password-file
# (chmod 600, не логируется).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DEPLOY_DIR="$PROJECT_ROOT/deployment"
# shellcheck source=lib/composelib.sh
source "$SCRIPT_DIR/lib/composelib.sh"

ARCHIVE=""
FORCE=0
KEEP_ENV=0
PASSWORD_FILE="${BACKUP_PASSWORD_FILE:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --force) FORCE=1; shift ;;
    --keep-env) KEEP_ENV=1; shift ;;
    --password-file) PASSWORD_FILE="$2"; shift 2 ;;
    -*) echo "Неизвестный параметр: $1" >&2; exit 1 ;;
    *)
      if [ -z "$ARCHIVE" ]; then ARCHIVE="$1"; shift; else echo "Лишний аргумент: $1" >&2; exit 1; fi
      ;;
  esac
done

if [ -z "$ARCHIVE" ] || [ ! -f "$ARCHIVE" ]; then
  echo "Файл резервной копии не найден: ${ARCHIVE:-<не указан>}" >&2
  exit 1
fi
if ! command -v openssl >/dev/null 2>&1; then
  echo "openssl не найден — расшифровка невозможна." >&2
  exit 1
fi

if [ "$FORCE" -ne 1 ]; then
  if [ "$KEEP_ENV" -eq 1 ]; then
    echo "ВНИМАНИЕ: это заменит базу данных и файловое хранилище проекта из .env (.env сохраняется, --keep-env)."
  else
    echo "ВНИМАНИЕ: это заменит текущую базу данных, файловое хранилище и .env."
  fi
  echo "Введите имя проекта (COMPOSE_PROJECT_NAME из .env) для подтверждения:"
  read -r confirm_name
  actual_name=$(grep '^COMPOSE_PROJECT_NAME=' "$DEPLOY_DIR/.env" | cut -d= -f2)
  if [ "$confirm_name" != "$actual_name" ]; then
    echo "Имя не совпадает — восстановление отменено." >&2
    exit 1
  fi
fi

WORKDIR=$(mktemp -d)
trap 'rm -rf "$WORKDIR"' EXIT
chmod 700 "$WORKDIR"

decrypt_pass=""
if [ -n "$PASSWORD_FILE" ]; then
  if [ ! -r "$PASSWORD_FILE" ]; then
    echo "Файл пароля недоступен: $PASSWORD_FILE" >&2
    exit 1
  fi
  decrypt_pass=$(tr -d '\r\n' < "$PASSWORD_FILE")
elif [ -t 0 ]; then
  echo "Пароль для расшифровки архива:"
  read -rs decrypt_pass
  echo
else
  echo "Нет интерактивного ввода: укажите --password-file FILE." >&2
  exit 1
fi

printf '%s\n' "$decrypt_pass" | openssl enc -aes-256-cbc -d -pbkdf2 -in "$ARCHIVE" -out "$WORKDIR/backup.tar.gz" -pass stdin || {
  echo "Не удалось расшифровать — неверный пароль или повреждённый архив." >&2
  exit 1
}
unset decrypt_pass

tar -xzf "$WORKDIR/backup.tar.gz" -C "$WORKDIR"
if [ ! -f "$WORKDIR/database.dump" ]; then
  echo "Архив не содержит database.dump — похоже, это не резервная копия этого продукта." >&2
  exit 1
fi

# Страховочная копия текущего состояния: тем же ключом, что передан для restore
# (или каноническим root-only ключом), чтобы её можно было расшифровать позже;
# иначе — разовый пароль в root-only файле рядом с архивами.
echo "Создаю страховочную копию текущего состояния (pre-restore)..."
mkdir -p "$PROJECT_ROOT/backups"
if [ -n "$PASSWORD_FILE" ] && [ -r "$PASSWORD_FILE" ]; then
  PR_PASS_FILE="$PASSWORD_FILE"
elif [ -s "$HMF_BACKUP_KEY_FILE" ] && [ -r "$HMF_BACKUP_KEY_FILE" ]; then
  PR_PASS_FILE="$HMF_BACKUP_KEY_FILE"
else
  PR_PASS_FILE="$PROJECT_ROOT/backups/.pre-restore.pass"
  (umask 077; openssl rand -base64 24 > "$PR_PASS_FILE")
fi
bash "$SCRIPT_DIR/backup.sh" --label "pre-restore-$(date +%Y%m%d%H%M%S)" --password-file "$PR_PASS_FILE" || {
  echo "Не удалось создать страховочную копию — восстановление остановлено." >&2
  exit 1
}

# Восстанавливаем .env из архива (конфигурация входит в резервную копию), кроме --keep-env:
# при --keep-env compose-проект до и после страховочной копии один и тот же.
if [ "$KEEP_ENV" -eq 1 ]; then
  echo "Режим --keep-env: текущий deployment/.env сохранён (COMPOSE_PROJECT_NAME из него, не из архива)."
elif [ -f "$WORKDIR/env.backup" ]; then
  echo "Восстанавливаю deployment/.env..."
  cp "$WORKDIR/env.backup" "$DEPLOY_DIR/.env"
  chmod 600 "$DEPLOY_DIR/.env"
fi

cd "$DEPLOY_DIR"
# shellcheck disable=SC2046
COMPOSE="docker compose $(hmf_compose_files "$DEPLOY_DIR")"

echo "Останавливаю backend (БД должна быть недоступна для записи во время restore)..."
$COMPOSE stop backend

echo "Восстанавливаю базу данных..."
# Пересоздаём БД: pg_restore --clean падает на секционированных таблицах pg-boss
# (cannot drop inherited constraint). Backend остановлен, соединений нет.
$COMPOSE exec -T postgres psql -v ON_ERROR_STOP=1 -U sap -d postgres \
  -c "DROP DATABASE IF EXISTS sap WITH (FORCE);" \
  -c "CREATE DATABASE sap OWNER sap;"
$COMPOSE exec -T postgres pg_restore -U sap -d sap --exit-on-error < "$WORKDIR/database.dump"

if [ -f "$WORKDIR/storage.tar.gz" ]; then
  echo "Восстанавливаю файловое хранилище..."
  volume_name=$($COMPOSE config --format json | python3 -I -c "import json,sys; print(json.load(sys.stdin)['volumes']['app-storage'].get('name') or 'deployment_app-storage')")
  docker run --rm -v "$volume_name:/data" -v "$WORKDIR:/backup" alpine sh -c \
    "rm -rf /data/* /data/.[!.]* /data/..?* 2>/dev/null || true; tar -xzf /backup/storage.tar.gz -C /data"
fi

echo "Применяю миграции (на случай если резервная копия со старой версии схемы)..."
$COMPOSE run --rm backend npx prisma migrate deploy

$COMPOSE up -d
echo "Восстановление завершено."
