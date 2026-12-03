-- MIGRATION_KIND: schema
-- SAFETY: Creates an isolated table for the latest QR printer heartbeat. No existing orders or certificates are changed.
-- ROLLBACK: Roll back the application and preserve the station diagnostics table.
CREATE TABLE IF NOT EXISTS certificate_printer_station_status (
    location_id text NOT NULL,
    device_id text NOT NULL,
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    state text NOT NULL CHECK (state IN ('ready', 'paused', 'blocked')),
    reason text,
    queue_name text,
    app_version text NOT NULL,
    build_id text NOT NULL,
    PRIMARY KEY (location_id, device_id)
);
