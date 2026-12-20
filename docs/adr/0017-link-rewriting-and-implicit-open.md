# ADR-0017: Трекинг ссылок в письмах и implicit open

- **Статус:** принято
- **Дата:** 20.12.2026 (v1.2, V12-01)
- **Связанные:** `docs/architecture.md §10`, `docs/SECURITY.md §5`

## Контекст
Mailer подставлял `{{landingPageUrl}}`/`{{reportPhishingUrl}}` и пиксель, но не переписывал `a[href]` на `/t/redirect`: клики по внешним ссылкам и при отключённом JS терялись, а `LINK_CLICKED` означал загрузку лендинга.

## Решение
- `mailer/link-rewriter.ts` после подстановки переменных и пикселя переписывает абсолютные `http(s)`-ссылки HTML-письма на подписанный `/t/redirect`.
- Не переписываются: `/t/*` (включая `/t/report`), `/api/tracker*`, `mailto:`, `tel:`, `#`, `cid:`, относительные и битые ссылки.
- `EventsService` добавляет `EMAIL_OPENED` при клике/форме (implicit open) однократно, с дедупликацией, включая duplicate-путь и `/t/credential`; `/t/redirect` проверяет подпись цели до записи события.

## Последствия
`LINK_CLICKED` отражает клик по ссылке письма, воронка и follow-up `NON_OPENERS` точнее. Plain-text письма и произвольные заголовки остаются вне v1.2 (MAIL-14, D-33).
