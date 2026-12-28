-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates one new empty table that only services/depremiumTest.js reads. No payroll table, accrual, template or setting is read, updated or deleted.
-- ROLLBACK: Revert the application. The table is unused by payroll and can stay; drop depremium_test_records later only if the trial records are no longer needed.

-- Trial depremiums live apart from salary_adjustments, so no payroll query, report,
-- employee profile or staff history can pick them up.
-- staff_id has no foreign key on purpose: staff deletion counts every reference to staff
-- as a blocker, and a trial record must not block work with a real employee card.
CREATE TABLE IF NOT EXISTS depremium_test_records (
    id SERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL,
    staff_id INTEGER NOT NULL,
    month VARCHAR(7) NOT NULL CHECK (month ~ '^[0-9]{4}-[0-9]{2}$'),
    amount INTEGER NOT NULL CHECK (amount > 0),
    reason TEXT NOT NULL,
    template_id INTEGER REFERENCES depremium_templates(id) ON DELETE SET NULL,
    violation_date DATE NOT NULL,
    evidence_note TEXT,
    evidence_url TEXT,
    deduction_source VARCHAR(10) NOT NULL CHECK (deduction_source IN ('salary', 'premium')),
    repeat_index INTEGER NOT NULL DEFAULT 0,
    status VARCHAR(20) NOT NULL DEFAULT 'pending_review'
        CHECK (status IN ('pending_review', 'applied', 'rejected', 'voided')),
    event_key VARCHAR(160),
    created_by VARCHAR(100) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_by VARCHAR(100),
    decided_at TIMESTAMPTZ,
    -- Which live rule the decision would have broken: the trial shows it instead of refusing.
    rule_note VARCHAR(20) CHECK (rule_note IN ('self_approval', 'own_card')),
    voided_by VARCHAR(100),
    voided_at TIMESTAMPTZ,
    void_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_depremium_test_records_month
    ON depremium_test_records (business_context, month);

-- One live record per submitted form.
CREATE UNIQUE INDEX IF NOT EXISTS uq_depremium_test_records_live_event
    ON depremium_test_records (business_context, event_key)
    WHERE event_key IS NOT NULL AND status IN ('pending_review', 'applied');
