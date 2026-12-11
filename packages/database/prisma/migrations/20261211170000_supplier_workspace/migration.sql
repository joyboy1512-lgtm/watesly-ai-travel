-- Supplier browser accounts. Secrets are not stored in these tables.

CREATE TABLE IF NOT EXISTS "SupplierBrowserAccount" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "loginUrl" TEXT NOT NULL,
  "profileKey" TEXT NOT NULL DEFAULT 'unregistered',
  "maskedLogin" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'unconfigured',
  "idleMinutes" INTEGER NOT NULL DEFAULT 10,
  "lastActivityAt" TIMESTAMP(3),
  "lastCheckAt" TIMESTAMP(3),
  "lastError" TEXT,
  "sessionExpiresAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SupplierBrowserAccount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "SupplierSearchRun" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "conversationId" TEXT,
  "inquiryId" TEXT,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "live" BOOLEAN NOT NULL DEFAULT false,
  "query" JSONB NOT NULL,
  "results" JSONB NOT NULL,
  "extractedAt" TIMESTAMP(3),
  "handoffId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SupplierSearchRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "SupplierBrowserAccount_organizationId_status_idx"
  ON "SupplierBrowserAccount"("organizationId", "status");

CREATE INDEX IF NOT EXISTS "SupplierSearchRun_organizationId_accountId_createdAt_idx"
  ON "SupplierSearchRun"("organizationId", "accountId", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SupplierBrowserAccount_organizationId_fkey'
  ) THEN
    ALTER TABLE "SupplierBrowserAccount"
      ADD CONSTRAINT "SupplierBrowserAccount_organizationId_fkey"
      FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SupplierSearchRun_organizationId_fkey'
  ) THEN
    ALTER TABLE "SupplierSearchRun"
      ADD CONSTRAINT "SupplierSearchRun_organizationId_fkey"
      FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SupplierSearchRun_accountId_fkey'
  ) THEN
    ALTER TABLE "SupplierSearchRun"
      ADD CONSTRAINT "SupplierSearchRun_accountId_fkey"
      FOREIGN KEY ("accountId") REFERENCES "SupplierBrowserAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
