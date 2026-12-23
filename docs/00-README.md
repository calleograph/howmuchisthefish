# Документация HowMuchIsTheFish

Оглавление и статус документов (обновлено 23.12.2026). Актуальная версия продукта в `VERSION`/`package.json` — **1.4.2** (полный UX-патч администратора: шесть стадий доната с «Сообщили о фишинге» и честная подпись «Открыли обучение», уникальные цели в кольцах, таблицы и журнал событий без обрезаний на 1440 px, архив кампаний с возвратом, круговой CSV сотрудников с группами и `isActive`, подтверждение массовых и автоматических действий; включает исправления 1.4.1 — показатели «Обзора» и срезов групп, гейтинг вкладок настроек по правам, закрытие high-advisories `domutils` и `parse5`, переработанные руководства и Wiki со снимками интерфейса).

- **Точка входа для пользователей и администраторов:** [README.md](../README.md) и [GitHub Wiki](https://github.com/calleograph/howmuchisthefish/wiki). Исходники Wiki хранятся в репозитории в каталоге `../wiki/` (24 публичные страницы, 17 снимков интерфейса версии 1.4.2 в `../wiki/images/`, редакционный стандарт и метаданные — в `../wiki/_meta/`), публикуются скриптом `./scripts/publish-wiki.sh` с проверкой `./scripts/check_wiki.py`.
- **Журнал изменений:** [CHANGELOG.md](../CHANGELOG.md) (разделы `[1.4.2]`, `[1.4.1]` и `[1.4.0]`).
- **История релизов:** v1.4.0 — `V1.4_SELF_ANALYSIS.md`, `V1.4_LOG.md`, `V1.4_FINAL_REPORT.md`; v1.3 — `V1.3_UX_AUDIT.md`, `V1.3_LOG.md`, `V1.3_FINAL_REPORT.md`; v1.2 — `V1.2_LOG.md`, `V1.2_FINAL_REPORT.md`. Документы внутренних циклов v1.1–v1.4.0 ниже сохранены как исторический архив — при расхождении формулировок ориентируйтесь на раздел «Эксплуатационная документация» (актуализирована под 1.4.2), Wiki и `CHANGELOG.md`.

## Основные документы

| Документ | Содержание | Статус |
|---|---|---|
| [requirements.md](requirements.md) | Реестр функций продукта (приоритеты must/should/could/drop), статусы v1.2 и коллизии ID | ⚠️ исторический реестр v1.2 |
| [feature-matrix.md](feature-matrix.md) | Матрица «функция → статус → решение», улучшения v1.1/v1.2 | ✅ актуален |
| [deviations.md](deviations.md) | Осознанные отклонения D-01…D-36, решения v1.2, объединение D-24→D-19 | ✅ актуален |
| [architecture.md](architecture.md) | Архитектура (C4-диаграммы Mermaid), модули и потоки v1.1–v1.2, безопасность, деплой | ✅ актуален |
| [domain-model.md](domain-model.md) | Сущности, поля, связи, enum'ы, инварианты, ER-диаграмма | ✅ актуален |
| [current-state.md](current-state.md) | Исторический аудит исходного состояния v0.4.0 | ⚠️ исторический |
| [roadmap.md](roadmap.md) | Этапы P0–P3 и статусы | ✅ актуален (v1.1; v1.2 — `V1.2_LOG.md`) |
| [migration-plan.md](migration-plan.md) | Перенос данных из legacy и отказ от legacy-mailserver | ✅ актуален |
| [completeness-audit.md](completeness-audit.md) / [improvement-plan.md](improvement-plan.md) | Ревизия полноты v1.1 (историческая) + актуализация v1.2; план улучшений | ⚠️ исторические с пометкой v1.2 |
| [IMPROVEMENT_LOG.md](IMPROVEMENT_LOG.md) | Журнал работ и проверок v1.1.0 | ⚠️ исторический |
| [open-questions.md](open-questions.md) | Открытые вопросы владельцу Q-01…Q-10 (Q-02 закрыт; новый Q-10 — клонирование/бренды) | ✅ актуален |
| [risk-register.md](risk-register.md) | Риски и митигации (R-01…R-34; R-31 обновлён в v1.4) | ✅ актуален (остаточные риски — `V1.4_LOG.md`) |
| [finalization-plan.md](finalization-plan.md) / [FINALIZATION_LOG.md](FINALIZATION_LOG.md) | План и журнал финализации v1.0 (исторический; живой restore в §3.5) | ⚠️ исторический |
| [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) | Чек-лист выпуска v1.4.2 (актуальный); v1.4.1/v1.4.0/v1.3/v1.2/v1.0 — история | ✅ актуален (v1.4.2) |
| [V1.2_FINAL_REPORT.md](V1.2_FINAL_REPORT.md) | Итоговый отчёт v1.2: результаты проверок, нагрузка, релиз, стенд | ✅ актуален |
| [FINAL_REPORT.md](FINAL_REPORT.md) | Отчёт финализации v1.0 | ⚠️ исторический |
| [RECON_APPLICATION_LOG.md](RECON_APPLICATION_LOG.md) | Журнал применения разведки: этапы, решения, коммиты | ⚠️ исторический |
| [openapi.json](openapi.json) | OpenAPI-спецификация (генерируется `npm run openapi`; публичный `/warning/{token}` вне `/api`) | ✅ актуален |
| [adr/](adr/) | ADR-0001…0024 (+ ADR-0016…0024 по v1.2) | ✅ актуальны |

## Планирование v1.2

| Документ | Содержание | Статус |
|---|---|---|
| [V1.2_PROPOSAL.md](V1.2_PROPOSAL.md) | Предложение состава v1.2 (V12-01…V12-13) | ✅ актуален |
| [V1.2_ANALYSIS.md](V1.2_ANALYSIS.md) | Разбор аудита StopPhish → документация/план; вводный блок о коллизиях ID | ✅ актуален (исторический анализ) |
| [V1.2_OWNER_QUESTIONS.md](V1.2_OWNER_QUESTIONS.md) | Вопросы владельцу Q1–Q9, решения по умолчанию и итог v1.2 | ✅ актуален |
| [V1.2_EXECUTION_PLAN.md](V1.2_EXECUTION_PLAN.md) | План выполнения по этапам | ✅ актуален |
| [V1.2_LOG.md](V1.2_LOG.md) | Журнал выполнения v1.2 и результаты проверок | ✅ актуален |

## UX-релиз v1.3

| Документ | Содержание | Статус |
|---|---|---|
| [V1.3_UX_AUDIT.md](V1.3_UX_AUDIT.md) | UX-аудит от лица пользователя: 11 групп проблем и что исправлено | ✅ актуален |
| [V1.3_LOG.md](V1.3_LOG.md) | Журнал выполнения v1.3: контракты, проверки, живой браузер, ревью | ✅ актуален |
| [V1.3_FINAL_REPORT.md](V1.3_FINAL_REPORT.md) | Итоговый отчёт v1.3: выпуск, GHCR, стенд 192.168.1.107 | ✅ актуален |

## Самоанализ и релиз v1.4

| Документ | Содержание | Статус |
|---|---|---|
| [V1.4_SELF_ANALYSIS.md](V1.4_SELF_ANALYSIS.md) | Независимый самоанализ (3 разбора + нагрузочный baseline), объём v1.4 и результаты после | ✅ актуален |
| [V1.4_LOG.md](V1.4_LOG.md) | Журнал v1.4: исполнители, независимая проверка, ревью, исправления, выпуск, стенд | ✅ актуален |
| [V1.4_FINAL_REPORT.md](V1.4_FINAL_REPORT.md) | Итоговый отчёт v1.4: проверки, нагрузка, PR/Release/GHCR, стенд 192.168.1.107 | ✅ актуален |

## Эксплуатационная документация (актуализирована под v1.4.1–1.4.2)

Эти руководства переработаны под линейку 1.4.x и актуализированы под 1.4.2, сверены с кодом и названиями элементов интерфейса, с правами ролей и скриптами:

| Документ | Содержание | Статус |
|---|---|---|
| [INSTALL.md](INSTALL.md) | Установка на чистый сервер: подготовка, `.env`, этапы `install.sh`, `TLS_MODE` (`caddy`/`external`), reverse-proxy, OIDC, `install.sh --dry-run` | ✅ переработан в v1.4.1 |
| [SYSTEM_REQUIREMENTS.md](SYSTEM_REQUIREMENTS.md) | Минимальные и рекомендуемые CPU/RAM/диск для пилота и рабочего контура, требования к SMTP, БД и сети | ✅ переработан в v1.4.1 |
| [UPDATE.md](UPDATE.md) | Обновление из интерфейса через root-helper и вручную, этапы и автооткат (`apply_update.sh`), миграции `prisma migrate deploy`, откат | ✅ переработан в v1.4.1 |
| [BACKUP_RESTORE.md](BACKUP_RESTORE.md) | Шифрованные бэкапы, ключ `/var/lib/howmuchisthefish/backup.key`, `verify-backup.sh`, `restore.sh` (включая флаг `--keep-env` с v1.4.1), безопасный restore-drill и RPO/RTO | ✅ переработан в v1.4.1, drill проверен живым прогоном |
| [ADMIN_GUIDE.md](ADMIN_GUIDE.md) | Руководство администратора: роли и права (4 роли), настройки и скрытие вкладок по правам, SMTP, доставка и сверка, интеграции, обновление | ✅ переработан в v1.4.1 |
| [USER_GUIDE.md](USER_GUIDE.md) | Руководство оператора/сотрудника: сотрудники и группы, шаблоны и страницы, мастер кампании, события, аналитика, публичный путь сотрудника | ✅ переработан в v1.4.1 |
| [SECURITY.md](SECURITY.md) | Модель угроз и защита: RBAC, сессии, TOTP/OIDC (включая различие MFA при SSO), ключи `APP_MASTER_KEY`/`CREDENTIAL_ENCRYPTION_KEY`, формы, скрапер, зависимости (0 high/critical на 23.12.2026, 46 moderate) | ✅ обновлён в v1.4.1 |
| [OPERATIONS.md](OPERATIONS.md) | Эксплуатационный runbook: мониторинг `/health` и `/metrics`, бэкапы/offsite/restore-drill с `--keep-env`, инциденты (429, SMTP, OIDC, помощник обновлений), ротация секретов (D-22), GeoIP | ✅ обновлён в v1.4.1 |
| [CONFIGURATION.md](CONFIGURATION.md) | Справочник переменных окружения (`deployment/.env.example`), CORS, OIDC, `CREDENTIAL_ENCRYPTION_KEY`, `INTEGRATIONS_ALLOWED_HOSTS`, `METRICS_TOKEN` | ✅ актуален (см. также Wiki «Конфигурация и эксплуатация») |
| [SMTP_SETUP.md](SMTP_SETUP.md) | Подключение SMTP-профилей, порты/TLS (`secure`, STARTTLS `requireTLS`), лимиты и повторы | ✅ актуален (см. также Wiki «SMTP и доставка писем») |
| [openapi.json](openapi.json) | OpenAPI-спецификация версии `1.4.3` (146 путей; генерируется `npm run openapi` в `backend/`); публичные `/lp`, `/warning`, `/q`, `/t` вне префикса `/api` | ✅ сгенерирован из v1.4.3 |

## Архив (устаревшие документы)

Перенесены в [archive/](archive/), чтобы не путать с актуальными:

- [archive/ARCHITECTURE.md](archive/ARCHITECTURE.md) — историческая архитектура v0.3–0.4 (без SAML, старые очереди);
- [archive/FEATURE_MATRIX.md](archive/FEATURE_MATRIX.md) — историческая матрица v0.3.0;
- [archive/FUNCTIONAL_GAP_MATRIX.md](archive/FUNCTIONAL_GAP_MATRIX.md) — исторический аудит v0.4;
- [TESTING_REPORT.md](TESTING_REPORT.md) — исторический снимок проверок 09.11.2026 (см. актуальные `FINALIZATION_LOG.md §3.5`, `V1.2_LOG.md`).

## Корневые файлы

- [README.md](../README.md) — обзор и быстрый старт
- [CHANGELOG.md](../CHANGELOG.md) — история версий
- [VERSION](../VERSION) — текущая версия (`1.4.2`)
- [PROJECT.md](../PROJECT.md) / [HISTORY.md](../HISTORY.md) — исторические журналы предыдущих итераций (v0.3–0.4)
- [deviations.md](deviations.md) — осознанные отклонения D-01…D-36 и границы продукта

## Быстрые ссылки

- Локальный запуск: `docker compose up -d --build` в корне репозитория.
- Production: `./scripts/install.sh` (см. `INSTALL.md`).
- API: `/api/docs` (Swagger UI) и `docs/openapi.json`.
- Тесты: `cd backend && npm test`, `npm run test:e2e` (нужен PostgreSQL), `cd frontend && npm run build`, `cd screenshot-service && npm test`; актуальные на v1.4.3 результаты: unit 47 наборов / 469 тестов, e2e — 39 сценариев.
