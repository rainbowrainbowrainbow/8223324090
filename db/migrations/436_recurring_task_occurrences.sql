-- MIGRATION_KIND: schema
-- SAFETY: Additive, idempotent table for recurring task receipts. Existing tasks and templates are preserved.
-- ROLLBACK: Revert the recurring writer and keep receipts and task links for reconciliation.

CREATE TABLE IF NOT EXISTS recurring_task_occurrences (
    business_context VARCHAR(64) NOT NULL,
    template_id INTEGER NOT NULL,
    occurrence_date DATE NOT NULL,
    task_id INTEGER,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (business_context, template_id, occurrence_date)
);
