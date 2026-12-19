-- Переработка v1.0: RBAC (OPERATOR/AUDITOR), сессии, TOTP/OIDC,
-- API-токены, durable-доставка, follow-up, обучающие страницы, синхронизация,
-- чёрный список, вебхуки, защита форм (nonce).

-- 1. Роли: EDITOR → OPERATOR, добавляем AUDITOR; новый тип события обучения.
ALTER TYPE "Role" RENAME VALUE 'EDITOR' TO 'OPERATOR';
ALTER TYPE "Role" ADD VALUE 'AUDITOR';
ALTER TYPE "CampaignEventType" ADD VALUE 'COURSE_VIEWED';

-- Новые перечисления.
CREATE TYPE "DispatchState" AS ENUM ('PENDING', 'QUEUED', 'SENDING', 'SENT', 'SKIPPED', 'FAILED', 'UNCERTAIN');
CREATE TYPE "DeliveryOutcome" AS ENUM ('ACCEPTED', 'NOT_ACCEPTED', 'UNKNOWN', 'SKIPPED');
CREATE TYPE "FollowUpAudience" AS ENUM ('COMPROMISED', 'NON_OPENERS', 'ALL');
CREATE TYPE "FollowUpStatus" AS ENUM ('PENDING', 'DONE', 'CANCELLED', 'FAILED');
CREATE TYPE "TrainingType" AS ENUM ('LINK', 'ATTACHMENT', 'ARCHIVE', 'CREDENTIAL');
CREATE TYPE "SyncSourceType" AS ENUM ('LDAP', 'ODATA');
CREATE TYPE "SyncRunStatus" AS ENUM ('SUCCESS', 'PARTIAL', 'FAILED');

-- 2. Поля существующих таблиц.
ALTER TABLE "users" ADD COLUMN "lastLoginAt" TIMESTAMP(3);

ALTER TABLE "employees"
  ADD COLUMN "source" TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN "sourceId" TEXT,
  ADD COLUMN "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
CREATE INDEX "employees_source_sourceId_idx" ON "employees"("source", "sourceId");

ALTER TABLE "groups"
  ADD COLUMN "source" TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN "sourceId" TEXT;

CREATE TABLE "training_courses" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "TrainingType" NOT NULL DEFAULT 'LINK',
    "title" TEXT NOT NULL,
    "bodyHtml" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "training_courses_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "campaigns"
  ADD COLUMN "trainingCourseId" TEXT,
  ADD COLUMN "postActions" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "archivedAt" TIMESTAMP(3),
  ADD COLUMN "deletedAt" TIMESTAMP(3);
ALTER TABLE "campaigns"
  ADD CONSTRAINT "campaigns_trainingCourseId_fkey" FOREIGN KEY ("trainingCourseId") REFERENCES "training_courses"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "campaigns_status_scheduledAt_idx" ON "campaigns"("status", "scheduledAt");

CREATE INDEX "campaign_events_campaignId_type_createdAt_idx" ON "campaign_events"("campaignId", "type", "createdAt");
CREATE INDEX "campaign_events_targetId_type_idx" ON "campaign_events"("targetId", "type");
CREATE INDEX "captured_credentials_createdAt_idx" ON "captured_credentials"("createdAt");
CREATE INDEX "campaign_targets_campaignId_idx" ON "campaign_targets"("campaignId");

-- 3. Сессии, сброс пароля, API-токены.
CREATE TABLE "sessions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "refreshTokenHash" TEXT NOT NULL,
    "previousTokenHash" TEXT,
    "rotatedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedReason" TEXT,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sessions_refreshTokenHash_key" ON "sessions"("refreshTokenHash");
CREATE INDEX "sessions_userId_idx" ON "sessions"("userId");
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "password_reset_tokens" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "password_reset_tokens_tokenHash_key" ON "password_reset_tokens"("tokenHash");
CREATE INDEX "password_reset_tokens_userId_idx" ON "password_reset_tokens"("userId");
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "api_tokens" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "createdBy" TEXT,
    "expiresAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "api_tokens_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "api_tokens_prefix_key" ON "api_tokens"("prefix");
CREATE UNIQUE INDEX "api_tokens_tokenHash_key" ON "api_tokens"("tokenHash");

-- 4. Аудит: индексы.
CREATE INDEX "audit_logs_createdAt_idx" ON "audit_logs"("createdAt");
CREATE INDEX "audit_logs_userId_idx" ON "audit_logs"("userId");
CREATE INDEX "audit_logs_action_idx" ON "audit_logs"("action");

-- 5. Синхронизация (LDAP/OData) и чёрный список.
CREATE TABLE "sync_sources" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "SyncSourceType" NOT NULL,
    "config" JSONB NOT NULL DEFAULT '{}',
    "secretEnc" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastRunAt" TIMESTAMP(3),
    "lastStatus" "SyncRunStatus",
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "sync_sources_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sync_runs" (
    "id" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "status" "SyncRunStatus" NOT NULL,
    "stats" JSONB NOT NULL DEFAULT '{}',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "sync_runs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "sync_runs_sourceId_startedAt_idx" ON "sync_runs"("sourceId", "startedAt");
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "sync_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "blocklist_entries" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "reason" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "blocklist_entries_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "blocklist_entries_email_key" ON "blocklist_entries"("email");

-- 6. Durable-доставка и follow-up.
CREATE TABLE "email_dispatches" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "state" "DispatchState" NOT NULL DEFAULT 'PENDING',
    "outcome" "DeliveryOutcome",
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "messageId" TEXT,
    "claimedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "email_dispatches_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "email_dispatches_targetId_key" ON "email_dispatches"("targetId");
CREATE INDEX "email_dispatches_campaignId_state_idx" ON "email_dispatches"("campaignId", "state");
ALTER TABLE "email_dispatches" ADD CONSTRAINT "email_dispatches_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "email_dispatches" ADD CONSTRAINT "email_dispatches_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "campaign_targets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "follow_up_rules" (
    "id" TEXT NOT NULL,
    "parentCampaignId" TEXT NOT NULL,
    "audience" "FollowUpAudience" NOT NULL,
    "delayHours" INTEGER NOT NULL DEFAULT 24,
    "contentMode" TEXT NOT NULL DEFAULT 'same',
    "autoStart" BOOLEAN NOT NULL DEFAULT false,
    "status" "FollowUpStatus" NOT NULL DEFAULT 'PENDING',
    "runAt" TIMESTAMP(3) NOT NULL,
    "createdCampaignId" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "executedAt" TIMESTAMP(3),
    "lastError" TEXT,
    CONSTRAINT "follow_up_rules_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "follow_up_rules_createdCampaignId_key" ON "follow_up_rules"("createdCampaignId");
CREATE INDEX "follow_up_rules_status_runAt_idx" ON "follow_up_rules"("status", "runAt");
ALTER TABLE "follow_up_rules" ADD CONSTRAINT "follow_up_rules_parentCampaignId_fkey" FOREIGN KEY ("parentCampaignId") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "follow_up_rules" ADD CONSTRAINT "follow_up_rules_createdCampaignId_fkey" FOREIGN KEY ("createdCampaignId") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 7. Защита форм от replay.
CREATE TABLE "used_submit_nonces" (
    "jti" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "used_submit_nonces_pkey" PRIMARY KEY ("jti")
);
CREATE INDEX "used_submit_nonces_expiresAt_idx" ON "used_submit_nonces"("expiresAt");

-- 8. Вебхуки.
CREATE TABLE "webhook_endpoints" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "secretEnc" TEXT NOT NULL,
    "events" TEXT[] NOT NULL DEFAULT ARRAY['*']::TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "webhook_deliveries" (
    "id" TEXT NOT NULL,
    "endpointId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastStatusCode" INTEGER,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMP(3),
    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "webhook_deliveries_endpointId_createdAt_idx" ON "webhook_deliveries"("endpointId", "createdAt");
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "webhook_endpoints"("id") ON DELETE CASCADE ON UPDATE CASCADE;
