-- MIGRATION_KIND: seed
-- SAFETY: Additive and idempotent. Adds two rules that are switched off, so nothing is archived and nobody gets a message after the release. A rule that exists keeps its own settings.
-- DATA_SCOPE: Two new rows in rule_definitions with is_active = false: chat_event_archive and chat_card_feedback. No other table and no existing row is touched.
-- ROLLBACK: Set is_active = false for the rules chat_event_archive and chat_card_feedback, then restore the previous application.
INSERT INTO rule_definitions (code, name, trigger_event, conditions, actions, is_active, priority, business_context)
VALUES
 ('chat_event_archive', 'Чат свята в архів через 7 днів після свята', 'booking.chat_archive', '{}'::jsonb,
  '[]'::jsonb, false, 0, 'event_genix'),
 ('chat_card_feedback', 'Питання команді після свята', 'booking.feedback', '{}'::jsonb,
  '[]'::jsonb, false, 0, 'event_genix')
ON CONFLICT (code) DO NOTHING;
