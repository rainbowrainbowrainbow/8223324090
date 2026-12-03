-- MIGRATION_KIND: schema
-- SAFETY: Additive diagnostic table and index only. Existing CRM data is unaffected.
-- ROLLBACK: Disable diagnostic ingestion. Keep collected records for the configured retention period.

CREATE TABLE IF NOT EXISTS location_console_diagnostic_events (
    scope_id text NOT NULL,
    device_id text NOT NULL,
    event_id uuid NOT NULL,
    occurred_at timestamptz NOT NULL,
    area text NOT NULL,
    outcome text NOT NULL,
    app_version text NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (scope_id, device_id, event_id)
);

CREATE INDEX IF NOT EXISTS location_console_diagnostic_events_received_at_idx
    ON location_console_diagnostic_events (received_at);
