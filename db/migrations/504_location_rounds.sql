-- MIGRATION_KIND: mixed
-- SAFETY: Additive tables and nullable columns plus an idempotent seed of one disabled round rule and one closed chat. Existing tasks, rules, chats and people are not touched. The five triggers act only on tasks marked control_meta.locationRoundTest, and no existing task has this mark; for events and reminders of other tasks they add one lookup by id.
-- DATA_SCOPE: One new row in chat_channels (slug 'location-rounds-test') and one in chat_channel_members, both for users.id = 4 with the login 'Sergey'; elsewhere the chat and the tester are not created and the section stays closed for everybody.
-- ROLLBACK: Switch the daily round off in the round settings, then close the open test tasks, because older pages list them: UPDATE tasks SET status = 'archived', workflow_state = 'archived', archived_at = NOW(), archive_reason = 'location_round_test' WHERE control_meta->>'locationRoundTest' = 'true' AND archived_at IS NULL. Then roll back application code only; the triggers stay and keep messages about test tasks from people. Keep the additive tables to preserve round history. The owner can archive the chat 'location-rounds-test'.

ALTER TABLE task_subtasks
    ADD COLUMN IF NOT EXISTS completed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS completion_method TEXT;

CREATE TABLE IF NOT EXISTS location_round_settings (
    business_context TEXT PRIMARY KEY,
    reserve_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    qr_owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    geo_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    wifi_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    lat DOUBLE PRECISION CHECK (lat BETWEEN -90 AND 90),
    lng DOUBLE PRECISION CHECK (lng BETWEEN -180 AND 180),
    radius_m INTEGER NOT NULL DEFAULT 150 CHECK (radius_m BETWEEN 30 AND 2000),
    wifi_network TEXT,
    wifi_saved_at TIMESTAMPTZ,
    wifi_seen_at TIMESTAMPTZ,
    -- While config/locationRounds.js keeps the team off, only this person has the section, and only this chat gets messages.
    test_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    test_channel_id INTEGER REFERENCES chat_channels(id) ON DELETE SET NULL,
    fast_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    fast_seconds INTEGER NOT NULL DEFAULT 60 CHECK (fast_seconds BETWEEN 10 AND 900),
    updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((lat IS NULL) = (lng IS NULL))
);

CREATE TABLE IF NOT EXISTS location_round_rules (
    id SERIAL PRIMARY KEY,
    business_context TEXT NOT NULL,
    title TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    weekdays SMALLINT[] NOT NULL DEFAULT '{1,2,3,4,5,6,7}',
    create_time TIME NOT NULL DEFAULT '08:00',
    weekday_deadline TIME NOT NULL DEFAULT '12:00',
    weekend_deadline TIME NOT NULL DEFAULT '10:00',
    archived_at TIMESTAMPTZ,
    updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (weekdays <@ ARRAY[1,2,3,4,5,6,7]::smallint[]),
    CHECK (create_time < weekday_deadline AND create_time < weekend_deadline)
);

CREATE TABLE IF NOT EXISTS location_round_locations (
    id SERIAL PRIMARY KEY,
    business_context TEXT NOT NULL,
    name TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE
        DEFAULT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
    code_rotated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sort_order INTEGER NOT NULL DEFAULT 0,
    archived_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS location_round_items (
    id SERIAL PRIMARY KEY,
    rule_id INTEGER NOT NULL REFERENCES location_round_rules(id) ON DELETE CASCADE,
    section TEXT NOT NULL CHECK (section IN ('manual', 'scan', 'final')),
    title TEXT NOT NULL,
    checks TEXT[] NOT NULL DEFAULT '{}',
    location_id INTEGER REFERENCES location_round_locations(id) ON DELETE RESTRICT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    CHECK ((section = 'scan') = (location_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_location_round_items_rule ON location_round_items (rule_id, sort_order);

-- One row per rule and day: the primary key is what guarantees a single round.
CREATE TABLE IF NOT EXISTS location_round_tasks (
    rule_id INTEGER NOT NULL REFERENCES location_round_rules(id) ON DELETE RESTRICT,
    round_date DATE NOT NULL,
    task_id INTEGER UNIQUE REFERENCES tasks(id) ON DELETE SET NULL,
    fallback_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    fallback_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (rule_id, round_date)
);

-- Snapshot of the rule item at creation, so later edits never change a created round.
CREATE TABLE IF NOT EXISTS location_round_task_items (
    subtask_id INTEGER PRIMARY KEY REFERENCES task_subtasks(id) ON DELETE CASCADE,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    section TEXT NOT NULL CHECK (section IN ('manual', 'scan', 'final')),
    location_id INTEGER REFERENCES location_round_locations(id) ON DELETE SET NULL,
    location_name TEXT,
    checks TEXT[] NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_location_round_task_items_task ON location_round_task_items (task_id);

CREATE TABLE IF NOT EXISTS location_round_scans (
    id BIGSERIAL PRIMARY KEY,
    task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    subtask_id INTEGER REFERENCES task_subtasks(id) ON DELETE CASCADE,
    location_id INTEGER REFERENCES location_round_locations(id) ON DELETE SET NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    method TEXT NOT NULL CHECK (method IN ('scan', 'manual', 'qr_damaged')),
    closed_items INTEGER NOT NULL DEFAULT 0,
    geo_state TEXT NOT NULL CHECK (geo_state IN ('off', 'in', 'out', 'unknown')),
    wifi_state TEXT NOT NULL CHECK (wifi_state IN ('off', 'ok', 'no')),
    mark TEXT CHECK (mark IN ('green', 'yellow', 'red')),
    -- Filled only for a mark outside the park and cleared after a week.
    point_lat DOUBLE PRECISION,
    point_lng DOUBLE PRECISION,
    point_accuracy_m INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_location_round_scans_task ON location_round_scans (task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_location_round_scans_point ON location_round_scans (created_at)
    WHERE point_lat IS NOT NULL;

CREATE TABLE IF NOT EXISTS location_round_qr_repairs (
    location_id INTEGER NOT NULL REFERENCES location_round_locations(id) ON DELETE CASCADE,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (location_id, task_id)
);

CREATE TABLE IF NOT EXISTS location_round_audit (
    id BIGSERIAL PRIMARY KEY,
    business_context TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    details JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_location_round_audit_recent ON location_round_audit (business_context, created_at DESC);

-- Starting content: disabled until the owner turns the rule on, and editable in settings.
INSERT INTO location_round_settings (business_context) VALUES ('event_genix')
ON CONFLICT (business_context) DO NOTHING;

DO $$
DECLARE
    new_rule INTEGER;
    entry RECORD;
    new_location INTEGER;
BEGIN
    IF EXISTS (SELECT 1 FROM location_round_rules WHERE business_context = 'event_genix') THEN
        RETURN;
    END IF;
    INSERT INTO location_round_rules (business_context, title)
    VALUES ('event_genix', 'Ранковий обхід') RETURNING id INTO new_rule;

    FOR entry IN SELECT * FROM (VALUES
        (1, 'manual', 'Відкрити парк', ARRAY['Світло увімкнено', 'Кондиціонери й вентиляція працюють', 'Загальний стан залів', 'Проходи вільні', 'Евакуаційні виходи вільні']),
        (2, 'manual', 'Персонал', ARRAY['Хто вийшов на зміну', 'Запізнення й неявки', 'Заміни', 'Зовнішній вигляд', 'Розподіл по зонах', 'Чи є стажер і хто за нього відповідає']),
        (3, 'manual', 'Відкриті поломки', ARRAY['Звірити відкриті поломки зі станом на місці', 'Якщо поломка лишилася, прив’язати чинну задачу']),
        (4, 'manual', 'Каси', ARRAY['Рецепція: зміну відкрито', 'Середня каса: зміну відкрито', 'Бар: зміну відкрито']),
        (5, 'scan', 'Вхід, рецепція й зона очікування', ARRAY['Чистота', 'Розписки, браслети, квитки, канцелярія', 'Правила, афіші й цінники на місці']),
        (6, 'scan', 'Гардероб', ARRAY['Чистота', 'Номерки', 'Вільне місце']),
        (7, 'scan', 'Батутна зона', ARRAY['Батути: покриття, сітка, пружини без видимих пошкоджень', 'Пил прибрано, дезінфекцію зроблено', 'Поролонова яма', 'Скеледром', 'Тумби', 'Канатка']),
        (8, 'scan', 'Дитяча зона', ARRAY['Лабіринт і тюбінг', 'Кінотеатр і пісок', 'Будиночок, конструктори, кнопочна стіна', 'Бульбашкова (УФ) кімната']),
        (9, 'scan', 'Передня ігрова зона', ARRAY['Автомати', 'Тенісні столи', 'Футбол', 'Лабіринт «соти»', 'Гірка «зайчик»', 'Батут для малих']),
        (10, 'scan', 'Тарзанка, смуга перешкод і приставки', ARRAY['Канат і кріплення', 'Зона приземлення й мати', 'Приставки: підключення, геймпади']),
        (11, 'scan', 'Кафе, бар і зал', ARRAY['Столи й підлога чисті', 'Смітники порожні', 'Посуд і серветки', 'Розсадка гостей', 'Кухня: персонал на місці']),
        (12, 'scan', 'Кімнати для свят', ARRAY['Чистота', 'Світло', 'Меблі', 'Готовність до бронювань']),
        (13, 'scan', 'Санвузли й мийка', ARRAY['Чистота', 'Папір і мило', 'Вода й крани', 'Замки працюють']),
        (14, 'final', 'Підсумок', ARRAY['Поломки зафіксовано', 'Відповідальних призначено', 'Закриті зони позначено', 'Пропуски мають причину', 'Парк готовий до гостей'])
    ) AS content(position, section, title, checks) ORDER BY position LOOP
        new_location := NULL;
        IF entry.section = 'scan' THEN
            INSERT INTO location_round_locations (business_context, name, sort_order)
            VALUES ('event_genix', entry.title, entry.position) RETURNING id INTO new_location;
        END IF;
        INSERT INTO location_round_items (rule_id, section, title, checks, location_id, sort_order)
        VALUES (new_rule, entry.section, entry.title, entry.checks, new_location, entry.position);
    END LOOP;
END;
$$;

-- is_default = false keeps everybody else out; the owner is the creator, so only the owner invites people.
WITH owner_account AS (
    SELECT id FROM users WHERE id = 4 AND username = 'Sergey' AND is_active IS TRUE
), created AS (
    INSERT INTO chat_channels (slug, name, description, is_default, type, created_by)
    SELECT 'location-rounds-test', '#Обхід локацій (тест)',
           'Сюди приходять нагадування про обхід і звіти про поломки. Поки що чат бачить лише власник.', false, 'general', id
      FROM owner_account
    ON CONFLICT (slug) DO NOTHING
    RETURNING id, created_by
), joined AS (
    INSERT INTO chat_channel_members (channel_id, user_id)
    SELECT id, created_by FROM created
    ON CONFLICT DO NOTHING
)
UPDATE location_round_settings settings SET test_user_id = created.created_by, test_channel_id = created.id
FROM created WHERE settings.business_context = 'event_genix' AND settings.test_user_id IS NULL;

-- A safety net under the application checks: a test task never gets another person, whichever code tries it.
-- Nothing is raised, so a bulk change that happens to include such a task still works for all the others.
CREATE OR REPLACE FUNCTION keep_location_round_test_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- NULL stays allowed: that is what deleting an account does.
    IF NEW.owner_user_id IS NOT NULL AND NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN
        NEW.owner_user_id := OLD.owner_user_id;
        NEW.assigned_to := OLD.assigned_to;
        NEW.owner := OLD.owner;
    END IF;
    NEW.visibility := OLD.visibility;
    NEW.control_meta := COALESCE(NEW.control_meta, '{}'::jsonb) || '{"locationRoundTest": true}'::jsonb;
    RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER location_round_test_owner BEFORE UPDATE ON tasks
FOR EACH ROW WHEN (OLD.control_meta->>'locationRoundTest' = 'true')
EXECUTE FUNCTION keep_location_round_test_owner();

CREATE OR REPLACE FUNCTION keep_location_round_test_private() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM tasks WHERE id = NEW.task_id AND control_meta->>'locationRoundTest' = 'true') THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER location_round_test_co_assignees BEFORE INSERT ON task_co_assignees
FOR EACH ROW EXECUTE FUNCTION keep_location_round_test_private();
CREATE OR REPLACE TRIGGER location_round_test_observers BEFORE INSERT ON task_observers
FOR EACH ROW EXECUTE FUNCTION keep_location_round_test_private();

-- Messages about a test task stop here, in the database, so they also stop when an older version of the application is
-- put back: it does not know the mark, posts overdue tasks to the general chat and reminds about checklists there.
CREATE OR REPLACE FUNCTION skip_location_round_test_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM tasks WHERE id = CASE WHEN NEW.payload->>'task_id' ~ '^[0-9]{1,9}$' THEN (NEW.payload->>'task_id')::int END AND control_meta->>'locationRoundTest' = 'true') THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER location_round_test_events BEFORE INSERT ON event_queue
FOR EACH ROW WHEN (NEW.event_type LIKE 'task.%') EXECUTE FUNCTION skip_location_round_test_event();

-- The team reminder is keyed by the deadline of the checklist itself; the reminders of the rounds never use that moment.
CREATE OR REPLACE FUNCTION skip_location_round_test_reminder() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM tasks WHERE id = NEW.task_id AND control_meta->>'locationRoundTest' = 'true'
               AND date_trunc('second', NEW.due_at) IN (date_trunc('second', deadline AT TIME ZONE 'UTC'), date_trunc('second', deadline::timestamptz))) THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER location_round_test_reminders BEFORE INSERT ON task_kpi_reminders
FOR EACH ROW EXECUTE FUNCTION skip_location_round_test_reminder();
