-- MIGRATION_KIND: schema
-- OPERATOR_APPROVAL: required
-- SAFETY: Replaces the original date-order check and permits a timed same-day draw. Existing events retain their schedule.
-- ROLLBACK: Keep the relaxed check and draw_time column. Stop timed draws before reverting to a scheduler without time support.
ALTER TABLE secret_santa_events ADD COLUMN IF NOT EXISTS draw_time time;
ALTER TABLE secret_santa_events DROP CONSTRAINT IF EXISTS secret_santa_events_check;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='secret_santa_events'::regclass AND conname='secret_santa_event_schedule') THEN
        ALTER TABLE secret_santa_events ADD CONSTRAINT secret_santa_event_schedule CHECK (
            draw_date <= gift_date AND (
                (registration_closes < draw_date AND draw_time IS NULL) OR
                (registration_closes = draw_date AND draw_time IS NOT NULL)
            )
        );
    END IF;
END $$;
