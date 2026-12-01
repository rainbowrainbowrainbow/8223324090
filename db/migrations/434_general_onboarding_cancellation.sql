-- MIGRATION_KIND: schema
-- SAFETY: Allow a terminal cancelled state for general onboarding. No rows are changed.
-- OPERATOR_APPROVAL: required
-- ROLLBACK: Resolve any cancelled rows with owner approval before restoring the previous status constraint and index predicate.

ALTER TABLE onboarding_progress
    DROP CONSTRAINT chk_onboarding_progress_status_v254,
    ADD CONSTRAINT chk_onboarding_progress_status_v434
        CHECK (status IN ('in_progress', 'completed', 'blocked', 'ready')
               OR (status = 'cancelled' AND profession_key IS NULL));

DROP INDEX uq_onboarding_progress_active_general_v289;
CREATE UNIQUE INDEX uq_onboarding_progress_active_general_v434
    ON onboarding_progress(staff_id)
    WHERE profession_key IS NULL
      AND status NOT IN ('completed', 'cancelled');
