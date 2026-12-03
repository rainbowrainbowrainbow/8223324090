-- MIGRATION_KIND: schema
-- SAFETY: Adds an empty registry with device-bound keys and one enabled station per location. Existing print jobs are preserved.
-- ROLLBACK: Roll back the application and preserve registry entries. Verify the legacy station configuration before resuming print.
CREATE TABLE IF NOT EXISTS certificate_printer_station_registry (
    device_id text PRIMARY KEY,
    location_id text NOT NULL,
    label text NOT NULL,
    public_origin text NOT NULL,
    token_sha256 text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    registered_by bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS certificate_printer_one_active_station_per_location
    ON certificate_printer_station_registry(location_id) WHERE enabled;
