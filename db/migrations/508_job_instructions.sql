-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates two empty tables, their indexes, one trigger function and triggers on these new tables only. No existing row or table changes; no instruction text is seeded here because the repository is public.
-- ROLLBACK: Stop using /job-instructions, export job_instruction_acknowledgements if any signatures exist, then DROP TABLE job_instruction_acknowledgements, job_instruction_versions and DROP FUNCTION protect_job_instruction_history().

CREATE TABLE IF NOT EXISTS job_instruction_versions (
    id bigserial PRIMARY KEY,
    profession_key varchar(64) NOT NULL,
    status varchar(16) NOT NULL DEFAULT 'draft',
    version_number integer,
    version_label varchar(40) NOT NULL DEFAULT '',
    title varchar(200) NOT NULL,
    sections jsonb NOT NULL DEFAULT '[]'::jsonb,
    importance varchar(16) NOT NULL DEFAULT 'important',
    change_note text NOT NULL DEFAULT '',
    revision integer NOT NULL DEFAULT 1,
    created_by integer REFERENCES users(id) ON DELETE SET NULL,
    created_by_name varchar(200) NOT NULL DEFAULT '',
    updated_by_name varchar(200) NOT NULL DEFAULT '',
    published_by_name varchar(200) NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    published_at timestamptz,
    CONSTRAINT job_instruction_versions_status_chk CHECK (status IN ('draft', 'published')),
    CONSTRAINT job_instruction_versions_importance_chk CHECK (importance IN ('important', 'minor')),
    CONSTRAINT job_instruction_versions_sections_chk CHECK (jsonb_typeof(sections) = 'array'),
    CONSTRAINT job_instruction_versions_published_chk CHECK (
        (status = 'draft' AND version_number IS NULL AND published_at IS NULL)
        OR (status = 'published' AND version_number > 0 AND published_at IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_job_instruction_versions_draft
    ON job_instruction_versions (profession_key) WHERE status = 'draft';
CREATE UNIQUE INDEX IF NOT EXISTS uq_job_instruction_versions_number
    ON job_instruction_versions (profession_key, version_number) WHERE status = 'published';

CREATE TABLE IF NOT EXISTS job_instruction_acknowledgements (
    id bigserial PRIMARY KEY,
    version_id bigint NOT NULL REFERENCES job_instruction_versions(id) ON DELETE RESTRICT,
    staff_id integer NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
    user_id integer REFERENCES users(id) ON DELETE SET NULL,
    staff_name varchar(200) NOT NULL,
    break_max_count integer,
    break_max_total_minutes integer,
    acknowledged_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_job_instruction_acknowledgements UNIQUE (version_id, staff_id)
);

CREATE INDEX IF NOT EXISTS idx_job_instruction_acknowledgements_staff
    ON job_instruction_acknowledgements (staff_id);

-- A published text and a signature are evidence: only the account link may be
-- cleared (ON DELETE SET NULL when an account is removed).
CREATE OR REPLACE FUNCTION protect_job_instruction_history() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME = 'job_instruction_versions' THEN
        IF OLD.status = 'draft' THEN
            IF TG_OP = 'DELETE' THEN
                RETURN OLD;
            END IF;
            RETURN NEW;
        END IF;
        IF TG_OP = 'UPDATE' AND NEW.created_by IS NULL
           AND to_jsonb(NEW) - 'created_by' = to_jsonb(OLD) - 'created_by' THEN
            RETURN NEW;
        END IF;
    ELSIF TG_OP = 'UPDATE' AND NEW.user_id IS NULL
          AND to_jsonb(NEW) - 'user_id' = to_jsonb(OLD) - 'user_id' THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Published job instructions and acknowledgements are immutable'
        USING ERRCODE = 'integrity_constraint_violation';
END
$$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger
                    WHERE tgname = 'trg_protect_job_instruction_versions'
                      AND tgrelid = 'job_instruction_versions'::regclass) THEN
        CREATE TRIGGER trg_protect_job_instruction_versions
            BEFORE UPDATE OR DELETE ON job_instruction_versions
            FOR EACH ROW EXECUTE FUNCTION protect_job_instruction_history();
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger
                    WHERE tgname = 'trg_protect_job_instruction_acknowledgements'
                      AND tgrelid = 'job_instruction_acknowledgements'::regclass) THEN
        CREATE TRIGGER trg_protect_job_instruction_acknowledgements
            BEFORE UPDATE OR DELETE ON job_instruction_acknowledgements
            FOR EACH ROW EXECUTE FUNCTION protect_job_instruction_history();
    END IF;
END
$$;
