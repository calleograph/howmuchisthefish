# Документация HowMuchIsTheFish v1.1.0

Оглавление и статус документов (обновлено 19.12.2026, v1.1.0, ветка `feat/geoip-dashboards-post-campaign`).

## Основные документы переработки

| Документ | Содержание | Статус |
|---|---|---|
| [requirements.md](requirements.md) | Реестр функций legacy-продукта с приоритетами must/should/could/drop и обоснованием | ✅ актуален |
| [domain-model.md](domain-model.md) | Сущности, поля, связи, enum'ы, инварианты, ER-диаграмма, сопоставление с legacy | ✅ актуален |
| [current-state.md](current-state.md) | Аудит исходного состояния v0.4.0: что было, что сломано, что исправлено | ✅ актуален |
| [feature-matrix.md](feature-matrix.md) | Матрица «функция → статус → решение» | ✅ актуален |
| [architecture.md](architecture.md) | Архитектура (C4-подобные диаграммы Mermaid), модули, sequence-сценарии, безопасность, деплой | ✅ актуален |
| [roadmap.md](roadmap.md) | Этапы P0–P3 с критериями приёмки и статусами | ✅ актуален |
| [migration-plan.md](migration-plan.md) | Перенос данных из legacy-продукта и отказ от legacy-mailserver | ✅ актуален |
| [deviations.md](deviations.md) | Осознанные отклонения от StopPhish (D-01…D-30) | ✅ актуален |
| [completeness-audit.md](completeness-audit.md) / [improvement-plan.md](improvement-plan.md) | Ревизия полноты миграции v1.1 и план улучшений (GeoIP, timeline, дашборды, предупреждение, уведомления) | ✅ актуальны |
| [IMPROVEMENT_LOG.md](IMPROVEMENT_LOG.md) | Журнал работ и проверок v1.1.0 | ✅ актуален |
| [open-questions.md](open-questions.md) | Реально блокирующие вопросы владельцу (Q-02 закрыт ADR-0009; Q-01 проверен с Dex) | ✅ актуален |
| [risk-register.md](risk-register.md) | Риски и митигации (R-01…R-30) | ✅ актуален |
| [finalization-plan.md](finalization-plan.md) / [FINALIZATION_LOG.md](FINALIZATION_LOG.md) | План финализации v1.0 и журнал фактических проверок (Docker, install, OIDC, SMTP-TLS, backup/restore, update-rollback) | ✅ актуальны |
| [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) / [FINAL_REPORT.md](FINAL_REPORT.md) | Чек-лист выпуска и итоговый отчёт финализации | ✅ актуальны |
| [RECON_APPLICATION_LOG.md](RECON_APPLICATION_LOG.md) | Журнал применения разведки: этапы, решения, коммиты | ✅ актуален |
| [openapi.json](openapi.json) | OpenAPI-спецификация (генерируется `npm run openapi`) | ✅ актуален |
| [adr/](adr/) | ADR-0001…0015 (+ GeoIP offline, дашборды/карта, страница предупреждения/курс, пост-кампанийные уведомления) | ✅ актуальны |

## Эксплуатационная документация

| Документ | Статус |
|---|---|
| [OPERATIONS.md](OPERATIONS.md) | ✅ эксплуатация v1.1: обновление, бэкапы/RPO/RTO, мониторинг/алерты, инциденты, секреты, OIDC/SMTP-TLS, GeoIP-база и cron, предупреждение/уведомления, масштабирование и HA |
| [INSTALL.md](INSTALL.md) | ✅ обновлён под v1.1 (install.sh + этап geoip, seed, compose, OIDC/Dex, SMTP-TLS, настройки курса/предупреждения) |
| [SECURITY.md](SECURITY.md) | ✅ обновлён под v1.0 |
| [CONFIGURATION.md](CONFIGURATION.md) | ⚠️ частично устарел: актуальный список переменных — `backend/.env.example` и `deployment/.env.example` |
| [ARCHITECTURE.md](ARCHITECTURE.md) | ⚠️ исторический; актуальная архитектура — `architecture.md` |
| [FEATURE_MATRIX.md](FEATURE_MATRIX.md), [FUNCTIONAL_GAP_MATRIX.md](FUNCTIONAL_GAP_MATRIX.md), [TESTING_REPORT.md](TESTING_REPORT.md) | ⚠️ исторические снимки v0.3–0.4; актуальное — `feature-matrix.md`, `current-state.md` |
| [ADMIN_GUIDE.md](ADMIN_GUIDE.md), [USER_GUIDE.md](USER_GUIDE.md) | ⚠️ частично устарели (интерфейс v1.0 расширен: пользователи, аудит, интеграции, безопасность) |
| [BACKUP_RESTORE.md](BACKUP_RESTORE.md), [UPDATE.md](UPDATE.md), [SMTP_SETUP.md](SMTP_SETUP.md), [SYSTEM_REQUIREMENTS.md](SYSTEM_REQUIREMENTS.md) | ⚠️ в основном актуальны; скрипты backup/restore/update исправлены в v1.0 (TLS_MODE, пароль через stdin/файл) |

## Корневые файлы

- [README.md](../README.md) — обзор и быстрый старт
- [CHANGELOG.md](../CHANGELOG.md) — история версий (1.1.0)
- [PROJECT.md](../PROJECT.md) / [HISTORY.md](../HISTORY.md) — исторические журналы предыдущих итераций (v0.3–0.4)
- [deviations.md](deviations.md) — что и почему не перенесено из StopPhish

## Быстрые ссылки

- Локальный запуск: `docker compose up -d --build` в корне репозитория.
- Production: `./scripts/install.sh` (см. `INSTALL.md`).
- API: `/api/docs` (Swagger UI) и `docs/openapi.json`.
- Тесты: `cd backend && npm test`, `npm run test:e2e` (нужен PostgreSQL), `cd frontend && npm run build`, `cd screenshot-service && npm test`.
