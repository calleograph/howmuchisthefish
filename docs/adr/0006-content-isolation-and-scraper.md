# ADR-0006: Изоляция учебного контента, домены и скрапер

Статус: принято (19.12.2026).

## Контекст
В v0.4 `/lp/*` отдавался на том же origin, что и админка, с CSP `unsafe-inline`; JWT лежал в `localStorage`, скрипты клонированного сайта могли его украсть. Граббер принимал любой URL (SSRF), не проверял TLS, Chromium работал с `--no-sandbox`. StopPhish имел policy-proxy и проверку путей (`[04 §2]`), но `TLS_REJECT_UNAUTHORIZED=false` (`[10 S-18]`).

## Решение
1. **Токен админки не в localStorage** (ADR-0002) — XSS на странице админки не даёт долгоживущего токена; refresh-cookie HttpOnly.
2. **CSP для `/lp/*`**: `sandbox allow-scripts allow-forms allow-popups; default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; form-action 'self'` — страница не имеет доступа к origin-хранилищам и не может делать credentialed-запросы к API админки (sandbox без `allow-same-origin` даёт opaque origin). Превью в редакторе — iframe с `sandbox="allow-scripts"` и `srcDoc`.
3. **Домены**: TXT-верификация `_howmuchisthefish-challenge.<host> TXT "howmuchisthefish-verify=<token>"`; привязка страницы только к `VERIFIED` домену; `GET /internal/tls-ask?domain=` (вне префикса `/api`) разрешает Caddy on-demand TLS только для верифицированных доменов; при раздаче `/lp/:slug` с `Host`, отличным от `PUBLIC_BASE_URL`-хоста, страница отдаётся только если `Host` совпадает с привязанным верифицированным доменом.
4. **Скрапер** (`screenshot-service`):
   - доступ к `/clone`, `/screenshot` требует заголовок `X-Internal-Token` = `SCREENSHOT_INTERNAL_TOKEN` (если задан; в compose задаётся автоматически);
   - URL только `http/https`; хост резолвится через DNS, все адреса должны быть публичными (запрещены loopback, private, link-local, CGNAT, multicast, metadata-сервис (link-local)); повторная проверка на редиректы;
   - `ignoreHTTPSErrors: false`; лимиты: время 20 с, ответ HTML ≤ 5 МБ, ассет ≤ 5 МБ, суммарно ≤ 25 МБ, ≤ 150 ресурсов; таймаут запроса 10 с;
   - из HTML перед возвратом удаляются `<script>`-содержимое? Нет — скрипты сохраняются для реалистичности, но в публичной раздаче sandbox-CSP не даёт им доступ к чужому origin; `form action/method` переписываются на `#`/POST + JS-перехват (как в v0.4);
   - Chromium запускается с `--no-sandbox` только если это необходимо в контейнере без user-namespace (Docker seccomp); задокументировано как остаточный риск, контейнер не имеет доступа к сети организации (рекомендуется отдельная сеть).
5. **ZIP-архивы сайтов** — v1.1 (требуют отдельной валидации путей/бомб).

## Последствия
- Скрапер недоступен без запущенного профиля `screenshots`.
- Внутренние адреса нельзя склонировать (осознанно, даже для тестов; для тестов используется локальный HTML).
