-- MIGRATION_KIND: seed
-- SAFETY: Additive and idempotent. Adds two rules that are switched off and have no chat, so nobody gets a new message after the release. A rule that exists keeps its own settings.
-- DATA_SCOPE: Two new rows in rule_definitions with is_active = false: chat_daily_summary, chat_daily_handover. No other table and no existing row is touched.
-- ROLLBACK: Set is_active = false for the rules chat_daily_summary and chat_daily_handover, then restore the previous application.
INSERT INTO rule_definitions (code, name, trigger_event, conditions, actions, is_active, priority, business_context)
VALUES
 ('chat_daily_summary', 'Картка в чаті: ранковий підсумок', 'day.summary', '{}'::jsonb, '[]'::jsonb, false, 0, 'event_genix'),
 ('chat_daily_handover', 'Картка в чаті: передача зміни', 'shift.handover', '{}'::jsonb, '[]'::jsonb, false, 0, 'event_genix')
ON CONFLICT (code) DO NOTHING;
