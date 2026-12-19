# Осознанные отклонения от StopPhish

Каждое отклонение имеет обоснование и ссылку на источники разведки. Реестр требований — `requirements.md`.

| # | StopPhish | HowMuchIsTheFish | Обоснование |
|---|---|---|---|
| D-01 | Роли `super/admin/observer/lms_admin/student`; область видимости `admin` по руководимым группам и созданным кампаниям | Роли `ADMIN/OPERATOR/VIEWER/AUDITOR`; плоская модель без групповой области видимости | В StopPhish scoping размазан по хукам и не тестировался под другими ролями (`[10 S-13]`, `[11 G-01]`). В v1 — простая и проверяемая матрица прав на действия; scoping по группам — v1.1. `lms_admin/student` не нужны без LMS |
| D-02 | Встроенный legacy-mailserver (Postfix/Dovecot/Roundcube/PostfixAdmin, Ubuntu 14.04) | Нет; только внешний SMTP; Mailpit в dev | EOL-стек, критические риски `[10 S-05, S-21]`, `[11 G-15]` |
| D-03 | SAML 2.0 SP | Не реализован в v1; реализован OIDC (Authorization Code + PKCE) | Задание требует «SAML/OIDC — хотя бы один провайдер»; OIDC проще и покрывает корпоративные IdP (Keycloak/Entra ID/Google Workspace). SAML — v1.1 `[11 G-03, G-27]` |
| D-04 | Лицензия, тарифы, пакеты модулей, реестр `get.stopphish.ru`, data-пакеты, capabilities | Нет; открытый продукт, настройки и feature flags | Вендор-лок, телеметрия, чужие бренды в пакетах `[08 §6]`, `[10 S-19, S-23]`, `[11 G-17, G-26]` |
| D-05 | Playbooks (5 пресетов, 38-колоночная `playbook_themes`), LMS/SCORM/iSpring/Эквио, надстройки Outlook/Thunderbird/Р7, Яндекс 360, pivot/risk_explanation | Нет | Не установлены, кода нет, выключены лицензией `[11 G-07–G-10]`; v1 заменяет основные учебные сценарии |
| D-06 | «Квантовые курсы» — HTML ~418 КБ на строку, публичная страница с рендером письма | `TrainingCourse` (4 типа: LINK/ATTACHMENT/ARCHIVE/CREDENTIAL), компактный HTML, `/q/:token`, событие `COURSE_VIEWED` | Убрать дублирование 418 КБ и тяжёлую страницу `[11 G-29]`, `[10 S-25]`; сохранить обучающий эффект после клика/сабмита |
| D-07 | Хостинг: сайты + маршруты `domain+path_prefix` + ZIP-архивы + антибот по UA/токену | `LandingPage` + `Domain` (один домен на страницу); HTML/скрапинг/редактор; без ZIP и маршрутов | Упрощение v1; в StopPhish маршруты дублировали сайты, а `getPublicUrl` был недоделан `[04 §1.4]`; ZIP — v1.1. Доступ к странице только по подписанному токену, UA-фильтр сам по себе слабый |
| D-08 | Трекер: неподписанные `sfuid/sfcid`, запись до проверки HMAC, fail-open лимиты, submit-token отключён | Подписанные HMAC-токены `t1.<token>.<sig>`, `/t/redirect` с проверкой до записи, дедупликация, одноразовый submit nonce, rate limit per token | Прямые требования `[10 S-07, S-08]`, `[12 §4]` |
| D-09 | Захват паролей: шифрование AES-256-GCM, но расшифровка всем админам/наблюдателям и в экспорте, бессрочное хранение | Opt-in за страницу; AES-256-GCM отдельным ключом; `valueHash` = HMAC-SHA256; раскрытие только с правом `secrets:reveal` (ADMIN) + аудит; экспорт значений исключён; retention 30 дней | `[10 S-04, S-16]`, `[11 G-22]`; по умолчанию значения вообще не покидают браузер |
| D-10 | Аудит: `log_records` + файлы `audit/*.log` без ротации | Единая таблица `audit_logs` + pino + retention; просмотр ADMIN/AUDITOR, экспорт CSV | Проще, ротация и TTL `[10 S-11, S-16]` |
| D-11 | Доставка: 5 таблиц (`dispatches`, `attempts`, `reconciliations`, `retry_requests`, `idempotency`), два конвейера v0/v1, окна по дням | `EmailDispatch` + pg-boss retry/backoff + ручной retry failed/uncertain; rate limit на кампанию; окна по дням — v1.1 | Убрать двойной конвейер `[10 §3]`; сохранить durable-свойства (статус на получателя, идемпотентность, ретраи) |
| D-12 | Follow-up создаёт только черновик вручную | `FollowUpRule` с задержкой, автоматическим запуском и цепочками | Автоматизация «цепочек писем, условий, расписания» из задания |
| D-13 | Post-actions: назначение курса LMS | `redirect`, `training`, `blocklist`, `tag` | Нет LMS; закрывает «редирект, обучение, блокировка, тег» из задания |
| D-14 | Сброс пароля возвращает новый пароль в ответе API | Одноразовая ссылка сброса (хэш токена, TTL 1 ч), пароль задаёт сам пользователь | `[10 S-14]` |
| D-15 | JWT в `localStorage`, access 24 ч, refresh-cookie с grace | Access 15 мин в памяти SPA, refresh-cookie HttpOnly, ротация, reuse-detection | `[10 S-15]` |
| D-16 | Уведомления/интеграции: NATS, Kubernetes API + cert-manager, внешний openresty | pg-boss на PostgreSQL, Caddy on-demand TLS (ask-эндпоинт), без Kubernetes API | Убрать избыточность и cluster-admin `[10 S-02, S-12]`, `[12 §3]` |
| D-17 | Импорт: CSV/XLSX, REST `syncTree`, LDAP/OData-модули | CSV + LDAP + OData-источники с журналом запусков; `syncTree` — v1.1 | Закрывает «CSV/LDAP/OData, синхронизация» из задания без отдельного REST-контракта |
| D-18 | Fingerprint браузера | Нет | PII-риск, не обязателен для воронки |
| D-19 | Вложения-шаблоны (docx/pdf/lnk), ZIP с паролем, `{{dmy}}`/`{{mdy}}` | Отложено в v1.1 | Не входит в обязательный минимум задания; снижает поверхность атаки |
| D-20 | WYSIWYG (TipTap/Monaco) | HTML/MJML-редактор с preview и граббером | `[11 G-28]`; меньше бандл |
| D-21 | Отдельный экран «Модули/Пакеты/Лицензия» | Нет; «Настройки» (система, SMTP, интеграции, обслуживание, обновление) | См. D-04 |
| D-22 | PostgreSQL/Redis/NATS без аутентификации; секреты в ConfigMap | PostgreSQL только во внутренней сети compose, секреты в env/Secret, шифрование в БД | `[10 S-01, S-12]` |
