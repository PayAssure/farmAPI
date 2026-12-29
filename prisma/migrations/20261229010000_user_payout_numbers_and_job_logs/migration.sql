ALTER TABLE "users"
ADD COLUMN "payoutNumber" TEXT;

UPDATE "users" AS u
SET "payoutNumber" = p."mpesaPayoutNumber"
FROM "parties" AS p
WHERE u."partyId" = p."id"
  AND u."payoutNumber" IS NULL;

CREATE TABLE "job_payout_logs" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "paymentId" TEXT,
    "payoutId" TEXT,
    "eventType" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "collectedAmount" INTEGER,
    "allocatedAmount" INTEGER,
    "payoutAmount" INTEGER,
    "partyRole" TEXT,
    "partyId" TEXT,
    "partyName" TEXT,
    "payoutNumber" TEXT,
    "details" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "job_payout_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "job_payout_logs_jobId_createdAt_idx" ON "job_payout_logs"("jobId", "createdAt");
CREATE INDEX "job_payout_logs_paymentId_createdAt_idx" ON "job_payout_logs"("paymentId", "createdAt");
CREATE INDEX "job_payout_logs_payoutId_createdAt_idx" ON "job_payout_logs"("payoutId", "createdAt");
CREATE INDEX "job_payout_logs_eventType_createdAt_idx" ON "job_payout_logs"("eventType", "createdAt");
