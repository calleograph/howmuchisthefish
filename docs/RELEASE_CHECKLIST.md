# Чек-лист выпуска v1.0.0

Дата: 19.12.2026. Ветка: `feat/recon-application` → PR в `main`.
Отметка `[x]` — проверено в этой финализации (детали и команды — `FINALIZATION_LOG.md`); `[ ]` — действие владельца/эксплуатации перед production-запуском или после публикации релиза.

## 1. Код и тесты

- [x] Backend: `npx tsc --noEmit` — чисто
- [x] Backend: `npm run lint` — чисто
- [x] Backend: `npx jest --runInBand` — 209 тестов / 23 сьюта passed
- [x] Backend e2e (реальный PostgreSQL/pg-boss/SMTP/вебхуки) — 28 сценариев passed
- [x] Frontend: `npm run build` (`tsc -b && vite build`) — успешно; oxlint — чисто
- [x] Screenshot-service: `node --test` — 17 тестов passed
- [x] Миграция `20261219120000_finalization_v1_1` применяется на чистой БД и поверх существующей
- [x] `docs/openapi.json` перегенерирован (`npm run openapi`, 125 путей), совпадает с API
- [x] Нет конфликтов/незакоммиченных изменений в ветке (перед PR)

## 2. Docker и стенд

- [x] Собраны образы backend, frontend, screenshot-service
- [x] `docker compose up -d` (корневой dev-стек) с нуля; `tests/live/compose-smoke.mjs` — 9 сценариев passed
- [x] `docker compose -f deployment/compose.yml … config -q` для режимов caddy/external-proxy и оверрайдов OIDC/SMTP-TLS
- [ ] Чистая ОС: `./scripts/install.sh` (включая apt-этап `prerequisites`) на целевой ВМ
- [x] `install.sh --proxy external` на копии репозитория (build → migrate → seed → healthcheck → proxy → root_helper)
- [x] `backup.sh` → изменение данных → `restore.sh --force --password-file` → БД, `app-storage` и `.env` восстановлены, `/health` ok
- [ ] Caddy-режим с реальным публичным доменом: выпуск сертификата (ACME HTTP-01), `internal/tls-ask`, кастомный домен страницы
- [ ] Проверка restore на копии production-бэкапа (ежемесячный drill)

## 3. Безопасность и доступ

- [x] OIDC: живой вход через Dex (PKCE, state-cookie, JIT-пользователь VIEWER)
- [ ] OIDC: параметры реального корпоративного IdP в `deployment/.env` (HTTPS issuer, client_id/secret, redirect_uri); `OIDC_ALLOW_INSECURE` не задан
- [x] SMTP TLS: живой STARTTLS с доверенным тестовым CA (`ok:true`); самоподписанный сертификат отклонён (`self-signed certificate`)
- [ ] SMTP: реальный релей пилота, учётная запись, тестовое письмо, SPF/DKIM/DMARC
- [x] Nonce обязателен для `link_clicked` и `form_submitted` с публичной страницы; `/t/redirect` проверяет подпись цели
- [x] Throttle логина (`login_attempts`) и rate limit трекинга (`campaign_events`) в PostgreSQL — переживают рестарт
- [x] SSRF-пиннинг скрапера (`safe-proxy.js`), DNS без кэша, только публичные IP
- [x] `npm audit --omit=dev`: high 0, critical 0 (moderate 49 обоснованы в `risk-register.md` R-04); frontend — 0
- [x] `scripts/ci/private_data_scan.sh` — пройден
- [ ] `gitleaks detect` (на хосте не установлен) или аналогичный сканер в CI
- [ ] Сменить `SEED_ADMIN_PASSWORD` после первого входа; включить TOTP для ADMIN (`REQUIRE_MFA_FOR_ADMINS=true`)
- [ ] Проверить, что в `deployment/.env` сгенерированы уникальные `DB_PASSWORD`, `JWT_SECRET`, `APP_MASTER_KEY`, `CREDENTIAL_ENCRYPTION_KEY`, `TRACKING_SECRET`, `SCREENSHOT_INTERNAL_TOKEN`, `METRICS_TOKEN`; `.env` имеет права `600`
- [ ] Убрать dev-оверрайды (`docker-compose.oidc.yml` с тестовым Dex, `docker-compose.smtp-tls.yml` с тестовым CA/релеем) из production-окружения
- [ ] Закрыть или ограничить `/api/docs` на reverse-proxy (если требуется политикой)

## 4. Эксплуатация

- [x] `docs/OPERATIONS.md`: обновление, backup/restore, RPO/RTO, мониторинг/алерты, инциденты, секреты, OIDC/SMTP-TLS, HA-рекомендации
- [x] Обновление/откат root-helper: проверен сценарий сбоя миграции (rolling back кода, БД и сервисов; `report.json` `rolled_back`, `/health` ok)
- [ ] Успешное обновление через GitHub Releases после публикации релиза (Q-07) — проверить в тестовом окружении
- [ ] Автобэкап настроен (systemd-таймер или cron), ключ `/var/lib/howmuchisthefish/backup.key` создан (`600`), копии вывозятся за пределы хоста
- [ ] Prometheus scrape `/metrics` (с `METRICS_TOKEN`), алерты из `OPERATIONS.md §4` подключены
- [ ] Логи backend собираются централизованно (journald/vector/loki); проверена ротация диска
- [ ] Retention в «Настройки → Система» согласован с политикой ИБ (аудит, события, захваченные значения)
- [ ] Восстановление администратора (`reset-admin-password`) проверено на стенде

## 5. UI

- [x] Визуальный прогон всех основных маршрутов (agent-browser, 1280 px) — без ошибок консоли
- [x] Узкий экран 390 px: обзор, мастер кампании, настройки, страницы — без горизонтального скролла
- [x] Новые элементы: вкладка «Расширенная аудитория», импорт ZIP страниц, вложения шаблонов, предпросмотр шаблона, лимит SMTP в минуту, окна рассылки
- [ ] Ручная проверка в целевом браузере заказчика (Chrome/Edge/Firefox актуальных версий)

## 6. Документация и выпуск

- [x] `README.md`, `docs/00-README.md`, `INSTALL.md`, `SECURITY.md`, `OPERATIONS.md`
- [x] `docs/deviations.md` (D-01…D-26), `risk-register.md` (R-01…R-20), `open-questions.md`, `roadmap.md`, `requirements.md`, `feature-matrix.md`, `architecture.md`
- [x] `docs/finalization-plan.md`, `FINALIZATION_LOG.md`, `FINAL_REPORT.md`, `RELEASE_CHECKLIST.md`
- [x] ADR-0009 (SAML не в v1.0), ADR-0010 (fingerprint/WYSIWYG), ADR-0011 (финализация v1.0)
- [x] `CHANGELOG.md` (1.0.0), `HISTORY.md`, `PROJECT.md`
- [ ] PR `feat/recon-application` → `main` создан и смержен
- [ ] Тег `v1.0.0` и GitHub Release опубликованы
- [ ] Образы опубликованы в целевом реестре (Q-07) и/или релизный workflow прошёл

## 7. Подпись

| Роль | Дата | Статус |
|---|---|---|
| Разработка/финализация | 19.12.2026 | Проверки P0/P1 выполнены; остаточные пункты — действия владельца/эксплуатации (отмечены `[ ]`) |
| Владелец продукта | — | Ожидает подтверждения пилота (Q-01, Q-03, Q-05, Q-07) |
