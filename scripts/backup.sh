#!/bin/bash
# Резервное копирование БД + файлового хранилища + конфигурации (.env).
# Использование: ./scripts/backup.sh [--label метка] [--keep N] [--password-file FILE]
# Без --password-file/BACKUP_PASSWORD_FILE пароль генерируется и печатается один раз;
# с --password-file (режим root-helper/таймера) пароль читается из файла (chmod 600)
# и не попадает в argv/логи.
# BACKUP_OFFSITE_CMD — опциональная команда offsite-выгрузки: выполняется через
# sh -c после проверки архива, путь к свежему архиву — в $BACKUP_FILE (и $1);
# ошибка хука не удаляет локальный архив, но возвращает ненулевой код выхода.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DEPLOY_DIR="$PROJECT_ROOT/deployment"
BACKUP_DIR="$PROJECT_ROOT/backups"
# shellcheck source=lib/composelib.sh
source "$SCRIPT_DIR/lib/composelib.sh"

LABEL="${BACKUP_LABEL_PREFIX:-manual}-$(date +%Y%m%d%H%M%S)"
KEEP=10
PASSWORD_FILE="${BACKUP_PASSWORD_FILE:-}"

while [ $# -gt 0 ]; do
  case "$1" in
    --label) LABEL="$2"; shift 2 ;;
    --keep) KEEP="$2"; shift 2 ;;
    --password-file) PASSWORD_FILE="$2"; shift 2 ;;
    *) echo "Неизвестный параметр: $1" >&2; exit 1 ;;
  esac
done

if ! [[ "$KEEP" =~ ^[1-9][0-9]*$ ]]; then
  echo "--keep должен быть положительным целым числом: $KEEP" >&2
  exit 1
fi

if ! command -v openssl >/dev/null 2>&1; then
  echo "openssl не найден — резервное копирование невозможно (копия содержит секреты и должна быть зашифрована)." >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
WORKDIR=$(mktemp -d)
trap 'rm -rf "$WORKDIR"' EXIT
chmod 700 "$WORKDIR"

echo "Резервное копирование: $LABEL"
# shellcheck disable=SC2046
COMPOSE="docker compose $(hmf_compose_files "$DEPLOY_DIR")"

echo "  - база данных..."
(cd "$DEPLOY_DIR" && $COMPOSE exec -T postgres pg_dump -U sap -Fc sap) > "$WORKDIR/database.dump"

echo "  - файловое хранилище..."
VOLUME_NAME=$(cd "$DEPLOY_DIR" && $COMPOSE config --format json | python3 -I -c "import json,sys; print(json.load(sys.stdin)['volumes']['app-storage'].get('name') or 'deployment_app-storage')")
docker run --rm \
  -v "${VOLUME_NAME}:/data:ro" \
  -v "$WORKDIR:/backup" \
  alpine tar -czf /backup/storage.tar.gz -C /data . 2>/dev/null || echo "    (хранилище пустое или недоступно — пропущено)"

echo "  - конфигурация (.env)..."
cp "$DEPLOY_DIR/.env" "$WORKDIR/env.backup"

cat > "$WORKDIR/manifest.json" <<EOF
{"label":"$LABEL","createdAt":"$(date -Is)","version":"$(cat "$PROJECT_ROOT/VERSION" 2>/dev/null || echo unknown)"}
EOF

ARCHIVE="$BACKUP_DIR/${LABEL}.tar.gz"
tar -czf "$ARCHIVE" -C "$WORKDIR" .

PRINT_PASSWORD=0
if [ -n "$PASSWORD_FILE" ]; then
  if [ ! -r "$PASSWORD_FILE" ]; then
    echo "Файл пароля недоступен: $PASSWORD_FILE" >&2
    exit 1
  fi
  pass=$(tr -d '\r\n' < "$PASSWORD_FILE")
  if [ -z "$pass" ]; then
    echo "Файл пароля пуст: $PASSWORD_FILE" >&2
    exit 1
  fi
else
  pass=$(openssl rand -base64 24)
  PRINT_PASSWORD=1
fi

# Пароль передаётся через stdin (-pass stdin), не через argv (не виден в ps).
printf '%s\n' "$pass" | openssl enc -aes-256-cbc -salt -pbkdf2 -in "$ARCHIVE" -out "${ARCHIVE}.enc" -pass stdin
rm -f "$ARCHIVE"
chmod 600 "${ARCHIVE}.enc"

echo "  - проверка архива..."
if ! printf '%s\n' "$pass" | openssl enc -d -aes-256-cbc -pbkdf2 -in "${ARCHIVE}.enc" -pass stdin | tar -tzf - >/dev/null 2>&1; then
  echo "Ошибка: созданный архив не расшифровывается или повреждён: ${ARCHIVE}.enc" >&2
  exit 1
fi

echo
echo "Резервная копия создана: ${ARCHIVE}.enc"
if [ "$PRINT_PASSWORD" -eq 1 ]; then
  echo "Пароль для расшифровки (сохраните сейчас, больше не показывается): $pass"
fi
unset pass

# Ротация: оставляем только последние KEEP зашифрованных копий.
ls -t "$BACKUP_DIR"/*.tar.gz.enc 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f
echo "Хранится резервных копий: $(ls "$BACKUP_DIR"/*.tar.gz.enc 2>/dev/null | wc -l) (лимит: $KEEP)"

OFFSITE_FAILED=0
if [ -n "${BACKUP_OFFSITE_CMD:-}" ]; then
  echo "  - offsite-выгрузка..."
  offsite_rc=0
  BACKUP_FILE="${ARCHIVE}.enc" sh -c "$BACKUP_OFFSITE_CMD" _ "${ARCHIVE}.enc" || offsite_rc=$?
  if [ "$offsite_rc" -eq 0 ]; then
    echo "Offsite-выгрузка завершена."
  else
    echo "ВНИМАНИЕ: BACKUP_OFFSITE_CMD завершилась с кодом $offsite_rc — локальный архив сохранён, но offsite-копия не обновлена." >&2
    OFFSITE_FAILED=1
  fi
fi

if [ "$OFFSITE_FAILED" -ne 0 ]; then
  exit 1
fi
