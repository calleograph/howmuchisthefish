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

Установщик создаёт `deployment/.env` (генерирует `DB_PASSWORD`, `JWT_SECRET`, `APP_MASTER_KEY`, `SEED_ADMIN_PASSWORD`), собирает образы, применяет миграции, создаёт первого администратора, запускает сервисы и root-helper обновлений. Подробно — [docs/INSTALL.md](docs/INSTALL.md).

## Возможности

- **GeoIP и дашборды (v1.1):** offline-геолокация событий (DB-IP Lite City, атрибуция https://db-ip.com, CC BY 4.0), круговые диаграммы и offline SVG-карта мира, разрез по подразделениям/городам, лента активности участника с гео и ручной проверкой введённых данных.
- **После фишинга (v1.1):** настраиваемая страница предупреждения `/warning/:token` с кнопкой курса обучения и пост-кампанийное письмо «вы попали на фишинг» со ссылкой на курс; URL курса задаётся в «Настройки → Курс и предупреждение» (глобально и на кампанию).

| Домен | Что умеет |
|---|---|
| Доступ | Вход по паролю (bcrypt), refresh-сессии с ротацией и reuse-detection (HttpOnly-cookie, access-JWT в памяти SPA), TOTP (обязателен для ADMIN через `REQUIRE_MFA_FOR_ADMINS`), OIDC (Authorization Code + PKCE), сброс пароля по одноразовой ссылке |
| Роли | `ADMIN`, `OPERATOR`, `VIEWER`, `AUDITOR`; права на уровне действий, deny-by-default; API-токены со scopes |
| Сотрудники | CRUD, поиск, доп. поля, группы с иерархией, массовые операции, CSV-импорт (группы через `;`, доп. поля по типам) и экспорт, синхронизация LDAP/AD, OData и REST `syncTree`, чёрный список |
| Кампании | Черновик → расписание → запуск → пауза → завершение → архив; аудитория: сотрудники, группы (транзитивно), сегменты по прошлой кампании, случайная выборка, расширенная аудитория include/exclude с предпросмотром, исключения, ограничение по доменам; окна рассылки по дням/времени/часовому поясу; follow-up-правила; post-actions |
| Доставка | `EmailDispatch` на получателя (PENDING/QUEUED/SENDING/SENT/SKIPPED/FAILED/UNCERTAIN), pg-boss с ретраями и backoff, failover на резервный SMTP, лимит кампании и per-SMTP throttling, ручной повтор неудачных, идемпотентный `EMAIL_SENT`, вложения писем (до 10 МБ) |
| Контент | MJML-шаблоны писем с персонализацией (включая тему), предпросмотром и вложениями; учебные HTML-страницы с preview, скрапером (SSRF-пиннинг, TLS) и ZIP-импортом/экспортом; обучающие страницы 4 типов; домены с TXT-верификацией и Caddy on-demand TLS |
| Трекинг | Пиксель, клик, отправка формы, жалоба «Сообщить о фишинге», просмотр обучения; HMAC-подписанные токены, дедупликация, подписанный редирект `/t/redirect`, одноразовый nonce формы |
| Захват форм | По умолчанию значения не покидают браузер; opt-in на страницу, AES-256-GCM отдельным ключом, HMAC-хэш, раскрытие только с правом `secrets:reveal` + аудит, retention 30 дней |
| Аналитика и отчёты | Дашборд, срезы по сотрудникам/группам, воронка кампании, экспорт CSV/XLSX/PDF по 10 разделам, история отчётов, аудит экспорта |
| Интеграции | OIDC, LDAP/OData, SMTP, вебхуки (HMAC-подпись, ретраи), API-токены, OpenAPI (`/api/docs`, `docs/openapi.json`) |
| Эксплуатация | Аудит всех мутаций (UI/CSV), retention-очистка, `/health`, `/metrics` (Prometheus), шифрованные бэкапы, обновление из UI через root-helper |

Осознанные отклонения от legacy-продукта и отложенные функции — [docs/deviations.md](docs/deviations.md), актуальная матрица — [docs/feature-matrix.md](docs/feature-matrix.md).

## Стек

- **Backend**: NestJS 11, Prisma 6, PostgreSQL 16, pg-boss 12 (очередь поверх PostgreSQL, без Redis/NATS), nodemailer, MJML, PDFKit, ldapts, openid-client
- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS 4, shadcn/ui (`@base-ui/react`), TanStack Query, Recharts, oxlint
- **Скрапер**: отдельный `screenshot-service` (Playwright/Chromium) с SSRF-политикой, проверкой TLS и внутренним токеном
- **Инфраструктура**: Docker Compose, Caddy (автоматический HTTPS), Mailpit (dev)

## Разработка

```bash
# backend
cd backend && npm ci && npx prisma generate
npm run lint && npx tsc --noEmit && npm test        # unit-тесты (179)
TEST_DATABASE_URL=postgresql://sap:pass@localhost:5432/sap npm run test:e2e  # e2e (23 шага)
DATABASE_URL=... npm run openapi                    # экспорт docs/openapi.json

# frontend
cd frontend && npm ci && npm run lint && npm run build

# screenshot-service
cd screenshot-service && npm test
```

Архитектура и решения: [docs/architecture.md](docs/architecture.md), [docs/adr/](docs/adr/). Оглавление документации — [docs/00-README.md](docs/00-README.md).

## Безопасность (кратко)

- Секреты — только в окружении/Secret, в БД шифруются AES-256-GCM (HKDF-подключи). В репозитории секретов нет.
- SMTP только с TLS (465/STARTTLS + проверка сертификата); исключение `secure=false` возможно лишь в dev (`SMTP_ALLOW_INSECURE=true`).
- Пароли не возвращаются в API; сброс — одноразовая ссылка. Смена пароля/роли/TOTP/деактивация отзывают сессии.
- Публичные трекинг-ссылки подписаны HMAC; события пишутся только после проверки подписи, с дедупликацией.
- `/lp/*` отдаётся с CSP `sandbox`; скрапер не ходит в частные сети.
- Аудит всех действий, экспорт и раскрытие захваченных значений — с записью в журнал.

Подробно — [docs/SECURITY.md](docs/SECURITY.md) и [docs/adr/](docs/adr/).

## Лицензия

Apache License 2.0 — см. [LICENSE](LICENSE).
