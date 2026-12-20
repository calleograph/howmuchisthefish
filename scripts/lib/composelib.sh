#!/bin/bash
# Выбор compose-файлов по режиму публикации (TLS_MODE в deployment/.env:
# caddy — встроенный HTTPS, external — за внешним reverse-proxy).
# Подключается из backup.sh / restore.sh / apply_update.sh, чтобы обновление
# и восстановление не теряли override-файл и порты/TLS-режим.

# Канонический путь ключа шифрования резервных копий (root-only, chmod 600).
HMF_BACKUP_KEY_FILE="${HMF_BACKUP_KEY_FILE:-/var/lib/howmuchisthefish/backup.key}"

hmf_tls_mode() {
  local deploy_dir="$1"
  local mode="${TLS_MODE:-}"
  if [ -z "$mode" ] && [ -f "$deploy_dir/.env" ]; then
    mode=$(grep -E '^TLS_MODE=' "$deploy_dir/.env" | tail -1 | cut -d= -f2- | tr -d '[:space:]"')
  fi
  case "$mode" in
    external) echo "external" ;;
    *) echo "caddy" ;;
  esac
}

hmf_compose_files() {
  local deploy_dir="$1"
  if [ "$(hmf_tls_mode "$deploy_dir")" = "external" ]; then
    echo "-f compose.yml -f compose.external-proxy.yml"
  else
    echo "-f compose.yml -f compose.caddy.yml"
  fi
}
