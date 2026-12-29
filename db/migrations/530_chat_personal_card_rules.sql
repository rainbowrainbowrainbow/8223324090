-- MIGRATION_KIND: seed
-- SAFETY: Additive and idempotent. Adds two rules that are switched off, so nobody gets a new message after the release. A rule that exists keeps its own settings.
-- DATA_SCOPE: Two new rows in rule_definitions with is_active = false: chat_personal_shift_start, chat_personal_deposit. No other table and no existing row is touched.
-- ROLLBACK: Set is_active = false for the rules chat_personal_shift_start and chat_personal_deposit, then restore the previous application.
INSERT INTO rule_definitions (code, name, trigger_event, conditions, actions, is_active, priority, business_context)
VALUES
 ('chat_personal_shift_start', 'Особисто від CRM: початок зміни', 'schedule.shift_started', '{}'::jsonb, '[]'::jsonb, false, 0, 'event_genix'),
 ('chat_personal_deposit', 'Особисто від CRM: клієнт заплатив завдаток', 'deposit.confirmed', '{}'::jsonb, '[]'::jsonb, false, 0, 'event_genix')
ON CONFLICT (code) DO NOTHING;
