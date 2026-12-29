-- MIGRATION_KIND: seed
-- SAFETY: Additive and idempotent. Adds one rule that is switched off, so nobody gets a new message after the release. A rule that exists keeps its own settings.
-- DATA_SCOPE: One new row in rule_definitions with is_active = false: chat_personal_schedule_wishes. No other table and no existing row is touched.
-- ROLLBACK: Set is_active = false for the rule chat_personal_schedule_wishes, then restore the previous application.
INSERT INTO rule_definitions (code, name, trigger_event, conditions, actions, is_active, priority, business_context)
VALUES
 ('chat_personal_schedule_wishes', 'Особисто від CRM: побажання до графіка', 'schedule.wishes_asked', '{}'::jsonb, '[]'::jsonb, false, 0, 'event_genix')
ON CONFLICT (code) DO NOTHING;
