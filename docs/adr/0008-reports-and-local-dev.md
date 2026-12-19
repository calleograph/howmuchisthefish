# ADR-0008: PDF-отчёты и локальный запуск с Mailpit

Статус: принято (19.12.2026).

## Контекст
В v0.4 отчёты формировались в CSV/XLSX (10 разделов + история), PDF отсутствовал; запуск `docker compose up` не поднимал рабочую систему без `.env`, Caddy и ручных миграций, тестового SMTP не было.

## Решение
- **PDF**: `pdfkit` + встроенный шрифт DejaVu Sans (кириллица, лицензия Bitstream Vera / свободная), файл `backend/assets/fonts/DejaVuSans.ttf` копируется в образ. Отчёт PDF строится из того же табличного `ReportDataService.build(type, filters)`: заголовок, дата, таблица (ограничение 500 строк с пометкой), разбиение на страницы. Форматы `csv|xlsx|pdf`, аудит экспорта (`export.report`).
- **Локальный запуск**: корневой `docker-compose.yml`:
  - `postgres` (16-alpine, healthcheck, volume);
  - `backend` (сборка из `backend/`, при старте `prisma migrate deploy` + `node prisma/seed.js` — идемпотентно), SMTP по умолчанию указывает на `mailpit:1025`, `SMTP_ALLOW_INSECURE=true` только в этом файле;
  - `frontend` (nginx, проксирует `/api`, `/lp`, `/t`, `/q`, `/health`, `/metrics`), порт 8080;
  - `mailpit` (SMTP 1025, веб-интерфейс 8025);
  - `screenshot-service` (профиль по умолчанию включён для локального запуска, внутренний токен).
  - Демо-данные: `SEED_DEMO=true` создаёт пользователей `admin@example.local` (пароль из `SEED_ADMIN_PASSWORD`, по умолчанию только для dev — `DevAdmin12345!`), `operator@example.local`, `viewer@example.local`, `auditor@example.local`, группы, сотрудников, шаблон, страницу, обучающие страницы, SMTP Mailpit, черновик кампании. Скрипт отказывается работать при `NODE_ENV=production` с дефолтным паролем.
- **Production**: `deployment/compose.yml` не содержит демо-сида и Mailpit; пароль администратора задаётся `SEED_ADMIN_PASSWORD` (обязателен) или генерируется установщиком.

## Последствия
- PDF требует шрифт в образе (+~750 КБ); PDF-отчёт ограничен 500 строками (полный набор — CSV/XLSX).
- `docker compose up` в корне — только для разработки/демо; продакшн-инструкция — `deployment/` + `scripts/install.sh`.
