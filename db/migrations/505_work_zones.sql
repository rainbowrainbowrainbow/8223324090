-- MIGRATION_KIND: mixed
-- SAFETY: Additive table and nullable columns plus an idempotent seed of park zones. Existing tasks, rules and people are not touched.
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
ALTER TABLE location_round_settings ADD COLUMN IF NOT EXISTS observer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE task_checklist_repairs
    ADD COLUMN IF NOT EXISTS checked_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS checked_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS reminded_at TIMESTAMPTZ;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM work_zones WHERE business_context = 'event_genix') THEN
        RETURN;
    END IF;

    INSERT INTO work_zones (business_context, code, name, group_keys, sort_order) VALUES
        ('event_genix', 'games', 'Ігрові зони', '{}', 1),
        ('event_genix', 'tech', 'Техніка', '{}', 2),
        ('event_genix', 'cleaning', 'Чистота', '{cleaners}', 3),
        ('event_genix', 'kitchen', 'Кухня', '{kitchen}', 4),
        ('event_genix', 'party_rooms', 'Кімнати для свят', '{cleaners,waiters}', 5),
        ('event_genix', 'bar', 'Бар', '{barista}', 6),
        ('event_genix', 'shift', 'Організація зміни', '{}', 7);

    -- The names below only carry over today's behaviour once; from now on the people are chosen in settings.
    UPDATE work_zones zone SET owner_user_id = person.id
    FROM (SELECT MIN(id) AS id FROM users
          WHERE is_active IS DISTINCT FROM FALSE AND role = 'senior_instructor'
            AND lower(regexp_replace(btrim(name), '\s+', ' ', 'g')) IN ('бугера назар', 'назар бугера')
          HAVING COUNT(*) = 1) person
    WHERE zone.business_context = 'event_genix' AND zone.code = 'games';

    UPDATE location_round_settings settings SET observer_user_id = person.id
    FROM (SELECT MIN(id) AS id FROM users
          WHERE is_active IS DISTINCT FROM FALSE AND role = 'director'
            AND lower(regexp_replace(btrim(name), '\s+', ' ', 'g')) IN ('наталія', 'наталія федорова', 'федорова наталія')
          HAVING COUNT(*) = 1) person
    WHERE settings.business_context = 'event_genix' AND settings.observer_user_id IS NULL;

    UPDATE location_round_items item SET zone_id = zone.id
    FROM location_round_rules rule, work_zones zone,
         (VALUES (1, 'tech'), (2, 'shift'), (3, 'tech'), (4, 'shift'), (5, 'cleaning'), (6, 'cleaning'), (7, 'games'),
                 (8, 'games'), (9, 'games'), (10, 'games'), (11, 'bar'), (12, 'party_rooms'), (13, 'cleaning'), (14, 'shift')
         ) AS start(position, code)
    WHERE rule.id = item.rule_id AND rule.business_context = 'event_genix' AND rule.title = 'Ранковий обхід'
      AND item.zone_id IS NULL AND start.position = item.sort_order
      AND zone.business_context = 'event_genix' AND zone.code = start.code;
END $$;
