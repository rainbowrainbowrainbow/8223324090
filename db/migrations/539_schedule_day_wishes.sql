-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates one new empty table. No existing row is read or changed.
-- ROLLBACK: Restore the previous application. Keep the table: it holds what people have answered. The switch comes with 540.

-- One row is one question to one person about one half of a month. `days` stays empty until they answer;
-- an answer without days means that every day suits them. The schedule itself is never written from here.
CREATE TABLE IF NOT EXISTS schedule_day_wishes (
    id BIGSERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL DEFAULT 'event_genix',
    staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
    period_start DATE NOT NULL,
    period_end DATE NOT NULL,
    asked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    days DATE[],
    -- The last time the answer became different.
    answered_at TIMESTAMPTZ,
    CHECK (period_end >= period_start),
    CHECK ((days IS NULL) = (answered_at IS NULL)),
    UNIQUE (business_context, period_start, staff_id)
);
