-- MIGRATION_KIND: mixed
-- SAFETY: Additive and idempotent. Adds pay_mode/pay_share to profession_shift_templates (default 'hourly', so every existing template keeps hourly pay) and a nullable shift_template_id link on hr_shift_segments (ON DELETE SET NULL). Only the two rows seeded by migration 473 (created_by = 'migration_473', wardrobe/waiter, still on the default hourly mode) are switched to fixed_share 0.5; templates created by users are never touched. No staff, schedule, hr_shift, attendance or payroll row is changed: segments get the link only when saved from the schedule after this release.
-- ROLLBACK: Restore the previous application; the new columns can stay unused. To remove them, export them first, then ALTER TABLE hr_shift_segments DROP COLUMN shift_template_id and ALTER TABLE profession_shift_templates DROP COLUMN pay_share, DROP COLUMN pay_mode. Payroll then pays those days hourly again.
-- DATA_SCOPE: profession_shift_templates rows with created_by = 'migration_473' and name 'Вечірня' (seeded by migration 473 for wardrobe and waiter); owner decision 2026-12-17: a 0.5 template pays half of the fixed per-shift (day) rate of the profession, not half the hourly rate.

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

UPDATE profession_shift_templates
SET pay_mode = 'fixed_share', pay_share = 0.5, updated_at = NOW()
WHERE created_by = 'migration_473'
  AND name = 'Вечірня'
  AND profession_key IN ('wardrobe', 'waiter')
  AND pay_mode = 'hourly';
