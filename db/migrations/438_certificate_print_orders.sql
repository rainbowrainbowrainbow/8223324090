-- MIGRATION_KIND: schema
-- SAFETY: Adds a new outbox table and partial queue index. No existing tables or records are modified.
-- ROLLBACK: Disable the certificate printer configuration and roll back the application. Preserve outbox records.
CREATE TABLE IF NOT EXISTS certificate_print_orders (
    id uuid PRIMARY KEY,
    operator_id bigint NOT NULL,
    request_id uuid NOT NULL,
    request_payload jsonb NOT NULL,
    batch_group_id text NOT NULL UNIQUE,
    location_id text NOT NULL,
    device_id text NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','submitted','failed','unknown')),
    created_at timestamptz NOT NULL DEFAULT now(),
    claimed_at timestamptz,
    finished_at timestamptz,
    UNIQUE (operator_id, request_id)
);
CREATE INDEX IF NOT EXISTS certificate_print_orders_pending_idx
    ON certificate_print_orders (location_id, device_id, created_at) WHERE status = 'queued';
