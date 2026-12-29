-- MIGRATION_KIND: seed
-- SAFETY: Additive and idempotent. Adds one rule that is switched off, so nobody gets a message after the release. A rule that exists keeps its own settings.
-- DATA_SCOPE: One new row in rule_definitions with is_active = false: chat_card_cleaning. No other table and no existing row is touched.
-- ROLLBACK: Set is_active = false for the rule chat_card_cleaning, then restore the previous application.
INSERT INTO rule_definitions (code, name, trigger_event, conditions, actions, is_active, priority, business_context)
VALUES ('chat_card_cleaning', 'Картка в чаті: прибрати кімнату після свята', 'booking.cleaning_due', '{}'::jsonb, '[]'::jsonb, false, 0, 'event_genix')
ON CONFLICT (code) DO NOTHING;
