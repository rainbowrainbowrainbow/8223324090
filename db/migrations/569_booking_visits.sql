-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates one new empty table. No existing row is read or changed.
-- ROLLBACK: Restore the previous application; it ignores the table. Keep it: it holds the addresses people have typed in.

-- Where a mobile party agency goes for an event, and the road there. Kept apart from the event itself, because an
-- address has its own readers. Rules: docs/specs/agency-mode.md
CREATE TABLE IF NOT EXISTS booking_visits (
    -- The main booking of the event, never its linked copy.
    booking_id VARCHAR(50) PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
    business_context VARCHAR(64) NOT NULL DEFAULT 'event_genix',
    place_kind VARCHAR(20) NOT NULL DEFAULT 'home' CHECK (place_kind IN ('home', 'school', 'cafe', 'outdoor', 'other')),
    -- Empty while the event is preliminary and the address is not known yet.
    address VARCHAR(300) NOT NULL DEFAULT '',
    access_note VARCHAR(500) NOT NULL DEFAULT '',
    contact_name VARCHAR(100) NOT NULL DEFAULT '',
    contact_phone VARCHAR(40) NOT NULL DEFAULT '',
    -- A copy of the zone at the moment of saving: a later change of the zone does not rewrite the event.
    zone_name VARCHAR(80) NOT NULL DEFAULT '',
    road_minutes SMALLINT NOT NULL DEFAULT 0 CHECK (road_minutes BETWEEN 0 AND 600),
    travel_fee NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (travel_fee >= 0),
    setup_minutes SMALLINT NOT NULL DEFAULT 30 CHECK (setup_minutes BETWEEN 0 AND 600),
    pack_minutes SMALLINT NOT NULL DEFAULT 20 CHECK (pack_minutes BETWEEN 0 AND 600),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
);
