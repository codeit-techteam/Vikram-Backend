-- Durable WhatsApp/email outbox for bulk procurement enquiries.

DO $$ BEGIN
  CREATE TYPE "BulkNotificationChannel" AS ENUM ('WHATSAPP', 'EMAIL');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "BulkNotificationStatus" AS ENUM (
    'PENDING',
    'PROCESSING',
    'ACCEPTED',
    'SENT',
    'DELIVERED',
    'READ',
    'FAILED',
    'RETRYING'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "bulk_enquiries"
  ADD COLUMN IF NOT EXISTS "idempotency_key" VARCHAR(120);

CREATE UNIQUE INDEX IF NOT EXISTS "bulk_enquiries_customer_id_idempotency_key_key"
  ON "bulk_enquiries" ("customer_id", "idempotency_key");

CREATE TABLE IF NOT EXISTS "bulk_enquiry_notifications" (
  "id" UUID NOT NULL,
  "enquiry_id" UUID NOT NULL,
  "channel" "BulkNotificationChannel" NOT NULL,
  "recipient" VARCHAR(200) NOT NULL,
  "campaign_name" VARCHAR(200),
  "template_name" VARCHAR(200),
  "status" "BulkNotificationStatus" NOT NULL DEFAULT 'PENDING',
  "provider_message_id" VARCHAR(200),
  "template_params" JSONB,
  "attempt_count" INTEGER NOT NULL DEFAULT 0,
  "max_attempts" INTEGER NOT NULL DEFAULT 5,
  "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_attempt_at" TIMESTAMP(3),
  "accepted_at" TIMESTAMP(3),
  "delivered_at" TIMESTAMP(3),
  "read_at" TIMESTAMP(3),
  "failure_code" VARCHAR(80),
  "failure_reason" VARCHAR(500),
  "permanent_failure" BOOLEAN NOT NULL DEFAULT false,
  "response_summary" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "bulk_enquiry_notifications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "bulk_enquiry_notifications_enquiry_id_channel_recipient_key"
  ON "bulk_enquiry_notifications" ("enquiry_id", "channel", "recipient");

CREATE UNIQUE INDEX IF NOT EXISTS "bulk_enquiry_notifications_provider_message_id_key"
  ON "bulk_enquiry_notifications" ("provider_message_id");

CREATE INDEX IF NOT EXISTS "bulk_enquiry_notifications_status_next_attempt_at_idx"
  ON "bulk_enquiry_notifications" ("status", "next_attempt_at");

CREATE INDEX IF NOT EXISTS "bulk_enquiry_notifications_enquiry_id_channel_idx"
  ON "bulk_enquiry_notifications" ("enquiry_id", "channel");

CREATE INDEX IF NOT EXISTS "bulk_enquiry_notifications_provider_message_id_idx"
  ON "bulk_enquiry_notifications" ("provider_message_id");

ALTER TABLE "bulk_enquiry_notifications"
  DROP CONSTRAINT IF EXISTS "bulk_enquiry_notifications_enquiry_id_fkey";

ALTER TABLE "bulk_enquiry_notifications"
  ADD CONSTRAINT "bulk_enquiry_notifications_enquiry_id_fkey"
  FOREIGN KEY ("enquiry_id") REFERENCES "bulk_enquiries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "bulk_enquiry_notification_attempts" (
  "id" UUID NOT NULL,
  "notification_id" UUID NOT NULL,
  "attempt_number" INTEGER NOT NULL,
  "outcome" VARCHAR(40) NOT NULL,
  "http_status" INTEGER,
  "provider_message_id" VARCHAR(200),
  "error_code" VARCHAR(80),
  "error_message" VARCHAR(500),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "bulk_enquiry_notification_attempts_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "bulk_enquiry_notification_attempts_notification_id_created_at_idx"
  ON "bulk_enquiry_notification_attempts" ("notification_id", "created_at" DESC);

ALTER TABLE "bulk_enquiry_notification_attempts"
  DROP CONSTRAINT IF EXISTS "bulk_enquiry_notification_attempts_notification_id_fkey";

ALTER TABLE "bulk_enquiry_notification_attempts"
  ADD CONSTRAINT "bulk_enquiry_notification_attempts_notification_id_fkey"
  FOREIGN KEY ("notification_id") REFERENCES "bulk_enquiry_notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
