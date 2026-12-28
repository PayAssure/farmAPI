ALTER TABLE "payments" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "payments" ALTER COLUMN "status" TYPE TEXT;
DROP TYPE "PaymentStatus";
CREATE TYPE "PaymentStatus" AS ENUM ('INITIATING', 'PENDING', 'PROCESSING', 'SUCCESS', 'FAILED', 'CANCELLED', 'TIMEOUT');
ALTER TABLE "payments" ALTER COLUMN "status" TYPE "PaymentStatus" USING (CASE WHEN "status" = 'SUCCESSFUL' THEN 'SUCCESS' ELSE "status" END)::text::"PaymentStatus";
ALTER TABLE "payments" ALTER COLUMN "status" SET DEFAULT 'INITIATING';

ALTER TABLE "payments" ADD COLUMN "failureReason" TEXT,
  ADD COLUMN "statusMessage" TEXT,
  ADD COLUMN "resultCode" INTEGER,
  ADD COLUMN "expiresAt" TIMESTAMP(3),
  ADD COLUMN "completedAt" TIMESTAMP(3);

UPDATE "payments" SET "statusMessage" = 'Payment succeeded' WHERE "status" = 'SUCCESS';
