# ADR-0018: Изоляция screenshot-service, обязательный токен и sandbox

- **Статус:** принято
- **Дата:** 20.12.2026 (v1.2, V12-07)
- **Связанные:** `docs/SECURITY.md §5`, `deviations.md`, `docs/INSTALL.md`

## Контекст
В production compose `INTERNAL_TOKEN` мог быть пустым, `CHROMIUM_NO_SANDBOX=true` стоял по умолчанию, не было лимитов ресурсов/изоляции сети; аудит клонирования не фиксировал URL.

## Решение
- Сервис fail-closed: при пустом `INTERNAL_TOKEN` не стартует; запросы без/с неверным `X-Internal-Token` получают 401 (`screenshot-service/auth.js`).
- `deployment/compose.yml`: `${SCREENSHOT_INTERNAL_TOKEN:?}`, отдельная сеть `screenshots` (backend↔скрапер), `mem_limit`/`cpus`/`pids_limit`/`shm_size`, `read_only` + tmpfs, `cap_drop: ALL`, `no-new-privileges`.
- `CHROMIUM_NO_SANDBOX` по умолчанию `false`; `--no-sandbox` — только явный opt-in для окружений без userns/seccomp.
- `install.sh` генерирует токен, `preflight.sh` проверяет; аудит `clone.preview` пишет URL и актора.

## Последствия
Профиль `screenshots` не запустится без токена. Скрипты клонируемой страницы не очищаются (реалистичность), изоляция при раздаче — CSP `sandbox`; правовые рамки клонирования — `open-questions.md` Q-10.
