-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates the new table schedule_unlock_requests for «Відкрити період» (Г21): a schedule editor asks to reopen past schedule days, an approver decides, and an approval opens those days for that editor for 24 hours. No existing row is read or changed.
-- ROLLBACK: Restore the previous application; past days then stay closed with no way to reopen them. The unused table can stay or be dropped later once no release reads it.
CREATE TABLE IF NOT EXISTS schedule_unlock_requests (
    id SERIAL PRIMARY KEY,
    business_context TEXT NOT NULL DEFAULT 'event_genix',
    requester_user_id INTEGER NOT NULL,
    date_from DATE NOT NULL,
    date_to DATE NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    decided_by_user_id INTEGER,
    decided_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT schedule_unlock_requests_status_check CHECK (status IN ('pending', 'approved', 'rejected')),
    CONSTRAINT schedule_unlock_requests_range_check CHECK (date_to >= date_from),
    CONSTRAINT schedule_unlock_requests_grant_check CHECK (status <> 'approved' OR expires_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_schedule_unlock_requests_grants
    ON schedule_unlock_requests (requester_user_id, expires_at)
    WHERE status = 'approved';
CREATE INDEX IF NOT EXISTS idx_schedule_unlock_requests_pending
    ON schedule_unlock_requests (requester_user_id, date_from, date_to)
    WHERE status = 'pending';