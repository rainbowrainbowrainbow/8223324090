-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates four empty tables. No existing row is read, updated or deleted.
-- ROLLBACK: Restore the previous application first. Keep the tables: they hold refusals and "never call" answers. DROP TABLE only after an export.

-- One call record per child and birthday year. The name, birthday and group are a snapshot:
-- a child row may be replaced by the next save of its lead, the answer must survive that.
CREATE TABLE IF NOT EXISTS birthday_calls (
    id BIGSERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL,
    customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    child_id BIGINT REFERENCES customer_children(id) ON DELETE SET NULL,
    child_name TEXT,
    child_birthday DATE NOT NULL,
    birthday_on DATE NOT NULL,
    birthday_year INTEGER NOT NULL,
    temperature VARCHAR(8) NOT NULL CHECK (temperature IN ('warm', 'cold')),
    status VARCHAR(16) NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'booked', 'thinking', 'refused', 'closed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_call_on DATE,
    refusal_reason VARCHAR(32),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_birthday_calls_child_year
    ON birthday_calls (business_context, child_id, birthday_year) WHERE child_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_birthday_calls_family
    ON birthday_calls (business_context, customer_id, birthday_on);
CREATE INDEX IF NOT EXISTS idx_birthday_calls_due
    ON birthday_calls (business_context, birthday_on, status);

-- Every answer, append only. The last answer of a Kyiv day is the one that counts.
CREATE TABLE IF NOT EXISTS birthday_call_events (
    id BIGSERIAL PRIMARY KEY,
    call_id BIGINT NOT NULL REFERENCES birthday_calls(id) ON DELETE CASCADE,
    result VARCHAR(16) NOT NULL
        CHECK (result IN ('booked', 'thinking', 'no_answer', 'refused', 'wrong_number')),
    call_day DATE NOT NULL,
    callback_on DATE,
    refusal_reason VARCHAR(32),
    actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_name TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_birthday_call_events_call ON birthday_call_events (call_id, call_day, id);
CREATE INDEX IF NOT EXISTS idx_birthday_call_events_day ON birthday_call_events (call_day);

-- "Never call this family again". No unique key: two cards with this answer can be merged.
CREATE TABLE IF NOT EXISTS customer_call_optouts (
    id BIGSERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL,
    customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_call_optouts_customer
    ON customer_call_optouts (business_context, customer_id);

-- Whose party it is. The row counts only while the booking still belongs to customer_id. A row without a child and with is_birthday = false means "not a birthday".
CREATE TABLE IF NOT EXISTS booking_children (
    id BIGSERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL,
    booking_id VARCHAR(50) NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    child_id BIGINT REFERENCES customer_children(id) ON DELETE SET NULL,
    child_name TEXT,
    child_birthday DATE,
    is_birthday BOOLEAN NOT NULL DEFAULT TRUE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_booking_children_child
    ON booking_children (booking_id, child_id) WHERE child_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_booking_children_booking ON booking_children (booking_id);
CREATE INDEX IF NOT EXISTS idx_booking_children_child ON booking_children (child_id) WHERE child_id IS NOT NULL;
