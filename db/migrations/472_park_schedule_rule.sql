-- MIGRATION_KIND: schema
-- SAFETY: Additive, schema-only and idempotent: creates the empty rule tables for the recurring «Виставити графік» task, a scope function and a statement trigger, and replaces park_schedule_filled(). No row is inserted, updated or deleted. With no stored rule groups park_schedule_filled() keeps each task's own evidence scope, which is the same answer as before; the application stores the default rule (the current responsibility map) only when the owner first saves the settings.
-- ROLLBACK: Restore the previous application, then re-apply park_schedule_filled() from 448_park_schedule_deadline_tasks.sql. The rule tables, the scope function and the trigger can stay unused or be dropped later once no release reads them.

CREATE TABLE IF NOT EXISTS park_schedule_task_rule (
    business_context text PRIMARY KEY,
    enabled boolean NOT NULL DEFAULT true,
    first_half_create_day smallint NOT NULL DEFAULT 21 CHECK (first_half_create_day BETWEEN 1 AND 28),
    -- NULL means the last day of the month before the period.
    first_half_due_day smallint CHECK (first_half_due_day BETWEEN 1 AND 31),
    second_half_create_day smallint NOT NULL DEFAULT 4 CHECK (second_half_create_day BETWEEN 1 AND 28),
    second_half_due_day smallint NOT NULL DEFAULT 15 CHECK (second_half_due_day BETWEEN 1 AND 15),
    due_time time NOT NULL DEFAULT '23:59',
    updated_by_user_id integer,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (first_half_due_day IS NULL OR first_half_due_day >= first_half_create_day),
    CHECK (second_half_due_day >= second_half_create_day)
);

CREATE TABLE IF NOT EXISTS park_schedule_task_rule_groups (
    business_context text NOT NULL REFERENCES park_schedule_task_rule(business_context) ON DELETE CASCADE,
    group_key text NOT NULL,
    label text NOT NULL,
    owner_profession text NOT NULL,
    professions text[] NOT NULL DEFAULT '{}',
    reception_position text,
    required boolean NOT NULL DEFAULT true,
    enabled boolean NOT NULL DEFAULT true,
    sort_order smallint NOT NULL DEFAULT 0,
    PRIMARY KEY (business_context, group_key)
);

-- The required, enabled scope of a schedule task's owner under the stored rule.
-- has_rule is false when the business has no rule groups; callers then keep the stored evidence scope.
CREATE OR REPLACE FUNCTION park_schedule_rule_scope(p_task_id integer,
    OUT professions text[], OUT reception_position text, OUT has_rule boolean)
LANGUAGE sql STABLE AS $$
    WITH owner AS (
        SELECT t.business_context,
               COALESCE(t.control_meta->>'parkScheduleProfession', legacy.role_type, split_part(t.source_id, ':', 2)) AS profession
        FROM tasks t
        LEFT JOIN staff legacy ON legacy.id::text = split_part(t.source_id, ':', 2)
        WHERE t.id = p_task_id
    )
    SELECT
        COALESCE((SELECT array_agg(DISTINCT p ORDER BY p)
                  FROM park_schedule_task_rule_groups g CROSS JOIN unnest(g.professions) p
                  WHERE g.business_context = o.business_context AND g.owner_profession = o.profession
                    AND g.enabled AND g.required), '{}'::text[]),
        (SELECT min(g.reception_position) FROM park_schedule_task_rule_groups g
         WHERE g.business_context = o.business_context AND g.owner_profession = o.profession
           AND g.enabled AND g.required AND g.reception_position IS NOT NULL),
        EXISTS (SELECT 1 FROM park_schedule_task_rule_groups g WHERE g.business_context = o.business_context)
    FROM owner o
$$;

-- Same staff and day test as 448; only the scope now follows the stored rule, so optional
-- and disabled groups never block the deadline answer.
CREATE OR REPLACE FUNCTION park_schedule_filled(e park_schedule_deadline_evidence)
RETURNS boolean LANGUAGE sql STABLE AS $$
    WITH scope AS (
        SELECT CASE WHEN r.has_rule THEN r.professions ELSE e.professions END AS professions,
               CASE WHEN r.has_rule THEN r.reception_position ELSE e.reception_position END AS reception_position
        FROM park_schedule_rule_scope(e.task_id) r
    )
    SELECT NOT EXISTS (
        SELECT 1 FROM scope
        CROSS JOIN staff s
        CROSS JOIN generate_series(e.period_start::timestamp, e.period_end::timestamp, interval '1 day') d(day)
        LEFT JOIN staff_schedule ss ON ss.staff_id=s.id AND ss.date=d.day::date::text
        LEFT JOIN hr_shifts hs ON hs.staff_id=s.id AND hs.shift_date=d.day::date
        WHERE s.is_active AND COALESCE(s.hr_pool_status,'core')='core' AND NOT COALESCE(s.is_freelance,false)
          AND (s.termination_date IS NULL OR s.termination_date::date>d.day::date)
          AND (s.hire_date IS NULL OR s.hire_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR s.hire_date<=d.day::date::text)
          AND (s.role_type=ANY(scope.professions) OR s.secondary_professions ?| scope.professions
               OR (s.role_type='reception' AND lower(trim(s.position))=scope.reception_position))
          AND NOT COALESCE(ss.status IN ('dayoff','day_off','vacation','sick'),false)
          AND NOT COALESCE(hs.planned_start<>hs.planned_end,false)
          AND NOT COALESCE(ss.status IN ('working','remote') AND trim(ss.shift_start)<>'' AND trim(ss.shift_end)<>''
                           AND ss.shift_start<>ss.shift_end,false)
    )
$$;

-- A rule edit changes the answer, so seal overdue evidence with the pre-edit rule first.
CREATE OR REPLACE TRIGGER park_schedule_deadline_rule BEFORE INSERT OR UPDATE OR DELETE ON park_schedule_task_rule_groups
    FOR EACH STATEMENT EXECUTE FUNCTION seal_park_schedule_deadlines();
