-- Razorpay refund tracking on gateway payments and finance refund ledger.

ALTER TABLE "payments"
  ADD COLUMN IF NOT EXISTS "provider_refund_id" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "refund_amount_paise" INTEGER,
  ADD COLUMN IF NOT EXISTS "refunded_at" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "payments_provider_refund_id_key"
  ON "payments"("provider_refund_id");

CREATE INDEX IF NOT EXISTS "payments_captured_at_idx"
  ON "payments"("captured_at" DESC);

ALTER TABLE "refunds"
  ADD COLUMN IF NOT EXISTS "payment_id" UUID,
  ADD COLUMN IF NOT EXISTS "amount_paise" INTEGER,
  ADD COLUMN IF NOT EXISTS "provider" VARCHAR(40),
  ADD COLUMN IF NOT EXISTS "provider_refund_id" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "provider_payment_id" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "idempotency_key" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "processed_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "metadata" JSONB;

CREATE UNIQUE INDEX IF NOT EXISTS "refunds_provider_refund_id_key"
  ON "refunds"("provider_refund_id");

CREATE UNIQUE INDEX IF NOT EXISTS "refunds_idempotency_key_key"
  ON "refunds"("idempotency_key");

CREATE INDEX IF NOT EXISTS "refunds_payment_id_idx"
  ON "refunds"("payment_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'refunds_payment_id_fkey'
  ) THEN
    ALTER TABLE "refunds"
      ADD CONSTRAINT "refunds_payment_id_fkey"
      FOREIGN KEY ("payment_id") REFERENCES "payments"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
