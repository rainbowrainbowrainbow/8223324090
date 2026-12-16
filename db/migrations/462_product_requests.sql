-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates an empty standalone table for Event Genix product requests from the public landing form; no existing leads are read, moved or changed.
-- ROLLBACK: Restore the previous application (landing requests go back to leads); export and then drop product_requests if it is no longer needed.

CREATE TABLE IF NOT EXISTS product_requests (
    id SERIAL PRIMARY KEY,
    client_name VARCHAR(120) NOT NULL,
    phone VARCHAR(40),
    package_label VARCHAR(80),
    park_name VARCHAR(160),
    contact_method VARCHAR(160),
    source_label VARCHAR(160),
    consent BOOLEAN NOT NULL DEFAULT FALSE,
    notes TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'new',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_product_requests_created
    ON product_requests (created_at DESC);
