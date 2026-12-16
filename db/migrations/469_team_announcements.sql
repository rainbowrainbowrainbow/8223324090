-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates one empty table for internal team announcements (dashboard П-5 = C, D-06) and its read index; reads and changes no existing rows. The park speaker table `announcements` is left untouched.
-- ROLLBACK: Restore the previous application; the dashboard widget falls back to its empty state. Retain the table for recovery, or drop it later once no release reads it.
CREATE TABLE IF NOT EXISTS team_announcements (
    id serial PRIMARY KEY,
    business_context text NOT NULL DEFAULT 'event_genix',
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160 AND title = btrim(title)),
    body text NOT NULL DEFAULT '' CHECK (length(body) <= 4000),
    -- Empty array = everyone in the business; otherwise the roles that see the post.
    audience_roles text[] NOT NULL DEFAULT '{}'::text[],
    pinned boolean NOT NULL DEFAULT false,
    starts_at timestamptz NOT NULL DEFAULT now(),
    ends_at timestamptz,
    created_by integer REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    archived_at timestamptz,
    archived_by integer REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT team_announcements_window CHECK (ends_at IS NULL OR ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS team_announcements_live
    ON team_announcements (business_context, pinned DESC, starts_at DESC)
    WHERE archived_at IS NULL;
