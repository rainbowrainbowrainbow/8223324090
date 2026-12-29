-- MIGRATION_KIND: seed
-- SAFETY: The migration runner holds a transaction. Fail before seeding if any code is already in use.
-- DATA_SCOPE: Insert only the three disabled event card rules. Preserve all existing rows.
-- ROLLBACK: A collision rolls back this migration. For a code rollback retain the disabled rows.

-- Serialize the preflight and insert with rule writers, allowing ordinary reads.
SET LOCAL lock_timeout = '5s';
LOCK TABLE rule_definitions IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
    IF EXISTS (
        SELECT 1 FROM rule_definitions
        WHERE code IN ('chat_card_booking_changed', 'chat_card_unseen_task', 'chat_card_kitchen_ready')
    ) THEN
        RAISE EXCEPTION 'Migration 525 stopped: event card rule code already in use'
            USING ERRCODE = '23505';
    END IF;
END
$guard$;

INSERT INTO rule_definitions (code, name, trigger_event, conditions, actions, is_active, priority, business_context)
VALUES
 ('chat_card_booking_changed', 'Картка в чаті: свято змінилось', 'booking.card_changed', '{}'::jsonb,
  '[{"type":"event_card","card":"booking_change"}]'::jsonb, false, 0, 'event_genix'),
 ('chat_card_unseen_task', 'Задача, якщо зміну у святі не переглянули', 'booking.card_unseen', '{}'::jsonb,
  '[]'::jsonb, false, 0, 'event_genix'),
 ('chat_card_kitchen_ready', 'Картка в чаті: кухня готова', 'booking.kitchen_ready', '{}'::jsonb,
  '[{"type":"event_card","card":"kitchen_ready"}]'::jsonb, false, 0, 'event_genix');
