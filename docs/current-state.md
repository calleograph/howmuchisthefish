# Аудит исходного состояния (v0.4.0, коммит `f5ecbd4`)

Дата аудита: 19.12.2026. Ветка `main` до переработки, репозиторий `github.com/calleograph/howmuchisthefish`.

## 1. Что было

- **Backend**: NestJS 11 + Prisma 6 + PostgreSQL 16 + pg-boss 12 (очередь поверх PostgreSQL, без Redis), nodemailer, MJML, bcrypt, helmet, exceljs, openid-client (зависимость без кода использования). 19 модулей, ~6 832 строк TS (включая 8 unit-спеков, 97 тестов — проходят), сборка проходит.
- **Frontend**: React 19 + TypeScript + Vite 8 + Tailwind 4 + shadcn/ui (`@base-ui/react`), react-query, recharts. 13 страниц, ~5 600 строк. Сборка проходит, бандл 1 070 КБ (gzip 327 КБ) одним чанком.
- **Деплой**: `deployment/compose.yml` (postgres, backend, frontend, опциональный `screenshot-service` c Playwright/Chromium), Caddy on-demand TLS, внешний reverse-proxy, `scripts/install.sh`, `backup.sh`/`restore.sh`, root-helper обновления.
- **CI**: lint/typecheck/test/build backend, проверка миграций на Postgres, build frontend, docker build, gitleaks, private-data-scan, shell-тесты, version-consistency.
- **Документация**: README, INSTALL, CONFIGURATION, ARCHITECTURE, SECURITY, FEATURE_MATRIX (0.3.0), FUNCTIONAL_GAP_MATRIX, TESTING_REPORT, ADMIN_GUIDE, USER_GUIDE, UPDATE, BACKUP_RESTORE, SMTP_SETUP, SYSTEM_REQUIREMENTS, PROJECT/HISTORY/CHANGELOG.

## 2. Что работает и сохранено

| Подсистема | Состояние | Решение |
|---|---|---|
| CryptoService (AES-256-GCM, HKDF, отдельный ключ для захвата форм) | Работает | Сохранено, расширено (HMAC-хэш значений, секреты интеграций) |
| Сотрудники: CRUD (без delete), поиск, CSV-импорт/экспорт, массовые операции, доп. поля | Работает, 97 unit-тестов | Сохранено, дополнено источниками LDAP/OData и тегами |
| Группы: дерево, защита от циклов, рекурсивный подсчёт | Работает | Сохранено |
| Шаблоны писем MJML + персонализация + preview | Работает | Сохранено, добавлена персонализация темы |
| Учебные страницы: HTML, `/lp/:slug`, безопасная форма по умолчанию, opt-in захват, граббер, скриншоты, form-rewriter | Работает | Сохранено, усилено (CSP sandbox, SSRF-фильтр, подписанные токены, submit nonce) |
| Домены: TXT-верификация, привязка, Caddy on-demand TLS | Работает, но `internal/tls-ask` не исключён из префикса `api` (Caddy получал 404) | Исправлено; добавлена проверка Host |
| SMTP: CRUD, шифрование пароля, тест, TLS verify | Работает | Сохранено; `secure=false` запрещён для кампаний |
| Очередь писем pg-boss: retry 3, backoff, failover, rate limit, персонализация | Работает (unit-тесты) | Расширено: `EmailDispatch`, проверка статуса/паузы, идемпотентность, блок-лист, follow-up, вебхуки |
| Трекинг: пиксель, события, «сообщить о фишинге», захват значений, reveal + AuditLog | Работает | Усилено: HMAC-подпись токенов, дедупликация, `/t/redirect`, право `secrets:reveal` |
| Отчёты: 10 разделов, CSV/XLSX, история ReportJob | Работает | Сохранено, добавлены PDF и аудит экспорта |
| Дашборд, аналитика, сравнение кампаний | Работает | Сохранено, добавлена воронка кампании |
| Админ: обслуживание (очистка), обновление через root-helper, config-registry | Работает | Сохранено, дополнено retention и настройками |
| Compose/Dockerfile/Caddy/backup/install | Работает частично | Исправлены известные дефекты (см. §3) |

## 3. Что было сломано или небезопасно (исправлено в переработке)

| # | Проблема (источник: аудит кода) | Исправление |
|---|---|---|
| 1 | `internal/tls-ask` не исключён из глобального префикса `api` → Caddy ask 404, on-demand сертификаты не выпускаются | `app.setGlobalPrefix('api', { exclude: [...] })` + unit-тест/проверка |
| 2 | Нет планировщика: `SCHEDULED`-кампании никогда не стартовали | `CampaignSchedulerService` (интервал 30 с, тестируемый `tick()`) |
| 3 | `PAUSED`/`FINISHED` не останавливали отправку: worker не проверял статус, повторный `start` мог задвоить задачи | Worker проверяет статус, детерминированный `singletonKey`, `EmailDispatch`, безопасный resume |
| 4 | RBAC allow-by-default: `RolesGuard` пропускал маршруты без `@Roles`; роль `EDITOR`; нет `AUDITOR` | `PermissionsGuard` deny-by-default, 4 роли, права на действия, тесты матрицы |
| 5 | JWT 24 ч без отзыва, без refresh, без проверки БД; роль и `isActive` не перечитывались | Access 15 мин с `sid`, сессии в БД, refresh-ротация, reuse-detection, отзыв при изменениях |
| 6 | Нет TOTP/OIDC/сброса пароля, нет модуля `users` (пустой каталог) | Реализованы TOTP, OIDC, одноразовые ссылки сброса, CRUD пользователей |
| 7 | Трекер-токены — сырой UUID без подписи, события без дедупликации, нет redirect-эндпоинта | `TrackingSigner` (HMAC), дедупликация, `/t/redirect` с проверкой подписи до записи |
| 8 | `valueHash` — несолёный SHA-256 пароля; раскрытие только ADMIN (хорошо), но без `Cache-Control` и отдельного права | HMAC-SHA256 с серверным ключом, право `secrets:reveal`, `no-store`, retention 30 дней |
| 9 | CORS `origin: true` + `credentials: true`; Swagger `0.4.0`; `/health` раскрывал версию | CORS только по списку (по умолчанию same-origin), версия из `VERSION`, health без деталей |
| 10 | `/lp/*` на одном origin с админкой, CSP `unsafe-inline`, нет sandbox | CSP `sandbox allow-scripts allow-forms allow-popups` для `/lp/*`, JWT не в localStorage; изоляция контента |
| 11 | Граббер без SSRF-фильтра, `TLS_REJECT_UNAUTHORIZED=false`, `--no-sandbox` | Проверка URL (только http/https, запрет private/loopback/link-local/metadata IP и DNS-резолва), проверка TLS, лимиты ответа/времени, sandbox Chromium (если возможно), токен доступа к сервису |
| 12 | `seed.js` создавал `admin@example.local` / `ChangeMe123!` по умолчанию | Seed требует `SEED_ADMIN_PASSWORD` (или генерирует и печатает один раз); демо-сид только при `SEED_DEMO=true` |
| 13 | Аудит писался только при reveal; `Setting` не использовался | Глобальный `AuditInterceptor`, API журнала аудита + экспорт, настройки системы/брендинга/retention |
| 14 | `restore.sh`/`apply_update.sh` вызывали compose без override-файлов, `restore.sh` не восстанавливал `.env`, пароль в argv | Единый helper выбора compose-файлов, запись/восстановление `.env`, пароль через файл/stdin, неинтерактивный режим |
| 15 | CI: `private-data-scan` падал на внутренних упоминаниях; `eslint --fix` в CI; не собирался screenshot-service | Сканер обновлён (исторические docs вынесены/санитизированы), lint без `--fix`, добавлена сборка screenshot-service |
| 16 | `docker compose up` не поднимал ничего без `.env`/Caddy/миграций; не было Mailpit | Корневой `docker-compose.yml` для локального запуска (Postgres, backend с миграциями+сидом, frontend, Mailpit, screenshot-service), dev-документация |
| 17 | Нет LDAP/OData, вебхуков, API-токенов, post-actions, follow-up, чёрного списка, обучающих страниц, PDF | Реализованы соответствующие модули (см. `feature-matrix.md`) |

## 4. Ограничения, оставшиеся осознанно

- Один инстанс backend (in-memory login-throttle и submit-nonce rate limit дополняются БД-таблицей nonce); горизонтальное масштабирование — через внешний rate limit/Redis (не требуется для целевого масштаба одной организации).
- SAML не реализован (OIDC закрывает требование «хотя бы один провайдер»); ZIP-архивы сайтов, fingerprint браузера, окна рассылки по дням — v1.1.
- Автоматический выпуск TLS для кастомных доменов требует Caddy-деплоя; за внешним прокси TLS настраивает администратор (документировано).
- Playwright-граббер вынесен в отдельный контейнер и не входит в базовый профиль.
- Роли и область видимости ограничены плоской моделью (без руководителей групп); см. `deviations.md`.

## 5. Вывод

Backend — качественный прототип (каркас, крипто, сотрудники, страницы, SMTP, отчёты); переписывать с нуля невыгодно. Переработка: сохранить рабочие модули, закрыть must-have и безопасность, переписать auth/RBAC/трекинг/доставку, усилить тесты, CI и документацию. Стек сохранён (ADR-0001).
