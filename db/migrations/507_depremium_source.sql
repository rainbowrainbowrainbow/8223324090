-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Adds nullable columns and one partial unique index on a new column. No existing accrual, template or setting is updated or deleted; NULL deduction_source keeps the current meaning (from salary). No approver is chosen here, so nobody can approve until scripts/provision-depremium-approver.sql is run after the release or the owner chooses in the settings.
-- ROLLBACK: Revert the application only. Do not void premium-sourced records: the previous version deducts the same sums, and voiding would return the money. The nullable columns and the index can stay; drop them later only when no record uses deduction_source = 'premium'.
-- OPERATOR_APPROVAL: required

-- NULL = from salary: this is what every record written before this migration means.
ALTER TABLE salary_adjustments
    ADD COLUMN IF NOT EXISTS deduction_source VARCHAR(10)
        CHECK (deduction_source IN ('salary', 'premium'));

-- Reason of a rejected or voided depremium; voided_* only when an applied one was cancelled.
ALTER TABLE salary_adjustments ADD COLUMN IF NOT EXISTS void_reason TEXT;
ALTER TABLE salary_adjustments ADD COLUMN IF NOT EXISTS voided_by VARCHAR(100);
ALTER TABLE salary_adjustments ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ;

-- What caused the record: a submitted form now, a missed task later. One live record per cause.
ALTER TABLE salary_adjustments ADD COLUMN IF NOT EXISTS event_key VARCHAR(160);
CREATE UNIQUE INDEX IF NOT EXISTS uq_salary_adjustments_live_event
    ON salary_adjustments (event_key)
    WHERE event_key IS NOT NULL AND status IN ('pending_review', 'applied');

-- NULL = use the general setting of the business.
ALTER TABLE depremium_templates
    ADD COLUMN IF NOT EXISTS deduction_source VARCHAR(10)
        CHECK (deduction_source IN ('salary', 'premium'));
