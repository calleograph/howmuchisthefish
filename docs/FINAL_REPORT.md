# Итоговый отчёт финализации v1.0.0

Дата: 19.12.2026. Ветка: `feat/recon-application` (PR в `main`).
Подробные доказательства и команды — `FINALIZATION_LOG.md`; чек-лист — `RELEASE_CHECKLIST.md`; риски — `risk-register.md`; открытые вопросы — `open-questions.md`.

## 1. Резюме

Продукт HowMuchIsTheFish v1.0 доведён до готовности к пилоту: все P0-блокеры финализации закрыты живыми проверками (Docker-сборка и compose-стек, сквозной smoke, `install.sh`, backup/restore, OIDC через Dex, SMTP STARTTLS с проверкой сертификата, визуальный прогон UI), отложенные P1-функции реализованы и покрыты тестами, критические/высокие уязвимости зависимостей устранены, документация и OpenAPI актуализированы, осознанные отказы (SAML, fingerprint, WYSIWYG, ZIP с паролем) зафиксированы в ADR и deviations, найденные в ходе живых проверок баги исправлены.

Готовность: **готово к пилоту** после действий владельца из раздела 6 (параметры реального IdP, реальный SMTP-релей, домен/DNS, ключи/бэкапы). Полная production-эксплуатация с HA не входила в v1.0 (рекомендации — `OPERATIONS.md §8`).

## 2. Что сделано

### P0 — блокеры пилота (все закрыты)

| # | Результат | Доказательство |
|---|---|---|
| P0-1 | Собраны образы backend, frontend, screenshot-service | `FINALIZATION_LOG.md §3.3` |
| P0-2 | Корневой стек с нуля + сквозной smoke (вход, кампания, Mailpit, трекинг, обучение, PDF, аудит, health/metrics) | `tests/live/compose-smoke.mjs` — 9/9 |
| P0-3 | Живой `install.sh --proxy external` (build → migrate → seed → services → health → root-helper) | `FINALIZATION_LOG.md §3.4`; исправлены `envlib.sh`, `nginx.conf` |
| P0-4 | Живой backup/restore (БД, `app-storage`, `.env`) | `FINALIZATION_LOG.md §3.5`; исправлен `restore.sh` (пересоздание БД для pg-boss) |
| P0-5 | Живой OIDC (Dex, браузерный вход → сессия HMF VIEWER) | `docker-compose.oidc.yml`, `deployment/dex/config.yaml`, `INSTALL.md` |
| P0-6 | Живой SMTP STARTTLS: доверенный CA `ok:true`, самоподписанный отклонён | `tests/live/*`, `docker-compose.smtp-tls.yml` |
| P0-7 | `npm audit --omit=dev`: high 0, critical 0; `private_data_scan.sh` пройден | `risk-register.md` R-04, R-05; `FINALIZATION_LOG.md §3.9` |
| P0-8 | Визуальный прогон UI: все основные маршруты, 1280 и 390 px, 0 ошибок консоли | `FINALIZATION_LOG.md §3.8` |

### P1 — функции и качество

- **Вложения писем** (`TemplateAttachment`, API, UI, отправка через nodemailer, до 10 МБ).
- **ZIP-архивы учебных страниц** (импорт/экспорт, защита zip-slip, лимиты, раздача `/lp/:slug/*path`, UI).
- **Окна рассылки** (`Campaign.sendWindow`: дни недели, время, IANA-таймзона, перенос с DST/выходными).
- **Расширенная аудитория** (`Campaign.audience` include/exclude, `POST /campaigns/audience/preview`, пересборка целей при запуске, UI-вкладка мастера).
- **Per-SMTP throttling** (`SmtpConfig.maxPerMinute`, скользящее окно в worker).
- **`syncTree`** (`POST /sync-sources/tree`, add/replace, лимиты, журнал `SyncRun`).
- **CSV-импорт**: несколько групп (`;`/`|`) и кастомные поля по типам с валидацией.
- **DB-backed throttle**: `login_attempts` для логина, подсчёт `campaign_events` для трекинга.
- **SSRF-пиннинг скрапера**: `safe-proxy.js` (HTTP/CONNECT через проверенный IP, DNS без кэша).
- **Усиление nonce**: `link_clicked`/`form_submitted` с публичной страницы требуют валидный nonce (защита от replay).
- **Миграция** `20261219120000_finalization_v1_1` (идемпотентна, проверена на чистой БД и поверх существующей).
- **Документы**: ADR-0009 (SAML не в v1.0), ADR-0010 (fingerprint/WYSIWYG — отказ), ADR-0011 (финализация v1.0), `OPERATIONS.md`, обновлены `deviations.md` (D-01…D-26), `risk-register.md` (R-01…R-20), `open-questions.md`, `roadmap.md` (все P0/P1 ✅, кроме честной пометки по покрытию), `requirements.md`, `feature-matrix.md`, `SECURITY.md`, `architecture.md`, `INSTALL.md`, `README.md`, `00-README.md`, `CHANGELOG.md`, `HISTORY.md`, `PROJECT.md`, `openapi.json` (125 путей).

### Найденные и исправленные в ходе финализации баги

1. `frontend/nginx.conf` кэшировал IP backend — после пересоздания контейнера frontend отдавал 502; добавлен dynamic resolver.
2. `restore.sh`: `pg_restore --clean` падал на секционированных таблицах pg-boss; БД пересоздаётся, дамп восстанавливается с `--exit-on-error`.
3. `envlib.sh`: проверка `CHANGE_ME_*` срабатывала на комментарий в `.env.example` и блокировала установку.
4. `apply_update.sh`: `PROJECT_ROOT`/`BACKUP_KEY_FILE` использовались до определения — ключ бэкапа не создавался, обновление падало на этапе backup; исправлен порядок инициализации.
5. `updater.sh`: каталог обмена выставлялся в `1777` вопреки модели безопасности (теперь `700`, `10001:10001`); `SAP_EXCHANGE_DIR` не передавался в стерильное окружение.
6. Nonce не проверялся для `link_clicked`/`form_submitted` (теперь обязателен; `/t/redirect` использует доверенный внутренний путь после проверки подписи).
7. `safe-proxy.test.js` использовал реальные IP-адреса (заменены на RFC 5737/приватные) — сканер приватных данных снова зелёный.

## 3. Проверенные цифры

| Проверка | Результат |
|---|---|
| Backend unit (Jest) | 209 passed / 23 сьюта |
| Backend e2e (PostgreSQL 16 + pg-boss + SMTP + вебхуки) | 28 сценариев passed |
| Покрытие unit (statements / branches) | 35.44% / 36.28% (R-17: ниже цели ≥70%, принято) |
| Frontend `tsc -b && vite build`, oxlint | успешно, чисто |
| Screenshot-service `node --test` | 17/17 passed |
| Compose smoke (`tests/live/compose-smoke.mjs`) | 9/9 сценариев |
| `npm audit --omit=dev` (backend / frontend) | high 0 / critical 0 / moderate 49 обоснованы; frontend 0 |
| `private_data_scan.sh` | пройден |
| OpenAPI | 125 путей |
| Живые проверки | install, backup/restore, OIDC (Dex), SMTP-TLS (STARTTLS), UI 1280/390, update/rollback при сбое миграции |

## 4. Архитектурные решения финализации

- **ADR-0009**: SAML 2.0 не входит в v1.0; корпоративный SSO — OIDC (поддерживается Keycloak, Entra ID, Google Workspace, Okta), локальный вход + обязательный TOTP для ADMIN. SAML — отдельный этап при наличии IdP только с SAML.
- **ADR-0010**: fingerprint браузера и WYSIWYG-редакторы — осознанный отказ (лишние ПДн; HTML/MJML + серверный preview в sandbox-iframe достаточны).
- **ADR-0011**: вложения, ZIP-архивы, окна рассылки, расширенная аудитория, `syncTree`, per-SMTP throttling, DB-backed throttle, SSRF-пиннинг; остаточные ограничения (per-SMTP окно в пределах инстанса worker, содержимое вложений не шаблонизируется, ZIP с одним корнем).
- Целевая конфигурация пилота — одна ВМ с Docker Compose (ADR-0001); HA-рекомендации (отдельный PostgreSQL с PITR, несколько реплик backend, общий storage/S3, вынос worker) — `OPERATIONS.md §8`.

## 5. Остаточные риски и ограничения

- **R-02 / Q-03**: реальный почтовый релей, SPF/DKIM/DMARC и репутация — за владельцем; проверен только тестовый STARTTLS-релей.
- **R-08 / R-09**: нет HA (одна ВМ, RPO зависит от cron-бэкапа); живой ACME/Caddy с публичным доменом не проверялся.
- **R-11**: `install.sh` проверен на копии в `/tmp` без этапа apt `prerequisites` на чистой ОС; Caddy-режим — статически.
- **R-17**: покрытие unit-тестами 35.4%; ключевые сценарии покрыты e2e и живыми проверками.
- **R-18 / Q-07**: успешное обновление через реальный GitHub Release не проверялось (тега/релиза ещё нет); проверен сценарий сбоя миграции с автоматическим откатом.
- **R-04**: 49 moderate-находок `npm audit` в транзитивных зависимостях (обоснованы, не обрабатывают недоверенный ввод).
- `gitleaks` не установлен на хосте — проверка секретов выполнена `private_data_scan.sh`; в CI/на релизе добавить gitleaks.
- Не входит в v1.0 осознанно: SAML, fingerprint, WYSIWYG, ZIP с паролем и шаблонизация содержимого вложений, XLSX-импорт, маршруты `domain+path_prefix`, playbooks, LMS/SCORM/Яндекс 360/надстройки, Helm/HA.

## 6. Что требуется от владельца перед пилотом

1. **Q-01**: параметры реального OIDC IdP (HTTPS issuer, client_id/secret, redirect URI) — и подтверждение, достаточно ли OIDC (SAML не входит).
2. **Q-03**: тестовый SMTP-релей/ящик, учётные данные, требования SPF/DKIM/DMARC.
3. **Q-05**: целевая ВМ, DNS, доступ к 80/443 (или внешний reverse-proxy с TLS), режим `caddy`/`external`.
4. **Q-06**: политика использования захвата значений форм (`capturesCredentials`, срок хранения, кто имеет `secrets:reveal`).
5. **Q-07**: реестр образов/доступ для публикации (если нужна автопубликация) и первый GitHub Release для проверки самообновления.
6. Эксплуатация: сменить `SEED_ADMIN_PASSWORD`, включить TOTP администраторам, сгенерировать/проверить уникальные секреты в `.env` (`600`), настроить cron-бэкап и вывоз копий, подключить `/metrics` и алерты, пройти `RELEASE_CHECKLIST.md` (пункты `[ ]`).

## 7. Как повторить проверки

```bash
# unit / lint / tsc
cd product/backend && npx tsc --noEmit -p tsconfig.json && npm run lint && npx jest --runInBand

# e2e (нужен PostgreSQL: DATABASE_URL указывает на тестовую БД)
cd product/backend && TEST_DATABASE_URL='postgresql://sap:testpass@127.0.0.1:55432/sap' npm run test:e2e

# frontend и скрапер
cd product/frontend && npm run build && npm run lint
cd product/screenshot-service && node --test

# живой compose-smoke (dev-стек на localhost:8080, Mailpit :8025)
cd product && docker compose up -d --build && node tests/live/compose-smoke.mjs

# OIDC (Dex) и SMTP TLS — см. docs/INSTALL.md и docs/OPERATIONS.md §7
# проверки сканеров
cd product && bash scripts/ci/private_data_scan.sh
```

## 8. Ветка, коммиты, PR

- База: `main` / `f5b6eaa`.
- Коммиты финализации: `70bd974` (P1-функции), `b4d8ba3` (nonce, nginx, restore, install, live-проверки, ADR/OPERATIONS), `eb30ac0` (docs и фиксы root-helper/скриптов).
- PR: `feat/recon-application` → `main` — https://github.com/calleograph/howmuchisthefish/pull/1
