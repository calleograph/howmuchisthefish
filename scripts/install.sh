#!/bin/bash
# HowMuchIsTheFish — установщик для чистого сервера.
#
# Использование:
#   ./install.sh                      установка/обновление, все этапы по порядку
#   ./install.sh --from migrations    продолжить с указанного этапа (после сбоя)
#   ./install.sh --dry-run            напечатать план, ничего не делать
#   ./install.sh --proxy external     за внешним reverse proxy (по умолчанию: caddy)
#
# Этапы: prerequisites → dirs → secrets → build → database → migrations →
#         seed → services → healthcheck → proxy → backup → root_helper → done
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DEPLOY_DIR="$PROJECT_ROOT/deployment"
ENV_FILE="$DEPLOY_DIR/.env"

# shellcheck source=lib/prereqlib.sh
source "$SCRIPT_DIR/lib/prereqlib.sh"
# shellcheck source=lib/envlib.sh
source "$SCRIPT_DIR/lib/envlib.sh"

STAGES=(prerequisites dirs secrets build database migrations seed geoip services healthcheck proxy backup root_helper done)
FROM_STAGE="prerequisites"
DRY_RUN=0
PROXY_MODE="caddy"
BACKUP_TIMER_CONFIGURED=0

while [ $# -gt 0 ]; do
  case "$1" in
    --from) FROM_STAGE="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --proxy) PROXY_MODE="$2"; shift 2 ;;
    *) echo "Неизвестный параметр: $1" >&2; exit 1 ;;
  esac
done

log() { echo "[$(date '+%H:%M:%S')] $1"; }

stage_reached=0
run_stage() {
  local stage="$1"
  if [ "$stage" = "$FROM_STAGE" ]; then stage_reached=1; fi
  if [ "$stage_reached" -eq 0 ]; then return 0; fi

  if [ "$DRY_RUN" -eq 1 ]; then
    log "[dry-run] этап: $stage"
    return 0
  fi
  log "Этап: $stage"
  "stage_$stage"
}

stage_prerequisites() {
  mapfile -t missing < <(sap_missing_prereqs)
  if [ "${#missing[@]}" -gt 0 ]; then
    log "Устанавливаю недостающие пакеты: ${missing[*]%%:*}"
    local pkgs=()
    for m in "${missing[@]}"; do pkgs+=("${m##*:}"); done
    sudo apt-get update -qq
    # shellcheck disable=SC2068
    sudo apt-get install -y -qq ${pkgs[@]}
  fi

  # Свежеустановленный Docker добавляет группу docker, но не добавляет в
  # неё текущего пользователя — без этого каждая команда docker требует
  # sudo. Добавляем автоматически; членство в группе применяется только к
  # новым сессиям входа (ограничение Linux, не обходится в рамках текущего
  # запущенного процесса install.sh) — честно просим перелогиниться и
  # продолжить с этого же этапа, вместо того чтобы install.sh продолжил
  # молча падать на каждой следующей docker-команде с невнятной ошибкой.
  if ! groups "$USER" | grep -qw docker; then
    log "Добавляю $USER в группу docker (требуется для работы без sudo)..."
    sudo usermod -aG docker "$USER"
    echo
    echo "Пользователь $USER добавлен в группу docker — это применится только" >&2
    echo "после нового входа в систему. Выполните:" >&2
    echo "  exit    # выйти из текущей SSH-сессии" >&2
    echo "  ssh ...  # зайти заново" >&2
    echo "  cd $(pwd) && ./scripts/install.sh --from dirs" >&2
    exit 1
  fi

  bash "$SCRIPT_DIR/preflight.sh" "$ENV_FILE" --allow-missing-env
}

stage_dirs() {
  mkdir -p "$DEPLOY_DIR"
  if [ ! -f "$ENV_FILE" ]; then
    cp "$DEPLOY_DIR/.env.example" "$ENV_FILE"
    log ".env создан из .env.example — потребуется заполнить CHANGE_ME_* значения"
  fi
}

stage_secrets() {
  if sap_has_unfilled_placeholders "$ENV_FILE"; then
    log "Генерирую секреты для незаполненных значений..."
    grep -qE '^DB_PASSWORD=CHANGE_ME' "$ENV_FILE" && sap_set_env_value "$ENV_FILE" DB_PASSWORD "$(sap_gen_secret)"
    grep -qE '^JWT_SECRET=CHANGE_ME' "$ENV_FILE" && sap_set_env_value "$ENV_FILE" JWT_SECRET "$(sap_gen_secret)"
    grep -qE '^APP_MASTER_KEY=CHANGE_ME' "$ENV_FILE" && sap_set_env_value "$ENV_FILE" APP_MASTER_KEY "$(sap_gen_secret)"
    grep -qE '^SCREENSHOT_INTERNAL_TOKEN=(CHANGE_ME.*)?$' "$ENV_FILE" && sap_set_env_value "$ENV_FILE" SCREENSHOT_INTERNAL_TOKEN "$(sap_gen_secret)"
  fi
  if grep -qE '^SEED_ADMIN_PASSWORD=($|CHANGE_ME)' "$ENV_FILE"; then
    sap_set_env_value "$ENV_FILE" SEED_ADMIN_PASSWORD "$(sap_gen_secret | cut -c1-24)"
    log "Сгенерирован пароль первого администратора (SEED_ADMIN_PASSWORD в deployment/.env)"
  fi
  sap_set_env_value "$ENV_FILE" TLS_MODE "$PROXY_MODE"
  if sap_has_unfilled_placeholders "$ENV_FILE"; then
    echo "Остались значения, которые нужно заполнить вручную (домен и т.п.):" >&2
    sap_list_unfilled_placeholders "$ENV_FILE" | sed 's/^/  - /' >&2
    echo "Отредактируйте $ENV_FILE и запустите install.sh --from build" >&2
    exit 1
  fi
}

compose_files() {
  if [ "$PROXY_MODE" = "external" ]; then
    echo "-f compose.yml -f compose.external-proxy.yml"
  else
    echo "-f compose.yml -f compose.caddy.yml"
  fi
}

stage_build() {
  cd "$DEPLOY_DIR"
  # shellcheck disable=SC2046
  docker compose $(compose_files) --profile screenshots build
}

stage_database() {
  cd "$DEPLOY_DIR"
  # shellcheck disable=SC2046
  docker compose $(compose_files) up -d postgres
  log "Жду готовности PostgreSQL..."
  for _ in $(seq 1 30); do
    if docker compose exec -T postgres pg_isready -U sap -d sap >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  echo "PostgreSQL не стал готов за отведённое время" >&2
  exit 1
}

stage_migrations() {
  cd "$DEPLOY_DIR"
  # shellcheck disable=SC2046
  docker compose $(compose_files) run --rm backend npx prisma migrate deploy
}

stage_seed() {
  cd "$DEPLOY_DIR"
  # shellcheck disable=SC2046
  docker compose $(compose_files) run --rm backend node prisma/seed.js
}

stage_geoip() {
  # Необязательный этап: при отсутствии сети установка не прерывается,
  # система работает без геообогащения до запуска scripts/update-geoip.sh.
  if ! bash "$SCRIPT_DIR/update-geoip.sh"; then
    log "GeoIP база не скачана — геообогащение временно недоступно (scripts/update-geoip.sh)"
  fi
}

stage_services() {
  cd "$DEPLOY_DIR"
  # shellcheck disable=SC2046
  docker compose $(compose_files) up -d
}

stage_healthcheck() {
  cd "$DEPLOY_DIR"
  log "Жду готовности backend..."
  for _ in $(seq 1 30); do
    if docker compose exec -T backend node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
      log "Backend готов."
      return 0
    fi
    sleep 2
  done
  echo "Backend не ответил на /health за отведённое время — см. docker compose logs backend" >&2
  exit 1
}

stage_proxy() {
  if [ "$PROXY_MODE" = "caddy" ]; then
    log "Caddy запущен в составе services — HTTPS-сертификат получается автоматически при первом обращении."
  else
    log "Режим external-proxy: настройте свой reverse proxy по правилам в README (раздел 'Reverse-proxy маршрутизация')."
  fi
}

stage_backup() {
  # Ключ шифрования бэкапов и systemd-таймер автобэкапа (ежедневно 03:15,
  # хранение 14 копий). Без systemd (контейнер/нестандартное окружение) —
  # не фатально: ручной запуск scripts/backup.sh работает всегда.
  if ! command -v systemctl >/dev/null 2>&1; then
    log "systemctl не найден — пропускаю ключ и таймер автобэкапа (ручной запуск: scripts/backup.sh)"
    return 0
  fi

  local key_file="/var/lib/howmuchisthefish/backup.key"
  log "Настраиваю ключ и таймер автобэкапа..."
  sudo mkdir -p "$(dirname "$key_file")"
  if sudo test -s "$key_file"; then
    log "Ключ резервных копий уже существует: $key_file (не перезаписываю)"
  else
    # Формат — одна base64-строка (backup.sh/restore.sh читают tr -d '\r\n').
    sudo sh -c 'umask 077; openssl rand -base64 24 > "$1"' _ "$key_file"
    log "Создан ключ резервных копий: $key_file"
  fi
  sudo chown root:root "$key_file"
  sudo chmod 600 "$key_file"

  sudo sed "s|^ExecStart=.*|ExecStart=$SCRIPT_DIR/backup.sh --keep 14 --password-file $key_file|" \
    "$SCRIPT_DIR/systemd/howmuchisthefish-backup.service" \
    | sudo tee /etc/systemd/system/howmuchisthefish-backup.service >/dev/null
  sudo cp "$SCRIPT_DIR/systemd/howmuchisthefish-backup.timer" /etc/systemd/system/
  sudo chmod +x "$SCRIPT_DIR/backup.sh"

  sudo systemctl daemon-reload
  sudo systemctl enable --now howmuchisthefish-backup.timer
  BACKUP_TIMER_CONFIGURED=1
  log "Автобэкап настроен: ежедневно в 03:15 (Persistent=true), хранение 14 копий, ключ $key_file"
}

stage_root_helper() {
  # Root-helper: systemd-служба на ХОСТЕ (не в контейнере), выполняющая
  # обновление/бэкап от имени root, т.к. сам контейнер backend не имеет
  # доступа к Docker socket (задание §5, см. docs/ARCHITECTURE.md).
  # Непривилегированный опциональный этап: если systemd недоступен (например
  # install.sh запущен в контейнере/без systemd) — не фатально, кнопка
  # обновления в UI просто не будет работать, остальная система не страдает.
  if ! command -v systemctl >/dev/null 2>&1; then
    log "systemctl не найден — пропускаю настройку root-helper (обновление через UI будет недоступно, через командную строку — доступно всегда)"
    return 0
  fi

  local exchange_dir="/var/lib/howmuchisthefish/updater"
  log "Настраиваю root-helper (обновление из веб-интерфейса)..."
  sudo mkdir -p "$exchange_dir"
  # Родитель root:root 755 (чтобы uid 10001 не переименовал сам каталог updater),
  # сам каталог root:10001 1770 (sticky) + предсозданные root-файлы 0640:
  # backend пишет только request.json, но не подменяет файлы root симлинками.
  sudo chown root:root "$(dirname "$exchange_dir")"
  sudo chmod 755 "$(dirname "$exchange_dir")"
  sudo python3 -I "$SCRIPT_DIR/root-helper/safe_exchange.py" init "$exchange_dir"

  # ExecStart в .service зависит от реального пути установки (может быть
  # ~/howmuchisthefish, /opt/howmuchisthefish, где угодно) — подставляем
  # его при копировании, не храним абсолютный путь в репозитории.
  sudo sed "s|^ExecStart=.*|ExecStart=$SCRIPT_DIR/root-helper/updater.sh|" \
    "$SCRIPT_DIR/root-helper/howmuchisthefish-updater.service" \
    | sudo tee /etc/systemd/system/howmuchisthefish-updater.service >/dev/null
  sudo cp "$SCRIPT_DIR/root-helper/howmuchisthefish-updater.timer" /etc/systemd/system/
  sudo chmod +x "$SCRIPT_DIR/root-helper/updater.sh" "$SCRIPT_DIR/root-helper/check_update.sh" "$SCRIPT_DIR/root-helper/apply_update.sh"

  sudo systemctl daemon-reload
  sudo systemctl enable --now howmuchisthefish-updater.timer
  log "root-helper настроен — обновление и резервное копирование доступны из веб-интерфейса (Настройки → Обслуживание)"
}

stage_done() {
  source "$ENV_FILE"
  echo
  echo "=========================================="
  echo " Установка завершена."
  echo " Адрес: ${PUBLIC_BASE_URL:-см. .env}"
  echo " Первый администратор: ${SEED_ADMIN_EMAIL:-admin@example.local}"
  echo " Пароль администратора: SEED_ADMIN_PASSWORD в $ENV_FILE (смените после первого входа)"
  if [ "$BACKUP_TIMER_CONFIGURED" -eq 1 ]; then
    echo " Автобэкап: howmuchisthefish-backup.timer (ежедневно 03:15, 14 копий)"
    echo " Ключ бэкапа: /var/lib/howmuchisthefish/backup.key (root, 600 — храните копию отдельно)"
  else
    echo " Автобэкап по systemd-таймеру не настроен (systemd недоступен; ручной запуск: scripts/backup.sh)"
  fi
  echo "=========================================="
}

for stage in "${STAGES[@]}"; do
  run_stage "$stage"
done
