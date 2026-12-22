-- v1.4.0: индексы для агрегации отчётов и аналитики (V14 perf).
-- Аддитивная идемпотентная миграция: только CREATE INDEX IF NOT EXISTS.

CREATE INDEX IF NOT EXISTS "campaign_events_createdAt_idx"
  ON "campaign_events"("createdAt");

CREATE INDEX IF NOT EXISTS "campaign_events_type_createdAt_idx"
  ON "campaign_events"("type", "createdAt");

CREATE INDEX IF NOT EXISTS "campaign_events_campaignId_createdAt_idx"
  ON "campaign_events"("campaignId", "createdAt");

CREATE INDEX IF NOT EXISTS "campaign_targets_employeeId_idx"
  ON "campaign_targets"("employeeId");

CREATE INDEX IF NOT EXISTS "campaign_targets_groupId_idx"
  ON "campaign_targets"("groupId");

CREATE INDEX IF NOT EXISTS "employee_groups_groupId_idx"
  ON "employee_groups"("groupId");

CREATE INDEX IF NOT EXISTS "email_dispatches_campaignId_createdAt_id_idx"
  ON "email_dispatches"("campaignId", "createdAt", "id");
