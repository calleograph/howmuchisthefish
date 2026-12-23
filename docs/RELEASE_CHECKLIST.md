# Чек-лист выпуска v1.4.1

**Дата:** 23.12.2026. **Ветка:** `feat/docs-v1.4.1` → PR в `main` → тег `v1.4.1`.
`[x]` — проверено в этой сессии выпуска 23.12.2026 (локальные проверки, CI, живой браузер на dev и стенде, публикация Release/GHCR и публичной Wiki).

## 1. Код, скрипты и проверки

- [x] Backend: `npx tsc --noEmit`, `npm run lint`, `npm run build` — чисто
- [x] Backend unit: `agent-build npm test -- --runInBand` — **41 suites / 384 tests passed** (новые: метрики охвата/`submittedEmployees`/групп, `liveCampaignSql()` по всем 8 сырым запросам, редирект OIDC callback `mfaPending` → `/security`)
- [x] Backend e2e (`hmf_e2e`): **37 сценариев passed** после всех правок метрик и ролей
- [x] `docs/openapi.json` перегенерирован: `info.version=1.4.1`, 143 пути, diff только в `version`
- [x] Frontend: `tsc --noEmit`, `tsc -b`, `npm run build` — чисто (`oxlint` без ошибок)
- [x] Screenshot-service: `node --test` — `fail 0`
- [x] Shell: `bash -n` всех `scripts/**/*.sh`, `tests/scripts/test_prereqlib.sh` — passed
- [x] `restore.sh --keep-env` проверен **живым прогоном** в отдельном compose-проекте (`hmf-selftest-drill`, отдельные каталог и порты): `env.backup` из архива с чужим `COMPOSE_PROJECT_NAME` не применён, дамп и хранилище развёрнуты в учебные тома, `prisma migrate deploy` (12 миграций) прошёл, оба `/health` 200, учебные ресурсы удалены, dev-проект не затронут
- [x] `scripts/publish-wiki.sh` проверен на локальном bare-репозитории: удаляет чужие верхнеуровневые `.md`-symlink до `cp` (эксплойт-тест с внешним файлом-канарейкой прошёл, цель symlink не перезаписана), не публикует `_meta`, отдаёт 17 изображений в `master`
- [x] `scripts/ci/private_data_scan.sh`, `python3 scripts/check_wiki.py` (24 публичные страницы, `_Sidebar`, ссылки, изображения, README) — passed
- [x] `npm audit --omit=dev --audit-level=high`: backend **0 high / 0 critical** (46 moderate, R-04), frontend **0**
- [x] Версия согласована: `VERSION` = `CHANGELOG.md` (`## [1.4.1] — 2026-12-23`) = `backend/frontend/screenshot-service package.json` + lock = `1.4.1`
- [x] Независимое ревью кода и скриптов (reviewer): P1 нет; P2 (symlink в `publish-wiki.sh`, знаменатель счётчика уведомлений при `CLICKED`) и P3 (текст аудитории) исправлены и перепроверены
- [x] Фактчекинг всех 24 статей Wiki по коду двумя независимыми проверяющими + вычитка ведущим; исправлены расхождения в механике `/t/redirect` и post-actions, nonce `/t/credential` без ключа, экспорте значений в CSV ленты, `is_version_newer`, белом списке root-helper, `contentMode`, геометрии `/q` против `/warning` и бейджах/подписях снимков

## 2. Живой UI (dev-стек на коде v1.4.1)

- [x] Dev-стек пересобран (`agent-build docker compose up -d --build`), `/health` 200, контейнеры healthy
- [x] `agent-browser` 1440×900 (изолированная сессия): ADMIN видит 6 вкладок настроек; подсказка «Доп. поля» показывает `{{costCenter}}`; «Обзор» ссылается `?all=1&filter=submitted`
- [x] `agent-browser` VIEWER: в меню нет «Пользователи»/«Журнал аудита»; в «Настройках» нет «Обслуживание»/«Обновление»; `/settings?tab=update` открывает «Систему»; в «Интеграциях» открываются «Вебхуки» (active), «API-токены» нет; «Синхронизация» на месте
- [x] 390×844: `/`, `/settings?tab=integrations`, `/campaigns` — `scrollWidth == innerWidth == 390` (без горизонтального скролла), консоль без ошибок

## 3. Выпуск, стенд и публичная Wiki (выполнено 23.12.2026)

- [x] PR [#8](https://github.com/calleograph/howmuchisthefish/pull/8) `feat/docs-v1.4.1` → `main` смержен после зелёного CI (15/15: 10 задач `ci.yml` + 4 матричных прогона `clean-os.yml` + GitGuardian); merge-коммит `eb3c549`, тег `v1.4.1` (аннотированный, на `eb3c549`)
- [x] `release.yml` (run `51269499637`: `ci-gate` 2m12s → `build-and-push` 1m27s → `github-release` 7s) — зелёный. GitHub Release [`v1.4.1`](https://github.com/calleograph/howmuchisthefish/releases/tag/v1.4.1) создан автоматически из раздела CHANGELOG (не draft, не prerelease, 6130 символов текста); `releases/latest` ведёт на `v1.4.1`. Образы GHCR `ghcr.io/calleograph/howmuchisthefish-backend` и `...-frontend` с тегами `1.4.1` и `latest` опубликованы (`docker manifest inspect` — валидные OCI index)
- [x] Стенд `192.168.1.107` обновлён до тега `v1.4.1` (`eb3c549`, `VERSION` = 1.4.1):
  - Бэкапы до и после: `pre-v1.4.1-20261223064910.tar.gz.enc` и `post-v1.4.1-20261223065659.tar.gz.enc` — `verify-backup.sh` exit 0 («Архив корректен», 49 таблиц). Числа строк до/после совпадают (`campaigns=4`, `employees=4`).
  - Локальная сеть и схема публикации стенда сохранены: untracked `deployment/compose.demo-lan.yml` остался на месте; обновление выполнено вручную тем же `docker compose -f compose.yml -f compose.demo-lan.yml` с `--profile screenshots` (не штатным caddy-профилем), порты на `0.0.0.0:8080` / `3000` не сбились; `sap-postgres-1` не пересоздавался (`Up 6 weeks (healthy)`).
  - Выполнен явный `prisma migrate deploy`: 12 миграций в образе, новых применять не потребовалось (в v1.4.1 нет миграций, пропущенных на стенде тоже нет).
  - Все 4 контейнера (`sap-backend-1`, `sap-frontend-1`, `sap-screenshot-service-1`, `sap-postgres-1`) `healthy`; `/health` = 200 на `:8080` и `:3000`. Помощник обновлений активен (`updater.timer` active, пульс в UI 5 с).
  - `check_update.sh` и кнопка «Проверить обновления» в UI: `version_info.json` = `currentVersion: 1.4.1, latestVersion: 1.4.1`; в «Настройки → Обновление» «Установлено: 1.4.1», «Доступно на GitHub: 1.4.1», кнопка «Обновить до 1.4.1» неактивна (`disabled: true`).
  - Браузер на стенде 1440×900 и 390×844: на «Обзоре» виден исправленный счёт «Отправлено форм: 3» против «Ввели данные: 2» (3 события от 2 людей), покрытие 0% ≤ 100%. У временно созданного и затем удалённого через UI VIEWER (после удаления в таблице `users` снова только `admin@example.local`): нет «Пользователей»/«Журнала аудита», нет «Обслуживание»/«Обновление», `?tab=update` выбирает «Систему», «Интеграции» открывают «Вебхуки» без «API-токены». На 390 px `scrollWidth == innerWidth == 390`, ошибок консоли нет. Скриншоты стенда просмотрены визуально.
- [x] Публичная GitHub Wiki опубликована (`./scripts/publish-wiki.sh --yes` → ветка `master` `.wiki.git`, коммит `5fc998bb044fb7e65aa317e58f3da0ca76e4c4fb`):
  - Все 24 публичные страницы отдают HTTP 200 с `markdown-body` и без формы редактора; сайдбар показывает «Pages 24» и русские разделы; `_meta/` в публикацию не попал.
  - Все 17 PNG доступны по прямым HTTPS-ссылкам `https://raw.githubusercontent.com/wiki/calleograph/howmuchisthefish/images/<имя>.png` (200, точный размер в байтах и сигнатура PNG); в браузере на страницах Wiki все `<img>` внутри `.markdown-body` загрузились (`complete && naturalWidth > 0`).
  - В браузере без входа (публичный доступ): 1440×900 — `document.scrollWidth == innerWidth` на Home и внутренних страницах, на внутренних нет дубля `<h1>` в теле; 390×844 — `document.scrollWidth == innerWidth` на Home и «Аналитика и отчеты», ошибок консоли нет. Скриншоты 1440 и 390 px просмотрены визуально. Повторный предпросмотр `publish-wiki.sh` после правки только `_meta` показывает «Публичная Wiki уже совпадает с исходниками в wiki/».

---

# Чек-лист выпуска v1.4.0

**Дата:** 22.12.2026. **Ветка:** `feat/v1.4` → PR в `main` → тег `v1.4.0`.
Отметка `[x]` — проверено в этой сессии (детали — `docs/V1.4_LOG.md`, `docs/V1.4_FINAL_REPORT.md`, `docs/V1.4_SELF_ANALYSIS.md`); `[ ]` — результат, фиксируемый при публикации/на стенде.

## 1. Код, тесты и проверки

- [x] Независимый самоанализ (3 read-only разбора + нагрузочный baseline) — `docs/V1.4_SELF_ANALYSIS.md`
- [x] Реализация разделена между 5 исполнителями (2 backend, 3 frontend), проверка и ревью — отдельными агентами
- [x] Backend: `npx tsc --noEmit`, `npm run lint`, `npm run build` — чисто
- [x] Backend unit: `agent-build npm test -- --runInBand` — 40 suites / 379 tests passed
- [x] Backend e2e (`hmf_e2e`, PostgreSQL + pg-boss + SMTP + webhook): **37 сценариев passed**, добавлены проверки all=1, compare-campaigns (удалённые исключены), targets (ФИО/404 после удаления), events limit, отчёт по журналу (403 viewer, фильтр action, маска IP)
- [x] Frontend: `npm run build` и `npm run lint` — успешно; `WorldMap` отдельным чанком (131.4 КБ, ленивый)
- [x] Screenshot-service: 19 tests passed; shell: `bash -n`, `test_prereqlib.sh` — passed
- [x] Миграция `20261222090000_v1_4_perf_indexes`: применена на `hmf_e2e_a/b/c`, `hmf_load`, dev-БД; 7/7 индексов реально созданы
- [x] `docs/openapi.json` перегенерирован: `info.version=1.4.0`, 143 пути, добавлены `all`, `/api/campaigns/{id}/targets`, `includeTargets`, `limit`
- [x] Версия согласована: `VERSION` = `CHANGELOG.md` = `backend/frontend/screenshot-service package.json` + lock = `1.4.0`
- [x] `scripts/ci/private_data_scan.sh` — passed; gitleaks 8.24.3 — no leaks; npm audit high/critical — 0 (backend 46 moderate, R-04; frontend 0; high-advisory parse5 закрыт overrides 8.1.1)
- [x] Независимая проверка (verifier): PASS по backend/frontend/контрактам; замечания P2 закрыты (отчёт аудита, e2e-пробелы), повторная проверка — см. `V1.4_LOG.md`
- [x] Независимое ревью (reviewer): P1 (IP в отчёте аудита для AUDITOR) и P2 (фильтры отчёта) исправлены; повторное ревью — см. `V1.4_LOG.md`
- [x] Нагрузочный замер (10 000 сотрудников / 30 000 целей / 100 000 событий, 12 прогонов): p95 `user-stats` 5160 → 857 мс, `timeline` 1408 → 148 мс, `group-stats` 791 → 389 мс, `export/stats` 870 → 53 мс; RSS 2178 → 1647 МБ (пик 1654) — `V1.4_SELF_ANALYSIS.md`

## 2. Живой UI и стенд

- [x] Dev-стек пересобран, `/health` 200; agent-browser (ADMIN) 1440×900: «Обзор» (без дубля доната, «Всё время», ссылки `?all=1&filter=…`), «Аналитика» (`?tab=`, чип только на сотрудниках, история отчётов), «Кампании» (колонки результативности), карточка кампании (меню «Ещё», диалоги «Действия после кампании»/«Тестовая отправка», поиск/«Только попавшиеся»/пагинация участников, «Показать ещё» в событиях), «Сотрудники» (действия только на своей вкладке), карточка сотрудника (лента сворачивается/листается), «Журнал аудита» (даты/сброс/детали/отчёт), «Настройки → Обслуживание» (без отчёта по журналу)
- [x] 390×844: `/`, `/reports?all=1`, `/campaigns`, карточка кампании, `/employees`, карточка сотрудника, `/audit-logs`, `/settings?tab=integrations` — без горизонтального скролла и ошибок консоли
- [x] Отчёт по журналу аудита (живой API dev): AUDITOR preview/create/download 200/201, IP маскирован, фильтр action применён; VIEWER preview/create/download → 403
- [x] PR [#7](https://github.com/calleograph/howmuchisthefish/pull/7) `feat/v1.4` → `main` смержен (`0247024`) после зелёного CI (15/15; аудит зависимостей — overrides parse5 8.1.1); тег `v1.4.0`, GitHub Release (https://github.com/calleograph/howmuchisthefish/releases/tag/v1.4.0), образы GHCR `1.4.0` + `latest` (manifest ok), `check_update.sh` видит `1.4.0`
- [x] Стенд `192.168.1.107` обновлён до v1.4.0: бэкапы pre/post/post-migrations (`verify-backup.sh` exit 0, 49 таблиц), применены миграции v1.2 и v1.4 (`prisma migrate deploy`: 2 таблицы, 7/7 индексов), 4 контейнера healthy, `/health` 200, скриншот 200 PNG 9535 Б, UI проверен (1440×900 и 390×844)

## Чек-лист выпуска v1.3.0 (история)

**Дата:** 21.12.2026. **Ветка:** `feat/v1.3-ux` → PR в `main` → тег `v1.3.0`.
Отметка `[x]` — проверено в этой сессии (детали — `docs/V1.3_LOG.md`, `docs/V1.3_FINAL_REPORT.md`, `docs/V1.3_UX_AUDIT.md`); `[ ]` — действие владельца/эксплуатации или результат, фиксируемый при публикации.

## 1. Код и тесты

- [x] Backend: `npm run lint`, `npx tsc --noEmit`, `npm run build` — чисто
- [x] Backend unit: `agent-build npm test -- --runInBand` — 40 suites / 354 tests passed
- [x] Backend e2e (`hmf_e2e`, PostgreSQL + pg-boss + SMTP + webhook): `agent-build node test/e2e.mjs` — 37 сценариев passed (новое: preview несохранённого MJML, архив/восстановление шаблона, тест-отправка из мастера с preview-токеном)
- [x] Frontend: `npm run build` и `npm run lint` — успешно, новых ошибок нет
- [x] Screenshot-service: `node --check server.js url-policy.js auth.js && node --test` — 19 tests passed
- [x] Shell: `bash -n` всех `scripts/**/*.sh`, `tests/scripts/test_prereqlib.sh` — passed
- [x] `docs/openapi.json` перегенерирован (`npm run openapi`): 143 пути, `info.version=1.3.0`, новые поля `PreviewTemplateDto.mjmlSource`, `TestSendDto.pageId`; публичные пути `/warning/{token}` без `/api` сохранены
- [x] Версия согласована: `VERSION` = `CHANGELOG.md` = `backend/frontend/screenshot-service package.json` (+ lock) = `1.3.0`
- [x] `scripts/ci/private_data_scan.sh` — passed
- [x] gitleaks 8.24.3 (вся история, `--redact`) — no leaks
- [x] `npm audit --omit=dev --audit-level=high`: backend high 0 / critical 0 (49 moderate, R-04), frontend 0
- [x] Независимое ревью (read-only reviewer): 2 P2 исправлены (пустой `mjmlSource`, лимит 200k у create/update), повторные unit/e2e/OpenAPI зелёные

## 2. Живой стенд и UI

- [x] Dev-стек пересобран (`agent-build docker compose up -d --build`), `/health` = 200; Mailpit 8025
- [x] agent-browser, ADMIN: «Обзор» (групповая навигация, CTA «Новая кампания»), «Кампании» (поиск/фильтр/пустое состояние/aria), «Карточка кампании» (участники и события выше, доставка свёрнута → раскрывается), «Шаблоны» (вкладки «Активные/Архив», дубль → архив → восстановление, предпросмотр с несохранённым `UX-UNSAVED-MARKER`), «Страницы» (вкладки, `?tab=archived`, «Заменить ZIP»), «Настройки» (`?tab=`, SMTP редактирование/тест), «Сотрудники» (пагинация, фильтр группы, панель импорта)
- [x] Мастер кампании 1366×657 и 390×844: кнопка сохранения в кадре; тест-письмо `[ТЕСТ]` доставлено в Mailpit, ссылка `/lp/<slug>?token=t1.test…`, событий сотрудникам нет
- [x] Диалоги «Шаблоны»/«SMTP», 1366×657 и 390×700: главные кнопки видны, `elementFromPoint` попадает в кнопку; высота ограничена окном
- [x] VIEWER: действия управления скрыты (обзор, кампании, сотрудники, шаблоны, SMTP, домены), `/campaigns/new` и `/pages/new` → «Доступ запрещён», редактор страницы read-only без «Сохранить»
- [x] 390×844: 10 маршрутов без горизонтального скролла и ошибок консоли
- [ ] Ручная проверка в целевом браузере заказчика (Chrome/Edge/Firefox актуальных версий)

## 3. Документация и выпуск

- [x] `docs/V1.3_UX_AUDIT.md`, `docs/V1.3_LOG.md`, `docs/V1.3_FINAL_REPORT.md`, `CHANGELOG.md`, `docs/00-README.md`, `docs/feature-matrix.md`, `docs/roadmap.md`, `docs/RELEASE_CHECKLIST.md`
- [x] PR [#6](https://github.com/calleograph/howmuchisthefish/pull/6) `feat/v1.3-ux` → `main` смержен (`72e8afd`) после зелёного CI (15/15)
- [x] Тег `v1.3.0`, GitHub Release (https://github.com/calleograph/howmuchisthefish/releases/tag/v1.3.0), образы GHCR `backend/frontend:1.3.0` + `latest` (manifest ok), `check_update.sh` видит `1.3.0`
- [x] Стенд `192.168.1.107` обновлён до v1.3.0 (бэкапы `pre-v1.3.0-*` / `post-v1.3.0`, `verify-backup.sh` exit 0, 4 контейнера healthy, `/health` 200, скриншот 200 PNG, UI проверен)

---

## Чек-лист выпуска v1.2.0 / v1.2.1 (история)

**Дата:** 20.12.2026. **Ветка:** `feat/v1.2` → PR в `main` → тег `v1.2.0`.
Отметка `[x]` — проверено в этой сессии (детали — `docs/V1.2_FINAL_REPORT.md`, `docs/V1.2_LOG.md`); `[ ]` — действие владельца/эксплуатации или результат, фиксируемый при публикации.

## 1. Код и тесты

- [x] Backend: `npm run lint` (`eslint`), `npx tsc --noEmit`, `npm run build` — чисто
- [x] Backend unit: `npm test -- --runInBand` — 39 suites / 348 tests passed
- [x] Backend e2e (PostgreSQL + pg-boss + SMTP + webhook): `TEST_DATABASE_URL=…/hmf_e2e node test/e2e.mjs` — 36 сценариев passed (V12-01…V12-06, V12-09/V12-11, маскирование IP аудита)
- [x] Frontend: `npm run build` (`tsc -b && vite build`) и `npm run lint` (oxlint) — успешно, новых ошибок нет
- [x] Screenshot-service: `node --check server.js url-policy.js && node --test` — 19 tests passed
- [x] Shell: `bash -n` всех `scripts/**/*.sh`, `bash tests/scripts/test_prereqlib.sh`, синтетические проверки `verify-backup.sh`/`backup.sh` (валидный/битый/неверный пароль/хук/ротация) — passed
- [x] Миграция `20261220090000_v1_2_delivery_tracking`: применяется на чистой БД (`hmf_load`) и поверх существующей (`hmf_e2e`), повторный `prisma migrate deploy` идемпотентен
- [x] `docs/openapi.json` перегенерирован (`npm run openapi`): 143 пути, `info.version=1.2.0`, `/warning/{token}` есть, `/api/warning/` нет; CI проверяет публичные пути и актуальность (`git diff --exit-code`)
- [x] Версия согласована: `VERSION` = `CHANGELOG.md` = `backend/frontend/screenshot-service package.json` = `1.2.0`
- [x] `scripts/ci/private_data_scan.sh` — passed
- [x] gitleaks 8.24.3 (`detect --redact`, вся история) — no leaks; ложная заглушка `link-rewriter.spec.ts` исправлена и подавлена в `.gitleaksignore`
- [x] `npm audit --omit=dev --audit-level=high` (backend/frontend) — high 0, critical 0 (backend 49 moderate обоснованы R-04; frontend 0); CI-гейт поднят до `high/critical`
- [x] Compose `config -q`: production caddy/external-proxy, без `SCREENSHOT_INTERNAL_TOKEN` — ошибка; dev OIDC/SMTP-TLS оверрайды — ок
- [x] Нет конфликтов/незакоммиченных изменений в ветке перед PR
- [x] Независимое ревью (read-only reviewer по diff `main...HEAD`) — замечания разобраны (см. `docs/V1.2_LOG.md`)

## 2. Docker, живой стенд и нагрузка

- [x] Образы backend, frontend, screenshot-service собираются; свежий dev-стек с нуля (`docker compose down -v && docker compose up -d --build`) — healthy, `/health` = `ok` с `checks.queue`
- [x] `tests/live/compose-smoke.mjs` — 9 сценариев passed; `tests/live/v11-smoke.mjs` — 7 passed; новые `tests/live/v12-smoke.mjs` — 5 passed
- [x] Нагрузка `tests/load/analytics-load.mjs` (10 000 сотрудников / 30 000 целей / 100 000 событий): замеры p50/p95/max и RSS зафиксированы в `V1.2_FINAL_REPORT.md` (R-31)
- [x] Синтетическая проверка `verify-backup.sh`/`backup.sh`/`restore.sh` (формат ключа, offsite-хук, ротация) — passed
- [x] **Стенд `192.168.1.107`:** обновлён до v1.2.1 (доступ по паролю, локальный `compose.demo-lan.yml`): бэкапы до/после, ключ `/var/lib/howmuchisthefish/backup.key`, backup/updater таймеры, `SCREENSHOT_INTERNAL_TOKEN`, health+UI+screeenshot-service+verify-backup проверены — см. `V1.2_FINAL_REPORT.md §4`
- [ ] Реальный restore-drill на отдельном стенде и внешний `BACKUP_OFFSITE_CMD` (по runbook `OPERATIONS.md §3`)
- [ ] `install.sh` на «голой» ОС (apt-этап `prerequisites`, Caddy-режим с реальным ACME) — по доступу/на целевом хосте
- [ ] Боевые контуры: реальный OIDC IdP, корпоративный SMTP (SPF/DKIM/DMARC), LDAP/OData, публичный домен — доступы не предоставлены (UNK-02…05)

## 3. Безопасность и доступ

- [x] `/lp/:slug` без/с невалидным/чужим токеном → 404; с валидным токеном цели → 200 + скрипт трекинга; ассеты по slug; письмо → `/t/redirect` → landing
- [x] Скрапер: `SCREENSHOT_INTERNAL_TOKEN` обязателен (fail-closed, `install.sh`/`preflight.sh`), sandbox Chromium по умолчанию, лимиты/read-only/cap_drop/no-new-privileges/отдельная сеть; аудит URL клонирования
- [x] SSRF OData/webhooks: private/loopback/link-local/CGNAT/metadata/localhost и приватный DNS отклоняются; `nextLink` — только свой origin/allowlist; webhook `redirect: manual` + проверка `Location`; allowlist `INTEGRATIONS_ALLOWED_HOSTS`
- [x] CSV/XLSX: единый `csvCell` во всех 5 экспортёрах, формульные символы/таб/CR/LF/ведущие пробелы префиксуются `'`; XLSX-ячейки — строки, не формулы
- [x] Доменный аудит GET-экспортов: `export.campaign_events`, `export.campaign_users`, `export.employees`, `export.campaign_stats`; IP в аудите маскируется для AUDITOR (Q3 IP-2)
- [x] Тестовая отправка: `@IsEmail`, throttle, подписанные ссылки, вложения, аудит `campaign.test_mail_sent`
- [ ] Сменить `SEED_ADMIN_PASSWORD` после первого входа; включить TOTP для ADMIN (`REQUIRE_MFA_FOR_ADMINS=true`) на production
- [ ] Проверить уникальные секреты в `deployment/.env` (`DB_PASSWORD`, `JWT_SECRET`, `APP_MASTER_KEY`, `CREDENTIAL_ENCRYPTION_KEY`, `TRACKING_SECRET`, `SCREENSHOT_INTERNAL_TOKEN`, `METRICS_TOKEN`), `.env` `600`
- [ ] Убрать dev-оверрайды (`docker-compose.oidc.yml`, `docker-compose.smtp-tls.yml`) из production-окружения

## 4. Эксплуатация

- [x] `docs/OPERATIONS.md`: обновление, backup/restore, автобэкап-таймер/ключ `/var/lib/howmuchisthefish/backup.key`, `verify-backup.sh`, `BACKUP_OFFSITE_CMD`, runbook restore-drill, health 503, RPO/RTO, мониторинг
- [x] `docs/CONFIGURATION.md` / `INSTALL.md` / `SECURITY.md` / `architecture.md` / `deviations.md` / `feature-matrix.md` / `requirements.md` / `open-questions.md` / `risk-register.md` / `roadmap.md` / `00-README.md` синхронизированы с v1.2
- [x] ADR-0016…0024; `docs/ARCHITECTURE.md`, `FEATURE_MATRIX.md`, `FUNCTIONAL_GAP_MATRIX.md` перенесены в `docs/archive/`
- [ ] Автобэкап на целевом хосте: `systemctl list-timers howmuchisthefish-backup.timer`, первый `scheduled-*` архив, `verify-backup.sh`; копия ключа хранится отдельно от бэкапов
- [ ] Prometheus scrape `/metrics` (с `METRICS_TOKEN`) и алерты из `OPERATIONS.md §4`; централизованные логи/ротация диска

## 5. UI

- [x] agent-browser 1440×900: `/`, `/dashboard/groups`, `/dashboard/users`, `/reports?filter=submitted`, `/campaigns`, `/campaigns/:id`, `/employees` (+диалог), `/pages`, `/audit-logs` — без ошибок консоли, без горизонтального скролла
- [x] 390×844: те же маршруты — `documentElement.scrollWidth = 390`, без ошибок консоли
- [x] Роли: ADMIN (полный IP аудита, управление), OPERATOR (управление кампаниями/сотрудниками/страницами, срезы), VIEWER (только чтение, без кнопок управления сотрудниками/страницами), AUDITOR (аудит с маскированным IP, аналитика/срезы без управления)
- [x] Новые элементы v1.2: PeriodSelector и «Как считается», график `sentSeries`, coverage/responseTime/repeatOffenders, серверные таблицы групп/сотрудников (поиск/сортировка/пагинация), ссылки на срезы, экспорт CSV сводки, кнопки доставок/кампаний/сотрудников/страниц
- [ ] Ручная проверка в целевом браузере заказчика (Chrome/Edge/Firefox актуальных версий)

## 6. Документация и выпуск

- [x] `CHANGELOG.md` (1.2.0), `docs/V1.2_LOG.md`, `docs/V1.2_FINAL_REPORT.md`, `docs/V1.2_OWNER_QUESTIONS.md` (итог Q1–Q4), `docs/RELEASE_CHECKLIST.md`
- [x] PR [#4](https://github.com/calleograph/howmuchisthefish/pull/4) `feat/v1.2` → `main` смержен (CI PR и `main` зелёные)
- [x] Тег `v1.2.0` отправлен; Release workflow дождался зелёного CI и опубликовал GitHub Release (https://github.com/calleograph/howmuchisthefish/releases/tag/v1.2.0)
- [x] Образы `ghcr.io/calleograph/howmuchisthefish-backend:1.2.0` и `...-frontend:1.2.0` (+ `latest`) опубликованы (manifest проверен)
- [x] `scripts/root-helper/check_update.sh` видит последнюю версию `1.2.0` (GitHub Releases API → `currentVersion=1.2.0, latestVersion=1.2.0`)
- [x] Стенд `192.168.1.107` обновлён до v1.2.1 после бэкапа и проверен
- [x] Пост-релизный фикс v1.2.1: PR #5, тег/Release/GHCR `v1.2.1`, Docker-самопроверка screenshot-service, статусы участников и e2e персональных ссылок

## 7. Подпись

| Роль | Дата | Статус |
|---|---|---|
| Разработка/финализация | 20.12.2026 | Локальные проверки, живой smoke, UI и нагрузка выполнены; публикация релиза и стенд — см. `V1.2_FINAL_REPORT.md` |
| Владелец продукта | — | Ожидает доступ к стенду/пилотным контурам (Q4) и подтверждения пилота |
