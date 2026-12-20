# Реестр требований: StopPhish → HowMuchIsTheFish

Документ составлен по пакету разведки `stopfish-recon/` (файлы `00`–`12`, артефакты и скриншоты). PII и секреты стенда не переносились. Приоритеты:

- **must** — обязательно в v1 (продукт без этого не заменяет StopPhish и не проходит приёмку).
- **should** — важно, реализуется в v1 при наличии ресурса или в v1.1; отклонение фиксируется в `deviations.md`.
- **could** — полезно, но не блокирует замену.
- **drop** — осознанный отказ (обоснование в колонке «Решение» и в `deviations.md`).

Источники обозначены как `[00]`…`[12]` — соответствующие MD-файлы разведки; `[10 S-NN]` — находки безопасности; `[11 G-NN]` — пробелы/вопросы.

> **Пространство ID и коллизии (V12-12).** ID в этом файле — **реестр требований** (`AUTH-01…`, `CMP-14`, `TRK-08` и т.д.), это не ID матрицы аудита `RECON_GAP_MATRIX.md`/`RECON_GAP_REPORT.md`. Номера частично совпадают, но означают другое; при ссылках из отчётов/матрицы используйте префикс «аудит:» (например, «аудит CMP-10» — тестовая отправка, «реестр CMP-10» — follow-up). Основные коллизии: **CMP-10** (реестр — follow-up; аудит — тестовая отправка), **CMP-14** (реестр — периодический повтор; аудит — теги кампании/справочник событий), **TRK-02/TRK-03** (реестр — подписанные токены/дедупликация; аудит — трекинг ссылок/клик), **TRK-08** (реестр — вебхуки; аудит — набор событий StopPhish), **ANL-02/ANL-03** (реестр — отчёты и метрики; аудит — срезы дашборда/показатели), **AUTH-08** (реестр — роли; аудит — внешние пользователи), **HOST-01** (смысл пересекается: страницы, но разные детали). В сомнительных местах указывайте «реестр …» или «аудит …».

## 1. Аутентификация, сессии, доступ

| ID | Функция StopPhish | Приоритет | Решение в HowMuchIsTheFish | Источник |
|---|---|---|---|---|
| AUTH-01 | Вход по email+паролю (bcrypt), единое сообщение об ошибке, блокировка перебора | must | Реализовано: bcrypt 12, throttle 5 неудач/5 мин по email и 50 по IP в PostgreSQL (`login_attempts`), аудит успеха/неудачи | [00 §5], [02 §2.1], [10 §2.3] |
| AUTH-02 | Access-JWT + refresh-сессии: ротация, reuse-detection, grace, отзыв при смене пароля/роли/TOTP, список сессий, logout/logout-all | must | Реализовать: access-JWT 15 мин в памяти SPA, refresh-cookie HttpOnly/SameSite=Lax, хэши в БД, ротация с детекцией повторного использования, отзыв сессий | [02 §2.2–2.3], [10 §2.6], [11 G-02] |
| AUTH-03 | TOTP (включение, QR, проверка при входе, сброс администратором) | must | Реализовать (RFC 6238); обязательность для привилегированных ролей — флаг `REQUIRE_MFA_FOR_ADMINS` (по умолчанию включён в production) | [02 §2.4], [11 G-03] |
| AUTH-04 | SAML 2.0 SP (подписанные assertions, возраст, IdP MFA) | should | Не входит в v1.x/v1.2 (DROP, ADR-0009, D-03; Q2 v1.2 подтвердил drop); требование «SAML/OIDC — хотя бы один провайдер» закрыто OIDC (проверен с живым IdP Dex). SAML — отдельный этап при IdP только с SAML | [02 §2.5], [08 §4.2], [11 G-03] |
| AUTH-05 | OIDC-вход | could (у StopPhish нет) | Реализовано: authorization code + PKCE через `openid-client`, state-cookie, JIT-создание пользователя с ролью по умолчанию; живая проверка с Dex (docker-compose.oidc.yml) | [11 G-27], [12 §2.1] |
| AUTH-06 | Сброс пароля администратором (в StopPhish возвращает пароль в ответе — S-14) | must | Переделать: одноразовая ссылка-токен (хэш в БД, TTL 1 ч), пароль не возвращается; самостоятельный сброс «Забыли пароль?» через SMTP | [02 §2.4], [10 S-14] |
| AUTH-07 | Смена пароля пользователем, политика пароля | must | Реализовать: смена пароля, мин. 10 символов, отзыв остальных сессий | [02 §2.4], [10 §2.3] |
| AUTH-08 | Роли: `super/admin/observer/lms_admin/student` | must | Заменить на `ADMIN`, `OPERATOR`, `VIEWER`, `AUDITOR`; матрица прав на уровне действий, deny-by-default | [02 §3], [10 S-03, S-13], [11 G-01] |
| AUTH-09 | Область видимости admin по руководимым группам | should | Drop в v1.x/v1.2 (D-01/D-25): плоская модель ролей + аудит; зафиксировано в `deviations.md` | [02 §3.2] |
| AUTH-10 | Внешние пользователи (`is_external`) | drop | В данных 0; внешние получатели не нужны для учебных кампаний сотрудников | [11 G-04] |
| AUTH-11 | `lms_admin`/`student` и realm `lms` | drop | Нет LMS в v1 | [11 G-07] |

## 2. Пользователи (администраторы), сотрудники, группы

| ID | Функция StopPhish | Приоритет | Решение | Источник |
|---|---|---|---|---|
| USR-01 | CRUD пользователей-администраторов с ролями | must | Реализовать модуль `users`: CRUD, роли, деактивация, сброс пароля/ссылка, сброс TOTP, защита от удаления себя и последнего ADMIN | [02 §4.1] |
| USR-02 | Сотрудники-цели: CRUD, пагинация, поиск, доп. поля (`attrs`), импорт CSV/XLSX, массовые операции, экспорт | must | Реализовано в API и UI (V12-04): создание/редактирование/деактивация/реактивация (`PATCH isActive`) с customFields, поиск, доп. поля, массовые операции, история (`EmployeeHistory`, `GET /employees/:id/history`), источник/даты в карточке, CSV-импорт (группы через `;`/`|`, доп. поля по типам с валидацией) и экспорт; hard DELETE не добавляется (деактивация); XLSX-импорт не поддерживается (D-26) | [02 §4.1], [07 §3] |
| USR-03 | Группы: дерево, транзитивное членство, CRUD, назначение сотрудников | must | Есть; оставить, добавить источники синхронизации | [02 §4.2], [07 §3] |
| USR-04 | Импорт/синхронизация из LDAP/AD | must | Реализовать источник LDAP (ldapts): настройка, тест, ручной запуск, журнал запусков | [11 G-07], [08 §4.3] |
| USR-05 | Импорт/синхронизация из OData v2/v4 | must | Реализовать OData-источник (JSON feed по URL, маппинг полей, пагинация `@odata.nextLink`) | [11 G-07], [08 §4.3] |
| USR-06 | REST `syncTree` (add/replace), журнал изменений синхронизации, экспорт журнала | should | Реализовано: LDAP/OData и REST `POST /sync-sources/tree` (add/replace, лимиты 5000/2000/50000, журнал `SyncRun`) — ADR-0011 | [02 §4.1], [07 §3] |
| USR-07 | Руководитель группы как область видимости | drop (в v1) | См. AUTH-09 | [02 §3.2] |
| USR-08 | Чёрный список получателей (глобальный, по email/пользователю) | must | Реализовать `BlocklistEntry` + CRUD + исключение из аудитории и перед отправкой | [03 §5.2], [05 §4.7] |

## 3. Кампании, аудитория, доставка

| ID | Функция StopPhish | Приоритет | Решение | Источник |
|---|---|---|---|---|
| CMP-01 | CRUD кампаний, статусы `drafted/scheduled/running/finished/archived`, FSM, пауза/возобновление/завершение/архив/удаление | must | Есть FSM DRAFT/SCHEDULED/RUNNING/PAUSED/FINISHED/FAILED, архив, мягкое удаление и очередь при паузе/завершении; V12-03: редактирование `DRAFT` в UI, отмена расписания `POST /:id/draft` (`SCHEDULED→DRAFT`, аудит `campaign.drafted`), перенос даты, дублирование `POST /:id/duplicate` (`campaign.duplicated`) | [03 §2], [05 §4.5] |
| CMP-02 | Планировщик: автоматический запуск SCHEDULED по времени (cron ≤1 мин) | must | Реализовать `CampaignSchedulerService` (интервал 30 с + ручной тик для тестов) | [03 §2.2], [07 §8.3] |
| CMP-03 | Аудитория: группы (транзитивно), сотрудники, сегмент по прошлой кампании, случайная выборка, ограничение по доменам; исключения | must | Есть; добавить исключения сотрудников/групп, исключение чёрного списка | [03 §4], [07 §8.2] |
| CMP-04 | Расширенная аудитория `{mode, included/excluded}` с preview | should | Реализовано: `Campaign.audience` (include/exclude группы и сотрудники), `POST /campaigns/audience/preview`, пересборка целей при запуске, UI-вкладка мастера (ADR-0011) | [03 §4.1] |
| CMP-05 | Несколько SMTP-профилей на кампанию, циклический выбор, failover | should | Основной SMTP + failover на резервные на последней попытке; циклический выбор — осознанный drop (D-35); достаточно для v1.x | [03 §5.2] |
| CMP-06 | Пакетная отправка (размер пачки/интервал), окна по дням (`timeFrom..timeTo`) | must | Реализовано: `sendRateLimit`, `Campaign.sendWindow` (дни недели, время, часовой пояс IANA, перенос вне окна с учётом DST/выходных) — ADR-0011 | [03 §5.2], [12 §4] |
| CMP-07 | Durable-доставка: запись на кампания×получатель, попытки, статусы `pending/queued/sending/sent/skipped/failed/uncertain`, ретраи, ручной retry | must | Реализовано (V12-02): `EmailDispatch` (терминальные `SENT/SKIPPED/FAILED/UNCERTAIN` блокируют повторный запуск, фикс 4-й попытки), `EmailDispatchAttempt` (история попыток), `EmailDispatchRetryRequest` (`requestId`), pg-boss retry/backoff, sweeper зависших `SENDING→UNCERTAIN`, ручной и пакетный идемпотентный retry `FAILED/UNCERTAIN`, ручная сверка `sent` с комментарием/аудитом без дубля `EMAIL_SENT`, UI фильтра/поиска/пагинации/массового retry (ADR-0016, D-11) | [03 §5], [12 §4] |
| CMP-08 | Идемпотентность отправки (не дублировать `email_sent`) | must | Реализовать: проверка существующего `EMAIL_SENT` перед записью/повтором, skip уже отправленных | [03 §5.2], [12 §7] |
| CMP-09 | Тестовая отправка письма | must | Реализовано в API и UI (V12-03): `POST /api/campaigns/test/send` + кнопка в мастере/карточке, `campaignId?`, подстановка `landingPageUrl`/`reportPhishingUrl` с подписанным токеном и вложений, `@IsEmail`, throttle 10/мин, доменный аудит `campaign.test_mail_sent` | [07 §8] |
| CMP-10 | Follow-up: аудитории `compromised/non_openers/all`, `contentMode same/empty`, отложенный запуск | must | Реализовать `FollowUpRule` (условие, задержка, автоматический запуск планировщиком, цепочки) | [03 §4.3], [07 §8.3] |
| CMP-11 | Post-actions после клика/сабмита: редирект, обучение, блокировка, тег | must | Реализовано: `postActions` JSON `redirect`, `training`, `warning`, `blocklist`, `tag`; выполнение при клике/отправке формы; страница предупреждения `/warning/:token` (D-13, ADR-0014) | [03 §7.5], [12 §2.2] |
| CMP-12 | Playbooks (5 пресетов, темы, мастер) | drop (в v1) | Выключены лицензией, 0 данных; заменить нейтральными демо-шаблонами; библиотека сценариев — P3 | [03 §9], [11 G-08] |
| CMP-13 | Лицензия/тарифы/модули/пакеты данных/реестр `get.stopphish.ru` | drop | Вендор-лок и чужие бренды; продукт открытый и самодостаточный, feature flags — в настройках/конфиге | [08 §6], [11 G-17, G-26], [10 S-19, S-23] |
| CMP-14 | Периодический повтор кампании | drop | Не требуется для учебных кампаний v1 | [07 §8], [06 §5] |

## 4. Шаблоны писем, SMTP, трекинг, формы

| ID | Функция StopPhish | Приоритет | Решение | Источник |
|---|---|---|---|---|
| MAIL-01 | Шаблоны писем: тема, HTML/текст, персонализация, preview | must | Реализовано: MJML→HTML, переменные (включая тему), preview с тестовыми данными, вложения до 10 МБ (ADR-0011) | [02 §6], [03 §10.1] |
| MAIL-02 | Handlebars-переменные, даты `{{dmy}}`/`{{mdy}}`, `landingPageUrl`, `reportPhishingUrl`, вложения-шаблоны/ZIP с паролем | should | Базовые переменные + обычные вложения (подстановка переменных в имя файла). Шаблонизация содержимого docx/pdf/lnk/odt, ZIP с паролем и макросы дат не поддерживаются (D-19; прежний дубль D-24 объединён с D-19) | [02 §6.2], [03 §10.4] |
| SMTP-01 | SMTP-профили: CRUD, тест, маскирование пароля, шифрование пароля в БД | must | Есть (AES-256-GCM, `hasPassword`, TLS verify, `rejectUnauthorized:true`); TLS обязателен, `secure=false` только в dev (`SMTP_ALLOW_INSECURE=true`); отдельные TLS-флаги/self-signed не воспроизводятся (D-34) | [03 §10.2], [10 S-06] |
| SMTP-02 | Throttling на кампанию/провайдера | must | Реализовано: rate limit кампании + per-SMTP `SmtpConfig.maxPerMinute` (эффективная скорость = min; скользящее окно в worker) — ADR-0011 | [06 §5], [07 §8.4] |
| TRK-01 | Пиксель открытия 1×1, клик, отправка формы, жалоба «Сообщить о фишинге» | must | Есть; V12-01: HTML-ссылки писем `http(s)` переписываются на подписанный `/t/redirect` (исключения `/t/*`, `mailto:`, `tel:`, `#`, `cid:`, относительные), implicit `EMAIL_OPENED` при клике/форме (ADR-0017) | [03 §7], [00 §5] |
| TRK-02 | Подписанные трекинг-токены (HMAC), обязательная проверка на публичных маршрутах | must | Реализовано: `TrackingSigner` (`t1.<token>.<sig>`) на всех публичных маршрутах; V12-05: `/lp/:slug` отдаёт HTML только с валидным токеном цели, привязанной к странице кампании (иначе 404); ассеты `/lp/:slug/assets/*` и `/lp/:slug/*path` — по slug с проверкой Host (D-07, ADR-0019) | [10 S-07], [12 §4] |
| TRK-03 | Дедупликация событий (open/click) и защита от накрутки | must | Реализовано: первое событие типа на цель (open/click/course_viewed), окно 30 с для submit, rate limit по `campaign_events` в PostgreSQL (120/мин на токен) | [10 S-07], [12 §4] |
| TRK-04 | Захват форм: opt-in на страницу, AES-256-GCM отдельным ключом, маскирование по умолчанию, раскрытие только по праву + аудит | must | Есть (opt-in, отдельный ключ, reveal только ADMIN + AuditLog); добавить право `secrets:reveal`, `Cache-Control: no-store`, retention 30 дней, ключ `valueHash` через HMAC | [03 §7.4], [10 S-04, S-16], [11 G-22] |
| TRK-05 | Обязательный submit-token / защита от replay | must | Реализовано: HMAC-nonce (TTL 30 мин, одноразовый `jti` в БД); обязателен для `form_submitted` и `link_clicked` с публичной страницы; rate limit по событиям в БД | [10 S-08], [04 §1.2] |
| TRK-06 | Редирект по ссылкам с HMAC-подписью и запись только после проверки | must | Реализовано: `/t/redirect` (подписанный target, http/https, запись после проверки); используется письмами после переписывания ссылок (V12-01) | [10 S-07], [03 §7.1] |
| TRK-07 | Fingerprint браузера | could | Не в v1.0 (ADR-0010): избыточные ПДн, не обязателен для воронки | [03 §7.2] |
| TRK-08 | Внешняя шина событий / webhooks | must | Реализовать webhooks с HMAC-подписью и ретраями (pg-boss) | [11 G-27], [12 §3] |
| TRK-09 | Квантовые курсы: 4 типа, `/quantum` с разбором письма, default на тип | must | Реализовать упрощённо: `TrainingCourse` (4 типа), публичная страница `/q/:signedToken?course=...` с обучающим материалом и записью события `COURSE_VIEWED`; рендер письма — без 418 КБ HTML | [04 §3], [11 G-29] |

## 5. Хостинг, домены, TLS, скрапер

| ID | Функция StopPhish | Приоритет | Решение | Источник |
|---|---|---|---|---|
| HOST-01 | Учебные страницы: HTML, preview, публикация `/lp/:slug`, дублирование, архивирование | must | Реализовано: CSP sandbox и проверка Host; доступ `/lp/:slug` по подписанному токену (V12-05); дубль копирует все поля/домен/флаги/`sourceUrl`/скриншот и ассеты; архив/восстановление (`PATCH isArchived`), `replace-archive` (V12-06, ADR-0023); hard DELETE только неиспользуемых страниц (409, если есть кампании) | [04 §1], [10 S-22] |
| HOST-02 | Загрузка ZIP-архива сайта с валидацией | should | Реализовано: импорт/экспорт/replace ZIP (`POST /pages/import-archive`, `GET /pages/:id/export-archive`, `POST /pages/:id/replace-archive` со staging/backup/swap и откатом при ошибке), проверки zip-slip/расширений/лимитов (5/20 МБ, 300 файлов), раздача `/lp/:slug/*path` (ADR-0011, V12-06) | [04 §1.3] |
| HOST-03 | Скрапер/граббер URL (Chromium, локальные ассеты, перехват форм) | must | Есть (`screenshot-service /clone`): SSRF-пиннинг через локальный прокси (`safe-proxy.js`, DNS без кэша, соединение только с проверенным публичным IP), проверка TLS, лимиты размера/времени; **скрипты страницы не очищаются** — для реалистичности сохраняются, переписываются `src/href` на локальные ассеты, а изоляция при раздаче обеспечивается CSP `sandbox` (ADR-0006); формы перехватываются инжектируемым скриптом (opt-in захват). V12-07: обязательный `SCREENSHOT_INTERNAL_TOKEN` (fail-closed), лимиты ресурсов/сеть/`cap_drop`/`read_only`, `CHROMIUM_NO_SANDBOX` opt-in (ADR-0018) | [04 §2], [10 S-18] |
| HOST-04 | Домены: верификация владения (TXT), привязка к странице, TLS (ACME/Caddy on-demand или custom) | must | Есть: TXT-верификация, привязка к странице, `GET /internal/tls-ask`, Caddy on-demand TLS, проверка `Host` при раздаче; живой ACME на публичном домене не проверялся (UNK-04) | [04 §1.7], [07 §4] |
| HOST-05 | Маршруты `domain + path_prefix → сайт`, антибот | could | Упрощено: один домен на страницу (без отдельных маршрутов); антибот — только по подписанному токену/домену | [04 §1.4], [11 G-12] |

## 6. Аналитика, отчёты, журнал, настройки

| ID | Функция StopPhish | Приоритет | Решение | Источник |
|---|---|---|---|---|
| ANL-01 | Дашборд: динамика, группы, сотрудники, воронка, экспорт | must | Есть дашборд/графики/срезы/воронка/экспорт; V12-11: период `from/to` в `/api/analytics/overview` и `/api/reports/*`, серверные срезы `/api/reports/group-stats` и `/api/reports/user-stats` с rate/долей/Δ к равному предыдущему периоду, `sentSeries`/`responseTime`/`repeatOffenders`/`coverage`, методика «Как считается», `exportStats` (`GET /api/campaigns/export/stats`) за период | [03 §8], [06 §4] |
| ANL-02 | Отчёты по кампании/группе/сотруднику в CSV/XLSX/PDF, история отчётов | must | Реализовано: CSV/XLSX/PDF (10 разделов, PDFKit + DejaVu, история, аудит экспорта); период `from/to` в отчётах и CSV `campaigns` (V12-11); единый CSV formula guard и доменный аудит GET-экспортов (V12-09) | [07 §9], [12 §2.5], задание |
| ANL-03 | Response time, repeat offenders, coverage, training impact | could | Реализовано в v1.2 (V12-11): `responseTime` (медианы клика/жалобы), `repeatOffenders`, `coverage`, `sentSeries` в аналитике/периоде; training impact — только с LMS (drop) | [03 §8] |
| LOG-01 | Журнал/аудит: все действия пользователей, чтение только ADMIN/AUDITOR, экспорт, retention | must | Реализовано: глобальный аудит мутаций + входы/экспорт/раскрытия, `GET /audit-logs`, CSV-экспорт, автоочистка по retention; V12-10 расширил retention на `EmailDispatch`, файлы `ReportJob`, `LoginAttempt`, `EmployeeHistory`, `SyncRun` | [02 §8], [12 §2.5] |
| LOG-02 | Журнал прикладных событий (уровни, модули) | should | Заменён структурированными логами pino + аудитом | [02 §8] |
| SET-01 | Настройки: системные (брендинг, retention), SMTP, интеграции | must | Реализовать `/settings` (брендинг: название, цвет; retention дней; MFA-флаг), UI-вкладки | [02 §5], [06 §9] |
| SET-02 | Загрузка логотипа/фавикона, кастомный CSS, язык | could | Не входит в v1.x/v1.2 (D-29): название и основной цвет; логотип/фавикон/палитра — опция OPT-01 при запросе, CSS/i18n — v1.3 | [02 §5.2] |
| SET-03 | Бэкапы/мониторинг | must | Реализовано: `/metrics` (Prometheus), `/health` (HTTP 503 при degraded, проверка БД/очереди, V12-10), graceful shutdown (`stop_grace_period: 30s`), systemd-таймер автобэкапа + ключ `/var/lib/howmuchisthefish/backup.key`, `verify-backup.sh`, опциональный `BACKUP_OFFSITE_CMD`, runbook restore-drill, алерты описаны в `OPERATIONS.md` (V12-08) | [10 S-09, S-11], [11 G-16] |
| SET-04 | Обновление из UI (root-helper) | could | Есть в продукте; сохранить, закрыть права каталога обмена | [PROJECT.md] |

## 7. Интеграции и API

| ID | Функция | Приоритет | Решение | Источник |
|---|---|---|---|---|
| INT-01 | REST API `/api/v1` с OpenAPI | must | Реализовано: префикс `/api`, Swagger UI `/api/docs`, `docs/openapi.json` генерируется `npm run openapi`; публичные маршруты вне `/api` (включая `/warning/{token}`, `/lp`, `/t`, `/q`, `/health`, `/metrics`, `/internal/tls-ask`), скрипт экспорта и проверка в CI синхронизированы (V12-12) | [12 §3.1] |
| INT-02 | API-токены (machine-to-machine, scopes, отзыв, хэш) | must | Реализовать `ApiToken`: создание/список/отзыв, Bearer `hmf_...`, scopes | [11 G-27], задание |
| INT-03 | Вебхуки | must | Реализовано: `WebhookEndpoint`/`WebhookDelivery` + доставка через pg-boss с HMAC-подписью и ретраями; V12-09: SSRF-проверка URL при создании/обновлении и перед доставкой, `redirect: manual` с проверкой `Location` (до 4 хопов), allowlist `INTEGRATIONS_ALLOWED_HOSTS` | задание, [11 G-27] |
| INT-04 | Интеграция LDAP/AD, OData, OIDC, SMTP | must | См. USR-04, USR-05, AUTH-05, SMTP-01; OData URL и `@odata.nextLink` проходят SSRF-политику с allowlist `INTEGRATIONS_ALLOWED_HOSTS` (V12-09) | задание |
| INT-05 | LMS (WebTutor/iSpring/Эквио/SCORM), Яндекс 360, надстройки Outlook/Thunderbird/Р7, pivot | drop | Не установлены, кода нет, вендорские зависимости; v1 не включает | [11 G-07, G-09, G-10] |
| INT-06 | Legacy mailserver (Postfix/Dovecot/Roundcube/PostfixAdmin) | drop | EOL-стек (Ubuntu 14.04, PHP 5.5, MySQL 5.5), критические риски S-05/S-21; только внешний SMTP; для локальной разработки — Mailpit | [04 §4], [10 S-05, S-21], [11 G-15] |

## 8. Сводка отклонений (детали — `docs/deviations.md`)

1. Роли `super/admin/observer/lms_admin/student` → `ADMIN/OPERATOR/VIEWER/AUDITOR`; область видимости по руководимым группам не реализуется в v1.x (D-01/D-25).
2. Нет встроенного почтового сервера, лицензий, тарифов, реестра, data-пакетов, playbooks, LMS/SCORM/надстроек/Яндекс 360.
3. SAML не входит в v1.x/v1.2 (DROP, ADR-0009, D-03; OIDC реализован и проверен с Dex); LDAP/OData и REST `syncTree` реализованы как источники синхронизации сотрудников.
4. «Квантовые курсы» упрощены до встроенных обучающих страниц (`TrainingCourse`, 4 типа).
5. Реализованы в финализации v1.0: вложения писем, ZIP-архивы страниц, окна рассылки, расширенная аудитория с preview, `syncTree`, per-SMTP throttling, DB-backed throttle (ADR-0011). Не входят: fingerprint (ADR-0010), WYSIWYG (ADR-0010), ZIP с паролем и шаблонизация вложений (D-19; бывший дубль D-24).
6. Трекер: подписанные HMAC-токены, дедупликация, `/t/redirect`, одноразовый submit-token (вместо fail-open); V12-01: переписывание ссылок писем и implicit open.
7. Аудит: единая таблица `AuditLog` + экспорт; вместо доменных файлов и `log_records`.
8. Хранение перехваченных значений форм: opt-in за страницу, отдельный ключ, раскрытие только с правом `secrets:reveal` и аудитом, retention 30 дней по умолчанию.
9. V1.2 (D-31…D-36): внешние пользователи/шаблоны/заголовки, TLS-флаги, мультиSMTP-циклический выбор и события TRK-08 — осознанные drop/упрощения; hard DELETE сотрудников не добавляется, страницы удаляются только если не используются в кампаниях (иначе 409), архив/восстановление есть.


## 9. Улучшения v1.1 (сверх паритета со StopPhish)

| ID | Функция | Приоритет | Решение | Источник |
|---|---|---|---|---|
| GEO-01 | Геолокация событий по IP (страна, регион, город, координаты) offline | must (v1.1) | DB-IP Lite City `.mmdb` + `maxmind`, колонки `CampaignEvent.geo*`, `geoInternal` для приватных IP, graceful degradation (ADR-0012) | новое ТЗ v1.1; ADR-0012 |
| GEO-02 | Приватность IP/гео | must | Полный IP/координаты — только по `secrets:reveal`, иначе маска; агрегированные точки для карты; аудит экспорта timeline | новое ТЗ v1.1; `SECURITY.md §5a` |
| TRK-10 | Расширенная лента активности участника/сотрудника | must | `GET /campaigns/:id/participants/:targetId/timeline`, `GET /employees/:id/timeline`, экспорт JSON/CSV, UI `ParticipantTimelinePage` | новое ТЗ v1.1; ADR-0013 |
| TRK-11 | Ручной статус проверки введённых данных | must | `CampaignTarget.reviewStatus` (`UNREVIEWED/ACTIVE/INACTIVE`), `PATCH .../review` с аудитом; автопроверка паролей запрещена (D-27) | новое ТЗ v1.1; ADR-0013 |
| ANL-01 | Дашборды: круговые диаграммы, подразделения, города/страны, карта мира | must | `/api/analytics/overview`, `/api/analytics/campaigns/:id`, Recharts `DonutChart`, offline SVG `WorldMap`, TTL-кэш 30 с; PDF с диаграммами (ADR-0013) | новое ТЗ v1.1 |
| CNT-01 | Страница предупреждения после фишинга | must | `GET /warning/:token`, настраиваемые `warning_templates` + CRUD, CSP без скриптов, post-action `warning`, дефолт после `form_submitted` (ADR-0014) | новое ТЗ v1.1 |
| CNT-02 | URL курса обучения (глобально и на кампанию) | must | `training.courseUrl` + `Campaign.trainingCourseUrl`, подстановка в предупреждение и письмо; UI «Настройки → Курс и предупреждение» | новое ТЗ v1.1; ADR-0014 |
| NTF-01 | Пост-кампанийные письма «вы попали на фишинг» | must | Триггер на `FINISHED`, pg-boss очередь, SMTP TLS + throttling, шаблон `postCampaignNotification`, идемпотентность по `notifiedAt`, ручной запуск, `NOTIFICATION_SENT` + аудит (ADR-0015) | новое ТЗ v1.1 |
| NTF-02 | Настройки уведомлений на кампании | must | `postCampaignNotify`, `postCampaignAudience` (`SUBMITTED`/`CLICKED`), мастер и Post-actions | новое ТЗ v1.1 |

Осознанные отказы v1.1: автоматическая проверка активности паролей (D-27), шаблон письма на кампанию (D-28), кастомный CSS/логотип (D-29), внешние карт-API (D-30). Ревизия полноты и подтверждённые drop-ы — `completeness-audit.md`.

## 10. Улучшения v1.2 (сводно, V12-01…V12-11)

| Задача | Статус | Реализация / где |
|---|---|---|
| V12-01 | есть | Переписывание HTML-ссылок писем на подписанный `/t/redirect`; implicit `EMAIL_OPENED` при клике/форме (`link-rewriter.ts`, `events.service.ts`, ADR-0017) |
| V12-02 | есть | Durable-доставка: терминальные статусы, фикс 4-й попытки, `EmailDispatchAttempt`, `EmailDispatchRetryRequest`, sweeper `SENDING→UNCERTAIN`, ручная сверка `sent`, batch retry с `requestId`, UI доставок (ADR-0016, D-11) |
| V12-03 | есть | Редактирование `DRAFT` в UI, `POST /campaigns/:id/draft`, дублирование кампании, тестовая отправка UI/API с подстановкой ссылок/вложений, throttle и аудитом |
| V12-04 | есть | Ручной CRUD сотрудников в UI (create/edit/deactivate/reactivate), customFields, история/источник/даты в карточке; hard DELETE не добавляется |
| V12-05 | есть | `/lp/:slug` только с валидным подписанным токеном цели и привязкой к странице; ассеты по slug с проверкой Host (ADR-0019, D-07) |
| V12-06 | есть | Дубль страницы с ассетами, `replace-archive` с откатом/очисткой, архив/восстановление, hard DELETE только неиспользуемых (409) (ADR-0023) |
| V12-07 | есть | Скрапер: обязательный токен fail-closed, лимиты/изоляция контейнера, sandbox по умолчанию (`CHROMIUM_NO_SANDBOX` opt-in), аудит `clone.preview` URL/актора (ADR-0018) |
| V12-08 | есть | Автобэкап systemd-таймером, ключ `/var/lib/howmuchisthefish/backup.key`, `verify-backup.sh`, offsite-хук `BACKUP_OFFSITE_CMD`, runbook restore-drill |
| V12-09 | есть | SSRF-политика OData/вебхуков, единый CSV formula guard во всех экспортерах, доменный аудит GET-экспортов |
| V12-10 | есть | `enableShutdownHooks` + `stop_grace_period: 30s`, `/health` 503 при degraded (БД/очередь), retention `EmailDispatch`/`ReportJob`/`LoginAttempt`/`EmployeeHistory`/`SyncRun` |
| V12-11 | есть (v1.2) | Период `from/to` в аналитике/отчётах, серверные срезы `/api/reports/group-stats` и `/api/reports/user-stats`, rate/доля/Δ к равному предыдущему периоду, `sentSeries`/`responseTime`/`repeatOffenders`/`coverage`, методика «Как считается», `exportStats` (`GET /api/campaigns/export/stats`) за период |

Актуальные результаты прогонов и ограничения v1.2 — `docs/V1.2_LOG.md`; решения владельца — `docs/V1.2_OWNER_QUESTIONS.md`.
