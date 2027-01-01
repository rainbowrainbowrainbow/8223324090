-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates two new empty tables. dashboard_configs, the settings of the old dashboard, is not touched.
-- ROLLBACK: Restore the previous application: the old dashboard reads its own table. Keep these tables, they hold the sets people have made.

-- Pages of the dashboard «Пазл». Every save adds a row with the next revision, so an earlier set can be returned.
-- A row without a revision is a variant that lost to a save from another device: it is kept aside, never shown as the current one.
CREATE TABLE IF NOT EXISTS dashboard_page_versions (
    id BIGSERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    business_context VARCHAR(64) NOT NULL,
    revision INTEGER CHECK (revision > 0),
    pages JSONB NOT NULL CHECK (jsonb_typeof(pages) = 'array'),
    device VARCHAR(16) CHECK (device IN ('phone', 'tablet', 'desktop')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (user_id, business_context, revision)
);

-- Which dashboard a person opens. No row: the old one.
CREATE TABLE IF NOT EXISTS dashboard_views (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    view VARCHAR(16) NOT NULL CHECK (view IN ('classic', 'pages')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
