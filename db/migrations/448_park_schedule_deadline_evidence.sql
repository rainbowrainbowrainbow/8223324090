-- MIGRATION_KIND: schema
-- SAFETY: Additive deadline evidence for newly registered Park schedule tasks. No historical backfill.
-- ROLLBACK: Revert application readers and writers before removing the triggers, functions and evidence table.

CREATE TABLE IF NOT EXISTS park_schedule_deadline_evidence (
    task_id integer PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    period_start date NOT NULL,
    period_end date NOT NULL,
    due_at timestamptz NOT NULL,
    professions text[] NOT NULL,
    reception_position text,
    complete_at_deadline boolean
);

CREATE INDEX IF NOT EXISTS park_schedule_unsealed_due
    ON park_schedule_deadline_evidence(due_at) WHERE complete_at_deadline IS NULL;

CREATE OR REPLACE FUNCTION park_schedule_filled(e park_schedule_deadline_evidence)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT NOT EXISTS (
        SELECT 1 FROM staff s
        CROSS JOIN generate_series(e.period_start::timestamp, e.period_end::timestamp, interval '1 day') d(day)
        LEFT JOIN staff_schedule ss ON ss.staff_id=s.id AND ss.date=d.day::date::text
        LEFT JOIN hr_shifts hs ON hs.staff_id=s.id AND hs.shift_date=d.day::date
        WHERE s.is_active AND COALESCE(s.hr_pool_status,'core')='core' AND NOT COALESCE(s.is_freelance,false)
          AND (s.termination_date IS NULL OR s.termination_date::date>d.day::date)
          AND (s.hire_date IS NULL OR s.hire_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR s.hire_date<=d.day::date::text)
          AND (s.role_type=ANY(e.professions) OR s.secondary_professions ?| e.professions
               OR (s.role_type='reception' AND lower(trim(s.position))=e.reception_position))
          AND NOT COALESCE(ss.status IN ('dayoff','day_off','vacation','sick'),false)
          AND NOT COALESCE(hs.planned_start<>hs.planned_end,false)
          AND NOT COALESCE(ss.status IN ('working','remote') AND trim(ss.shift_start)<>'' AND trim(ss.shift_end)<>''
                           AND ss.shift_start<>ss.shift_end,false)
    )
$$;

-- Preserve the pre-edit answer before any later roster or plan write can change it.
CREATE OR REPLACE FUNCTION seal_park_schedule_deadlines() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE park_schedule_deadline_evidence e SET complete_at_deadline=park_schedule_filled(e)
    WHERE complete_at_deadline IS NULL AND due_at<statement_timestamp();
    RETURN NULL;
END
$$;

CREATE OR REPLACE TRIGGER park_schedule_deadline_staff BEFORE INSERT OR UPDATE OR DELETE ON staff
    FOR EACH STATEMENT EXECUTE FUNCTION seal_park_schedule_deadlines();
CREATE OR REPLACE TRIGGER park_schedule_deadline_plan BEFORE INSERT OR UPDATE OR DELETE ON staff_schedule
    FOR EACH STATEMENT EXECUTE FUNCTION seal_park_schedule_deadlines();
CREATE OR REPLACE TRIGGER park_schedule_deadline_shift BEFORE INSERT OR UPDATE OR DELETE ON hr_shifts
    FOR EACH STATEMENT EXECUTE FUNCTION seal_park_schedule_deadlines();
