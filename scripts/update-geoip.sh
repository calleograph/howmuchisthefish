#!/bin/bash
# Загружает/обновляет offline-базу GeoIP DB-IP Lite City (формат MaxMind .mmdb).
# Использование: ./scripts/update-geoip.sh [--force]
# База бесплатная (https://db-ip.com, CC BY 4.0), обновляется ежемесячно;
# скрипт безопасно вызывать из cron раз в неделю — свежий файл не скачивается.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
OUT_DIR="${GEOIP_DIR:-$ROOT/deployment/geoip}"
TARGET="$OUT_DIR/dbip-city-lite.mmdb"
FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

mkdir -p "$OUT_DIR"

if [ "$FORCE" -ne 1 ] && [ -s "$TARGET" ]; then
  age_days=$(( ( $(date +%s) - $(stat -c %Y "$TARGET") ) / 86400 ))
  if [ "$age_days" -lt 30 ]; then
    echo "GeoIP база актуальна (возраст ${age_days} дн.): $TARGET"
    exit 0
  fi
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "curl не найден — скачивание GeoIP базы невозможно" >&2
  exit 1
fi

month=$(date +%Y-%m)
prev_month=$(date -d "$(date +%Y-%m-01) -1 month" +%Y-%m)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

downloaded=0
for m in "$month" "$prev_month"; do
  url="https://download.db-ip.com/free/dbip-city-lite-${m}.mmdb.gz"
  echo "Скачиваю GeoIP базу DB-IP Lite: $url"
  if curl -fsSL --retry 3 --connect-timeout 15 -o "$tmp/db.mmdb.gz" "$url"; then
    downloaded=1
    break
  fi
done
if [ "$downloaded" -ne 1 ]; then
  echo "Не удалось скачать базу DB-IP Lite (нет сети или изменился URL)." >&2
  echo "Система продолжит работать без геообогащения (GEOIP_DB_PATH=$TARGET)." >&2
  exit 1
fi

gzip -t "$tmp/db.mmdb.gz"
gzip -dc "$tmp/db.mmdb.gz" > "$tmp/db.mmdb"
size=$(stat -c %s "$tmp/db.mmdb")
if [ "$size" -lt 1000000 ]; then
  echo "Скачанный файл базы подозрительно мал ($size байт) — отменяю" >&2
  exit 1
fi
mv "$tmp/db.mmdb" "$TARGET.tmp"
chmod 644 "$TARGET.tmp"
mv "$TARGET.tmp" "$TARGET"
echo "GeoIP база обновлена: $TARGET ($(du -h "$TARGET" | cut -f1))"
echo "Атрибуция: IP Geolocation by DB-IP (https://db-ip.com), CC BY 4.0."
