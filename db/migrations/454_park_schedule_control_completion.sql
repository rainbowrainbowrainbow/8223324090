-- MIGRATION_KIND: schema
-- SAFETY: Adds a shared lookup and a completion trigger without replaying historical completions.
-- ROLLBACK: Disable park_schedule_control_completion_trigger. Keep the lookup until the previous application is restored.

CREATE OR REPLACE FUNCTION park_schedule_task_supervisors(task_row tasks)
RETURNS TABLE (user_id INTEGER, supervisor_name TEXT)
LANGUAGE sql STABLE AS $$
    SELECT DISTINCT u.id, s.name::text
    FROM (VALUES (770, 'Федорова Наталія'), (751, 'Шарлай Сергій')) supervisor(staff_id, name)
    JOIN staff s ON s.id = supervisor.staff_id AND s.name = supervisor.name AND s.is_active IS TRUE
    JOIN employee_profiles ep ON ep.staff_id = s.id AND ep.is_active IS TRUE
    JOIN users u ON u.id = ep.user_id AND u.is_active IS TRUE
    JOIN business_memberships bm ON bm.user_id = u.id AND bm.is_active IS TRUE AND bm.role IS DISTINCT FROM 'guest'
    JOIN businesses b ON b.id = bm.business_id AND b.organization_id = bm.organization_id
    JOIN organizations o ON o.id = b.organization_id AND o.status = 'active'
    JOIN organization_memberships om ON om.user_id = u.id AND om.organization_id = o.id AND om.is_active IS TRUE
    WHERE task_row.business_context = 'event_genix'
      AND (
          (task_row.source_module = 'park_schedule_deadline' AND task_row.source_type = 'recurring'
           AND task_row.created_by = 'system' AND COALESCE(task_row.created_by_user_id, 0) = 0)
          OR (task_row.source_module = 'park_schedule_manual' AND task_row.source_type = 'manual'
              AND task_row.created_by_user_id > 0)
      )
      AND task_row.owner_user_id > 0 AND task_row.deadline IS NOT NULL
      AND COALESCE(task_row.visibility, 'team') = 'team'
      AND COALESCE(task_row.task_mode, 'work') = 'work'
      AND task_row.archived_at IS NULL AND task_row.status IS DISTINCT FROM 'cancelled'
      AND b.context_key = task_row.business_context AND b.status = 'active' AND b.access_mode = 'membership'
      AND (SELECT COUNT(*) FROM employee_profiles p
           WHERE p.staff_id = s.id AND p.is_active IS TRUE AND p.user_id IS NOT NULL) = 1
      AND (SELECT COUNT(*) FROM employee_profiles p
           WHERE p.user_id = u.id AND p.is_active IS TRUE) = 1;
$$;

CREATE OR REPLACE FUNCTION record_park_schedule_control_completion()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status IS DISTINCT FROM 'done' OR NEW.completed_at IS NULL THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status IS NOT DISTINCT FROM 'done' THEN
        RETURN NEW;
    END IF;

    INSERT INTO task_control_completion_inbox (recipient_id, task_id, business_context, completed_at)
    SELECT supervisor.user_id, NEW.id, NEW.business_context, NEW.completed_at
    FROM park_schedule_task_supervisors(NEW) supervisor
    ON CONFLICT (recipient_id, task_id, completed_at) DO NOTHING;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER park_schedule_control_completion_trigger
AFTER INSERT OR UPDATE OF status ON tasks
FOR EACH ROW EXECUTE FUNCTION record_park_schedule_control_completion();
