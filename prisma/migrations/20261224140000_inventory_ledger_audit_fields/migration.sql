-- Non-destructive audit fields for warehouse stock adjustments.
ALTER TABLE "inventory_ledger_entries"
  ADD COLUMN IF NOT EXISTS "sku" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "reason" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "admin_user_id" UUID,
  ADD COLUMN IF NOT EXISTS "idempotency_key" VARCHAR(120);

CREATE UNIQUE INDEX IF NOT EXISTS "inventory_ledger_entries_idempotency_key_key"
  ON "inventory_ledger_entries"("idempotency_key");

CREATE INDEX IF NOT EXISTS "inventory_ledger_entries_product_id_created_at_idx"
  ON "inventory_ledger_entries"("product_id", "created_at" DESC);
