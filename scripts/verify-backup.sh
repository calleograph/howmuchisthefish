#!/bin/bash
# Проверка архива резервного копирования без восстановления.
# Использование: ./scripts/verify-backup.sh <архив.tar.gz.enc> [--password-file FILE]
# Пароль: --password-file FILE, env BACKUP_PASSWORD_FILE или (если читается)
# канонический /var/lib/howmuchisthefish/backup.key.
# Проверяет расшифровку, целостность tar.gz, manifest.json (label/createdAt/version),
# наличие database.dump и читаемость дампа через pg_restore --list (host pg_restore
# или контейнер postgres через docker compose exec — как в restore.sh).
# Exit 0 — архив корректен; ненулевой код — ошибка (с причиной в stderr).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DEPLOY_DIR="$PROJECT_ROOT/deployment"
# shellcheck source=lib/composelib.sh
source "$SCRIPT_DIR/lib/composelib.sh"

ARCHIVE=""
PASSWORD_FILE="${BACKUP_PASSWORD_FILE:-}"
while [ $# -gt 0 ]; do
  case "$1" in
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
  echo "openssl не найден — проверка невозможна." >&2
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 не найден — не могу разобрать manifest.json." >&2
  exit 1
fi

if [ -z "$PASSWORD_FILE" ] && [ -s "$HMF_BACKUP_KEY_FILE" ] && [ -r "$HMF_BACKUP_KEY_FILE" ]; then
  PASSWORD_FILE="$HMF_BACKUP_KEY_FILE"
fi
if [ -z "$PASSWORD_FILE" ]; then
  echo "Не указан ключ: передайте --password-file FILE или задайте BACKUP_PASSWORD_FILE." >&2
  exit 1
fi
if [ ! -r "$PASSWORD_FILE" ]; then
  echo "Файл пароля недоступен: $PASSWORD_FILE" >&2
  exit 1
fi
decrypt_pass=$(tr -d '\r\n' < "$PASSWORD_FILE")
if [ -z "$decrypt_pass" ]; then
  echo "Файл пароля пуст: $PASSWORD_FILE" >&2
  exit 1
fi

WORKDIR=$(mktemp -d)
trap 'rm -rf "$WORKDIR"' EXIT
chmod 700 "$WORKDIR"

echo "Проверка архива: $ARCHIVE"
if ! printf '%s\n' "$decrypt_pass" | openssl enc -aes-256-cbc -d -pbkdf2 \
    -in "$ARCHIVE" -out "$WORKDIR/backup.tar.gz" -pass stdin 2>/dev/null; then
  unset decrypt_pass
  echo "ОШИБКА: не удалось расшифровать архив — неверный ключ или архив повреждён." >&2
  exit 1
fi
unset decrypt_pass

if ! tar -tzf "$WORKDIR/backup.tar.gz" > "$WORKDIR/.tar-list" 2>/dev/null; then
  echo "ОШИБКА: содержимое архива не является корректным tar.gz." >&2
  exit 1
fi
tar -xzf "$WORKDIR/backup.tar.gz" -C "$WORKDIR"

if [ ! -f "$WORKDIR/manifest.json" ]; then
  echo "ОШИБКА: в архиве нет manifest.json." >&2
  exit 1
fi
python3 -I - "$WORKDIR/manifest.json" <<'PY'
import json, sys
path = sys.argv[1]
try:
    m = json.load(open(path, encoding="utf-8"))
except Exception as e:
    print(f"ОШИБКА: manifest.json не читается как JSON: {e}", file=sys.stderr)
    sys.exit(1)
missing = [k for k in ("label", "createdAt", "version") if not str(m.get(k, "")).strip()]
if missing:
    print("ОШИБКА: в manifest.json нет полей: " + ", ".join(missing), file=sys.stderr)
    sys.exit(1)
print(f"Manifest: label={m['label']} createdAt={m['createdAt']} version={m['version']}")
PY

if [ ! -s "$WORKDIR/database.dump" ]; then
  echo "ОШИБКА: в архиве нет database.dump." >&2
  exit 1
fi
if [ -f "$WORKDIR/storage.tar.gz" ]; then
  if ! tar -tzf "$WORKDIR/storage.tar.gz" >/dev/null 2>&1; then
    echo "ОШИБКА: storage.tar.gz повреждён." >&2
    exit 1
  fi
  echo "Storage: storage.tar.gz корректен"
fi

echo "Проверка дампа БД (pg_restore --list)..."
if command -v pg_restore >/dev/null 2>&1; then
  pg_restore --list "$WORKDIR/database.dump" > "$WORKDIR/db-list.txt"
elif command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  # shellcheck disable=SC2046
  COMPOSE="docker compose $(hmf_compose_files "$DEPLOY_DIR")"
  if ! (cd "$DEPLOY_DIR" && $COMPOSE exec -T postgres pg_restore --list < "$WORKDIR/database.dump" > "$WORKDIR/db-list.txt"); then
    echo "ОШИБКА: pg_restore не найден на хосте, а запуск в контейнере postgres не удался." >&2
    echo "        Запустите стек (docker compose ... up -d postgres) или установите postgresql-client." >&2
    exit 1
  fi
else
  echo "ОШИБКА: pg_restore не установлен, docker compose недоступен. Установите postgresql-client." >&2
  exit 1
fi

python3 -I - "$WORKDIR/db-list.txt" <<'PY'
import re, sys
text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
if not text.strip():
    print("ОШИБКА: pg_restore --list вернул пустой список.", file=sys.stderr)
    sys.exit(1)
dbname = ""
pgver = ""
for line in text.splitlines():
    m = re.match(r"^;\s+dbname:\s*(\S+)", line)
    if m:
        dbname = m.group(1)
    m = re.match(r"^;\s+Dumped from database version:\s*(.+?)\s*$", line)
    if m:
        pgver = m.group(1)
tables = []
for line in text.splitlines():
    if line.startswith(";"):
        continue
    parts = line.split()
    # Формат TOC: "<id>; <oid> <oid> TABLE [DATA|ATTACH] <schema> <name> <owner>"
    if len(parts) >= 6 and parts[3] == "TABLE" and parts[4] not in ("DATA", "ATTACH"):
        tables.append(f"{parts[4]}.{parts[5]}")
print(f"База данных: {dbname or 'не указана в заголовке дампа'}")
if pgver:
    print(f"PostgreSQL (дамп): {pgver}")
print(f"Таблиц в дампе: {len(tables)}")
if tables:
    print("Таблицы: " + ", ".join(tables))
PY

echo "Архив корректен: $ARCHIVE"
