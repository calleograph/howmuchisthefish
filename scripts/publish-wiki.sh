#!/usr/bin/env bash
# Публикует исходники из wiki/ в отдельный репозиторий GitHub Wiki.
# По умолчанию — только предпросмотр (diff --stat); с --yes — коммит и push.
# Переменная WIKI_REMOTE позволяет указать другой URL .wiki.git (для проверок).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
case "${1:-}" in
  ""|--yes) ;;
  *) echo "Использование: scripts/publish-wiki.sh [--yes]" >&2; exit 2 ;;
esac

python3 scripts/check_wiki.py
bash scripts/ci/private_data_scan.sh >/dev/null

origin="$(git remote get-url origin)"
remote="${WIKI_REMOTE:-${origin%.git}.wiki.git}"
wiki="$(mktemp -d)"
trap 'rm -rf "$wiki"' EXIT

rm -rf "$wiki"
if git clone --quiet "$remote" "$wiki" 2>/dev/null; then
  branch="$(git -C "$wiki" symbolic-ref --short HEAD 2>/dev/null || echo master)"
else
  # На новом репозитории .wiki.git пуст: GitHub Wiki читает ветку master.
  mkdir -p "$wiki"
  git -C "$wiki" init -q -b master
  git -C "$wiki" remote add origin "$remote"
  branch="master"
fi

# Удаляем из копии верхнеуровневые страницы (включая symlink, но не его цель)
# и каталог images: публичная Wiki содержит ровно наш управляемый набор
# (страницы из _meta не публикуются, cp никогда не пишет по чужому symlink).
find "$wiki" -maxdepth 1 -name '*.md' -delete
rm -rf "$wiki/images"
cp wiki/*.md "$wiki/"
cp -r wiki/images "$wiki/images"
git -C "$wiki" add -A
git -C "$wiki" diff --cached --check
git -C "$wiki" diff --cached --stat

if git -C "$wiki" diff --cached --quiet && git -C "$wiki" rev-parse --verify HEAD >/dev/null 2>&1; then
  echo "Публичная Wiki уже совпадает с исходниками в wiki/."
  exit 0
fi

if [ "${1:-}" != "--yes" ]; then
  echo "Это предпросмотр. Для публикации выполните: scripts/publish-wiki.sh --yes"
  exit 0
fi

git -C "$wiki" -c user.name="$(git config user.name)" -c user.email="$(git config user.email)" \
  commit --quiet -m "Обновление Wiki HowMuchIsTheFish $(cat VERSION)"

# GitHub Wiki по умолчанию читает master (проверено на .wiki.git проекта).
if ! git -C "$wiki" push origin "HEAD:refs/heads/$branch"; then
  echo "Push в $remote не выполнен. Если репозиторий Wiki ещё не инициализирован на GitHub," >&2
  echo "откройте https://github.com/<owner>/<repo>/wiki/_new в браузере под владельцем и нажмите Save," >&2
  echo "затем повторите scripts/publish-wiki.sh --yes." >&2
  exit 1
fi
echo "Wiki опубликована в $remote (ветка $branch)."
