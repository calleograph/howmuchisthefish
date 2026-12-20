# ADR-0022: Graceful shutdown, `/health` 503 и расширенный retention

- **Статус:** принято
- **Дата:** 20.12.2026 (v1.2, V12-10)
- **Связанные:** `docs/OPERATIONS.md §4`, `docs/SECURITY.md §5b`

## Контекст
При SIGTERM воркер мог взять новую задачу/не дождаться pg-boss; `/health` возвращал 200 при degraded; retention не покрывал `EmailDispatch`, файлы `ReportJob`, `LoginAttempt`, `EmployeeHistory`, `SyncRun`.

## Решение
- `app.enableShutdownHooks()` в `main.ts` (Nest вызывает `onModuleDestroy` → `pg-boss stop({graceful:true})` и останов планировщика); в production/dev compose `stop_grace_period: 30s`.
- `/health` проверяет БД (`SELECT 1`) и готовность очереди (`checks.queue`); при любой ошибке — HTTP 503 с безопасным JSON `{status:"degraded",checks:{app,database,queue}}` без версии; Docker healthcheck (`r.ok`) считает 503 unhealthy.
- Retention (`maintenance.service.ts`) удаляет старые `EmailDispatch`, файлы `ReportJob` в `STORAGE_ROOT/reports` (с проверкой пути), `LoginAttempt` (30 дн.), `EmployeeHistory`, `SyncRun` по настройкам.

## Последствия
При недоступной БД/очереди контейнер помечается unhealthy и может быть перезапущен оркестратором. Отдельная durable-очередь отчётов (`ReportJob`) остаётся вне v1.2 (INF-21).
