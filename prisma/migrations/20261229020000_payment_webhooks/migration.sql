ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'PROMPT_SENT';
ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'PAID';
ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'PAYOUT_PROCESSING';
ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'COMPLETED';

ALTER TABLE "payments"
ADD COLUMN "failureStage" TEXT;

CREATE TABLE "payment_events" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "failureStage" TEXT,
    "failureReason" TEXT,
    "receiptNumber" TEXT,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMP(3),
    CONSTRAINT "payment_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "payment_event_deliveries" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "httpStatus" INTEGER,
    "success" BOOLEAN NOT NULL DEFAULT false,
    "errorMessage" TEXT,
    "attemptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payment_event_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "payment_events_eventId_key" ON "payment_events"("eventId");
CREATE UNIQUE INDEX "payment_events_paymentId_sequence_key" ON "payment_events"("paymentId", "sequence");
CREATE INDEX "payment_events_paymentId_sequence_idx" ON "payment_events"("paymentId", "sequence");
CREATE INDEX "payment_events_eventType_idx" ON "payment_events"("eventType");
CREATE UNIQUE INDEX "payment_event_deliveries_eventId_attemptNumber_key" ON "payment_event_deliveries"("eventId", "attemptNumber");
CREATE INDEX "payment_event_deliveries_eventId_attemptedAt_idx" ON "payment_event_deliveries"("eventId", "attemptedAt");

ALTER TABLE "payment_events"
ADD CONSTRAINT "payment_events_paymentId_fkey"
FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "payment_event_deliveries"
ADD CONSTRAINT "payment_event_deliveries_eventId_fkey"
FOREIGN KEY ("eventId") REFERENCES "payment_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
