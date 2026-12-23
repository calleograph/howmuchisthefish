#!/bin/bash
# Root-helper: systemd-служба от root на хосте, выполняющая операции
# обновления/обслуживания, которые непривилегированный backend-контейнер
# запросить не может напрямую (нет доступа к Docker socket, нет прав на хосте
# — задание §5: "минимальные привилегии контейнера, без прямого доступа к
# Docker socket или произвольному выполнению команд на хосте").
#
# Протокол: backend кладёт JSON-запрос в $SAP_EXCHANGE_DIR/request.json,
# эта служба (запущенная systemd-таймером или вручную в цикле) читает его,
# проверяет по белому списку, выполняет, пишет результат в result.json и
# удаляет request.json. Белый список проверяется на каждом уровне —
# практика из «Переговорки»: не доверять, даже если caller уже проверил.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DEPLOY_DIR="$PROJECT_ROOT/deployment"
# shellcheck source=../lib/composelib.sh
source "$SCRIPT_DIR/../lib/composelib.sh"
CIPHER_PATH="$HMF_BACKUP_KEY_FILE"

# Каталог обмена: root:10001 с sticky bit 1770 — backend (uid/gid 10001) создаёт
# свой request.json, но НЕ может удалять/переименовывать/подменять симлинками
# файлы root. Все файлы root предсоздаются safe_exchange.py (0640, root:10001).
EXCHANGE_DIR="${SAP_EXCHANGE_DIR:-/var/lib/howmuchisthefish/updater}"
REQUEST_FILE="$EXCHANGE_DIR/request.json"
RESULT_FILE="$EXCHANGE_DIR/result.json"
LOG_FILE="$EXCHANGE_DIR/updater.log"
SAFE_EXCHANGE="$SCRIPT_DIR/safe_exchange.py"
mkdir -p "$EXCHANGE_DIR"
python3 -I "$SAFE_EXCHANGE" init "$EXCHANGE_DIR"

# Белый список действий — единственный источник правды о том, что вообще
# можно запросить. Ничего не выполняется, если action не входит сюда.
ALLOWED_ACTIONS=(check update backup restore)

log() {
  echo "[$(date -Is)] $1" | tee -a "$LOG_FILE" >&2
}

# Повторная проверка белого списка на этом уровне — даже если backend уже
# отфильтровал на своей стороне, helper не доверяет этому и проверяет сам.
is_action_allowed() {
  local action="$1"
  for allowed in "${ALLOWED_ACTIONS[@]}"; do
    [ "$action" = "$allowed" ] && return 0
  done
  return 1
}

# Стерильное окружение для подпроцессов обновления — случайные ASR_*/LIVEKIT_*-
# подобные переменные из окружения родителя не должны просочиться в update.sh.
# (Практика из «Переговорки».)
run_sterile() {
  env -i PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
         HOME="/root" \
         SAP_DEPLOY_DIR="$DEPLOY_DIR" \
         SAP_EXCHANGE_DIR="$EXCHANGE_DIR" \
         "$@"
}

write_result() {
  local status="$1" message="$2"
  python3 -I "$SAFE_EXCHANGE" write-json "$EXCHANGE_DIR" result.json "status=$status" "message=$message" "finishedAt=$(date -Is)"
}

process_request() {
  # Проверяем и dangling symlink ([ ! -L ]), чтобы вредоносная ссылка не оставалась вечно.
  if [ ! -f "$REQUEST_FILE" ] && [ ! -L "$REQUEST_FILE" ]; then
    return 0
  fi

  local action
  # Один open(O_NOFOLLOW) + fstat (regular, nlink=1, uid 0/10001, <=64KiB) + JSON + regex + свежесть.
  if ! action=$(python3 -I "$SAFE_EXCHANGE" read-request "$REQUEST_FILE" 2>/dev/null); then
    log "ОТКАЗ: недопустимый request.json (симлинк, владелец, размер, формат или срок жизни)"
    rm -f "$REQUEST_FILE"
    write_result "error" "invalid_request"
    return 0
  fi

  if ! is_action_allowed "$action"; then
    log "ОТКАЗ: действие '$action' не в белом списке (${ALLOWED_ACTIONS[*]})"
    rm -f "$REQUEST_FILE"
    write_result "error" "action_not_allowed"
    return 0
  fi

  log "Выполняю действие: $action"
  rm -f "$REQUEST_FILE" # удаляем запрос ДО выполнения — не обрабатывать дважды при сбое

  case "$action" in
    check)
      run_sterile bash "$SCRIPT_DIR/check_update.sh" && write_result "ok" "check_complete" \
        || write_result "error" "check_failed"
      ;;
    update)
      run_sterile bash "$SCRIPT_DIR/apply_update.sh" && write_result "ok" "update_complete" \
        || write_result "error" "update_failed"
      ;;
    backup)
      # Ключ создаёт install.sh; если helper запущен на старой установке без
      # ключа и от root — создаём его здесь же (chmod 600, не перезаписываем).
      if [ ! -s "$CIPHER_PATH" ] && [ "$(id -u)" -eq 0 ]; then
        mkdir -p "$(dirname "$CIPHER_PATH")"
        (umask 077; openssl rand -base64 24 > "$CIPHER_PATH")
      fi
      run_sterile bash "$PROJECT_ROOT/scripts/backup.sh" --label "pre-update-$(date +%Y%m%d%H%M%S)" \
        --password-file "$CIPHER_PATH" \
        && write_result "ok" "backup_complete" || write_result "error" "backup_failed"
      ;;
    restore)
      log "restore требует явного пути к архиву — только через ручной вызов scripts/restore.sh, не через очередь"
      write_result "error" "restore_requires_manual_invocation"
      ;;
  esac
}

python3 -I "$SAFE_EXCHANGE" init "$EXCHANGE_DIR"

# Heartbeat — отдельный от status.json признак живости (архитектура из
# «Переговорки»): status.json пишет apply_update.sh только на смену этапа и
# может не обновляться минутами во время долгой сборки — не повод считать
# службу неработающей. helper.json пишется на КАЖДЫЙ проход таймера (каждые
# ~10с), независимо от того, обновляется что-то сейчас или нет.
write_heartbeat() {
  python3 -I "$SAFE_EXCHANGE" write-json "$EXCHANGE_DIR" helper.json "ts=$(date -Is)" "pid=i:$$"
}

# Обычный режим — один проход (вызывается systemd-таймером каждые N секунд).
# --loop — для разработки/отладки, не используется в проде.
if [ "${1:-}" = "--loop" ]; then
  log "updater.sh запущен в режиме цикла (разработка)"
  while true; do
    write_heartbeat
    process_request
    sleep 5
  done
else
  write_heartbeat
  process_request
fi
