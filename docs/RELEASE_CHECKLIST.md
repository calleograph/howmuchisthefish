# Чек-лист выпуска v1.4.4 (хотфикс экрана обновления — рекомендуемый релиз вместо 1.4.3)

**Дата:** 24.12.2026. **Ветка:** `fix/update-placeholder-crash-v1.4.4` → PR [#11](https://github.com/calleograph/howmuchisthefish/pull/11) в `main` → аннотированный тег `v1.4.4`.
`[x]` — проверено в этой сессии выпуска (24.12.2026). **Рекомендация:** использовать **`v1.4.4`** и пропускать `v1.4.3`.

## 1. Причина хотфикса и исправление

- [x] После развёртывания `1.4.3` на стенд живой браузерный smoke выявил дефект: холодное открытие `/settings?tab=update` падало с пустым экраном (`TypeError: Cannot convert undefined or null to object` в `Object.entries(ov.report.outcome)`, чанк `SettingsPage`). Причина: `safe_exchange.py init` создаёт отсутствовавший `report.json` пустым плейсхолдером `{}`, который truthy, а `outcome` — `undefined`. Тег `v1.4.3` **не переписан** (остался на merge `b9fe797`); в описание GitHub Release `v1.4.3` добавлено предупреждение «не использовать — использовать `v1.4.4`».
- [x] Исправлено двухуровнево: `UpdateService.readJsonIfExists` нормализует пустой `{}` в `null` (`report.json`, `status.json`, `version_info.json`, `helper.json`), а `UpdateTab` проверяет `ov.report.outcome` типа `object` и `status.state`. Заодно в код доведена атомарная запись `request.json` со стороны backend (временный файл `wx` со случайным именем в том же каталоге + `rename(2)` + очистка временного файла при ошибке), которая не попала в `1.4.3`. Новых миграций БД нет (остаются 16 миграций из `1.4.3`; поверх `1.4.2` — те же 4 новые аддитивные миграции).
- [x] Тесты до PR: новый `update.service.spec.ts` (3 теста) — полный unit **48 suites / 472 tests passed**; backend `lint`, `tsc --noEmit` — чисто; frontend `tsc -b`, `npm run build`, `oxlint` (0 ошибок) — зелёные. Живой браузер на каталоге от настоящего `safe_exchange.py init` (`{}`): холодный заход `/settings?tab=update` — 0 ошибок JS, с реальным `report.json` карточка итогов рендерится — 0 ошибок JS. `docs/openapi.json` перегенерирован (`info.version=1.4.4`, 146 путей, побайтово идемпотентен). `check_wiki.py` и `private_data_scan.sh` — зелёные.

## 2. PR, CI, релиз и GHCR

- [x] PR [#11](https://github.com/calleograph/howmuchisthefish/pull/11) `fix/update-placeholder-crash-v1.4.4` смержен в `main` merge-коммитом **`3441b05d2f7d055a5bc1f488b5d9687b4792d534`**. CI на PR — **15/15 pass**: `ci.yml` run `51444628438` (все 10 задач pass) + `clean-os.yml` run `51444628561` (4 матричных ОС pass) + GitGuardian pass. CI на `main` push (`51445190757`) на merge-коммите — **success**.
- [x] Аннотированный тег `v1.4.4` поставлен на merge-коммит `3441b05d2f7d055a5bc1f488b5d9687b4792d534` и запушен. `release.yml` run `51445204511` — **зелёный целиком** (`ci-gate` 2m36s → `build-and-push` 1m59s → `github-release` 9s). GitHub Release [`v1.4.4`](https://github.com/calleograph/howmuchisthefish/releases/tag/v1.4.4) создан (не draft, не prerelease), `releases/latest` → **`v1.4.4`**. Образы `ghcr.io/calleograph/howmuchisthefish-backend:1.4.4` (digest на стенде `sha256:68dfd6693ba6a53e9d2a63ebd190e27e47a1e2b64d0930d6f0a9b2ebced55f5e`) и `...-frontend:1.4.4` (`sha256:aa060942ae9e96173a16ae16a469cc1e252a26456978882966161f7c7afc48e9`) скачаны на стенд с GHCR (`docker manifest inspect` обоих — валидный OCI index).

## 3. Стенд `192.168.1.107` обновлён до `1.4.4`

- [x] Перед переключением с `1.4.3`: бэкап `backups/pre-v1.4.4.tar.gz.enc` проверен `verify-backup.sh` («Архив корректен»). Репозиторий на теге `v1.4.4` (`3441b05`), untracked `deployment/compose.demo-lan.yml` сохранён. `compose project = sap` (`-f compose.yml -f compose.demo-lan.yml`).
- [x] GHCR `:1.4.4` назначены тегами `howmuchisthefish-backend:local` и `howmuchisthefish-frontend:local`; явный `docker compose ... run --rm --no-deps backend npx prisma migrate deploy` выполнен **до** перезапуска («16 migrations found», «No pending migrations to apply»), затем `up -d --no-build --no-deps backend frontend`, затем повторный явный `docker exec -w /app sap-backend-1 npx prisma migrate deploy` («No pending migrations to apply»). В `_prisma_migrations` **16** успешных миграций (в `1.4.4` новых миграций нет). Версия `package.json` в работающем контейнере — **`1.4.4`**.
- [x] Все контейнеры `healthy`; `sap-postgres-1` (ID не изменился, Up 6 недель) и `sap-screenshot-service-1` (ID не изменился) **не пересоздавались**; `/health` снаружи `http://192.168.1.107:3000/health` = `{"status":"ok","checks":{"app":"ok","database":"ok","queue":"ok"}}`, фронтенд `:8080` — HTTP 200.
- [x] Root-helper после SEC-2 и на `1.4.4`: каталог обмена `1770:0:10001` (`drwxrwx--T`), служебные файлы `root:10001` `0640`; процесс внутри backend-контейнера с реальными `uid=10001, gid=10001` читает `helper.json` (`heartbeatRead: true`) и **не может** перезаписать его (`overwriteRootFileBlocked: true`). Roundtrip «Проверить обновления» через реальный API `POST /api/admin/update/action` → `201` → таймер/root-helper → `version_info.json` и `GET /api/admin/update/overview`: `installedVersion = currentVersion = latestVersion = 1.4.4`, `helper.available = true` (heartbeat ~3–9 с), `canUpdate = true`, `result.json` валидный (`status: ok`, `message: check_complete`).
- [x] Бэкап после обновления `backups/post-v1.4.4.tar.gz.enc` создан и проверен `verify-backup.sh` («Архив корректен»); ранее на стенде также проверены `pre-v1.4.3` и `post-v1.4.3`.
- [x] Браузерный read-only smoke на стенде (`http://192.168.1.107:8080`, `agent-browser`): под `ADMIN` выполнены **две холодные прямые загрузки** `http://192.168.1.107:8080/settings?tab=update` — вкладка рендерится (есть «Помощник обновлений» и `1.4.4`, `scrollWidth == innerWidth == 1440`), пустая карточка итогов корректно не показывается; `/settings?tab=update` на **390×844** рендерится без переполнения (`sw == w == 390`). Проверены также «Обзор», «Чёрный список» («Массовое добавление» на месте) и карточка кампании (новые фильтры «Ввели данные» и «Клик или ввод данных» на месте). **Ошибок JS за сессию — 0.**

## 4. Публичная Wiki и README

- [x] Публичная Wiki обновлена из чистого `main` через `./scripts/publish-wiki.sh --yes`: при выпуске `1.4.3` коммит `68da55e6778f5faccc2a7f96115130ade1c51208` в `.wiki.git` `master`, затем вместе с предупреждением о пропуске `1.4.3` коммит `29661b6` (проверен HTTP 200 без входа: публичная «Обновление и откат» содержит «пропустите версию … 1.4.4» и `1.4.4`).
- [x] Проверка без входа в браузере (ранее на `1.4.3`-содержимом, затем обновлено поверх `1.4.4`): страница Wiki «Карточка кампании и события» содержит новые кнопки и показывает оба снимка (`campaign-card.png` и обновлённый `campaign-participants.png`, оба `naturalWidth = 1600`), на 390 px `scrollWidth == innerWidth == 390`. Обновлённые PNG отдаются по прямым HTTPS `raw.githubusercontent.com/wiki/...` с точным побайтовым совпадением (`pages.png` — 159 251 байт, `campaign-participants.png` — 259 696 байт, сигнатура PNG).

---

# Чек-лист выпуска v1.4.3 (выпущен, но пропускается — см. хотфикс v1.4.4)

> **Итог:** релиз `v1.4.3` был собран и развёрнут на стенд, но послевыпускной браузерный smoke выявил падение вкладки «Настройки → Обновление» при плейсхолдере `report.json` = `{}`. По дисциплине релизов тег `v1.4.3` не переписывался; выпущен патч `v1.4.4`. Используйте `v1.4.4` (пункт ниже «Стенд … браузерный smoke» оставлен невыполненным как честный результат приёмки `1.4.3`).

**Дата:** 24.12.2026. **Ветка:** `feat/product-audit-v1.4.3` (от `main` `7a7071b`, v1.4.2) → PR в `main` → тег `v1.4.3` (патч).
Раздел обновляется по факту: ниже `[x]` отмечены только проверки, которые действительно выполнены и подтверждены на момент PR; пункты PR/CI/мержа/тега/релиза/стенда/публикации Wiki закрываются после их фактического выполнения.

## 1. Код, миграции и локальные проверки

- [x] Версия `1.4.3` согласована: `VERSION`, `CHANGELOG.md` (`## [1.4.3] — 2026-12-24`), `package.json` и `package-lock.json` (`version` и `packages[""].version`) трёх пакетов (`backend`, `frontend`, `screenshot-service`).
- [x] Backend: `npm run lint`, `npx tsc --noEmit -p tsconfig.json`, `npm run build` — чисто; unit `npm test` — **47 suites / 469 tests passed** (было 42/416 на v1.4.2; добавлены тесты на атомарность throttle/TOTP/jwt/oidc, path traversal/скриншоты, атомарные захваты/аренды/откаты почты и retryDispatch, транзакции и nonce/dedup событий, sync replace-guard, lower-case email, батчи CSV-импорта и maintenance, стрим CSV, кэши вебхуков/метрик, SQL-агрегацию аналитики, русский `exceptionFactory`, `/blocklist/bulk`, `onlySubmitted`, `parentGroupId: null` и согласованность `overview`/`analytics` отчётов).
- [x] E2E на свежесозданной изолированной БД PostgreSQL 16 (не `hmf_shots`/`hmf`): `prisma migrate deploy` дважды (все **16 миграций** применены с чистой БД, повтор — «No pending migrations to apply»), затем `node test/e2e.mjs` — **39/39 сценариев** (включая новые `follow-up SUBMITTED` + `onlySubmitted` + русскую ошибку `isIn` через HTTP и `/blocklist/bulk` + поиск + русские ошибки валидации + 403 viewer, и проверку очистки `notifyClaimedAt` после реального пост-уведомления). После прогона временная БД удалена.
- [x] Живые гонки на отдельной временной БД PostgreSQL: 20 параллельных неверных входов с разных IP — **5×401 и 15×429**; два параллельных входа с одним валидным TOTP — **[200, 401]**, последовательный повтор — **401**. На чистой мигрированной БД также проверены реальные retention SQL (`runRetention` — все батчи выполнены, старые строки удалены) и батч CSV-импорта (5 000 строк вставка **7,75 с**, обновление **7,33 с**, 10 000 записей истории и 10 000 членств, lower-case email, слияние `customFields`). Все временные БД удалены.
- [x] Frontend: `tsc -b`, `npm run build` — зелёные; `oxlint` — 0 ошибок (только прежние warnings). Screenshot-service: `node --check` и `node --test` — **19/19**.
- [x] `docs/openapi.json` перегенерирован из кода после бампа версии: `info.version = 1.4.3`, **146 путей** (`/api/blocklist/bulk` присутствует, параметр `onlySubmitted` и `nullable` `parentGroupId` отражены); повторная генерация даёт побайтово тот же SHA-256; проверки публичных путей (`/warning/{token}` без `/api`, нет `/api/health`, `/api/metrics`, `/api/warning/*`) пройдены.
- [x] ИБ-проверки root-helper (SEC-2): живой `tests/scripts/test_root_helper_safety.sh` (7 групп проверок, обычный пользователь и root), тест с процессом реального `setpriv --reuid=10001 --regid=10001` в каталоге `1770` (запись `request.json` разрешена; `rm`/`mv`/перезапись файлов root запрещены; symlink `request.json → /etc/passwd` отклонён root-helper с удалением только ссылки, `/etc/passwd` нетронут), `test_prereqlib.sh`, `bash -n` всех скриптов — зелёные. `ci.yml` `shell-tests` запускает тест root-helper (синтаксис Python — через `ast.parse` без `.pyc`).
- [x] `scripts/ci/private_data_scan.sh` (exit 0), `python3 scripts/check_wiki.py` (24 публичные страницы + README + `_meta`), `npm audit --omit=dev --audit-level=high` (backend **exit 0** — 0 high/critical, 46 moderate транзитивные от `mjml`/`exceljs`/`glob`/`minimatch`/`terser`; frontend и screenshot-service — **0** уязвимостей).
- [x] Независимое ревью кода (reviewer subagent, только чтение): найденные P1/P2 исправлены и перепроверены — откат `retryDispatch` при сбое постановки в очередь (HTTP 503), аренда `notifyClaimedAt` отдельно от `notifiedAt` с защитой от дубля после принятого SMTP и от потери при падении воркера, исправлен жизненный цикл URL превью (кэширование `data URL` из `FileReader`, проверено двумя циклами SPA-переходов без перезагрузки — 4/4 превью `1280×800`).

## 2. Живой UI (изолированный клон `hmf_shots` → `hmf_ui_audit`, Chromium / `agent-browser`)

- [x] Стенд не мутировал `hmf_shots`: клон через `pg_dump` в `hmf_ui_audit`, применены все 4 новые миграции (всего 16), storage скопирован во временный каталог, backend на порту `3998` с `QUEUE_DISABLED=true` и `SCHEDULER_DISABLED=true` (без отправки писем и фоновых джобов). После проверки процессы остановлены, временная БД и каталог удалены.
- [x] Под `ADMIN` проверено в браузере: `/pages` — 4 миниатюры `blob:`/`data:` с `naturalWidth = 1280`, сетевые запросы `GET /api/pages/:id/screenshot` **200** (анонимно без Bearer — **401**), SPA-возвраты сохраняют превью; карточка кампании на 120 целей / 28 форм — «Ввели данные: 28», «Клик или ввод данных: 36», «Показать всех в списке участников» → «Показаны 1–25 из 28» с активным `aria-pressed`; селектор аудитории follow-up содержит «Ввели данные (форма)»; `/blocklist` — массовое добавление с тостом «Добавлено: 2, пропущено: 2 из 4», поиск с дебаунсом, удаление через `confirm` (`dialog accept`), в БД после очистки 0 тестовых строк; «Аналитика» с `?filter=bogus` — баннер и сброс с сохранением `from`/`to`, предпросмотр отчёта 20 из 124 строк; мастер — confirm при уходе (`dismiss` остаётся на шаге, `accept` ведёт в `/campaigns`); не-черновик в `/edit` — экран «Редактирование недоступно»; несуществующий сотрудник — карточка «Сотрудник не найден» с «Повторить» и возвратом; диалог группы — потомки и сама группа исключены из родителей, «Нет (верхний уровень)» сбрасывает `parentGroupId` в `NULL` в БД через `PATCH`.
- [x] Адаптивность и ошибки: на **1440×900, 1366×768 и 390×844** проверены `/blocklist`, карточка кампании, `/reports?filter=bogus`, `/employees`, `/pages` — во всех 15 сочетаниях `document.documentElement.scrollWidth == innerWidth` (нет горизонтального переполнения документа), необработанных ошибок JS — **0**. Контрольные снимки (1440 и 390) просмотрены глазами; найденное по ним сжатие строки фильтров из-за `items-start` у `CardHeader` исправлено и перепроверено.
- [x] Wiki-снимки `wiki/images/pages.png` и `wiki/images/campaign-participants.png` пересняты на `1600×1000` на синтетической демо-базе, просмотрены целиком (без «Загрузка…», ошибок и тостов, данные `example.org`) и сохранены lossless (`PIL optimize=True`, проверено нулевой разницей пикселей). Остальные 15 снимков визуально не менялись и остаются версии 1.4.2 (в подписях указана их версия). Подписи и тексты Wiki (`Карточка-кампании-и-события`, `Сотрудники-группы-и-доступ`, `Как-провести-кампанию`, `Обновление-и-откат`, `Диагностика`, `Безопасность-и-данные`, `Аналитика-и-отчеты`, `SMTP-и-доставка-писем`, `Роли-права-и-пользователи`, `Шаблоны-страницы-и-обучение`, `Архитектура-и-потоки`, `Глоссарий`, `Границы-возможностей-и-проверки`, `Home`) и `docs/SECURITY.md`/`docs/UPDATE.md`/`docs/risk-register.md` (R-14, R-24, R-31) приведены в соответствие с кодом v1.4.3.

## 3. PR, CI, релиз, стенд и публичная Wiki — фактический результат для 1.4.3

- [x] PR [#10](https://github.com/calleograph/howmuchisthefish/pull/10) `feat/product-audit-v1.4.3` смержен после **15/15** зелёных проверок (`ci.yml` run `51441096825` 10/10 pass, `clean-os.yml` run `51441096761` 4/4 ОС pass, GitGuardian pass). Merge-коммит `b9fe7977a4ea4e52f68ca3726341cd63141520d2`, CI на `main` push (`51441670479`) — **success**. Аннотированный тег `v1.4.3` запушен на merge `b9fe797` (не переписывался).
- [x] `release.yml` run `51441707850` — зелёный (`ci-gate` 2m06s → `build-and-push` 2m17s → `github-release` 10s). GitHub Release `v1.4.3` создан (тело из CHANGELOG), GHCR образы `backend:1.4.3` (`sha256:8dbd6298c6c48c9640a4c9b48b9c20369579dcd88a1d692a2d83dbde3dff0746`) и `frontend:1.4.3` (`sha256:d486b0bed8959aebd2af43daea04896ed5b544bb9e122ed2a9a2ca3ee5ea0e2b`) опубликованы и позже стянуты на стенд. Позднее `v1.4.3` перекрыт `v1.4.4` в `releases/latest`, а описание Release `v1.4.3` дополнено предупреждением (тег не тронут).
- [x] Часть проверок стенда для `1.4.3` прошла: бэкапы `pre-v1.4.3.tar.gz.enc` и `post-v1.4.3.tar.gz.enc` проверены `verify-backup.sh`; `compose.demo-lan.yml` и `postgres` сохранены (ID контейнеров не менялся); GHCR `1.4.3` развёрнуты на backend/frontend; явный `prisma migrate deploy` новым образом применил **4** новые миграции (стало **16**), повторный — «No pending migrations»; `/health` 200; root-helper сам перевёл каталог в `1770:0:10001` и roundtrip `check` работал (`latestVersion=1.4.3` на момент проверки); анонимный скриншот отдавал 401.
- [ ] Стенд `1.4.3` — полный браузерный smoke **НЕ прошёл**: при холодном открытии `/settings?tab=update` выявлен белый экран с `TypeError` в `Object.entries(ov.report.outcome)` (дефект плейсхолдера `{}` от `safe_exchange.py init`). Это послужило основанием выпуска хотфикса `v1.4.4`; на `v1.4.4` эта проверка пройдена с 0 ошибок JS.
- [x] Публичная Wiki на содержимом `1.4.3` была опубликована (`68da55e6778f5faccc2a7f96115130ade1c51208`, проверены HTTP 200 страниц и побайтовые PNG `pages.png`/`campaign-participants.png`), затем обновлена поверх `1.4.4` (`29661b6`) с предупреждением о пропуске `1.4.3`.

---

# Чек-лист выпуска v1.4.2

**Дата:** 23.12.2026. **Ветка:** `feat/ux-v1.4.2` → PR [#9](https://github.com/calleograph/howmuchisthefish/pull/9) в `main` → тег `v1.4.2`.
`[x]` — проверено в этой сессии выпуска 23.12.2026 (локальные проверки, CI, живой браузер на dev на наполненной базе `hmf_shots` и на стенде, публикация Release/GHCR и публичной Wiki).

## 1. UX-аудит, код и проверки

- [x] UX-аудит глазами администратора проведён на отдельной синтетической БД `hmf_shots` (126 сотрудников, 13 групп, 6 кампаний в статусах `FINISHED`/`RUNNING`/`SCHEDULED`/`DRAFT`, 898 исходных событий кампании + согласованные события уведомлений, ошибки/неопределённые доставки с историей из 368 попыток) и независимыми кодовыми аудитами; все найденные дефекты исправлены (см. `CHANGELOG.md` `[1.4.2]`).
- [x] Круговые диаграммы и стадии: 6 стадий с приоритетом «Ввели данные» → «Сообщили о фишинге» (зелёная, ранее отсутствовала) → «Перешли по ссылке» → «Открыли обучение» → «Открыли письмо» → «Не отреагировали»; на «Обзоре» только цели с `EMAIL_SENT` за период; честные подписи `COURSE_VIEWED` («Открыли обучение»/«Обучение открыто») и полные счётчики `warningViewed`/`courseViewed` вне приоритета под донатом; кольца кампании по уникальным целям в палитре `STAGE_COLORS` и нераздутой легенде (`max-w-2xl`); карта с синим кольцом и красной точкой; ошибки API с «Повторить» и текстом сервера; нули дней в `timeline`; Δ «—» при неполном периоде (`delta=0` в API без фиктивного роста).
- [x] Полнота данных и ширина таблиц: раскрытие всех подразделений/городов/повторных нарушителей, колонка «Кампаний» и `totalIncidents` в срезе сотрудников, новый `GET /api/campaigns/:campaignId/events/page` с серверной пагинацией по 20 и фильтром типа (старый `/events` неизменён), аддитивно расширенный CSV сводки кампании. На 1440 px без горизонтальной прокрутки помещаются «Кампании», «Попавшиеся», «По сотрудникам» (`scrollW == clientW == 1136`); таблица «Доставка писем» помещается также на 1366 px (`1030 == 1030`) в свёрнутом и развёрнутом виде, кнопка «Отметить отправленной» целиком в карточке.
- [x] Сценарии администратора: `POST /api/campaigns/:id/unarchive` + UI round-trip «архивировать → скрыто из «Без архива» → видно во «В архиве» → «Вернуть» → снова в «Без архива»»; `?archived=` и `?tab=` в URL; карточки «Обзора» ведут на правильные вкладки; подтверждения старта/завершения/массового повтора (при `window.confirm=false` мутация не уходит — проверено перехватом `fetch`, `postSent=false`); серверный лимит 500 и `remaining`; follow-up создаётся при `RUNNING`/`FINISHED`, материализуется только после `FINISHED` родителя и `runAt`; на «Сотрудниках» `includeSubgroups` по умолчанию, `isActive`, массовые группа/отдел/должность и **URL-синхронизация фильтров** (`search`, `groupId`, `isActive`, `includeSubgroups`).
- [x] CSV сотрудников проверен дважды: (1) изолированный API-прогон на временном клоне БД (`CREATE DATABASE hmf_uxtest TEMPLATE hmf`, временный процесс `dist/main.js` на порту 3099, после теста процесс остановлен и БД удалена) — экспорт с фильтром родительской группы включает подгруппу, `groupNames`, `isActive`, доп. поля; `includeSubgroups=false`; `syncGroups=false` дополняет, `syncGroups=true` заменяет точно, отсутствие колонки групп в CSV при `syncGroups=true` сохраняет группы, пустая ячейка очищает, невалидный `isActive` попадает в `skipped`/`errors` и не меняет запись; `archive`/`unarchive` идемпотентны; `/events/page` пагинация и дальний `offset`; односторонний `delta=0`. (2) В браузере UI кнопка «Экспорт CSV» перехвачена через `URL.createObjectURL` на `/employees?search=alekseeva79` — выгружен ровно 1 сотрудник с полным новым заголовком.
- [x] Backend: `npm run lint`, `npx tsc --noEmit -p tsconfig.json`, `npm run build` — чисто; unit `agent-build npm test` — **42 suites / 416 tests passed**.
- [x] Backend E2E на свежесозданной `hmf_e2e` (`prisma migrate deploy` выполнен дважды — идемпотентность): **37/37 сценариев** на реальном PostgreSQL 16, pg-boss, SMTP- и webhook-приёмниках (включая follow-up после завершения родителя, unarchive, расширенный CSV и `/events/page`).
- [x] Frontend: `oxlint` (0 ошибок, только прежние warnings), `tsc -b`, `npm run build` — зелёные. Screenshot-service `node --test` — 19/19.
- [x] `docs/openapi.json`: `info.version=1.4.2`, **145 путей**, `/unarchive` и `/events/page` присутствуют, параметры `export.csv` и multipart `@ApiBody` (`file`, `syncGroups`) для `import-csv` отражены; повторная генерация и генерация с CI-строкой `DATABASE_URL` дают побайтово идентичный файл (`cmp`); проверки публичных путей (`/warning/{token}` без `/api`, нет `/api/health`) проходят; `git diff` в CI чист.
- [x] Версия `1.4.2` согласована во `VERSION`, `CHANGELOG.md` (`## [1.4.2] — 2026-12-23`) и `package.json` + lock трёх пакетов.
- [x] `scripts/ci/private_data_scan.sh`, `scripts/check_wiki.py` (24 публичные страницы + README + `_meta`), `bash -n` всех `scripts/**/*.sh`, `tests/scripts/test_prereqlib.sh` — зелёные.
- [x] `npm audit --omit=dev --audit-level=high` (повторно перед PR на 23.12.2026): backend — **0 high / 0 critical** (46 moderate), frontend — **0** (0 moderate/high).

## 2. Живой UI (dev на `hmf_shots`, Chromium / `agent-browser`)

- [x] Dev backend и frontend обслуживают код 1.4.2 на `hmf_shots` (образы/слои на overlay2 собирались медленно из-за `chown -R` — 249 с; `dist` собран на хосте через `agent-build` и залит `docker cp` в работающие dev-контейнеры, backend перезапущен, `/health` `{"status":"ok"}`; отдельная чистая сборка всех трёх Dockerfile образов проверена CI `docker-build` и `release.yml`).
- [x] Полный проход под `ADMIN` на **1440×900, 1366×768, 1600×1000, 1920×1080 и 390×844**: проверены стадии, цвета и легенда доната (сумма стадий кампании 28+20+7+0+42+23 = 120 `stagesTotal`), строка полных счётчиков, охват без двойного процента, карта и `title` маркеров, пагинация «Событий кампании» (`Показаны 1–20 из …` → `21–40`), фильтр типа, «Показать всех в списке участников» (`aria-pressed="true"` и прокрутка с `scroll-mt-6`), сворачивание/разворачивание доставки и история попыток, авто-раскрытие доставки при ошибках, сводка действий после кампании read-only на `RUNNING`, диалог/inline-блок follow-up на `RUNNING` (текст ожидания `FINISHED`), CSV/массовые действия/импорт на «Сотрудниках», карточка сотрудника («Обучение открыто», бейджи ручного статуса), методика «Как считается». Все основные маршруты на 390 px имеют `scrollWidth <= innerWidth`; ошибок консоли — **0**.
- [x] Все **17 снимков** в `wiki/images/` пересняты на `hmf_shots` на коде 1.4.2 и **каждый просмотрен визуально** (первичные кадры `audit-log` с пустой загрузкой чанка, `wizard-review` на шаге 1 и `template-preview` без отрисованного предпросмотра пересняты правильно и перепроверены). Сохранены lossless (`PIL optimize=True`) с побайтовым совпадением пикселей. Случайно созданное при проверке правило follow-up отменено через UI и удалено из `hmf_shots` (таблица возвращена к 0 строкам, как до проверки).
- [x] Ограничения проверки: полный визуальный проход всех экранов в v1.4.2 выполнен под `ADMIN`; поведение `VIEWER`/`OPERATOR`/`AUDITOR` подтверждено RBAC unit/e2e и правами на сервере (в v1.4.2 гейтинг настроек не менялся — он проверен в v1.4.1). Реальные внешние SMTP, IdP/OIDC и LDAP/AD серверы в UX-проходе не подключались (SMTP/вебхуки проверены локальными приёмниками в e2e).

## 3. Выпуск, стенд и публичная Wiki (выполнено 23.12.2026)

- [x] PR [#9](https://github.com/calleograph/howmuchisthefish/pull/9) `feat/ux-v1.4.2` → `main` смержен после зелёного CI **15/15** (run `ci.yml` `51400960705` и `clean-os.yml` `51400960768`: 10 задач `ci.yml` + 4 матричных прогона `clean-os.yml` + GitGuardian; включая `npm audit` high/critical, `private-data-scan`, gitleaks, Docker-сборку всех трёх образов и проверку свежести `docs/openapi.json`). Merge-коммит `a49977ed34c39c5512b64ef169c0cc9792594b87` (релизный коммит кода `3b81832`), CI на `main` push (`51401633568`) — зелёный. Тег `v1.4.2` (аннотированный, на `a49977e`) запушен.
- [x] `release.yml` (run `51401661633`) — зелёный целиком (`ci-gate` → `build-and-push` → `github-release`). GitHub Release [`v1.4.2`](https://github.com/calleograph/howmuchisthefish/releases/tag/v1.4.2) создан автоматически из `CHANGELOG.md` (не draft, не prerelease, 15 601 символов тела); `releases/latest` ведёт на `v1.4.2`. Образы `ghcr.io/calleograph/howmuchisthefish-backend:1.4.2` (digest `sha256:abb143269abee3b532db09304db47c026afa3d69022b599bcf2da6c87ceb6095`) и `...-frontend:1.4.2` (digest `sha256:edbd43577fc0f4ce623409a674f6202673e8cd288adb57c539b65e348f610c9b`) опубликованы (и тег `latest`).
- [x] Стенд `192.168.1.107` обновлён до `1.4.2` (`VERSION` = `1.4.2`, merge-коммит `a49977e`):
  - Бэкапы до и после: `backups/pre-v1.4.2.tar.gz.enc` (version 1.4.1 в манифесте) и `backups/post-v1.4.2.tar.gz.enc` — `verify-backup.sh` прошёл («Архив корректен», дамп `sap` 16.15, 49 таблиц).
  - Локальный untracked `deployment/compose.demo-lan.yml` сохранён нетронутым (порты `0.0.0.0:8080` и `3000` не сбились); `sap-postgres-1` не пересоздавался (`Up 6 weeks (healthy)`).
  - Штатная сборка `docker compose ... build` на стенде оборвалась на сетевой ошибке `npm ci` (`ECONNRESET` к npm registry через 123 с — не связана с кодом; frontend и screenshot-service успели пересобраться). Стенд обновлён на **готовые релизные образы GHCR `1.4.2`** (скачаны по HTTPS, назначены тегами `howmuchisthefish-backend:local` и `howmuchisthefish-frontend:local`, `up -d --no-build`); `screenshot-service` поднят на свежесобранном образе с версией `package.json` `1.4.2`. Без пересборки `node_modules` на стенде использован детерминированный релизный артефакт CI.
  - Обязательный явный `docker exec -w /app sap-backend-1 npx prisma migrate deploy` выполнен: «No pending migrations to apply», в `_prisma_migrations` 12 успешных миграций (новых миграций в 1.4.2 нет).
  - Все 3 контейнера приложения и postgres `healthy`; `/health` = 200 (`app`/`database`/`queue` ok) на `127.0.0.1:3000` и снаружи по `http://192.168.1.107:3000/health`; фронтенд отдаёт бандл `assets/index-DODLKOmq.js` (совпадает с проверенным dev-бандлом); в образе backend `package.json` `version: 1.4.2`, в скомпилированном `campaigns.controller.js` присутствует `unarchive`.
  - Помощник обновлений: `howmuchisthefish-updater.timer` `active`, helper `available: true` (пульс 5 с); после `check_update.sh` `installedVersion` = `1.4.2`, `currentVersion` = `1.4.2`, `latestVersion` = `1.4.2` («Текущая версия: 1.4.2, последняя доступная: 1.4.2»).
  - Read-only браузерный smoke на стенде снаружи по `http://192.168.1.107:8080` (логин `admin@example.local`, API login 200): на «Обзоре» при 0 писем за период штатно показано пустое состояние «Нет данных для диаграммы» и строка полных счётчиков (`warningViewed=1`, `courseViewed=0`); список «Кампании» показывает фильтр «Без архива» и 4 строки на 1440 без переполнения; карточка кампании показывает все 6 новых подписей колец; на 390 px `scrollWidth == innerWidth == 390`; ошибок консоли — **0**.
- [x] Публичная GitHub Wiki опубликована (`./scripts/publish-wiki.sh --yes` из чистого `main` на `a49977e` → ветка `master` `.wiki.git`, коммит `075581738aa19b21214912ac85bdfb8c01e936a6`):
  - Все **24** публичные страницы отдают без авторизации HTTP 200 с `.markdown-body` и без формы редактора (`wiki_page[content]` отсутствует); `_meta/` не копировался.
  - Все **17** PNG по прямым HTTPS-ссылкам `https://raw.githubusercontent.com/wiki/calleograph/howmuchisthefish/images/<имя>.png` вернули HTTP 200, сигнатуру `\x89PNG` и **байт-в-байт точный размер** с `wiki/images/`.
  - В браузере без входа в GitHub: 1440×900 — Home («Pages 24», `overview.png` `naturalWidth=1600`, `scrollWidth == innerWidth == 1440`, заголовка-`<h1>` внутри `.markdown-body` нет), «Аналитика и отчеты» (снимки 1920 и 1600 загружены, на странице есть «Открыли обучение»), «Обновление и откат» (видны новый раздел «Переход с 1.4.1 на 1.4.2» и `git checkout v1.4.2`); 390×844 — Home и «Аналитика и отчеты» без горизонтального переполнения (`scrollWidth == innerWidth == 390`). Ошибок консоли — **0**. Скриншоты публичных страниц 1440 и 390 px просмотрены визуально.
  - README ветки `main` на GitHub отображает `1.4.2` и все 3 встроенные картинки (`overview.png`, `template-preview.png`, `campaign-card.png` — все `naturalWidth=1600`).

---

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
