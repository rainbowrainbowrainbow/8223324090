-- MIGRATION_KIND: schema
-- SAFETY: Additive, idempotent columns. Existing games keep in-person exchange.
-- ROLLBACK: Roll back application code and retain unused columns.
ALTER TABLE secret_santa_events ADD COLUMN IF NOT EXISTS postal boolean NOT NULL DEFAULT false;
ALTER TABLE secret_santa_participants ADD COLUMN IF NOT EXISTS shipping jsonb;
ALTER TABLE secret_santa_bot_delivery ADD COLUMN IF NOT EXISTS notice_due timestamptz;
ALTER TABLE secret_santa_bot_delivery ADD COLUMN IF NOT EXISTS notice_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE secret_santa_bot_delivery ADD COLUMN IF NOT EXISTS signup_notified boolean NOT NULL DEFAULT false;
