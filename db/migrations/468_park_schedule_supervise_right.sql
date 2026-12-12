-- MIGRATION_KIND: mixed
-- SAFETY: Additive and idempotent. Appends the registry action hr.schedule.supervise to the Park membership of the two
--         accounts that migration 454 named as schedule supervisors (only when the key is absent and not denied), then
--         makes park_schedule_task_supervisors() read that grant instead of the hardcoded staff list. The grant and the
--         lookup change run in one transaction, so the supervisor set is identical right after this migration.
--         No row is deleted; no other permission, role, membership or staff record changes.
-- DATA_SCOPE: business_memberships of the users linked by a single active employee profile to staff 770
--             ('Федорова Наталія') and 751 ('Шарлай Сергій') in the active membership-mode business 'event_genix'.
--             Owner decision AC-18 (access audit 2026-12-11, option A). Changes real users' grants: ships inside the
--             access-audit-bundle Red block with explicit owner approval.
-- OPERATOR_APPROVAL: required
-- ROLLBACK: Re-run the park_schedule_task_supervisors() definition from 454_park_schedule_control_completion.sql. The
--           grant may stay (it is inert without the lookup) or be removed in the access editor per account.

UPDATE business_memberships bm
SET action_allowlist = array_append(COALESCE(bm.action_allowlist, '{}'::text[]), 'hr.schedule.supervise'),
    updated_at = NOW()
FROM (VALUES (770, 'Федорова Наталія'), (751, 'Шарлай Сергій')) supervisor(staff_id, name)
JOIN staff s ON s.id = supervisor.staff_id AND s.name = supervisor.name AND s.is_active IS TRUE
JOIN employee_profiles ep ON ep.staff_id = s.id AND ep.is_active IS TRUE
JOIN users u ON u.id = ep.user_id AND u.is_active IS TRUE
WHERE bm.user_id = u.id
  AND bm.is_active IS TRUE
  AND bm.role IS DISTINCT FROM 'guest'
  AND EXISTS (
      SELECT 1 FROM businesses b
      JOIN organizations o ON o.id = b.organization_id AND o.status = 'active'
      WHERE b.id = bm.business_id AND b.organization_id = bm.organization_id
        AND b.context_key = 'event_genix' AND b.status = 'active' AND b.access_mode = 'membership'
  )
  AND (SELECT COUNT(*) FROM employee_profiles p
       WHERE p.staff_id = s.id AND p.is_active IS TRUE AND p.user_id IS NOT NULL) = 1
  AND (SELECT COUNT(*) FROM employee_profiles p
       WHERE p.user_id = u.id AND p.is_active IS TRUE) = 1
  AND NOT ('hr.schedule.supervise' = ANY(COALESCE(bm.action_allowlist, '{}'::text[])))
  AND NOT ('hr.schedule.supervise' = ANY(COALESCE(bm.action_denylist, '{}'::text[])));

-- Supervisors are the active accounts whose active membership in the task's business holds the registry action
-- hr.schedule.supervise (registry default roles: none, so the explicit grant is the whole rule). The display name
-- prefers the linked staff card.
CREATE OR REPLACE FUNCTION park_schedule_task_supervisors(task_row tasks)
RETURNS TABLE (user_id INTEGER, supervisor_name TEXT)
LANGUAGE sql STABLE AS $$
    SELECT DISTINCT u.id,
           COALESCE(
               (SELECT s.name::text FROM employee_profiles ep
                JOIN staff s ON s.id = ep.staff_id AND s.is_active IS TRUE
                WHERE ep.user_id = u.id AND ep.is_active IS TRUE
                ORDER BY ep.id LIMIT 1),
               NULLIF(btrim(u.name), ''),
               u.username
           )::text
    FROM business_memberships bm
    JOIN users u ON u.id = bm.user_id AND u.is_active IS TRUE
    JOIN businesses b ON b.id = bm.business_id AND b.organization_id = bm.organization_id
    JOIN organizations o ON o.id = b.organization_id AND o.status = 'active'
    JOIN organization_memberships om ON om.user_id = u.id AND om.organization_id = o.id AND om.is_active IS TRUE
    WHERE task_row.business_context = 'event_genix'
      AND bm.is_active IS TRUE AND bm.role IS DISTINCT FROM 'guest'
      AND 'hr.schedule.supervise' = ANY(COALESCE(bm.action_allowlist, '{}'::text[]))
      AND NOT ('hr.schedule.supervise' = ANY(COALESCE(bm.action_denylist, '{}'::text[])))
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
      AND b.context_key = task_row.business_context AND b.status = 'active' AND b.access_mode = 'membership';
$$;
