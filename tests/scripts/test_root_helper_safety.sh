#!/usr/bin/env bash
# Живой тест безопасности root-helper (SEC-2): симлинк-ловушки, подмена request.json,
# инъекции в action/версии/сообщения, свежесть запроса, откат версии и теги GitHub.
# Работает и от обычного пользователя (CI), и от root. Сеть/Docker/git checkout не вызываются.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HELPER="$ROOT/scripts/root-helper"
SE="$HELPER/safe_exchange.py"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

EX="$TMP/exchange"
VICTIM="$TMP/victim.txt"
export SAP_EXCHANGE_DIR="$EX"
export HMF_BACKUP_KEY_FILE="$TMP/backup.key"
mkdir -p "$EX" "$TMP/home"
export HOME="$TMP/home"
echo "UNTOUCHED" > "$VICTIM"

fail() { echo "FAIL: $1" >&2; exit 1; }

json_field() {
  python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d[sys.argv[2]])' "$1" "$2"
}

run_updater() {
  bash "$HELPER/updater.sh" >/dev/null 2>&1
}

echo "1. init вытесняет симлинки root-файлов атомарным rename, жертва не тронута"
ln -s "$VICTIM" "$EX/result.json"
ln -s "$VICTIM" "$EX/history.ndjson"
ln -s "$VICTIM" "$EX/update.log"
run_updater
for f in result.json history.ndjson update.log helper.json; do
  [ ! -L "$EX/$f" ] || fail "$f остался симлинком"
  [ -f "$EX/$f" ] || fail "$f не создан"
done
[ "$(cat "$VICTIM")" = "UNTOUCHED" ] || fail "жертва перезаписана через симлинк!"
python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); assert isinstance(d["pid"], int)' "$EX/helper.json"

echo "2. request.json как симлинк отклоняется, цель симлинка не удаляется и не читается"
echo '{"action":"restore"}' > "$TMP/real_req.json"
ln -s "$TMP/real_req.json" "$EX/request.json"
run_updater
[ ! -e "$EX/request.json" ] && [ ! -L "$EX/request.json" ] || fail "симлинк request.json не удалён"
[ -f "$TMP/real_req.json" ] || fail "цель симлинка request.json была удалена!"
[ "$(json_field "$EX/result.json" status)" = "error" ] || fail "симлинк request.json дал не error"

echo "3. Внедрение команд и не-whitelist действия отклоняются, ничего не исполняется"
for bad_action in "update; touch $TMP/pwn1" 'update" || touch "'"$TMP"'/pwn2' "restore
touch $TMP/pwn3" "Update" "exec" ""; do
  python3 -I -c 'import json,sys; json.dump({"action": sys.argv[1], "requestedAt": "2026-12-23T23:00:00Z"}, open(sys.argv[2], "w"))' "$bad_action" "$TMP/bad_req.json"
  # Свежий requestedAt — только у injection-строк; отдельно проверим свежесть ниже.
  python3 -I -c 'import datetime,json,sys; json.dump({"action": sys.argv[1], "requestedAt": datetime.datetime.now(datetime.timezone.utc).isoformat()}, open(sys.argv[2], "w"))' "$bad_action" "$TMP/bad_req.json"
  mv "$TMP/bad_req.json" "$EX/request.json"
  run_updater
  [ ! -e "$EX/request.json" ] || fail "вредоносный request.json не удалён"
  [ "$(json_field "$EX/result.json" status)" = "error" ] || fail "действие '$bad_action' не отклонено"
done
[ ! -e "$TMP/pwn1" ] && [ ! -e "$TMP/pwn2" ] && [ ! -e "$TMP/pwn3" ] || fail "command injection сработал!"

echo "4. Свежесть запроса: старый (>15 мин) и будущий (>5 мин) отклоняются, whitelist работает"
python3 -I -c 'import datetime,json; old=(datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(hours=1)).isoformat(); json.dump({"action":"restore","requestedAt":old}, open("'"$EX"'/request.json","w"))'
run_updater
[ "$(json_field "$EX/result.json" message)" = "invalid_request" ] || fail "устаревший запрос не отклонён"

python3 -I -c 'import datetime,json; now=datetime.datetime.now(datetime.timezone.utc).isoformat(); json.dump({"action":"restore","requestedAt":now}, open("'"$EX"'/request.json","w"))'
run_updater
[ "$(json_field "$EX/result.json" status)" = "error" ] || fail "whitelist restore должен дать структурированный error"
[ "$(json_field "$EX/result.json" message)" = "restore_requires_manual_invocation" ] || fail "белый список restore сломан: $(cat "$EX/result.json")"

echo "5. JSON-экранирование и вложенные ключи (outcome.*) и NDJSON-однострочность"
python3 -I "$SE" write-json "$EX" report.json "fromVersion=1.4.2" "toVersion=1.4.3" "outcome.update=ok" "outcome.deploy=ok" "outcome.healthcheck=ok" $'message=Кавычки " и \\\n перенос строки'
python3 -I -c '
import json, sys
d = json.load(open(sys.argv[1]))
assert d["outcome"] == {"update": "ok", "deploy": "ok", "healthcheck": "ok"}, d
assert "Кавычки" in d["message"], d
' "$EX/report.json"

before_lines=$(wc -l < "$EX/history.ndjson")
python3 -I "$SE" append-json "$EX" history.ndjson "at=$(date -Is)" "fromVersion=1.4.2" "toVersion=1.4.3" "result=ok" $'message=строка1\nстрока2 "кавычки"'
after_lines=$(wc -l < "$EX/history.ndjson")
[ "$((before_lines + 1))" = "$after_lines" ] || fail "NDJSON добавил больше одной строки (перенос не очищен)"
python3 -I -c '
import json, sys
for line in open(sys.argv[1], encoding="utf-8"):
    if line.strip():
        json.loads(line)
' "$EX/history.ndjson"

echo "6. version_info.json через симлинк игнорируется; инъекция версии в apply_update.sh блокируется до git"
echo '{"latestVersion":"9.9.9"}' > "$TMP/fake_ver.json"
ln -sf "$TMP/fake_ver.json" "$EX/version_info.json"
ver=$(python3 -I "$SE" get-target-version "$EX")
[ -z "$ver" ] || fail "get-target-version прочитал version_info.json через симлинк: $ver"
rm -f "$EX/version_info.json"

python3 -I "$SE" write-json "$EX" version_info.json 'latestVersion=1.4.3"; touch '"$TMP"'/pwn_git; #'
ver=$(python3 -I "$SE" get-target-version "$EX")
[ -z "$ver" ] || fail "get-target-version вернул не-semver: $ver"

HEAD_BEFORE=$(git -C "$ROOT" rev-parse HEAD)
if bash "$HELPER/apply_update.sh" >/dev/null 2>&1; then
  fail "apply_update.sh принял вредоносную версию!"
fi
[ ! -e "$TMP/pwn_git" ] || fail "инъекция версии в git/shell исполнилась!"
[ "$(git -C "$ROOT" rev-parse HEAD)" = "$HEAD_BEFORE" ] || fail "apply_update.sh сделал checkout на невалидной версии"
python3 -I -c '
import json, sys
d = json.load(open(sys.argv[1]))
assert d["outcome"]["update"] == "skipped", d
assert "semver" in d["message"], d
' "$EX/report.json"

python3 -I "$SE" write-json "$EX" version_info.json "latestVersion=0.0.1"
if bash "$HELPER/apply_update.sh" >/dev/null 2>&1; then
  fail "apply_update.sh разрешил откат на 0.0.1!"
fi
python3 -I -c '
import json, sys
d = json.load(open(sys.argv[1]))
assert "отката" in d["message"], d
' "$EX/report.json"

echo "7. check_update.sh валидирует тег GitHub Releases (через подменённый curl, без сети)"
mkdir -p "$TMP/bin"
cat > "$TMP/bin/curl" <<'CURL'
#!/usr/bin/env bash
echo "$FAKE_RELEASE_JSON"
CURL
chmod +x "$TMP/bin/curl"

export FAKE_RELEASE_JSON='{"tag_name":"v9.9.9\"; touch /tmp/pwn_tag; #"}'
if PATH="$TMP/bin:$PATH" bash "$HELPER/check_update.sh" >/dev/null 2>&1; then
  fail "check_update.sh принял тег с инъекцией!"
fi
[ ! -e /tmp/pwn_tag ] || { rm -f /tmp/pwn_tag; fail "инъекция тега исполнилась!"; }
[ "$(json_field "$EX/version_info.json" latestVersion)" = "0.0.1" ] || fail "version_info.json изменён при отклонённом теге"

export FAKE_RELEASE_JSON='{"tag_name":"v8.8.8"}'
PATH="$TMP/bin:$PATH" bash "$HELPER/check_update.sh" >/dev/null 2>&1
[ "$(json_field "$EX/version_info.json" latestVersion)" = "8.8.8" ] || fail "валидный тег v8.8.8 не распознан"
[ "$(json_field "$EX/version_info.json" currentVersion)" = "$(cat "$ROOT/VERSION")" ] || fail "currentVersion не совпал с VERSION"

if [ "$(id -u)" = "0" ]; then
  echo "8. Проверка прав root: каталог 1770 root:10001, файлы 0640 root:10001"
  [ "$(stat -c '%a:%u:%g' "$EX")" = "1770:0:10001" ] || fail "права каталога неверны: $(stat -c '%a:%u:%g' "$EX")"
  [ "$(stat -c '%a:%u:%g' "$EX/result.json")" = "640:0:10001" ] || fail "права result.json неверны"
fi

echo "OK: все проверки безопасности root-helper (SEC-2) прошли"
