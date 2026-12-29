-- MIGRATION_KIND: seed
-- SAFETY: The migration runner holds a transaction. Fail before seeding if any code is already in use. The new rules are switched off, so nothing is archived and nobody gets a new message after the release.
-- DATA_SCOPE: Insert only 2 disabled rows into rule_definitions: chat_event_archive, chat_card_feedback. Preserve all existing rows.
-- ROLLBACK: A collision rolls back this migration. For a code rollback retain the disabled rows.

-- Serialize the preflight and insert with rule writers, allowing ordinary reads.
SET LOCAL lock_timeout = '5s';
LOCK TABLE rule_definitions IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
    IF EXISTS (
        SELECT 1 FROM rule_definitions
        WHERE code IN ('chat_event_archive', 'chat_card_feedback')
    ) THEN
        RAISE EXCEPTION 'Migration 537 stopped: event finish rule code already in use'
            USING ERRCODE = '23505';
    END IF;
END
$guard$;

INSERT INTO rule_definitions (code, name, trigger_event, conditions, actions, is_active, priority, business_context)
VALUES
 ('chat_event_archive', 'Чат свята в архів через 7 днів після свята', 'booking.chat_archive', '{}'::jsonb,
  '[]'::jsonb, false, 0, 'event_genix'),
 ('chat_card_feedback', 'Питання команді після свята', 'booking.feedback', '{}'::jsonb,
  '[]'::jsonb, false, 0, 'event_genix');
