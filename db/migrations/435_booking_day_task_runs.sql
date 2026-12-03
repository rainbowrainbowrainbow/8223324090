-- MIGRATION_KIND: schema
-- SAFETY: Additive, idempotent journal and pending-run index. No current rule or task rows change.
-- ROLLBACK: Revert application writers and workers. Preserve this journal, including task links, for review.

CREATE TABLE IF NOT EXISTS booking_day_task_runs (
    id BIGSERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL,
    rule_id TEXT NOT NULL,
    booking_id VARCHAR(50) NOT NULL,
    action_key VARCHAR(30) NOT NULL DEFAULT 'create_task',
    rule_snapshot JSONB NOT NULL,
    booking_date VARCHAR(20),
    booking_time VARCHAR(10),
    event_received_at TIMESTAMPTZ NOT NULL,
    planned_at TIMESTAMPTZ,
    event_starts_at TIMESTAMPTZ,
    deadline_at TIMESTAMPTZ,
    status VARCHAR(20) NOT NULL CHECK (status IN ('scheduled', 'created', 'skipped', 'retrying', 'failed')),
    reason TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ,
    executed_at TIMESTAMPTZ,
    task_id INTEGER,
    UNIQUE (business_context, rule_id, booking_id, action_key)
);

CREATE INDEX IF NOT EXISTS idx_booking_day_task_pending
    ON booking_day_task_runs (business_context, planned_at, id) WHERE status IN ('scheduled', 'retrying');

CREATE INDEX IF NOT EXISTS idx_booking_day_task_history
    ON booking_day_task_runs (business_context, id DESC);
