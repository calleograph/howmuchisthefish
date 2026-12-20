# Модель безопасности HowMuchIsTheFish v1.2

Актуально на 20.12.2026 (v1.2). Решения: `docs/adr/0002` (auth), `0003` (RBAC/аудит), `0004` (трекинг/формы), `0006` (контент/скрапер).

## 1. Аутентификация и сессии

- Пароли: bcrypt (cost 12), политика ≥10 символов, единое сообщение об ошибке входа, throttle 5 неудач/5 мин на email и 50 на IP за 5 мин в PostgreSQL (`login_attempts`, переживает рестарт и несколько инстансов).
- Access-JWT (HS256, 15 мин) с `sid`; хранится только в памяти SPA. Refresh-токен — cookie `hmf_refresh` (`HttpOnly`, `SameSite=Lax`, `Secure` в production, `Path=/api/auth`), в БД только SHA-256 хэш.
- Ротация refresh при каждом обновлении; повтор старого токена → отзыв сессии (`reuse_detected`) и запись в аудит. `JwtStrategy` проверяет сессию и перечитывает пользователя из БД (роль/`isActive` действуют сразу).
- TOTP (RFC 6238, SHA-1, 30 с, 6 цифр, окно ±1) с QR; секрет шифруется `APP_MASTER_KEY`. При `REQUIRE_MFA_FOR_ADMINS=true` (по умолчанию в production) ADMIN без TOTP получает ограниченный токен `mfaPending` (доступны только `/auth/me`, `/auth/totp/*`, `/auth/logout`).
- OIDC: Authorization Code + PKCE, state-cookie (подписанный JWT, 10 мин, HttpOnly), JIT-создание пользователя с ролью `OIDC_DEFAULT_ROLE` (по умолчанию VIEWER). Проверен с живым IdP (Dex); `OIDC_ALLOW_INSECURE=true` — только для http-issuer на локальном стенде.
- Сброс пароля: одноразовый токен (SHA-256 в БД, TTL 1 ч), пароль задаёт пользователь; админ получает ссылку, а не пароль. Смена/сброс пароля, смена роли, деактивация, сброс TOTP отзывают сессии.

## 2. Авторизация (RBAC)

- Роли `ADMIN`, `OPERATOR`, `VIEWER`, `AUDITOR`; матрица прав в `backend/src/modules/auth/permissions.ts`.
- `PermissionsGuard` (глобальный) — **deny-by-default**: не-публичный маршрут без `@Permissions`/`@Roles`/`@Authenticated` получает 403. Публичные маршруты помечены `@Public()` явно.
- API-токены `hmf_<prefix>.<secret>`: в БД SHA-256, scopes (подмножество прав создателя), срок, отзыв, `lastUsedAt`.
- `secrets:reveal` (только ADMIN) — единственный способ расшифровать захваченное значение формы.

## 3. Аудит

- `AuditInterceptor` пишет в `audit_logs` каждую успешную мутацию API (`http:METHOD /api/...`), без тел запросов.
- Явные записи: `auth.login`, `auth.login_failed`, `auth.logout`, `auth.session.reuse_detected`, `auth.password_reset*`, `auth.totp_*`, `credential.reveal` (включая неуспешные попытки), `export.report`, `export.audit`, `audit.viewed`, действия с кампаниями/пользователями/SMTP/настройками.
- Просмотр и экспорт — право `audit:read` (ADMIN, AUDITOR). Retention по умолчанию 365 дней, настраивается.

## 4. Секреты и шифрование

- `APP_MASTER_KEY` (обязателен, ≥32 случайных байта): через HKDF-SHA256 — ключи для SMTP-паролей, секретов вебхуков, паролей LDAP/OData, TOTP-секретов.
- `CREDENTIAL_ENCRYPTION_KEY` (отдельный, необязательный): AES-256-GCM для захваченных значений форм + HMAC-SHA256 для `valueHash`; без ключа захват недоступен (значения не сохраняются).
- `TRACKING_SECRET` (опционально; иначе HKDF из `JWT_SECRET`): подпись трекинг-токенов, редиректов, nonce.
- Секреты не передаются в API (`hasPassword`/`hasSecret`), не логируются (pino redact), не хранятся в репозитории/ConfigMap; в production compose обязательные переменные задаются через `:?`.

## 5. Публичный контур

- **Трекинг** (`/t/*`): только подписанные токены `t1.<raw>.<hmac>`; неподписанный/подделанный токен игнорируется. `/t/redirect` проверяет HMAC цели до записи события; допускаются только `http/https`. Дедупликация: `EMAIL_OPENED`/`LINK_CLICKED`/`COURSE_VIEWED` — один раз на цель; `FORM_SUBMITTED` — окно 30 с. `link_clicked` и `form_submitted` с публичной страницы требуют валидный nonce (внутренний `/t/redirect` проверяет подпись цели). Rate limit 120 событий/мин на токен по таблице `campaign_events` в PostgreSQL.
- **Формы**: nonce (HMAC, TTL 30 мин, одноразовый `jti` в `used_submit_nonces`); повтор → 409. Значения читаются скриптом только при `LandingPage.capturesCredentials=true`. Раскрытие — `GET /api/campaigns/:campaignId/events/credentials/:id` (право `secrets:reveal`, `Cache-Control: no-store`, аудит). Экспорт значений исключён. Retention захваченных значений — 30 дней по умолчанию.
- **Учебные страницы** (`/lp/:slug`): доступ только по валидному подписанному токену цели, привязанной к странице кампании (`target.campaign.pageId === page.id`), иначе 404 (V12-05, ADR-0019); ассеты `/lp/:slug/assets/:filename` и `/lp/:slug/*path` отдаются по slug с проверкой выхода за каталог и `Host`. CSP `sandbox allow-scripts allow-forms allow-popups; default-src 'self' ...` (opaque origin — скрипты страницы не имеют доступа к хранилищам и API админки), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`; при привязанном домене раздача на чужом Host запрещена. Обмен с `/t/*` разрешён CORS `*` (без cookies) — это необходимо для sandbox-origin. ZIP-импорт/replace: zip-slip/абсолютные пути/control-символы, белый список расширений, лимиты 5/20 МБ и 300 файлов; `replace-archive` — staging → backup → swap → очистка старых ассетов с откатом при ошибке; hard DELETE страницы только если она не используется в кампаниях (иначе 409). Вложения шаблонов: до 10 МБ, хранение вне БД, санитизация имени, права `content:manage`, аудит.
- **Обучающие страницы** (`/q/:token`): подписанный токен, CSP `default-src 'none'; style-src 'unsafe-inline'`, экранирование имени сотрудника.
- **Скрапер** (`screenshot-service`): обязательный внутренний токен `X-Internal-Token` (fail-closed: пустой `INTERNAL_TOKEN` — отказ запуска, неверный/пустой заголовок — 401; `SCREENSHOT_INTERNAL_TOKEN:?` в production compose, генерация `install.sh`, проверка `preflight.sh`); контейнер изолирован отдельной сетью `screenshots`, `read_only`+tmpfs, `cap_drop: ALL`, лимиты CPU/RAM/pids/shm. Chromium ходит через локальный `safe-proxy.js` (HTTP/CONNECT), который резолвит хост без кэша, отклоняет хост при любом приватном адресе и соединяется только с проверенным публичным IP (защита от DNS rebinding); проверка TLS, лимиты (HTML 5 МБ, ассеты 5 МБ/25 МБ/150 шт., 20 с), семафор 2 задач; sandbox Chromium включён по умолчанию, `--no-sandbox` только явным `CHROMIUM_NO_SANDBOX=true` (ADR-0018); аудит `clone.preview` пишет URL и актора. Скрипты клонируемой страницы сохраняются для реалистичности и изолируются CSP `sandbox` при раздаче `/lp` (ADR-0006).
- **SMTP**: TLS обязателен (465 implicit / STARTTLS + `requireTLS`), `rejectUnauthorized: true` (самоподписанные сертификаты отклоняются — проверено на живом STARTTLS-релее); `secure=false` запрещён API, кроме dev с `SMTP_ALLOW_INSECURE=true`. Таймауты подключения/сокета.


## 5a. GeoIP, timeline, предупреждение и уведомления (v1.1)

- **GeoIP (ADR-0012):** offline DB-IP Lite `.mmdb` (`maxmind`), без внешних HTTP-вызовов; приватные IP не геолоцируются (`geoInternal`), при отсутствии базы — событие сохраняется без гео. `TRUST_PROXY` (по умолчанию 1) определяет доверие к `X-Forwarded-For`; backend не публикуется наружу в external-proxy.
- **Приватность IP/координат:** в `/api/campaigns/:id/events` и timeline полный IP и координаты отдаются только при праве `secrets:reveal` (ADMIN); остальным — маска (`a.b.c.x`) и гео без координат. Аналитика для карты отдаёт только агрегированные точки. Экспорт timeline требует `reports:export`, полные значения/координаты — только с `secrets:reveal` (иначе `***`), каждая выгрузка пишет `export.timeline` в аудит. Раскрытие значения — существующий `/events/credentials/:id` с аудитом `credential.reveal`.
- **Ручная проверка:** активность введённых паролей не проверяется автоматически (D-27); статус `UNREVIEWED/ACTIVE/INACTIVE` меняется через `PATCH .../review` (право `campaigns:manage`) с аудитом `credential.review_status`.
- **Страница предупреждения (`/warning/:token`, ADR-0014):** только подписанный токен цели, CSP `default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'` (скрипты запрещены), `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`; пользовательские плейсхолдеры (`{{employeeName}}`, `{{campaignName}}`) экранируются, URL курса валидируется http/https и экранируется. HTML шаблона — доверенный контент роли `content:manage` (как MJML-шаблоны писем).
- **Пост-кампанийные уведомления (ADR-0015):** отправляются только после `FINISHED`, через SMTP-профиль кампании с TLS и per-SMTP throttling, идемпотентно по `CampaignTarget.notifiedAt`, с событием `NOTIFICATION_SENT` и аудитом `campaign.notification_sent`; HTML шаблона задаёт ADMIN (`settings:manage`), значения экранируются, `courseButton` формируется сервером из валидированного URL.
- **Аналитика:** `GET /api/analytics/*` требует `analytics:read`; кэш in-memory TTL 30 с (R-25); период `from/to` и срезы (V12-11) считаются в SQL/агрегациях, методика «Как считается» совпадает с запросами.

## 5b. Дополнения v1.2

- **Доставка:** терминальные статусы (`SENT/SKIPPED/FAILED/UNCERTAIN`) не переотправляются; история попыток `EmailDispatchAttempt`, идемпотентный пакетный retry `EmailDispatchRetryRequest` (`requestId`), ручная сверка `sent` с обязательным комментарием/аудитом и без дубля `EMAIL_SENT`; sweeper переводит зависшие `SENDING` в `UNCERTAIN` (V12-02, D-11).
- **Трекинг ссылок:** HTML-ссылки `http(s)` письма переписываются на подписанный `/t/redirect` (исключения `/t/*`, `mailto:`, `tel:`, `#`, `cid:`, относительные); `LINK_CLICKED`/`FORM_SUBMITTED` добавляют implicit `EMAIL_OPENED` однократно (V12-01, ADR-0017).
- **SSRF исходящих интеграций (V12-09):** `common/outbound-url.ts` проверяет OData URL и каждый `@odata.nextLink`, URL вебхуков при создании/обновлении и перед доставкой; private/loopback/link-local/CGNAT/metadata/localhost запрещены, `redirect: 'manual'` с проверкой каждого `Location` (до 4 хопов), точный allowlist `INTEGRATIONS_ALLOWED_HOSTS`.
- **CSV formula guard (V12-09):** единый `csvCell` экранирует `= + - @`, таб, CR/LF и ведущие пробелы во всех CSV/XLSX-экспортерах; GET-экспорты пишут доменный аудит (`export.campaign_events`, `export.campaign_users`, `export.employees`).
- **Эксплуатация:** graceful shutdown (`enableShutdownHooks` + `stop_grace_period: 30s`), `/health` HTTP 503 при degraded (БД/очередь), retention для `EmailDispatch`, файлов `ReportJob`, `LoginAttempt`, `EmployeeHistory`, `SyncRun`; автобэкап systemd-таймером с ключом `/var/lib/howmuchisthefish/backup.key`, `verify-backup.sh`, опциональный `BACKUP_OFFSITE_CMD` (V12-08, V12-10). Успешные клонирования фиксируются в аудите; правовые рамки клонирования — `open-questions.md` Q-10.

## 6. Инфраструктура

- PostgreSQL не публикуется на хост (только сеть compose); backend/frontend в external-proxy слушают `127.0.0.1`.
- CORS: по умолчанию CORS не включается (same-origin); список origins — только через `CORS_ALLOWED_ORIGINS` (кроме `/t/*`, где разрешён `*` без cookies).
- `/health` не раскрывает версию и возвращает HTTP 503 при `degraded` (БД/очередь); `/metrics` опционально защищён `METRICS_TOKEN`.
- Бэкапы шифруются (AES-256-CBC/PBKDF2, пароль через stdin/файл), `.env` входит в архив; каталог обмена root-helper — 700, владелец uid backend.

## 7. Остаточные риски

См. `docs/risk-register.md` (R-01…R-30): доставляемость через реальный почтовый релей (SPF/DKIM/DMARC) зависит от владельца, отсутствие HA (одна ВМ), остаточные moderate-находки `npm audit` в dev/транзитивных зависимостях, живой TLS Caddy/ACME не проверялся без публичного домена, актуальность/точность GeoIP-базы (R-21), приватность IP/координат (R-22), CSP/HTML шаблона предупреждения (R-23), at-least-once уведомления (R-24), in-memory кэш аналитики (R-25), отсутствие автопроверки паролей (R-30).
