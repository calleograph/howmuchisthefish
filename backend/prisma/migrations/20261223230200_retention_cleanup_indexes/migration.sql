-- Аддитивные индексы под почасовую retention-очистку (батчами по 5000 строк).
CREATE INDEX IF NOT EXISTS "email_dispatches_createdAt_idx"
  ON "email_dispatches"("createdAt");

CREATE INDEX IF NOT EXISTS "employee_history_createdAt_idx"
  ON "employee_history"("createdAt");

CREATE INDEX IF NOT EXISTS "login_attempts_createdAt_idx"
  ON "login_attempts"("createdAt");
