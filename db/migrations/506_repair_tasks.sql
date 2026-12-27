-- MIGRATION_KIND: schema
-- SAFETY: Two nullable columns and one partial index on tasks. No existing row is changed: old checklist repairs are recognised by their source.
-- ROLLBACK: Roll back application code first. Keep the nullable columns so that zones and hold reasons are not lost.

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS repair_zone_id INTEGER REFERENCES work_zones(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS hold_reason TEXT;
CREATE INDEX IF NOT EXISTS idx_tasks_repairs ON tasks (created_at) WHERE category = 'repair' OR source_type = 'checklist_repair';
