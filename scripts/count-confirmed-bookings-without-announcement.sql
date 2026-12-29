-- READ ONLY. Upcoming confirmed bookings that were never announced with booking.created, mostly because they were
-- preliminary first. They get no tasks by themselves; this only counts them. No names, phones or sums are read.
-- without_day_task: an enabled "task on the event day" rule fits the booking, but nothing is planned for it.
-- Recurring bookings are counted apart: only those generated after booking.series_item_created appeared are announced.
WITH upcoming AS (
    SELECT b.id, COALESCE(b.business_context, 'event_genix') AS business_context, b.program_id, b.category,
           b.recurring_template_id IS NOT NULL AS recurring,
           EXISTS (SELECT 1 FROM banquet_group_bookings member JOIN banquet_groups grp ON grp.id = member.group_id
                    WHERE member.booking_id = b.id AND grp.primary_booking_id <> b.id) AS banquet_member
      FROM bookings b
     WHERE b.status = 'confirmed' AND b.linked_to IS NULL AND NOT COALESCE(b.skip_notification, false)
       AND b.date >= to_char(NOW() AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM-DD')
       AND NOT EXISTS (SELECT 1 FROM outbox_events e
                        WHERE e.aggregate_type = 'booking' AND e.aggregate_id = b.id AND e.event_type IN ('booking.created', 'booking.series_item_created'))
       AND NOT EXISTS (SELECT 1 FROM event_queue e WHERE e.event_type IN ('booking.created', 'booking.series_item_created') AND e.payload->>'booking_id' = b.id)
       AND NOT EXISTS (SELECT 1 FROM event_dead_letter e WHERE e.event_type IN ('booking.created', 'booking.series_item_created') AND e.payload->>'booking_id' = b.id)
), day_rules AS (
    SELECT substring(s.key FROM length('booking_task_rules:') + 1) AS business_context, rule
      FROM settings s CROSS JOIN LATERAL jsonb_array_elements(s.value::jsonb->'rules') rule
     WHERE s.key LIKE 'booking_task_rules:%' AND rule->>'operation' = 'booking_day_task' AND rule->>'state' = 'enabled'
)
SELECT u.business_context,
       COUNT(*) FILTER (WHERE NOT u.recurring)::int AS not_announced,
       COUNT(*) FILTER (WHERE u.recurring)::int AS recurring_not_announced,
       COUNT(*) FILTER (WHERE NOT u.recurring AND NOT u.banquet_member AND EXISTS (
           SELECT 1 FROM day_rules d
            WHERE d.business_context = u.business_context
              AND (jsonb_array_length(d.rule->'productIds') = 0 OR d.rule->'productIds' ? u.program_id)
              AND (jsonb_array_length(d.rule->'categories') = 0 OR d.rule->'categories' ? u.category)
              AND NOT EXISTS (SELECT 1 FROM booking_day_task_runs run WHERE run.business_context = u.business_context
                                 AND run.rule_id = d.rule->>'id' AND run.booking_id = u.id)))::int AS without_day_task
  FROM upcoming u
 GROUP BY u.business_context
 ORDER BY u.business_context;
