# Документация HowMuchIsTheFish v1.4

Оглавление и статус документов (обновлено 22.12.2026). Версия продукта в `VERSION`/`package.json` — 1.4.0 (самоанализ, данные, скорость и чистота UI); фактические изменения и проверки — `V1.4_SELF_ANALYSIS.md`, `V1.4_LOG.md`, `V1.4_FINAL_REPORT.md`; история v1.3 — `V1.3_UX_AUDIT.md`, `V1.3_LOG.md`, `V1.3_FINAL_REPORT.md`; v1.2 — `V1.2_LOG.md`, `V1.2_FINAL_REPORT.md`.

## Основные документы

| Документ | Содержание | Статус |
|---|---|---|
| [requirements.md](requirements.md) | Реестр функций legacy-продукта (приоритеты must/should/could/drop), статусы v1.2 и коллизии ID | ✅ актуален |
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
| [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) | Чек-лист выпуска v1.4.0 (актуальный); v1.3/v1.2/v1.0 — история | ✅ актуален (v1.4) |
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

## Эксплуатационная документация

| Документ | Статус |
|---|---|
| [OPERATIONS.md](OPERATIONS.md) | ✅ эксплуатация v1.2: обновление, бэкапы/RPO/RTO/restore-drill/offsite, мониторинг/health 503, инциденты, секреты/ротация, OIDC/SMTP-TLS, GeoIP-база, предупреждение/уведомления, масштабирование и HA |
| [INSTALL.md](INSTALL.md) | ✅ обновлён под v1.2 (`install.sh`, этапы `backup`/secrets, `/warning/*` в прокси, OIDC/Dex, SMTP-TLS, настройки курса/предупреждения) |
| [SECURITY.md](SECURITY.md) | ✅ обновлён под v1.2 (доступ `/lp` по токену, скрапер, SSRF/CSV, health/бэкапы) |
| [CONFIGURATION.md](CONFIGURATION.md) | ✅ актуален для v1.2 (переменные, CORS same-origin, OIDC без SAML, опциональный `CREDENTIAL_ENCRYPTION_KEY`, `INTEGRATIONS_ALLOWED_HOSTS`, `SCREENSHOT_INTERNAL_TOKEN`, бэкапы) |
| [ADMIN_GUIDE.md](ADMIN_GUIDE.md), [USER_GUIDE.md](USER_GUIDE.md) | ⚠️ частично устарели (интерфейс v1.0–v1.2 расширен: пользователи, аудит, интеграции, безопасность, доставка, сотрудники) |
| [BACKUP_RESTORE.md](BACKUP_RESTORE.md), [UPDATE.md](UPDATE.md), [SMTP_SETUP.md](SMTP_SETUP.md), [SYSTEM_REQUIREMENTS.md](SYSTEM_REQUIREMENTS.md) | ⚠️ в основном актуальны; скрипты backup/restore/update синхронизированы в v1.0/v1.2 |

## Архив (устаревшие документы)

Перенесены в [archive/](archive/), чтобы не путать с актуальными:

- [archive/ARCHITECTURE.md](archive/ARCHITECTURE.md) — историческая архитектура v0.3–0.4 (без SAML, старые очереди);
- [archive/FEATURE_MATRIX.md](archive/FEATURE_MATRIX.md) — историческая матрица v0.3.0;
- [archive/FUNCTIONAL_GAP_MATRIX.md](archive/FUNCTIONAL_GAP_MATRIX.md) — исторический аудит v0.4;
- [TESTING_REPORT.md](TESTING_REPORT.md) — исторический снимок проверок 09.11.2026 (см. актуальные `FINALIZATION_LOG.md §3.5`, `V1.2_LOG.md`).

## Корневые файлы

- [README.md](../README.md) — обзор и быстрый старт
- [CHANGELOG.md](../CHANGELOG.md) — история версий
- [VERSION](../VERSION) — текущая версия (bump до 1.2.0 — V12-13)
- [PROJECT.md](../PROJECT.md) / [HISTORY.md](../HISTORY.md) — исторические журналы предыдущих итераций (v0.3–0.4)
- [deviations.md](deviations.md) — что и почему не перенесено из StopPhish

## Быстрые ссылки

- Локальный запуск: `docker compose up -d --build` в корне репозитория.
- Production: `./scripts/install.sh` (см. `INSTALL.md`).
- API: `/api/docs` (Swagger UI) и `docs/openapi.json`.
- Тесты: `cd backend && npm test`, `npm run test:e2e` (нужен PostgreSQL), `cd frontend && npm run build`, `cd screenshot-service && npm test`; результаты прогонов v1.2 — `V1.2_LOG.md`.
