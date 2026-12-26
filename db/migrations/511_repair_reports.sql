-- MIGRATION_KIND: schema
-- SAFETY: Two new tables and nothing else. Both reports are off and have no recipients until somebody saves the settings.
-- ROLLBACK: Roll back application code first. Keep the tables so that the settings and the record of sent reports are not lost.

CREATE TABLE IF NOT EXISTS repair_report_settings (
    business_context TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('daily', 'weekly')),
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    -- daily: minutes after the opening; weekly: minutes after midnight on Monday, Kyiv time.
    send_minutes INTEGER NOT NULL CHECK (send_minutes BETWEEN 0 AND 1439),
    recipient_user_ids INTEGER[] NOT NULL DEFAULT '{}',
    channel_mode TEXT NOT NULL DEFAULT 'crm' CHECK (channel_mode IN ('crm', 'telegram', 'both')),
    updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (business_context, kind)
);

-- One row is one right to send, so a restart or a second worker never repeats a report.
CREATE TABLE IF NOT EXISTS repair_report_deliveries (
    business_context TEXT NOT NULL,
    kind TEXT NOT NULL,
    report_date DATE NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed', 'sent', 'failed', 'empty')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (business_context, kind, report_date, user_id, channel)
);
