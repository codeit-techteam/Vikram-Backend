-- Durable idempotency records for Add New Hub provisioning.
-- Safe to apply on existing databases: additive table only.

DO $$ BEGIN
  CREATE TYPE "HubProvisionStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "hub_provision_operations" (
  "id" UUID NOT NULL,
  "idempotency_key" VARCHAR(120) NOT NULL,
  "admin_user_id" UUID,
  "hub_id" UUID,
  "hub_code" VARCHAR(40),
  "status" "HubProvisionStatus" NOT NULL DEFAULT 'PENDING',
  "failure_reason" VARCHAR(500),
  "result_json" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "hub_provision_operations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "hub_provision_operations_idempotency_key_key"
  ON "hub_provision_operations"("idempotency_key");

CREATE INDEX IF NOT EXISTS "hub_provision_operations_status_updated_at_idx"
  ON "hub_provision_operations"("status", "updated_at");

CREATE INDEX IF NOT EXISTS "hub_provision_operations_hub_code_idx"
  ON "hub_provision_operations"("hub_code");

DO $$ BEGIN
  ALTER TABLE "hub_provision_operations"
    ADD CONSTRAINT "hub_provision_operations_hub_id_fkey"
    FOREIGN KEY ("hub_id") REFERENCES "hubs"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
