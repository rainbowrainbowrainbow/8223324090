-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent: adds one boolean marker to leads. Every existing row keeps its rating and gets false, so nothing already rated changes. Only leads inserted later start as "not rated yet" (true). lead_type itself, stages, bookings, customers and rights are not read or changed.
-- ROLLBACK: Restore the previous application; it never reads the column and shows such leads as "quality", as before. After no release reads it, ALTER TABLE leads DROP COLUMN IF EXISTS lead_type_unrated.

ALTER TABLE leads ADD COLUMN IF NOT EXISTS lead_type_unrated BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE leads ALTER COLUMN lead_type_unrated SET DEFAULT true;
