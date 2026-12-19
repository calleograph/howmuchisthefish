# ADR-0015: Пост-кампанийные уведомления после завершения кампании

Статус: принято (19.12.2026).

## Контекст
После завершения учебной кампании сотрудникам, введшим данные, нужно отправить письмо «вы участвовали в тестовой фишинговой кампании, немедленно смените пароль, пройдите курс» со ссылкой на курс обучения. Требования: триггер на переходе в `FINISHED`, идемпотентность, редактируемый шаблон, настройка включения/аудитории на кампании, ручной повтор, логирование в аудите и трекинге.

## Решение
1. **Схема:** `Campaign.postCampaignNotify Boolean @default(true)`, `Campaign.postCampaignAudience String @default("SUBMITTED")` (`SUBMITTED` — введшие данные; `CLICKED` — введшие данные или перешедшие по ссылке), `Campaign.notificationsSentAt DateTime?`; `CampaignTarget.notifiedAt DateTime?` (идемпотентность на получателя).
2. **Очередь:** pg-boss очередь `campaign-post-notify` в `MailerQueueService`; `enqueuePostCampaignNotifications(campaignId)` выбирает цели кампании в статусе `FINISHED` с `notifiedAt=null` по аудитории, ставит по задаче на цель (`singletonKey: notify-<targetId>`), выставляет `notificationsSentAt`. Worker `handlePostNotify` проверяет `notifiedAt`/статус, соблюдает per-SMTP лимит `maxPerMinute` (при превышении переставляет задачу `startAfter` без сжигания попытки), использует существующий SMTP-транспорт с TLS (`SmtpConfigService.getTransportForCampaign`), при ошибке — retry/backoff pg-boss (3 попытки).
3. **Шаблон письма** — глобальная настройка `postCampaignNotification { subject, bodyHtml }` (редактируется в «Настройки → Курс и предупреждение»), дефолт содержит понятный текст про учебную проверку, смену пароля, MFA, обращение в ИБ и кнопку курса. Плейсхолдеры: `{{firstName}}`, `{{lastName}}`, `{{campaignName}}`, `{{trainingCourseUrl}}`, `{{courseButton}}` (значения экранируются, кроме готовой кнопки). URL курса — приоритет кампании над глобальным (ADR-0014). Письмо оборачивается в простой HTML-layout с брендингом; отправляется через `fromAddress` SMTP-профиля кампании.
4. **Триггер:** `CampaignsService.finish` после смены статуса и `skipPendingDispatches` вызывает `enqueuePostCampaignNotifications`, если `postCampaignNotify=true` (ошибка постановки не валит завершение кампании, пишется warning). Ручной запуск: `POST /api/campaigns/:id/notifications` (право `campaigns:manage`, только для `FINISHED`) — ставит в очередь только ещё не уведомлённых; если все уведомлены, возвращает `{queued:0}` (повторных писем нет). UI: кнопка «Отправить уведомления» в карточке завершённой кампании и статус «Отправлено X из Y».
5. **Аудит и трекинг:** на каждое письмо создаётся `CampaignEvent` типа `NOTIFICATION_SENT` (дедуплицируется проверкой существующего события) и запись `audit_logs` с `action: campaign.notification_sent`; запрос ручного запуска дополнительно пишет `campaign.notifications_requested`.
6. **Настройка на кампании:** поля доступны в `CreateCampaignDto`/`UpdateCampaignDto` (`postCampaignNotify`, `postCampaignAudience`), в мастере кампании (шаг «Расписание») и в диалоге Post-actions черновика.

## Последствия
- Повторное завершение/нажатие кнопки не дублирует письма (по `notifiedAt`); если часть отправок упала после исчерпания ретраев, `notifiedAt` остаётся пустым и ручной запуск дошлёт оставшимся.
- Письма используют тот же SMTP-профиль кампании и учитывают его лимит; при отсутствии SMTP/ошибке письмо не отправлено, ошибка в логах, событие не создаётся.
- Шаблон глобальный (не на кампанию) — отдельный шаблон на кампанию при необходимости добавляется в v1.2 (поле `notificationTemplateId`).
