-- Финализация v1.1: вложения шаблонов, окна рассылки, расширенная аудитория,
-- per-SMTP throttling, DB-backed throttle логина, syncTree.

ALTER TYPE "SyncSourceType" ADD VALUE 'TREE';

ALTER TABLE "smtp_configs" ADD COLUMN "maxPerMinute" INTEGER;

ALTER TABLE "campaigns"
  ADD COLUMN "audience" JSONB,
  ADD COLUMN "sendWindow" JSONB;

CREATE TABLE "template_attachments" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "storagePath" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "template_attachments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "template_attachments_templateId_idx" ON "template_attachments"("templateId");
ALTER TABLE "template_attachments" ADD CONSTRAINT "template_attachments_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "mail_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "campaign_events_targetId_createdAt_idx" ON "campaign_events"("targetId", "createdAt");

CREATE TABLE "login_attempts" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "ip" TEXT,
    "success" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "login_attempts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "login_attempts_email_createdAt_idx" ON "login_attempts"("email", "createdAt");
