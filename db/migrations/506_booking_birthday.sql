-- MIGRATION_KIND: schema
-- SAFETY: No backfill. Never infer a booking from a child's name or a timestamp.
-- ROLLBACK: Disable booking_birthday_v506 before restoring the previous application. Keep the association.
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS booking_id text;
CREATE UNIQUE INDEX IF NOT EXISTS announcements_booking_birthday
    ON announcements(booking_id) WHERE booking_id IS NOT NULL AND announcement_type='birthday' AND created_by='booking_auto';

-- The scheduler compares timestamp without time zone to an ISO UTC clock.
CREATE OR REPLACE FUNCTION sync_booking_birthday_v506() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    due_at timestamp;
    first_name text;
    existing_id integer;
    source_id text;
BEGIN
    source_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
    SELECT id INTO existing_id FROM announcements
        WHERE booking_id=source_id AND announcement_type='birthday' AND created_by='booking_auto'
            AND (status='scheduled' OR (status='archived' AND deleted_at IS NULL)) FOR UPDATE;
    IF TG_OP = 'DELETE' OR NEW.status IS DISTINCT FROM 'confirmed'
        OR NEW.business_context IS DISTINCT FROM 'event_genix' OR NEW.skip_notification IS TRUE
        OR NEW.linked_to IS NOT NULL
        OR COALESCE(NEW.program_name,'') !~* '([Дд][Ее][Нн][Ьь] [Нн][Аа][Рр][Оо][Дд][Жж]|birthday|(^| )[Дд][Нн]( |$))'
        OR NEW.time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]' THEN
        UPDATE announcements SET status='archived',updated_at=now() WHERE id=existing_id AND status='scheduled';
        RETURN NULL;
    END IF;
    IF existing_id IS NULL AND TG_OP='UPDATE' AND OLD.status='confirmed'
       AND COALESCE(OLD.program_name,'') ~* '([Дд][Ее][Нн][Ьь] [Нн][Аа][Рр][Оо][Дд][Жж]|birthday|(^| )[Дд][Нн]( |$))' THEN
        RETURN NULL;
    END IF;
    due_at := ((NEW.date::date + NEW.time::time) AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE 'UTC') - interval '5 minutes';
    IF due_at IS NULL OR due_at <= (now() AT TIME ZONE 'UTC') THEN
        UPDATE announcements SET status='archived',updated_at=now() WHERE id=existing_id AND status='scheduled';
        RETURN NULL;
    END IF;
    first_name := split_part(btrim(regexp_replace(COALESCE(NEW.label,''),'[^а-яА-ЯіІїЇєЄґҐa-zA-Z ]','','g')),' ',1);
    INSERT INTO announcements(booking_id,title,text_content,announcement_type,schedule_type,scheduled_at,status,priority,created_by)
    VALUES (source_id, '🎂 ДН ' || COALESCE(NULLIF(first_name,''),'іменинника'),
        'Шановні відвідувачі! Сьогодні у нас особливий гість' || COALESCE(' — ' || NULLIF(first_name,''),'') ||
        '! Святкування починається о ' || left(NEW.time,5) || '. Бажаємо прекрасного свята! 🎉',
        'birthday','once',due_at,'scheduled',5,'booking_auto')
    ON CONFLICT (booking_id) WHERE booking_id IS NOT NULL AND announcement_type='birthday' AND created_by='booking_auto'
    DO UPDATE SET title=excluded.title,text_content=excluded.text_content,scheduled_at=excluded.scheduled_at,
        status='scheduled',updated_at=now(),tts_generated=false,voice_url=NULL
    WHERE announcements.id=existing_id AND (announcements.title,announcements.text_content,announcements.scheduled_at,announcements.status)
        IS DISTINCT FROM (excluded.title,excluded.text_content,excluded.scheduled_at,excluded.status);
    RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER booking_birthday_v506 AFTER INSERT OR UPDATE OF date,time,label,program_name,status,skip_notification OR DELETE ON bookings
    FOR EACH ROW EXECUTE FUNCTION sync_booking_birthday_v506();
