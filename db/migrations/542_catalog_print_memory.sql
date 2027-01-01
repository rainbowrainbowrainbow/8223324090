-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates three new empty tables. No existing row is read or changed.
-- ROLLBACK: Restore the previous application. Keep the tables: they hold what was printed and who confirmed it.

-- One row is one version of one page exactly as it went to the printer. Rows are never changed afterwards.
CREATE TABLE IF NOT EXISTS catalog_print_sheets (
    id BIGSERIAL PRIMARY KEY,
    catalog_type VARCHAR(32) NOT NULL,
    page_no VARCHAR(8) NOT NULL,
    version INTEGER NOT NULL CHECK (version > 0),
    content JSONB NOT NULL,
    price_date DATE NOT NULL,
    prepared_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    prepared_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    UNIQUE (catalog_type, page_no, version)
);

-- What lies in each folder right now. Only a person's confirmation writes here, printing alone does not.
CREATE TABLE IF NOT EXISTS catalog_print_folders (
    catalog_type VARCHAR(32) NOT NULL,
    place VARCHAR(64) NOT NULL,
    page_no VARCHAR(8) NOT NULL,
    sheet_id BIGINT NOT NULL REFERENCES catalog_print_sheets(id),
    confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    PRIMARY KEY (catalog_type, place, page_no)
);

CREATE TABLE IF NOT EXISTS catalog_print_state (
    catalog_type VARCHAR(32) PRIMARY KEY,
    -- Positions that the park chose not to print.
    hidden_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    -- When each temporarily missing position was first seen missing: { id: ISO time }.
    missing_since JSONB NOT NULL DEFAULT '{}'::jsonb,
    -- The single print task, the difference it describes and the difference that is still settling.
    task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    task_hash TEXT,
    pending_hash TEXT,
    first_changed_at TIMESTAMPTZ,
    changed_at TIMESTAMPTZ
);
