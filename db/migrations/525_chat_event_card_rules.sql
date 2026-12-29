-- MIGRATION_KIND: seed
-- SAFETY: Additive and idempotent. Adds three rules that are switched off, so nobody gets a message or a task after the release. A rule that exists keeps its own settings.
-- DATA_SCOPE: Three new rows in rule_definitions with is_active = false: chat_card_booking_changed, chat_card_unseen_task, chat_card_kitchen_ready. No other table and no existing row is touched.
-- ROLLBACK: Set is_active = false for the rules chat_card_booking_changed, chat_card_unseen_task and chat_card_kitchen_ready, then restore the previous application.
INSERT INTO rule_definitions (code, name, trigger_event, conditions, actions, is_active, priority, business_context)
VALUES
 ('chat_card_booking_changed', 'Картка в чаті: свято змінилось', 'booking.card_changed', '{}'::jsonb,
  '[{"type":"event_card","card":"booking_change"}]'::jsonb, false, 0, 'event_genix'),
 ('chat_card_unseen_task', 'Задача, якщо зміну у святі не переглянули', 'booking.card_unseen', '{}'::jsonb,
  '[]'::jsonb, false, 0, 'event_genix'),
 ('chat_card_kitchen_ready', 'Картка в чаті: кухня готова', 'booking.kitchen_ready', '{}'::jsonb,
  '[{"type":"event_card","card":"kitchen_ready"}]'::jsonb, false, 0, 'event_genix')
ON CONFLICT (code) DO NOTHING;
