-- MIGRATION_KIND: seed
-- SAFETY: The migration runner holds a transaction. Fail before seeding if any code is already in use. The new rule is switched off, so nobody gets a new message after the release.
-- DATA_SCOPE: Insert only 1 disabled row into rule_definitions: chat_personal_schedule_wishes. Preserve all existing rows.
-- ROLLBACK: A collision rolls back this migration. For a code rollback retain the disabled row.

-- Serialize the preflight and insert with rule writers, allowing ordinary reads.
SET LOCAL lock_timeout = '5s';
LOCK TABLE rule_definitions IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
    IF EXISTS (
        SELECT 1 FROM rule_definitions
        WHERE code IN ('chat_personal_schedule_wishes')
    ) THEN
        RAISE EXCEPTION 'Migration 540 stopped: schedule wishes rule code already in use'
            USING ERRCODE = '23505';
    END IF;
END
$guard$;

INSERT INTO rule_definitions (code, name, trigger_event, conditions, actions, is_active, priority, business_context)
VALUES
 ('chat_personal_schedule_wishes', 'Особисто від CRM: побажання до графіка', 'schedule.wishes_asked', '{}'::jsonb, '[]'::jsonb, false, 0, 'event_genix');
