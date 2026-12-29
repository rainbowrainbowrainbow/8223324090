-- MIGRATION_KIND: schema
-- SAFETY: Creates one new empty table with IF NOT EXISTS. No existing row is read or changed.
-- ROLLBACK: Restore the previous application; it ignores the table. Keep the table, it records when the kitchen was ready.

CREATE TABLE IF NOT EXISTS kitchen_ready_marks (
    -- The only thing an event says about a mark.
    id BIGSERIAL NOT NULL UNIQUE,
    booking_id VARCHAR(50) NOT NULL,
    serving_time VARCHAR(5) NOT NULL,
    -- Fingerprint of the day, dishes and quantities the mark was given for. Other dishes: the mark does not count.
    dishes VARCHAR(64) NOT NULL,
    ready_at TIMESTAMPTZ,
    ready_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (booking_id, serving_time)
);
