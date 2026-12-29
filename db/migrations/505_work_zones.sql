-- MIGRATION_KIND: schema
-- SAFETY: Only adds one table and nullable columns. No zone is created; the start zones come with scripts/provision-location-rounds-test.sql. Existing tasks, rules and people are not touched.
-- ROLLBACK: Roll back application code first. Keep the additive table and columns to preserve who was responsible for a zone.

CREATE TABLE IF NOT EXISTS work_zones (
    id SERIAL PRIMARY KEY,
    business_context TEXT NOT NULL,
    code TEXT,
    name TEXT NOT NULL,
    owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    deputy_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    group_keys TEXT[] NOT NULL DEFAULT '{}',
    sort_order INTEGER NOT NULL DEFAULT 0,
    archived_at TIMESTAMPTZ,
    updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (business_context, code),
    CHECK (cardinality(group_keys) = 0 OR (owner_user_id IS NULL AND deputy_user_id IS NULL))
);

ALTER TABLE location_round_items ADD COLUMN IF NOT EXISTS zone_id INTEGER REFERENCES work_zones(id) ON DELETE SET NULL;
ALTER TABLE task_subtasks ADD COLUMN IF NOT EXISTS zone_id INTEGER REFERENCES work_zones(id) ON DELETE SET NULL;
ALTER TABLE task_checklist_repairs
    ADD COLUMN IF NOT EXISTS checked_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS checked_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS reminded_at TIMESTAMPTZ;
