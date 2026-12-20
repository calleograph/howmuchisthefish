# HowMuchIsTheFish

Открытая self-hosted платформа для **авторизованных учебных фишинговых кампаний**: импорт сотрудников и групп, шаблоны писем и учебные страницы, доставка через собственный SMTP с TLS, подписанный трекинг открытий/кликов/форм, обучающие страницы после инцидента, follow-up-цепочки, аналитика, отчёты (CSV/XLSX/PDF), аудит и интеграции (OIDC, LDAP/OData, API-токены, вебхуки).

Продукт — современная замена внутренней legacy-платформе (пакет разведки `stopfish-recon/`): без встроенного устаревшего почтового сервера, без вендорских лицензий и телеметрии, с безопасными значениями по умолчанию. Лицензия — Apache 2.0.

> **Важно.** Используйте только для обучения собственных сотрудников с явного разрешения руководства и в рамках согласованной программы повышения осведомлённости. Не применяйте против людей без их ведома.

## Быстрый старт

> **GeoIP-база** (v1.1) не входит в репозиторий (~120 МБ): `./scripts/update-geoip.sh` (также этап `geoip` в `install.sh` или cron раз в месяц). Без базы приложение работает без геообогащения (карта пустая, события сохраняются).

```bash
docker compose up -d --build
```

Поднимается: PostgreSQL 16, backend (миграции + демо-данные + планировщик + очередь pg-boss), frontend (nginx), Mailpit (тестовый SMTP) и screenshot-service (граббер/превью).

- Приложение: <http://localhost:8080>
- Почта (Mailpit): <http://localhost:8025>
- Демо-вход: `admin@example.local` / `DevAdmin12345!` (или `SEED_ADMIN_PASSWORD`); также `operator@`, `viewer@`, `auditor@example.local` с тем же паролем.
- Демо-кампания «Демо: проверка бдительности» — черновик: откройте, нажмите «Запустить», письма появятся в Mailpit. Ссылка из письма ведёт на учебную страницу и страницу обучения.

Остановить: `docker compose down` (с данными: `docker compose down -v`).

## Production (одна ВМ, Docker Compose)

```bash
cd product
./scripts/install.sh            # встроенный HTTPS (Caddy + Let's Encrypt)
./scripts/install.sh --proxy external   # за внешним reverse-proxy организации
```

Установщик создаёт `deployment/.env` (генерирует `DB_PASSWORD`, `JWT_SECRET`, `APP_MASTER_KEY`, `SCREENSHOT_INTERNAL_TOKEN`, `SEED_ADMIN_PASSWORD`), собирает образы, применяет миграции, создаёт первого администратора, запускает сервисы, настраивает ключ и systemd-таймер автобэкапа (`/var/lib/howmuchisthefish/backup.key`, 03:15, `--keep 14`) и root-helper обновлений. Подробно — [docs/INSTALL.md](docs/INSTALL.md), эксплуатация и restore-drill — [docs/OPERATIONS.md](docs/OPERATIONS.md).

## Возможности

- **После фишинга (v1.1):** настраиваемая страница предупреждения `/warning/:token` с кнопкой курса обучения и пост-кампанийное письмо «вы попали на фишинг» со ссылкой на курс; URL курса задаётся в «Настройки → Курс и предупреждение» (глобально и на кампанию).
- **Надёжность и паритет (v1.2):** тестовая отправка и ручной CRUD сотрудников в UI, редактирование `DRAFT`/отмена расписания/дублирование кампаний, трекинг ссылок писем и implicit open, durable-доставка с историей попыток/sweeper/идемпотентным batch retry, `/lp` только по подписанному токену, дублирование/замена ZIP/архив страниц, автобэкапы с проверкой и offsite-хуком, SSRF/CSV-защита, аналитика периода/срезов/методики и `exportStats`, graceful shutdown и `/health` 503 при degraded. Детали — `docs/V1.2_LOG.md`, `docs/feature-matrix.md`.

| Домен | Что умеет |
|---|---|
| Доступ | Вход по паролю (bcrypt), refresh-сессии с ротацией и reuse-detection (HttpOnly-cookie, access-JWT в памяти SPA), TOTP (обязателен для ADMIN через `REQUIRE_MFA_FOR_ADMINS`), OIDC (Authorization Code + PKCE), сброс пароля по одноразовой ссылке |
| Роли | `ADMIN`, `OPERATOR`, `VIEWER`, `AUDITOR`; права на уровне действий, deny-by-default; API-токены со scopes |
| Сотрудники | CRUD в API и UI (создание, редактирование, деактивация/реактивация, доп. поля, история), поиск, группы с иерархией, массовые операции, CSV-импорт (группы через `;`, доп. поля по типам) и экспорт, синхронизация LDAP/AD, OData и REST `syncTree`, чёрный список; hard DELETE не добавляется |
| Кампании | Черновик → расписание → запуск → пауза → завершение → архив; редактирование `DRAFT`, отмена расписания (`/draft`), дублирование, тестовая отправка из UI/API; аудитория: сотрудники, группы (транзитивно), сегменты по прошлой кампании, случайная выборка, расширенная аудитория include/exclude с предпросмотром, исключения, ограничение по доменам; окна рассылки; follow-up-правила; post-actions |
| Доставка | `EmailDispatch` на получателя (терминальные `SENT/SKIPPED/FAILED/UNCERTAIN`), история попыток, pg-boss с ретраями/backoff, sweeper зависших `SENDING`, failover на резервный SMTP, лимит кампании и per-SMTP throttling, ручной и идемпотентный пакетный retry (`requestId`), ручная сверка `sent` с аудитом, идемпотентный `EMAIL_SENT`, вложения писем (до 10 МБ) |
| Контент | MJML-шаблоны писем с персонализацией (включая тему), предпросмотром и вложениями; учебные HTML-страницы с preview, скрапером (SSRF-пиннинг, TLS, обязательный токен, изоляция), ZIP-импортом/экспортом/replace, дублированием с ассетами, архивом/восстановлением; обучающие страницы 4 типов; домены с TXT-верификацией и Caddy on-demand TLS |
| Трекинг | Пиксель, переписывание `http(s)`-ссылок письма на `/t/redirect`, клик, отправка формы, жалоба «Сообщить о фишинге», просмотр обучения; HMAC-подписанные токены, дедупликация, одноразовый nonce формы; `/lp/:slug` только с валидным токеном цели (ассеты — по slug с проверкой Host) |
| Захват форм | По умолчанию значения не покидают браузер; opt-in на страницу, AES-256-GCM отдельным ключом, HMAC-хэш, раскрытие только с правом `secrets:reveal` + аудит, retention 30 дней |
| Аналитика и отчёты | Дашборд, период `from/to`, срезы по группам/сотрудникам с rate/долей/Δ к предыдущему периоду, `sentSeries`/`responseTime`/`repeatOffenders`/`coverage`, «Как считается», воронка кампании, экспорт CSV/XLSX/PDF (история, `exportStats` за период), единый CSV formula guard, аудит экспорта |
| Интеграции | OIDC, LDAP/OData (SSRF-политика и allowlist `INTEGRATIONS_ALLOWED_HOSTS`), SMTP, вебхуки (HMAC-подпись, ретраи, проверка редиректов), API-токены, OpenAPI (`/api/docs`, `docs/openapi.json`) |
| Эксплуатация | Аудит всех мутаций (UI/CSV), retention-очистка (события, значения форм, аудит, `EmailDispatch`, файлы отчётов, `LoginAttempt`, `EmployeeHistory`, `SyncRun`), `/health` (503 при degraded, проверка БД/очереди), `/metrics` (Prometheus), graceful shutdown, шифрованные бэкапы с systemd-таймером, `verify-backup.sh` и offsite-хуком, обновление из UI через root-helper |

Осознанные отклонения от legacy-продукта — [docs/deviations.md](docs/deviations.md), актуальная матрица — [docs/feature-matrix.md](docs/feature-matrix.md), журнал v1.2 — [docs/V1.2_LOG.md](docs/V1.2_LOG.md).

## Стек

- **Backend**: NestJS 11, Prisma 6, PostgreSQL 16, pg-boss 12 (очередь поверх PostgreSQL, без Redis/NATS), nodemailer, MJML, PDFKit, ldapts, openid-client
- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS 4, shadcn/ui (`@base-ui/react`), TanStack Query, Recharts, oxlint
- **Скрапер**: отдельный `screenshot-service` (Playwright/Chromium) с SSRF-политикой, проверкой TLS, обязательным внутренним токеном (fail-closed), лимитами ресурсов и sandbox по умолчанию (`CHROMIUM_NO_SANDBOX` — opt-in)
- **Инфраструктура**: Docker Compose, Caddy (автоматический HTTPS, on-demand TLS), Mailpit (dev)

## Разработка

```bash
# backend
cd backend && npm ci && npx prisma generate
npm run lint && npx tsc --noEmit && npm test        # unit-тесты (результаты прогонов — docs/V1.2_LOG.md)
TEST_DATABASE_URL=postgresql://sap:pass@localhost:5432/sap npm run test:e2e  # e2e-сценарии на реальном PostgreSQL/pg-boss/SMTP
DATABASE_URL=... npm run openapi                    # экспорт docs/openapi.json (npm run build + scripts/export-openapi.cjs)

# frontend
cd frontend && npm ci && npm run lint && npm run build

# screenshot-service
cd screenshot-service && npm test
```

Архитектура и решения: [docs/architecture.md](docs/architecture.md), [docs/adr/](docs/adr/). Оглавление документации — [docs/00-README.md](docs/00-README.md). Исторические матрицы v0.3–0.4 — в [docs/archive/](docs/archive/).

## Безопасность (кратко)

- Секреты — только в окружении/Secret, в БД шифруются AES-256-GCM (HKDF-подключи). В репозитории секретов нет. Смена ключей без перешифровки делает данные нечитаемыми (`OPERATIONS.md §6`).
- SMTP только с TLS (465/STARTTLS + проверка сертификата); исключение `secure=false` возможно лишь в dev (`SMTP_ALLOW_INSECURE=true`).
- Пароли не возвращаются в API; сброс — одноразовая ссылка. Смена пароля/роли/TOTP/деактивация отзывают сессии.
- Публичные трекинг-ссылки подписаны HMAC; события пишутся только после проверки подписи, с дедупликацией.
- `/lp/:slug` отдаётся только с валидным подписанным токеном цели и привязкой к странице кампании; CSP `sandbox` изолирует пользовательский HTML. Скрапер не ходит в частные сети, требует внутренний токен (fail-closed), изолирован и по умолчанию работает в sandbox.
- Исходящие OData/вебхуки проходят SSRF-политику (`INTEGRATIONS_ALLOWED_HOSTS`); экспорты CSV защищены от формульных инъекций; аудит всех действий, экспорт и раскрытие захваченных значений — с записью в журнал.

Подробно — [docs/SECURITY.md](docs/SECURITY.md) и [docs/adr/](docs/adr/).

## Лицензия

Apache License 2.0 — см. [LICENSE](LICENSE).
