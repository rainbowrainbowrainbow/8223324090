-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent: creates one new empty table user_sidebar_tiles. No existing table, row or right is read or changed. Each row keeps which menu counters one person switched on; no row means that all of them are off.
-- ROLLBACK: Restore the previous application; it never reads the table. After no release reads it, DROP TABLE IF EXISTS user_sidebar_tiles.

CREATE TABLE IF NOT EXISTS user_sidebar_tiles (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    tiles JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT user_sidebar_tiles_array CHECK (jsonb_typeof(tiles) = 'array')
);
