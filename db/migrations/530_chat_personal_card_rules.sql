-- MIGRATION_KIND: seed
-- SAFETY: The migration runner holds a transaction. Fail before seeding if any code is already in use. The new rules are switched off, so nobody gets a new message after the release.
-- DATA_SCOPE: Insert only 2 disabled rows into rule_definitions: chat_personal_shift_start, chat_personal_deposit. Preserve all existing rows.
-- ROLLBACK: A collision rolls back this migration. For a code rollback retain the disabled rows.

-- Serialize the preflight and insert with rule writers, allowing ordinary reads.
SET LOCAL lock_timeout = '5s';
LOCK TABLE rule_definitions IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
    IF EXISTS (
        SELECT 1 FROM rule_definitions
        WHERE code IN ('chat_personal_shift_start', 'chat_personal_deposit')
    ) THEN
        RAISE EXCEPTION 'Migration 530 stopped: personal card rule code already in use'
            USING ERRCODE = '23505';
    END IF;
END
$guard$;

INSERT INTO rule_definitions (code, name, trigger_event, conditions, actions, is_active, priority, business_context)
VALUES
 ('chat_personal_shift_start', 'Особисто від CRM: початок зміни', 'schedule.shift_started', '{}'::jsonb, '[]'::jsonb, false, 0, 'event_genix'),
 ('chat_personal_deposit', 'Особисто від CRM: клієнт заплатив завдаток', 'deposit.confirmed', '{}'::jsonb, '[]'::jsonb, false, 0, 'event_genix');
