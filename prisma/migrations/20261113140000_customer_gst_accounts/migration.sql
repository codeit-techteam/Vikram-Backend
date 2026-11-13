-- CreateEnum
CREATE TYPE "GstVerificationStatus" AS ENUM ('PENDING', 'VERIFIED', 'FAILED', 'INACTIVE', 'CANCELLED');

-- CreateTable
CREATE TABLE "customer_gst_accounts" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "gstin" VARCHAR(15) NOT NULL,
    "legal_name" VARCHAR(300) NOT NULL,
    "trade_name" VARCHAR(300),
    "business_type" VARCHAR(200),
    "taxpayer_type" VARCHAR(100),
    "registration_status" VARCHAR(60),
    "registration_date" VARCHAR(40),
    "registered_address" VARCHAR(1000),
    "principal_place_of_business" VARCHAR(1000),
    "state" VARCHAR(100),
    "state_code" VARCHAR(2),
    "pan_number" VARCHAR(10),
    "verification_status" "GstVerificationStatus" NOT NULL DEFAULT 'PENDING',
    "verified_at" TIMESTAMP(3),
    "verification_provider" VARCHAR(40),
    "provider_reference" VARCHAR(120),
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_gst_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gst_verification_audits" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "gstin" VARCHAR(15) NOT NULL,
    "success" BOOLEAN NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "provider_reference" VARCHAR(120),
    "registration_status" VARCHAR(60),
    "error_code" VARCHAR(80),
    "error_message" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gst_verification_audits_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "gst_invoice_enabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "gst_account_id" UUID;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "gst_billing_snapshot" JSONB;

-- Indexes
CREATE UNIQUE INDEX "customer_gst_accounts_customer_id_gstin_key" ON "customer_gst_accounts"("customer_id", "gstin");
CREATE INDEX "customer_gst_accounts_customer_id_is_archived_is_default_idx" ON "customer_gst_accounts"("customer_id", "is_archived", "is_default");
CREATE INDEX "customer_gst_accounts_gstin_idx" ON "customer_gst_accounts"("gstin");
CREATE INDEX "customer_gst_accounts_verification_status_idx" ON "customer_gst_accounts"("verification_status");
CREATE INDEX "gst_verification_audits_customer_id_created_at_idx" ON "gst_verification_audits"("customer_id", "created_at" DESC);
CREATE INDEX "gst_verification_audits_gstin_created_at_idx" ON "gst_verification_audits"("gstin", "created_at" DESC);
CREATE INDEX "orders_gst_account_id_idx" ON "orders"("gst_account_id");

-- ForeignKeys
ALTER TABLE "customer_gst_accounts" ADD CONSTRAINT "customer_gst_accounts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "gst_verification_audits" ADD CONSTRAINT "gst_verification_audits_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_gst_account_id_fkey" FOREIGN KEY ("gst_account_id") REFERENCES "customer_gst_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: migrate existing profile GST into a default verified/pending account when present
INSERT INTO "customer_gst_accounts" (
  "id",
  "customer_id",
  "gstin",
  "legal_name",
  "trade_name",
  "business_type",
  "registered_address",
  "state",
  "pan_number",
  "verification_status",
  "verified_at",
  "verification_provider",
  "is_default",
  "is_archived",
  "created_at",
  "updated_at"
)
SELECT
  gen_random_uuid(),
  cp."customer_id",
  UPPER(TRIM(cp."gst_number")),
  COALESCE(NULLIF(TRIM(cp."legal_entity_name"), ''), NULLIF(TRIM(cp."company_name"), ''), 'GST Account'),
  NULLIF(TRIM(cp."company_name"), ''),
  cp."business_type",
  cp."registered_address",
  CASE
    WHEN cp."jurisdiction" IS NULL THEN NULL
    ELSE TRIM(SPLIT_PART(cp."jurisdiction", '–', 1))
  END,
  cp."pan_number",
  CASE WHEN cp."gst_verified" THEN 'VERIFIED'::"GstVerificationStatus" ELSE 'PENDING'::"GstVerificationStatus" END,
  cp."gst_verified_at",
  CASE WHEN cp."gst_verified" THEN 'legacy_profile' ELSE NULL END,
  true,
  false,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "customer_profiles" cp
WHERE cp."gst_number" IS NOT NULL
  AND LENGTH(TRIM(cp."gst_number")) = 15
  AND NOT EXISTS (
    SELECT 1 FROM "customer_gst_accounts" g
    WHERE g."customer_id" = cp."customer_id"
      AND g."gstin" = UPPER(TRIM(cp."gst_number"))
  );
