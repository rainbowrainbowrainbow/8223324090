-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates three empty tables, one trigger function and one trigger on the new handover table. No existing row or table changes. The closing checklist stays off until a manager turns it on.
-- ROLLBACK: Turn the closing checklist off on /job-instructions, export shift_handovers if it has rows, then DROP TABLE shift_handovers, shift_closings, shift_closing_settings and DROP FUNCTION protect_shift_handovers().

CREATE TABLE IF NOT EXISTS shift_closing_settings (
    business_context text PRIMARY KEY,
    enabled boolean NOT NULL DEFAULT false,
    updated_by integer REFERENCES users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- One row per business and day: a restart or a second worker cannot create the list twice.
CREATE TABLE IF NOT EXISTS shift_closings (
    id bigserial PRIMARY KEY,
    business_context text NOT NULL,
    closing_date date NOT NULL,
    task_id integer REFERENCES tasks(id) ON DELETE SET NULL,
    added_user_ids integer[] NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_shift_closings_day UNIQUE (business_context, closing_date)
);

CREATE INDEX IF NOT EXISTS idx_shift_closings_task ON shift_closings (task_id);

-- Every save is a new row, so earlier wording and its author stay readable.
CREATE TABLE IF NOT EXISTS shift_handovers (
    id bigserial PRIMARY KEY,
    closing_id bigint NOT NULL REFERENCES shift_closings(id) ON DELETE RESTRICT,
    topics jsonb NOT NULL,
    author_user_id integer REFERENCES users(id) ON DELETE SET NULL,
    author_name varchar(200) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT shift_handovers_topics_chk CHECK (jsonb_typeof(topics) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_shift_handovers_closing ON shift_handovers (closing_id, id DESC);

CREATE OR REPLACE FUNCTION protect_shift_handovers() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.author_user_id IS NULL
       AND to_jsonb(NEW) - 'author_user_id' = to_jsonb(OLD) - 'author_user_id' THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Shift handovers are append-only'
        USING ERRCODE = 'integrity_constraint_violation';
END
$$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger
                    WHERE tgname = 'trg_protect_shift_handovers'
                      AND tgrelid = 'shift_handovers'::regclass) THEN
        CREATE TRIGGER trg_protect_shift_handovers
            BEFORE UPDATE OR DELETE ON shift_handovers
            FOR EACH ROW EXECUTE FUNCTION protect_shift_handovers();
    END IF;
END
$$;
