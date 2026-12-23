#!/bin/bash
# Проверяет доступность новой версии через GitHub Releases API. Только
# читает — ничего не меняет. Результат пишется в result.json родительским
# updater.sh; здесь — просто код возврата (0 = проверка выполнена, не
# "новая версия есть").
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
REPO="${SAP_GITHUB_REPO:-calleograph/howmuchisthefish}"
EXCHANGE_DIR="${SAP_EXCHANGE_DIR:-/var/lib/howmuchisthefish/updater}"

python3 -I "$SCRIPT_DIR/safe_exchange.py" init "$EXCHANGE_DIR"

current_version=$(cat "$PROJECT_ROOT/VERSION" 2>/dev/null || echo "0.0.0")
if [[ ! "$current_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Некорректная текущая версия в VERSION" >&2
  exit 1
fi

latest_json=$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" 2>/dev/null) || {
  echo "Не удалось обратиться к GitHub Releases API" >&2
  exit 1
}
latest_version=$(echo "$latest_json" | python3 -I -c '
import json, re, sys
tag = str(json.load(sys.stdin).get("tag_name", ""))
ver = tag[1:] if tag.startswith("v") else tag
print(ver if re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", ver) else "")
')
if [[ ! "$latest_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Некорректный тег последнего релиза GitHub — проверка отклонена" >&2
  exit 1
fi

python3 -I "$SCRIPT_DIR/safe_exchange.py" write-json "$EXCHANGE_DIR" version_info.json "currentVersion=$current_version" "latestVersion=$latest_version" "checkedAt=$(date -Is)"

echo "Текущая версия: $current_version, последняя доступная: $latest_version"
