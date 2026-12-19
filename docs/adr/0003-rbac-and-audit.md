# ADR-0003: RBAC fail-closed, права на действия и аудит

Статус: принято (19.12.2026).

## Контекст
StopPhish: `AUTHORIZE_DEFAULT=log` разрешал действия без `auth`, `getUserPermissions` возвращал `["*"]`, `can` всегда `true`, `observer` видел расшифрованные значения форм (`[10 S-03, S-04, S-13]`). В v0.4 `RolesGuard` пропускал маршруты без `@Roles`, роль `EDITOR` не соответствовала заданию, аудит почти не писался.

## Решение
- Роли: **ADMIN, OPERATOR, VIEWER, AUDITOR**. Матрица прав в `backend/src/modules/auth/permissions.ts`:
  - `ADMIN`: все права (`*`), включая `users:manage`, `settings:manage`, `integrations:manage`, `secrets:reveal`, `audit:read`.
  - `OPERATOR`: чтение всех рабочих разделов + управление сотрудниками, контентом, кампаниями, доставкой, SMTP, доменами, синхронизацией, экспорт отчётов, создание API-токенов; без управления пользователями/настройками/интеграциями, без раскрытия секретов и чтения аудита.
  - `VIEWER`: только чтение и аналитика/экспорт (без `audit:read`, `secrets:reveal`).
  - `AUDITOR`: `audit:read`, `analytics:read`, экспорт, чтение кампаний/сотрудников/контента/пользователей; без мутаций.
- Маршруты помечаются `@Permissions('...')` (или `@Roles(...)` как совместимый сахар); служебные self-service — `@Authenticated()`. `PermissionsGuard` для любого не-`@Public()` маршрута без метаданных выбрасывает 403 (**fail-closed**). Guard-тест проверяет, что все контроллеры размечены.
- API-токены (`hmf_<prefix>.<secret>`) несут список scopes (подмножество прав); guard определяет токен по префиксу, проверяет SHA-256 хэш, срок, отзыв, обновляет `lastUsedAt`; эффективные права = scopes токена.
- `mfaPending`-токен ограничен списком разрешённых маршрутов.
- **Аудит**: глобальный `AuditInterceptor` пишет в `audit_logs` каждую успешную мутацию (`POST/PUT/PATCH/DELETE`, кроме публичных трекинг-маршрутов и refresh/logout) с `action = "http:METHOD path"`, `userId`, `entityType`, `entityId` (параметр `id`), `ip`, метаданные `{status}` — без тел запросов. Дополнительно явные записи: `auth.login`, `auth.login_failed`, `auth.logout`, `auth.password_reset`, `auth.totp_enabled/disabled`, `credential.reveal` (успех/неудача), `export.*`, `audit.viewed`.
- Просмотр/экспорт аудита — `audit:read`; чистка — retention-планировщиком и вручную ADMIN (с записью в аудит).

## Последствия
- Новый маршрут без декоратора прав недоступен (403) — это осознанно; тест-гард ловит забытые декораторы.
- Аудит растёт; retention по умолчанию 365 дней, настраивается в `settings.retention`.
