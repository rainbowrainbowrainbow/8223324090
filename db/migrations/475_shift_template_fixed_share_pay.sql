-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Adds pay_mode/pay_share to profession_shift_templates (default 'hourly', so every existing template keeps hourly pay) and a nullable shift_template_id link on hr_shift_segments (ON DELETE SET NULL). Writes no rows: the built-in «Вечірня» (fixed_share 0.5, owner decision 2026-12-17) is a code default in services/professionShiftTemplates.js and becomes a row only when a schedule save first uses it. No staff, schedule, hr_shift, attendance or payroll row is changed: segments get the link only when saved from the schedule after this release.
-- ROLLBACK: Restore the previous application; the new columns can stay unused. To remove them, export them first, then ALTER TABLE hr_shift_segments DROP COLUMN shift_template_id and ALTER TABLE profession_shift_templates DROP COLUMN pay_share, DROP COLUMN pay_mode. Payroll then pays those days hourly again.

ALTER TABLE profession_shift_templates
    ADD COLUMN IF NOT EXISTS pay_mode VARCHAR(16) NOT NULL DEFAULT 'hourly';

ALTER TABLE profession_shift_templates
    ADD COLUMN IF NOT EXISTS pay_share NUMERIC(4,2);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_profession_shift_templates_pay'
    ) THEN
        ALTER TABLE profession_shift_templates
            ADD CONSTRAINT chk_profession_shift_templates_pay CHECK (
                (pay_mode = 'hourly' AND pay_share IS NULL)
                OR (pay_mode = 'fixed_share' AND pay_share > 0 AND pay_share <= 1)
            );
    END IF;
END $$;

ALTER TABLE hr_shift_segments
    ADD COLUMN IF NOT EXISTS shift_template_id BIGINT
        REFERENCES profession_shift_templates(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_hr_shift_segments_shift_template
    ON hr_shift_segments(shift_template_id)
    WHERE shift_template_id IS NOT NULL;
