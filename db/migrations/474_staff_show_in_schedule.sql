-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Adds staff.show_in_schedule (boolean, NOT NULL, DEFAULT true), so every existing and new person stays visible in the staff schedule. No existing row is switched off; payroll, attendance and booking filters do not read the column.
-- ROLLBACK: Restore the previous application; the column can stay unused, or be dropped later with ALTER TABLE staff DROP COLUMN IF EXISTS show_in_schedule once no release reads it.

ALTER TABLE staff ADD COLUMN IF NOT EXISTS show_in_schedule boolean NOT NULL DEFAULT true;
