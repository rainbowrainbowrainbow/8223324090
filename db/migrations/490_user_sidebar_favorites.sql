-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent: creates one new empty table user_sidebar_favorites. No existing table, row or right is read or changed. Each row keeps the menu favorites of one person in one business.
-- ROLLBACK: Restore the previous application; it never reads the table and falls back to the favorites kept in the browser. After no release reads it, DROP TABLE IF EXISTS user_sidebar_favorites.

CREATE TABLE IF NOT EXISTS user_sidebar_favorites (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    business_context VARCHAR(64) NOT NULL,
    hrefs JSONB NOT NULL DEFAULT '[]'::jsonb,
    source TEXT NOT NULL DEFAULT 'manual',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, business_context),
    CONSTRAINT user_sidebar_favorites_hrefs_array CHECK (jsonb_typeof(hrefs) = 'array'),
    CONSTRAINT user_sidebar_favorites_source_known CHECK (source IN ('import', 'manual'))
);
