-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent: adds nullable columns to tasks (no default, no backfill, no table rewrite) and creates one new empty log table (task_overdue_signals) with its primary key and one index. No existing row is changed or deleted and no task is closed by the migration.
-- ROLLBACK: Restore the previous application; it ignores the new columns and the scheduler job that writes task_overdue_signals no longer runs. The columns and the table can stay unused.

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS outcome text
    CHECK (outcome IN ('missed', 'excused', 'created_by_mistake'));
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS outcome_at timestamptz;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS outcome_by_user_id integer;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS outcome_reason text;

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS excuse_requested_at timestamptz;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS excuse_requested_by_user_id integer;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS excuse_reason text;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS excuse_decision text
    CHECK (excuse_decision IN ('excused', 'created_by_mistake', 'rejected'));
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS excuse_decided_at timestamptz;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS excuse_decided_by_user_id integer;

CREATE TABLE IF NOT EXISTS task_overdue_signals (
    task_id integer NOT NULL,
    due_at timestamptz NOT NULL,
    recipient_user_id integer NOT NULL,
    kind text NOT NULL CHECK (kind IN ('owner_60', 'owner_30', 'owner_10', 'duty_deadline', 'duty_120')),
    channel text NOT NULL CHECK (channel IN ('crm', 'telegram')),
    status text NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed', 'sent', 'skipped', 'failed', 'logged')),
    business_context text,
    message_id bigint,
    claimed_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz,
    -- One signal per task, deadline, person and kind: a changed deadline is a new trigger.
    PRIMARY KEY (task_id, due_at, recipient_user_id, kind, channel)
);

CREATE INDEX IF NOT EXISTS idx_task_overdue_signals_claimed_at
    ON task_overdue_signals (claimed_at);
