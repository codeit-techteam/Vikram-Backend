-- Additive production migration: inventory, GST invoices, refund requests.
-- Existing order, invoice, payment, and refund rows remain valid.

ALTER TYPE "RefundStatus" ADD VALUE IF NOT EXISTS 'REQUESTED';
ALTER TYPE "RefundStatus" ADD VALUE IF NOT EXISTS 'UNDER_REVIEW';
ALTER TYPE "RefundStatus" ADD VALUE IF NOT EXISTS 'INFO_REQUIRED';
ALTER TYPE "RefundStatus" ADD VALUE IF NOT EXISTS 'RETURN_REQUIRED';
ALTER TYPE "RefundStatus" ADD VALUE IF NOT EXISTS 'PICKUP_SCHEDULED';
ALTER TYPE "RefundStatus" ADD VALUE IF NOT EXISTS 'RECEIVED';
ALTER TYPE "RefundStatus" ADD VALUE IF NOT EXISTS 'INSPECTED';
ALTER TYPE "RefundStatus" ADD VALUE IF NOT EXISTS 'REFUND_INITIATED';
ALTER TYPE "RefundStatus" ADD VALUE IF NOT EXISTS 'REFUND_PROCESSING';
ALTER TYPE "RefundStatus" ADD VALUE IF NOT EXISTS 'REFUNDED';
ALTER TYPE "RefundStatus" ADD VALUE IF NOT EXISTS 'PARTIALLY_REFUNDED';
ALTER TYPE "RefundStatus" ADD VALUE IF NOT EXISTS 'REPLACEMENT_APPROVED';
ALTER TYPE "RefundStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';
ALTER TYPE "RefundStatus" ADD VALUE IF NOT EXISTS 'FAILED';
ALTER TYPE "RefundStatus" ADD VALUE IF NOT EXISTS 'ESCALATED';

ALTER TYPE "InventoryLedgerType" ADD VALUE IF NOT EXISTS 'ORDER_RELEASE';
ALTER TYPE "InventoryLedgerType" ADD VALUE IF NOT EXISTS 'RETURN_RESTOCK';
ALTER TYPE "InventoryLedgerType" ADD VALUE IF NOT EXISTS 'RETURN_QUARANTINE';

DO $$ BEGIN
  CREATE TYPE "RefundRequestStatus" AS ENUM (
    'REQUESTED', 'UNDER_REVIEW', 'INFO_REQUIRED', 'APPROVED', 'REJECTED',
    'RETURN_REQUIRED', 'PICKUP_SCHEDULED', 'RECEIVED', 'INSPECTED',
    'REFUND_INITIATED', 'REFUND_PROCESSING', 'REFUNDED', 'PARTIALLY_REFUNDED',
    'REPLACEMENT_APPROVED', 'CANCELLED', 'FAILED', 'ESCALATED'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "RefundPreferredResolution" AS ENUM ('REFUND', 'REPLACEMENT', 'OTHER');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "hsn_code" VARCHAR(16);
ALTER TABLE "product_variants" ADD COLUMN IF NOT EXISTS "hsn_code" VARCHAR(16);
ALTER TABLE "order_items" ADD COLUMN IF NOT EXISTS "hsn_code" VARCHAR(16);

ALTER TABLE "hub_inventory" ADD COLUMN IF NOT EXISTS "damaged_qty" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "stock_reserved_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "stock_released_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "stock_consumed_at" TIMESTAMP(3);

ALTER TABLE "invoices"
  ADD COLUMN IF NOT EXISTS "verification_token" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "gst_compliant" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "company_snapshot" JSONB;

CREATE UNIQUE INDEX IF NOT EXISTS "invoices_verification_token_key"
  ON "invoices"("verification_token");

CREATE TABLE IF NOT EXISTS "invoice_number_sequences" (
  "year" INTEGER NOT NULL,
  "last_value" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "invoice_number_sequences_pkey" PRIMARY KEY ("year")
);

CREATE TABLE IF NOT EXISTS "credit_note_number_sequences" (
  "year" INTEGER NOT NULL,
  "last_value" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "credit_note_number_sequences_pkey" PRIMARY KEY ("year")
);

CREATE TABLE IF NOT EXISTS "business_profiles" (
  "id" VARCHAR(40) NOT NULL,
  "legal_name" VARCHAR(200) NOT NULL,
  "trade_name" VARCHAR(200),
  "gstin" VARCHAR(15),
  "pan" VARCHAR(10),
  "address_line1" VARCHAR(200),
  "address_line2" VARCHAR(200),
  "city" VARCHAR(80),
  "state" VARCHAR(80),
  "state_code" VARCHAR(2),
  "pincode" VARCHAR(10),
  "phone" VARCHAR(20),
  "email" VARCHAR(200),
  "website" VARCHAR(200),
  "invoice_terms" TEXT,
  "refund_policy_text" TEXT,
  "updated_by" VARCHAR(120),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "business_profiles_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "refund_policies" (
  "id" VARCHAR(40) NOT NULL,
  "request_window_days" INTEGER NOT NULL DEFAULT 7,
  "allow_before_delivery" BOOLEAN NOT NULL DEFAULT true,
  "allow_after_delivery" BOOLEAN NOT NULL DEFAULT true,
  "require_evidence_for_damage" BOOLEAN NOT NULL DEFAULT true,
  "allow_partial_refunds" BOOLEAN NOT NULL DEFAULT true,
  "allow_replacement" BOOLEAN NOT NULL DEFAULT true,
  "inspection_required" BOOLEAN NOT NULL DEFAULT true,
  "eligible_category_ids" JSONB,
  "non_returnable_product_ids" JSONB,
  "eligible_reasons" JSONB,
  "policy_text" TEXT,
  "updated_by" VARCHAR(120),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "refund_policies_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "refund_requests" (
  "id" UUID NOT NULL,
  "request_number" VARCHAR(30) NOT NULL,
  "customer_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "payment_id" UUID,
  "refund_id" UUID,
  "status" "RefundRequestStatus" NOT NULL DEFAULT 'REQUESTED',
  "reason_code" VARCHAR(60) NOT NULL,
  "description" TEXT,
  "preferred_resolution" "RefundPreferredResolution" NOT NULL DEFAULT 'REFUND',
  "requested_amount" DECIMAL(12,2) NOT NULL,
  "approved_amount" DECIMAL(12,2),
  "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
  "assigned_admin_id" UUID,
  "priority" VARCHAR(20) NOT NULL DEFAULT 'NORMAL',
  "customer_visible_remarks" TEXT,
  "internal_notes" TEXT,
  "reject_reason" VARCHAR(500),
  "inspection_notes" TEXT,
  "inspection_accepted_qty" INTEGER,
  "inspection_damaged_qty" INTEGER,
  "inspection_missing_qty" INTEGER,
  "pickup_scheduled_at" TIMESTAMP(3),
  "received_at" TIMESTAMP(3),
  "inspected_at" TIMESTAMP(3),
  "provider_refund_id" VARCHAR(80),
  "provider_status" VARCHAR(40),
  "manual_transfer_ref" VARCHAR(120),
  "manual_transfer_evidence" VARCHAR(500),
  "refund_destination" JSONB,
  "idempotency_key" VARCHAR(120),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "refund_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "refund_requests_request_number_key" ON "refund_requests"("request_number");
CREATE UNIQUE INDEX IF NOT EXISTS "refund_requests_refund_id_key" ON "refund_requests"("refund_id");
CREATE UNIQUE INDEX IF NOT EXISTS "refund_requests_idempotency_key_key" ON "refund_requests"("idempotency_key");
CREATE INDEX IF NOT EXISTS "refund_requests_customer_id_created_at_idx" ON "refund_requests"("customer_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "refund_requests_order_id_idx" ON "refund_requests"("order_id");
CREATE INDEX IF NOT EXISTS "refund_requests_status_created_at_idx" ON "refund_requests"("status", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "refund_requests_assigned_admin_id_idx" ON "refund_requests"("assigned_admin_id");

CREATE TABLE IF NOT EXISTS "refund_request_items" (
  "id" UUID NOT NULL,
  "refund_request_id" UUID NOT NULL,
  "order_item_id" UUID NOT NULL,
  "product_id" UUID NOT NULL,
  "variant_id" UUID,
  "quantity" INTEGER NOT NULL,
  "unit_price" DECIMAL(12,2) NOT NULL,
  "gst_percent" DECIMAL(5,2) NOT NULL,
  "requested_amount" DECIMAL(12,2) NOT NULL,
  "approved_quantity" INTEGER,
  "restocked_qty" INTEGER NOT NULL DEFAULT 0,
  "quarantined_qty" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "refund_request_items_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "refund_request_items_refund_request_id_idx" ON "refund_request_items"("refund_request_id");
CREATE INDEX IF NOT EXISTS "refund_request_items_order_item_id_idx" ON "refund_request_items"("order_item_id");

CREATE TABLE IF NOT EXISTS "refund_request_events" (
  "id" UUID NOT NULL,
  "refund_request_id" UUID NOT NULL,
  "status" "RefundRequestStatus" NOT NULL,
  "actor" VARCHAR(120) NOT NULL,
  "actor_role" VARCHAR(40) NOT NULL,
  "remarks" TEXT,
  "customer_visible" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "refund_request_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "refund_request_events_refund_request_id_created_at_idx"
  ON "refund_request_events"("refund_request_id", "created_at");

CREATE TABLE IF NOT EXISTS "refund_evidence" (
  "id" UUID NOT NULL,
  "refund_request_id" UUID NOT NULL,
  "file_url" VARCHAR(2000) NOT NULL,
  "storage_key" VARCHAR(500),
  "mime_type" VARCHAR(80),
  "file_size" INTEGER,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "refund_evidence_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "refund_evidence_refund_request_id_idx" ON "refund_evidence"("refund_request_id");

CREATE TABLE IF NOT EXISTS "credit_notes" (
  "id" UUID NOT NULL,
  "credit_note_number" VARCHAR(40) NOT NULL,
  "invoice_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "refund_request_id" UUID,
  "amount" DECIMAL(12,2) NOT NULL,
  "gst_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "reason" VARCHAR(300) NOT NULL,
  "pdf_path" VARCHAR(500),
  "issued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "credit_notes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "credit_notes_credit_note_number_key" ON "credit_notes"("credit_note_number");
CREATE INDEX IF NOT EXISTS "credit_notes_order_id_idx" ON "credit_notes"("order_id");
CREATE INDEX IF NOT EXISTS "credit_notes_invoice_id_idx" ON "credit_notes"("invoice_id");

DO $$ BEGIN
  ALTER TABLE "refund_requests"
    ADD CONSTRAINT "refund_requests_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "refund_requests"
    ADD CONSTRAINT "refund_requests_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "refund_requests"
    ADD CONSTRAINT "refund_requests_payment_id_fkey"
    FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "refund_requests"
    ADD CONSTRAINT "refund_requests_refund_id_fkey"
    FOREIGN KEY ("refund_id") REFERENCES "refunds"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "refund_request_items"
    ADD CONSTRAINT "refund_request_items_refund_request_id_fkey"
    FOREIGN KEY ("refund_request_id") REFERENCES "refund_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "refund_request_events"
    ADD CONSTRAINT "refund_request_events_refund_request_id_fkey"
    FOREIGN KEY ("refund_request_id") REFERENCES "refund_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "refund_evidence"
    ADD CONSTRAINT "refund_evidence_refund_request_id_fkey"
    FOREIGN KEY ("refund_request_id") REFERENCES "refund_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "credit_notes"
    ADD CONSTRAINT "credit_notes_invoice_id_fkey"
    FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "credit_notes"
    ADD CONSTRAINT "credit_notes_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "credit_notes"
    ADD CONSTRAINT "credit_notes_refund_request_id_fkey"
    FOREIGN KEY ("refund_request_id") REFERENCES "refund_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

INSERT INTO "invoice_number_sequences" ("year", "last_value", "updated_at")
SELECT
  CAST(split_part("invoice_number", '-', 2) AS INTEGER),
  COALESCE(MAX(CAST(split_part("invoice_number", '-', 3) AS INTEGER)), 0),
  CURRENT_TIMESTAMP
FROM "invoices"
WHERE "invoice_number" ~ '^INV-[0-9]{4}-[0-9]+$'
GROUP BY CAST(split_part("invoice_number", '-', 2) AS INTEGER)
ON CONFLICT ("year") DO UPDATE
SET "last_value" = GREATEST("invoice_number_sequences"."last_value", EXCLUDED."last_value");
