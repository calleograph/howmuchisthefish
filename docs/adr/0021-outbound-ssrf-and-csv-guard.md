# ADR-0021: SSRF-политика исходящих интеграций и единый CSV formula guard

- **Статус:** принято
- **Дата:** 20.12.2026 (v1.2, V12-09)
- **Связанные:** `docs/SECURITY.md §5b`, `docs/architecture.md §10`

## Контекст
OData и вебхуки проверяли только схему `http(s)` и могли ходить на внутренние адреса; формульное экранирование было только в аудите/timeline, не во всех отчётах/экспортах и XLSX; GET-экспорты не писали доменный аудит.

## Решение
- `common/outbound-url.ts`: запрет private/loopback/link-local/CGNAT/metadata/localhost (DNS lookup всех адресов, без кэша/пиннинг), точный allowlist `INTEGRATIONS_ALLOWED_HOSTS` по hostname.
- OData проверяет `config.url` и каждый `@odata.nextLink` (только исходный origin/allowlist-хост, `redirect: 'manual'`, редиректы отклоняются).
- Вебхуки проверяют URL при создании/обновлении и перед доставкой; `redirect: 'manual'` с проверкой каждого `Location` (максимум 4 хопа), редирект на приватный хост → `failed` без повторов.
- `common/csv.ts` (`csvCell`) экранирует `= + - @`, таб, CR/LF и ведущие пробелы во всех экспортерах (`reports.service.ts`, `report-serializer.ts`, `employees.service.ts`, `audit.service.ts`, `events.service.ts`); XLSX проверен тестом (значения остаются строками).
- Доменный аудит GET-экспортов: `export.campaign_events`, `export.campaign_users`, `export.employees`.

## Последствия
Внутренние OData/вебхуки требуют явного hostname в `INTEGRATIONS_ALLOWED_HOSTS`. Внешние публичные редиректы вебхуков ограничены 4 хопами и проверяются на каждом шаге.
