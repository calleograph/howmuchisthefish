-- v1.1.0: GeoIP-обогащение событий, ручная проверка, страница предупреждения,
-- пост-кампанийные уведомления (ADR-0012 — ADR-0015). Идемпотентна.

ALTER TYPE "CampaignEventType" ADD VALUE IF NOT EXISTS 'WARNING_VIEWED';
ALTER TYPE "CampaignEventType" ADD VALUE IF NOT EXISTS 'NOTIFICATION_SENT';

ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "trainingCourseUrl" TEXT;
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "warningTemplateId" TEXT;
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "postCampaignNotify" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "postCampaignAudience" TEXT NOT NULL DEFAULT 'SUBMITTED';
ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "notificationsSentAt" TIMESTAMP(3);

ALTER TABLE "campaign_targets" ADD COLUMN IF NOT EXISTS "reviewStatus" TEXT NOT NULL DEFAULT 'UNREVIEWED';
ALTER TABLE "campaign_targets" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);
ALTER TABLE "campaign_targets" ADD COLUMN IF NOT EXISTS "notifiedAt" TIMESTAMP(3);

ALTER TABLE "campaign_events" ADD COLUMN IF NOT EXISTS "geoCountry" TEXT;
ALTER TABLE "campaign_events" ADD COLUMN IF NOT EXISTS "geoRegion" TEXT;
ALTER TABLE "campaign_events" ADD COLUMN IF NOT EXISTS "geoCity" TEXT;
ALTER TABLE "campaign_events" ADD COLUMN IF NOT EXISTS "geoLat" DOUBLE PRECISION;
ALTER TABLE "campaign_events" ADD COLUMN IF NOT EXISTS "geoLon" DOUBLE PRECISION;
ALTER TABLE "campaign_events" ADD COLUMN IF NOT EXISTS "geoTimezone" TEXT;
ALTER TABLE "campaign_events" ADD COLUMN IF NOT EXISTS "geoInternal" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "warning_templates" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "bodyHtml" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "warning_templates_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  ALTER TABLE "campaigns"
    ADD CONSTRAINT "campaigns_warningTemplateId_fkey"
    FOREIGN KEY ("warningTemplateId") REFERENCES "warning_templates"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "campaign_events_campaignId_geoCountry_idx" ON "campaign_events"("campaignId", "geoCountry");
CREATE INDEX IF NOT EXISTS "campaign_events_campaignId_geoCity_idx" ON "campaign_events"("campaignId", "geoCity");

INSERT INTO "warning_templates" ("id", "name", "title", "bodyHtml", "isDefault", "updatedAt")
VALUES (
  '00000000-0000-4000-8000-000000000001',
  'По умолчанию: предупреждение после фишинга',
  '⚠️ Вы попали на фишинг',
  '<p>Вы ввели свои учётные данные на тестовой фишинговой странице.</p><p><strong>Немедленно смените пароль</strong> в сервисе, данные которого вы ввели, с другого доверенного устройства.</p><ul><li>Смените пароль и проверьте, не использовался ли он в других сервисах.</li><li>Включите двухфакторную аутентификацию (MFA).</li><li>Сообщите в службу информационной безопасности.</li></ul><p>{{courseButton}}</p>',
  true,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("id") DO NOTHING;
