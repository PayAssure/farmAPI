ALTER TABLE "jobs" ADD COLUMN "idempotencyKey" TEXT;
CREATE UNIQUE INDEX "jobs_idempotencyKey_key" ON "jobs"("idempotencyKey");

ALTER TABLE "payments" ADD COLUMN "expectedAmount" INTEGER;
ALTER TABLE "payments" ADD COLUMN "receivedAmount" INTEGER;
UPDATE "payments"
SET "expectedAmount" = "amount"
WHERE "status" = 'SUCCESSFUL';

ALTER TYPE "PayoutStatus" ADD VALUE 'QUEUED';
ALTER TYPE "PayoutStatus" ADD VALUE 'PROCESSING';
ALTER TYPE "PayoutStatus" ADD VALUE 'TIMEOUT';
ALTER TYPE "PayoutStatus" ADD VALUE 'REQUIRES_REVIEW';

CREATE TYPE "CallbackType" AS ENUM ('STK', 'B2C_RESULT', 'B2C_TIMEOUT');
CREATE TYPE "LedgerDirection" AS ENUM ('DEBIT', 'CREDIT');

CREATE TABLE "payouts" (
    "id" TEXT NOT NULL,
    "splitId" TEXT NOT NULL,
    "status" "PayoutStatus" NOT NULL DEFAULT 'PENDING',
    "amount" INTEGER NOT NULL,
    "phoneSnapshot" TEXT,
    "providerConversationId" TEXT,
    "providerOriginatorId" TEXT,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMP(3),
    "leaseExpiresAt" TIMESTAMP(3),
    "nextRetryAt" TIMESTAMP(3),
    "dispatchedAt" TIMESTAMP(3),
    "payoutDetails" JSONB,
    "resultPayload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "payouts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "payout_attempts" (
    "id" TEXT NOT NULL,
    "payoutId" TEXT NOT NULL,
    "attemptKey" TEXT NOT NULL,
    "status" "PayoutStatus" NOT NULL,
    "providerResponse" JSONB,
    "errorMessage" TEXT,
    "dispatchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payout_attempts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "callback_events" (
    "id" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "type" "CallbackType" NOT NULL,
    "paymentId" TEXT,
    "payoutId" TEXT,
    "payload" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "callback_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ledger_entries" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT,
    "splitId" TEXT,
    "payoutId" TEXT,
    "partyRole" "PartyRole",
    "entryType" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "direction" "LedgerDirection" NOT NULL,
    "amount" INTEGER NOT NULL,
    "sourceReference" TEXT NOT NULL,
    "correlationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ledger_entries_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "reconciliation_discrepancies" (
    "id" TEXT NOT NULL,
    "jobId" TEXT,
    "paymentId" TEXT,
    "splitId" TEXT,
    "payoutId" TEXT,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "details" JSONB NOT NULL,
    "detectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    CONSTRAINT "reconciliation_discrepancies_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "payouts_splitId_key" ON "payouts"("splitId");
CREATE UNIQUE INDEX "payouts_providerConversationId_key" ON "payouts"("providerConversationId");
CREATE INDEX "payouts_status_nextRetryAt_idx" ON "payouts"("status", "nextRetryAt");
CREATE INDEX "payouts_leaseExpiresAt_idx" ON "payouts"("leaseExpiresAt");
CREATE UNIQUE INDEX "payout_attempts_attemptKey_key" ON "payout_attempts"("attemptKey");
CREATE INDEX "payout_attempts_payoutId_dispatchedAt_idx" ON "payout_attempts"("payoutId", "dispatchedAt");
CREATE UNIQUE INDEX "callback_events_eventKey_key" ON "callback_events"("eventKey");
CREATE INDEX "callback_events_paymentId_idx" ON "callback_events"("paymentId");
CREATE INDEX "callback_events_payoutId_idx" ON "callback_events"("payoutId");
CREATE INDEX "ledger_entries_paymentId_createdAt_idx" ON "ledger_entries"("paymentId", "createdAt");
CREATE INDEX "ledger_entries_splitId_createdAt_idx" ON "ledger_entries"("splitId", "createdAt");
CREATE INDEX "ledger_entries_payoutId_createdAt_idx" ON "ledger_entries"("payoutId", "createdAt");
CREATE INDEX "reconciliation_discrepancies_status_detectedAt_idx" ON "reconciliation_discrepancies"("status", "detectedAt");
CREATE INDEX "reconciliation_discrepancies_paymentId_idx" ON "reconciliation_discrepancies"("paymentId");
CREATE INDEX "reconciliation_discrepancies_payoutId_idx" ON "reconciliation_discrepancies"("payoutId");

ALTER TABLE "payouts" ADD CONSTRAINT "payouts_splitId_fkey" FOREIGN KEY ("splitId") REFERENCES "splits"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "payout_attempts" ADD CONSTRAINT "payout_attempts_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "payouts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "callback_events" ADD CONSTRAINT "callback_events_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "payouts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "payouts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "reconciliation_discrepancies" ADD CONSTRAINT "reconciliation_discrepancies_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "payouts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
