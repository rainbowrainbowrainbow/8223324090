-- MIGRATION_KIND: seed
-- SAFETY: Reuse the configured booking chat and its enabled state. Preserve operator overrides.
-- ROLLBACK: Disable the three new rules by code.
INSERT INTO rule_definitions (code,name,trigger_event,conditions,actions,is_active,priority,business_context)
SELECT config.code, config.name, config.event, src.conditions,
    jsonb_build_array(jsonb_set(action,'{template}',to_jsonb(config.template))),src.is_active,src.priority,'event_genix'
FROM rule_definitions src
CROSS JOIN LATERAL jsonb_array_elements(src.actions) action
CROSS JOIN (VALUES
 ('chat_booking_confirmed','Підтвердження бронювання','booking.confirmed','✅ Підтверджено · {date} {time} | {room} | {program_name}'),
 ('chat_booking_changed','Перенесення та зміни бронювання','booking.changed','✏️ Зміни · {date} {time} | {room} | {program_name} | {changes}'),
 ('chat_booking_preliminary','Повернення в попередні','booking.reopened','⏳ Знову попереднє · {date} {time} | {room} | {program_name}')
) config(code,name,event,template)
WHERE src.code='chat_booking_created' AND action->>'type'='chat_message'
    AND COALESCE(src.business_context,'event_genix')='event_genix'
ON CONFLICT (code) DO NOTHING;
