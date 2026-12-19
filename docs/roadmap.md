# Roadmap и критерии приёмки

Статусы на 19.12.2026: ✅ выполнено в ветке `feat/recon-application`, ⏳ отложено (см. `deviations.md`).

## P0 — Безопасность, доступ, базовые сущности

| # | Задача | Критерий приёмки | Статус |
|---|---|---|---|
| P0-1 | Сессии: access 15 мин + refresh-кука, ротация, reuse-detection, список/отзыв, logout-all | Unit-тесты сервиса сессий; интеграционный сценарий login→refresh→reuse→revoke | ✅ |
| P0-2 | TOTP (setup/enable/verify/disable, вход с кодом, сброс админом), обязательность для ADMIN по env | Unit-тесты RFC 6238; API-тесты | ✅ |
| P0-3 | OIDC (login/callback, PKCE, JIT-пользователь) | Endpoint'ы и конфиг; модульные тесты маппинга профиля; живая проверка с Dex (браузерный вход) | ✅ |
| P0-4 | Сброс/смена пароля через одноразовые токены; нет пароля в ответе | Тесты: токен одноразовый, TTL, сессии отзываются | ✅ |
| P0-5 | RBAC: `ADMIN/OPERATOR/VIEWER/AUDITOR`, deny-by-default, права на действия, тесты матрицы | Guard-тесты: каждый маршрут имеет политику; роли не получают лишнего | ✅ |
| P0-6 | Аудит: интерцептор мутаций + входы/экспорт/раскрытия, API/экспорт/UI, retention | Запись создаётся на мутацию; VIEWER/OPERATOR не читают; AUDITOR читает | ✅ |
| P0-7 | CRUD администраторов, защита последнего ADMIN/себя, сброс пароля/TOTP | Unit + API-тесты | ✅ |
| P0-8 | Секреты: шифрование SMTP/вебхуков/синхронизации, CORS same-origin, Swagger, health, seed без пароля по умолчанию | Проверка сборки/конфигов, тесты | ✅ |
| P0-9 | Исправления дефектов: `internal/tls-ask`, SMTP TLS, CSP `/lp/*`, SSRF-фильтр граббера | Тесты/проверки | ✅ |

## P1 — Кампании, аудитория, шаблоны, доставка, трекинг

| # | Задача | Критерий приёмки | Статус |
|---|---|---|---|
| P1-1 | Планировщик: запуск SCHEDULED, `tick()` | Unit-тест: scheduled в прошлом стартует, в будущем — нет | ✅ |
| P1-2 | Durable-доставка `EmailDispatch`, проверка статуса кампании, пауза/стоп очереди, идемпотентность, retry failed/uncertain | Unit/интеграционные тесты: paused не отправляет, повтор не дублирует `EMAIL_SENT`, retry работает | ✅ |
| P1-3 | Подписанные трекинг-токены, дедупликация, `/t/redirect`, submit nonce | Unit-тесты signer/дедуп/nonce; публичные маршруты отклоняют неподписанный/повторный | ✅ |
| P1-4 | Post-actions (redirect/training/blocklist/tag), чёрный список | Unit-тесты применения; блок-лист исключает из аудитории и отправки | ✅ |
| P1-5 | Follow-up-правила (3 аудитории, задержка, autoStart, цепочки) | Unit-тест материализации; планировщик исполняет | ✅ |
| P1-6 | Обучающие страницы (4 типа, `/q/:token`, `COURSE_VIEWED`) + CRUD | Unit-тест рендера/события | ✅ |
| P1-7 | Синхронизация LDAP/OData + журнал запусков | Unit-тесты на моках; API CRUD/run | ✅ |
| P1-8 | CSV-импорт: группы/кастомные поля; исключения в аудитории | Unit-тесты | ✅ (группы через `;`/`|`, доп. поля по типам с валидацией) |
| P1-9 | Архив/мягкое удаление кампании, персонализация темы | Тесты | ✅ |
| P1-10 | ZIP-архивы страниц, окна рассылки, расширенная аудитория с preview, вложения писем, `syncTree`, per-SMTP throttling | Unit/e2e/UI | ✅ (ADR-0011) |

## P2 — Аналитика, интеграции, отчёты

| # | Задача | Критерий приёмки | Статус |
|---|---|---|---|
| P2-1 | Воронка кампании, экспорт метрик | Unit/API-тест | ✅ |
| P2-2 | PDF-отчёты (PDFKit + кириллица), CSV/XLSX, история, аудит экспорта | Unit-тест генерации PDF (сигнатура `%PDF`) | ✅ |
| P2-3 | API-токены (scopes, отзыв, хэш) | Unit/API-тесты: токен работает, отозванный — 401 | ✅ |
| P2-4 | Вебхуки (HMAC, ретраи, история) | Unit-тесты подписи и очереди | ✅ |
| P2-5 | Настройки системы/брендинга/retention | API + UI | ✅ |
| P2-6 | Метрики Prometheus + health | `/metrics` содержит ключевые счётчики | ✅ |
| P2-7 | Playbooks, LMS/SCORM, надстройки, Яндекс 360, data-пакеты | — | ⏳/drop |

## P3 — Nice-to-have (не в v1)

Вложения писем, ZIP-архивы страниц, окна рассылки, расширенная аудитория, `syncTree`, per-SMTP throttling — реализованы в финализации v1.0 (ADR-0011). Не входят в v1.0: SAML (ADR-0009), fingerprint и WYSIWYG (ADR-0010), ZIP с паролем и шаблонизация содержимого вложений (D-24), XLSX-импорт, маршруты доменов, кастомный CSS/логотип, расписания отчётов, Helm-чарт, уведомления в мессенджеры.

## Финализация v1.0 (19.12.2026)

План и фактические результаты: [finalization-plan.md](finalization-plan.md), [FINALIZATION_LOG.md](FINALIZATION_LOG.md), [FINAL_REPORT.md](FINAL_REPORT.md), чек-лист выпуска — [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md).

## Definition of Done для v1

- `npm test` (backend, unit) и integration-тесты на реальном PostgreSQL зелёные; frontend `tsc -b && vite build` и oxlint зелёные; миграции применяются на чистой БД.
- `docker-compose.yml` в корне поднимает Postgres + backend (миграции + демо-данные) + frontend + Mailpit + screenshot-service; сквозной сценарий проходит.
- Документация: README, `docs/00-README.md`, requirements, domain-model, current-state, feature-matrix, architecture, roadmap, migration-plan, deviations, ADR, open-questions, risk-register, RECON_APPLICATION_LOG, `docs/openapi.json` (генерируется скриптом).
- Секреты не в git; gitleaks/private-data-scan зелёные; security-заметки актуальны.
