-- Аддитивное значение аудитории follow-up «Только ввели данные».
-- Старые значения не меняются; выполняется вне транзакции при prisma migrate deploy.
ALTER TYPE "FollowUpAudience" ADD VALUE IF NOT EXISTS 'SUBMITTED';
