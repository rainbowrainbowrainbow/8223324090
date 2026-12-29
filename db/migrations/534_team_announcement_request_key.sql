-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Adds one empty column and a unique index over it. No existing row is read or changed.
-- ROLLBACK: Restore the previous application. Keep the column and the index: the older version leaves the column empty.

-- The number of one publishing attempt, made by the page. When the answer is lost, the same attempt sent again returns
-- the announcement it has already created.
ALTER TABLE team_announcements ADD COLUMN IF NOT EXISTS request_key VARCHAR(64);
CREATE UNIQUE INDEX IF NOT EXISTS team_announcements_request_key ON team_announcements (created_by, request_key) WHERE request_key IS NOT NULL;
