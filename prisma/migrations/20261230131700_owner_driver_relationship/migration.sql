ALTER TABLE "parties"
ADD COLUMN "ownerPartyId" TEXT;

UPDATE "parties" AS driver
SET "ownerPartyId" = (
  SELECT assignment."ownerId"
  FROM "driver_assignments" AS assignment
  WHERE assignment."driverId" = driver."id"
  ORDER BY assignment."activeFrom" DESC
  LIMIT 1
)
WHERE driver."role" = 'DRIVER';

CREATE INDEX "parties_ownerPartyId_idx" ON "parties"("ownerPartyId");

ALTER TABLE "parties"
ADD CONSTRAINT "parties_ownerPartyId_fkey"
FOREIGN KEY ("ownerPartyId") REFERENCES "parties"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
