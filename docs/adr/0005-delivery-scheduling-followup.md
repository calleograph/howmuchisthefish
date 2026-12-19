# ADR-0005: Durable-доставка, планировщик, follow-up и вебхуки

Статус: принято (19.12.2026).

## Контекст
StopPhish имел сильный durable-конвейер (`dispatch` + `attempt` + reconcile/retry, `[03 §5]`, `[10 §2.6]`), но два параллельных конвейера v0/v1. В v0.4 доставка жила только в pg-boss: нельзя было увидеть статус письма, пауза не останавливала очередь, планировщика не было, повторный старт мог задвоить задачи.

## Решение
- **`EmailDispatch`** — одна запись на `(campaign, target)`: `PENDING → QUEUED → SENDING → SENT | SKIPPED | FAILED | UNCERTAIN`, `attemptCount`, `lastError`, `outcome`, `sentAt`. Создаётся при `start()` (blocklist → `SKIPPED`), задачи pg-boss ставятся с `singletonKey = dispatch.id`, `retryLimit = 3`, экспоненциальный backoff; задержка `startAfter` по `sendRateLimit` кампании.
- **Worker** (`MailerQueueService.handleSend`):
  - проверяет статус кампании (`RUNNING`) и `deletedAt/archivedAt` — иначе задача отбрасывается (пауза/завершение реально останавливают отправку; очереди не удаляются, но при `resume()` новые задачи не нужны — отброшенные при паузе требуют повторного запуска? нет: при `PAUSED` задачи не отбрасываются, а откладываются через `startAfter`/возврат в очередь; при `FINISHED/DRAFT/архив` — помечаются `SKIPPED`);
  - если `dispatch.state = SENT` — выход (идемпотентность);
  - повторная проверка blocklist → `SKIPPED`;
  - отправка через SMTP кампании; на последней попытке — failover на другие активные SMTP;
  - успех: `SENT`, `EMAIL_SENT` (если ещё нет), событие вебхука;
  - ошибка: `attemptCount >= 3` → `FAILED`/`UNCERTAIN` (`NOT_ACCEPTED`/`UNKNOWN`) + `lastError`; иначе `QUEUED` и ошибка бросается для ретрая pg-boss.
- **Пауза/возобновление**: worker проверяет `campaign.status`; при `PAUSED` задача переотправляется с задержкой 60 с (до `resume`), при `RUNNING` выполняется. `finish()`/`archive()`/`soft delete` — `SKIPPED` для незавершённых.
- **Ручной retry**: `POST /campaigns/:id/dispatches/:dispatchId/retry` (право `delivery:manage`) переводит `FAILED/UNCERTAIN` → `PENDING`, `attemptCount=0` и ставит новую задачу только для `RUNNING` кампании; пишется аудит. `GET /campaigns/:id/dispatches` — список со статусами.
- **Планировщик** `CampaignSchedulerService` (интервал 30 с, `unref`):
  1. `SCHEDULED` с `scheduledAt <= now` → `start()`;
  2. `FollowUpRule` со статусом `PENDING` и `runAt <= now` → материализация дочерней кампании (аудитория по событиям родителя, копирование контента при `contentMode=same`), `autoStart` → старт, статус `DONE`/`FAILED`;
  3. раз в час — retention-очистка (события, аудит, захваченные значения, сессии, токены, nonce).
- **Follow-up API**: `POST /campaigns/:id/follow-up` создаёт правило; `GET /campaigns/:id/follow-ups` — список; `DELETE /campaigns/follow-ups/:id` — отмена `PENDING`.
- **Вебхуки**: событие `emit(event, payload)` создаёт `WebhookDelivery` для активных подписчиков и ставит задачу `webhook-deliver` (retry 3, backoff). Заголовки: `X-HMF-Event`, `X-HMF-Timestamp`, `X-HMF-Signature: sha256=HMAC_SHA256(secret, timestamp + "." + rawBody)`. Таймаут 10 с, ответ 2xx — `delivered`, иначе retry/`failed`.

## Последствия
- Доставка и очередь консистентны в пределах PostgreSQL; при сбое процесса pg-boss переотправит задачу, worker идемпотентен по состоянию dispatch.
- Follow-up срабатывает с точностью до 30 с.
