-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates profession_shift_templates (named shift templates per profession: name, start, end, ISO weekdays) and its active-template index with IF NOT EXISTS. Writes no rows; the built-in «Вечірня 15:30–20:00» for wardrobe and waiter is a read-time default in services/professionShiftTemplates.js. No staff, schedule, hr_shift, attendance or payroll row is read for change or written; pay stays hourly from actual hours.
-- ROLLBACK: Restore the previous application; the table can stay unused, or be exported and dropped with DROP TABLE profession_shift_templates once no release reads it.

CREATE TABLE IF NOT EXISTS profession_shift_templates (
    id BIGSERIAL PRIMARY KEY,
    profession_key VARCHAR(64) NOT NULL,
    name VARCHAR(80) NOT NULL,
    start_time TIME NOT NULL,
    end_time TIME NOT NULL,
    weekdays SMALLINT[] NOT NULL DEFAULT '{1,2,3,4,5,6,7}',
    sort_order INTEGER NOT NULL DEFAULT 100,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_by VARCHAR(100),
    updated_by VARCHAR(100),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_profession_shift_templates_name UNIQUE (profession_key, name),
    CONSTRAINT chk_profession_shift_templates_time CHECK (start_time <> end_time),
    CONSTRAINT chk_profession_shift_templates_weekdays CHECK (
        cardinality(weekdays) BETWEEN 1 AND 7
        AND weekdays <@ ARRAY[1,2,3,4,5,6,7]::smallint[]
    )
);

CREATE INDEX IF NOT EXISTS idx_profession_shift_templates_active
    ON profession_shift_templates(profession_key, sort_order)
    WHERE is_active = true;
