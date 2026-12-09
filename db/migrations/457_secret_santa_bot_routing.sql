-- MIGRATION_KIND: schema
-- SAFETY: Existing codes and deliveries keep their original sender.
-- ROLLBACK: Retain both columns and finish pending dedicated deliveries before reverting the sender.
ALTER TABLE secret_santa_bot_codes ADD COLUMN IF NOT EXISTS dedicated_bot boolean NOT NULL DEFAULT false;
ALTER TABLE secret_santa_bot_delivery ADD COLUMN IF NOT EXISTS dedicated_bot boolean NOT NULL DEFAULT false;
