-- Admin-managed WhatsApp recipients for bulk procurement alerts.
-- The initial active recipient is stored here, not in application source.

DO $$ BEGIN
  CREATE TYPE "WhatsappNotificationType" AS ENUM ('BULK_PROCUREMENT');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "WhatsappRecipientDepartment" AS ENUM (
    'PROCUREMENT',
    'ADMIN',
    'OPERATIONS',
    'MANAGEMENT',
    'OTHER'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "whatsapp_notification_recipients" (
  "id" UUID NOT NULL,
  "name" VARCHAR(200) NOT NULL,
  "phone_number" VARCHAR(30) NOT NULL,
  "normalized_phone_number" VARCHAR(20) NOT NULL,
  "country_code" VARCHAR(8) NOT NULL,
  "department" "WhatsappRecipientDepartment" NOT NULL,
  "notification_type" "WhatsappNotificationType" NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "description" VARCHAR(500),
  "last_notification_at" TIMESTAMP(3),
  "created_by" UUID,
  "updated_by" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMP(3),
  CONSTRAINT "whatsapp_notification_recipients_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "whatsapp_notification_recipients_notification_type_is_active_deleted_at_idx"
  ON "whatsapp_notification_recipients" ("notification_type", "is_active", "deleted_at");

CREATE INDEX IF NOT EXISTS "whatsapp_notification_recipients_normalized_phone_number_idx"
  ON "whatsapp_notification_recipients" ("normalized_phone_number");

CREATE INDEX IF NOT EXISTS "whatsapp_notification_recipients_deleted_at_idx"
  ON "whatsapp_notification_recipients" ("deleted_at");

CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_notification_recipients_live_phone_type_key"
  ON "whatsapp_notification_recipients" ("normalized_phone_number", "notification_type")
  WHERE "deleted_at" IS NULL;

ALTER TABLE "whatsapp_notification_recipients"
  DROP CONSTRAINT IF EXISTS "whatsapp_notification_recipients_created_by_fkey";

ALTER TABLE "whatsapp_notification_recipients"
  ADD CONSTRAINT "whatsapp_notification_recipients_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "whatsapp_notification_recipients"
  DROP CONSTRAINT IF EXISTS "whatsapp_notification_recipients_updated_by_fkey";

ALTER TABLE "whatsapp_notification_recipients"
  ADD CONSTRAINT "whatsapp_notification_recipients_updated_by_fkey"
  FOREIGN KEY ("updated_by") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

INSERT INTO "whatsapp_notification_recipients" (
  "id",
  "name",
  "phone_number",
  "normalized_phone_number",
  "country_code",
  "department",
  "notification_type",
  "is_active",
  "description",
  "created_at",
  "updated_at"
) VALUES (
  'b1a7c0de-0000-4000-8000-000000000001',
  'Primary Procurement Notification',
  '+91 97164 99956',
  '919716499956',
  '+91',
  'PROCUREMENT',
  'BULK_PROCUREMENT',
  true,
  'Initial Bajriwala bulk procurement WhatsApp recipient',
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("normalized_phone_number", "notification_type") WHERE "deleted_at" IS NULL
DO NOTHING;

ALTER TABLE "bulk_enquiry_notifications"
  ADD COLUMN IF NOT EXISTS "recipient_id" UUID,
  ADD COLUMN IF NOT EXISTS "recipient_name_snapshot" VARCHAR(200),
  ADD COLUMN IF NOT EXISTS "sequence" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "is_test" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "triggered_by_admin_id" UUID;

ALTER TABLE "bulk_enquiry_notifications"
  ALTER COLUMN "enquiry_id" DROP NOT NULL;

DROP INDEX IF EXISTS "bulk_enquiry_notifications_enquiry_id_channel_recipient_key";

CREATE UNIQUE INDEX IF NOT EXISTS "bulk_enquiry_notifications_enquiry_id_channel_recipient_sequence_key"
  ON "bulk_enquiry_notifications" ("enquiry_id", "channel", "recipient", "sequence");

CREATE INDEX IF NOT EXISTS "bulk_enquiry_notifications_recipient_id_idx"
  ON "bulk_enquiry_notifications" ("recipient_id");

CREATE INDEX IF NOT EXISTS "bulk_enquiry_notifications_is_test_created_at_idx"
  ON "bulk_enquiry_notifications" ("is_test", "created_at");

ALTER TABLE "bulk_enquiry_notifications"
  DROP CONSTRAINT IF EXISTS "bulk_enquiry_notifications_recipient_id_fkey";

ALTER TABLE "bulk_enquiry_notifications"
  ADD CONSTRAINT "bulk_enquiry_notifications_recipient_id_fkey"
  FOREIGN KEY ("recipient_id") REFERENCES "whatsapp_notification_recipients"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "bulk_enquiry_notifications"
  DROP CONSTRAINT IF EXISTS "bulk_enquiry_notifications_triggered_by_admin_id_fkey";

ALTER TABLE "bulk_enquiry_notifications"
  ADD CONSTRAINT "bulk_enquiry_notifications_triggered_by_admin_id_fkey"
  FOREIGN KEY ("triggered_by_admin_id") REFERENCES "admin_users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
