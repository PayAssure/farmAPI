ALTER TABLE "users"
ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "parties"
ADD COLUMN "nationalIdNumber" TEXT,
ADD COLUMN "licenceNumber" TEXT;

CREATE UNIQUE INDEX "parties_nationalIdNumber_key" ON "parties"("nationalIdNumber");
CREATE UNIQUE INDEX "parties_licenceNumber_key" ON "parties"("licenceNumber");

ALTER TABLE "tractors"
ADD COLUMN "make" TEXT,
ADD COLUMN "model" TEXT,
ADD COLUMN "year" INTEGER,
ADD COLUMN "notes" TEXT;

ALTER TABLE "farmers"
ADD COLUMN "location" TEXT,
ADD COLUMN "nationalIdNumber" TEXT,
ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;

CREATE UNIQUE INDEX "farmers_nationalIdNumber_key" ON "farmers"("nationalIdNumber");
