-- v1.2.0: надёжность доставки и трекинг ссылок (ADR-0016, ADR-0017).
-- Аддитивная миграция: история попыток EmailDispatch и идемпотентные
-- batch-retry запросы. Идемпотентна (IF NOT EXISTS / DO-блоки).

CREATE TABLE IF NOT EXISTS "email_dispatch_attempts" (
    "id" TEXT NOT NULL,
    "dispatchId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL,
    "error" TEXT,
    "comment" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "email_dispatch_attempts_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  ALTER TABLE "email_dispatch_attempts"
    ADD CONSTRAINT "email_dispatch_attempts_dispatchId_fkey"
    FOREIGN KEY ("dispatchId") REFERENCES "email_dispatches"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "email_dispatch_attempts_dispatchId_createdAt_idx"
  ON "email_dispatch_attempts"("dispatchId", "createdAt");

CREATE TABLE IF NOT EXISTS "email_dispatch_retry_requests" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "email_dispatch_retry_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "email_dispatch_retry_requests_campaignId_requestId_key"
  ON "email_dispatch_retry_requests"("campaignId", "requestId");
CREATE INDEX IF NOT EXISTS "email_dispatch_retry_requests_campaignId_createdAt_idx"
  ON "email_dispatch_retry_requests"("campaignId", "createdAt");
