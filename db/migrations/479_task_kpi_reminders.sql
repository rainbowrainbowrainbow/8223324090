-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent: creates one new empty log table (task_kpi_reminders) with its primary key and one index. No existing table or row is read, changed or deleted. Nothing is sent by the migration itself; the scheduler writes a row only when it claims one reminder for one recipient.
-- ROLLBACK: Restore the previous application; the scheduler job that writes this table then no longer runs. The empty or filled log table can stay unused or be dropped later with DROP TABLE IF EXISTS task_kpi_reminders once no release reads it.

CREATE TABLE IF NOT EXISTS task_kpi_reminders (
    task_id integer NOT NULL,
    due_at timestamptz NOT NULL,
    recipient_user_id integer NOT NULL,
    kind text NOT NULL CHECK (kind IN ('owner', 'manager')),
    channel text NOT NULL CHECK (channel IN ('crm', 'telegram')),
    status text NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed', 'sent', 'skipped', 'failed')),
    business_context text,
    message_id bigint,
    claimed_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz,
    -- One reminder per task, deadline, person and channel: a changed deadline is a new trigger.
    PRIMARY KEY (task_id, due_at, recipient_user_id, kind, channel)
);

CREATE INDEX IF NOT EXISTS idx_task_kpi_reminders_claimed_at
    ON task_kpi_reminders (claimed_at);
