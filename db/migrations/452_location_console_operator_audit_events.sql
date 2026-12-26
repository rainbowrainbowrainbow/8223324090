-- MIGRATION_KIND: schema
-- SAFETY: An additive, empty, idempotent audit table. Existing operator and audio records are unchanged.
-- ROLLBACK: Disable the audit receiver and retain its table for reconciliation.

CREATE TABLE IF NOT EXISTS location_console_operator_audit_events (
    scope_id text NOT NULL,
    device_id text NOT NULL,
    event_id uuid NOT NULL,
    occurred_at timestamptz NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    event jsonb NOT NULL,
    PRIMARY KEY (scope_id, device_id, event_id)
);

CREATE INDEX IF NOT EXISTS location_console_operator_audit_received_idx
    ON location_console_operator_audit_events (received_at);
