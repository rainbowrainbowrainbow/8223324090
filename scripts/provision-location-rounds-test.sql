-- Independent operator action. Never executed on startup. Bind the separately
-- verified account id and login as $1 and $2. An existing slug or saved settings are never adopted.
-- Creates the closed chat of the owner and the starting content of the rounds: one rule, disabled until the owner
-- turns it on, its places and the park zones without responsible people.
-- Require one returned membership and verify it before committing the transaction.
WITH verified AS (
    SELECT id FROM users
     WHERE id = $1 AND username = $2 AND id = 4 AND username = 'Sergey'
       AND is_active IS TRUE
       AND NOT EXISTS (SELECT 1 FROM chat_channels WHERE slug = 'location-rounds-test')
       AND NOT EXISTS (SELECT 1 FROM location_round_settings WHERE business_context = 'event_genix')
     FOR UPDATE
), created AS (
    -- is_default = false keeps everybody else out; the owner is the creator, so only the owner invites people.
    INSERT INTO chat_channels (slug, name, description, is_default, type, created_by)
    SELECT 'location-rounds-test', '#Обхід локацій (тест)',
           'Сюди приходять нагадування про обхід і звіти про поломки. Поки що чат бачить лише власник.', false, 'general', id
      FROM verified
    ON CONFLICT (slug) DO NOTHING
    RETURNING id, created_by
), settings AS (
    INSERT INTO location_round_settings (business_context, test_user_id, test_channel_id)
    SELECT 'event_genix', created_by, id FROM created
), zones AS (
    INSERT INTO work_zones (business_context, code, name, group_keys, sort_order)
    SELECT 'event_genix', zone.code, zone.name, zone.group_keys::text[], zone.sort_order
      FROM created, (VALUES
        ('games', 'Ігрові зони', '{}', 1),
        ('tech', 'Техніка', '{}', 2),
        ('cleaning', 'Чистота', '{cleaners}', 3),
        ('kitchen', 'Кухня', '{kitchen}', 4),
        ('party_rooms', 'Кімнати для свят', '{cleaners,waiters}', 5),
        ('bar', 'Бар', '{barista}', 6),
        ('shift', 'Організація зміни', '{}', 7)
      ) AS zone(code, name, group_keys, sort_order)
    RETURNING id, code
), rule AS (
    INSERT INTO location_round_rules (business_context, title)
    SELECT 'event_genix', 'Ранковий обхід' FROM created
    RETURNING id
), content AS (
    SELECT * FROM (VALUES
        (1, 'manual', 'Відкрити парк', ARRAY['Світло увімкнено', 'Кондиціонери й вентиляція працюють', 'Загальний стан залів', 'Проходи вільні', 'Евакуаційні виходи вільні'], 'tech'),
        (2, 'manual', 'Персонал', ARRAY['Хто вийшов на зміну', 'Запізнення й неявки', 'Заміни', 'Зовнішній вигляд', 'Розподіл по зонах', 'Чи є стажер і хто за нього відповідає'], 'shift'),
        (3, 'manual', 'Відкриті поломки', ARRAY['Звірити відкриті поломки зі станом на місці', 'Якщо поломка лишилася, прив’язати чинну задачу'], 'tech'),
        (4, 'manual', 'Каси', ARRAY['Рецепція: зміну відкрито', 'Середня каса: зміну відкрито', 'Бар: зміну відкрито'], 'shift'),
        (5, 'scan', 'Вхід, рецепція й зона очікування', ARRAY['Чистота', 'Розписки, браслети, квитки, канцелярія', 'Правила, афіші й цінники на місці'], 'cleaning'),
        (6, 'scan', 'Гардероб', ARRAY['Чистота', 'Номерки', 'Вільне місце'], 'cleaning'),
        (7, 'scan', 'Батутна зона', ARRAY['Батути: покриття, сітка, пружини без видимих пошкоджень', 'Пил прибрано, дезінфекцію зроблено', 'Поролонова яма', 'Скеледром', 'Тумби', 'Канатка'], 'games'),
        (8, 'scan', 'Дитяча зона', ARRAY['Лабіринт і тюбінг', 'Кінотеатр і пісок', 'Будиночок, конструктори, кнопочна стіна', 'Бульбашкова (УФ) кімната'], 'games'),
        (9, 'scan', 'Передня ігрова зона', ARRAY['Автомати', 'Тенісні столи', 'Футбол', 'Лабіринт «соти»', 'Гірка «зайчик»', 'Батут для малих'], 'games'),
        (10, 'scan', 'Тарзанка, смуга перешкод і приставки', ARRAY['Канат і кріплення', 'Зона приземлення й мати', 'Приставки: підключення, геймпади'], 'games'),
        (11, 'scan', 'Кафе, бар і зал', ARRAY['Столи й підлога чисті', 'Смітники порожні', 'Посуд і серветки', 'Розсадка гостей', 'Кухня: персонал на місці'], 'bar'),
        (12, 'scan', 'Кімнати для свят', ARRAY['Чистота', 'Світло', 'Меблі', 'Готовність до бронювань'], 'party_rooms'),
        (13, 'scan', 'Санвузли й мийка', ARRAY['Чистота', 'Папір і мило', 'Вода й крани', 'Замки працюють'], 'cleaning'),
        (14, 'final', 'Підсумок', ARRAY['Поломки зафіксовано', 'Відповідальних призначено', 'Закриті зони позначено', 'Пропуски мають причину', 'Парк готовий до гостей'], 'shift')
    ) AS item(position, section, title, checks, zone_code)
), locations AS (
    INSERT INTO location_round_locations (business_context, name, sort_order)
    SELECT 'event_genix', content.title, content.position FROM created, content WHERE content.section = 'scan'
    RETURNING id, sort_order
), items AS (
    INSERT INTO location_round_items (rule_id, section, title, checks, location_id, zone_id, sort_order)
    SELECT rule.id, content.section, content.title, content.checks, locations.id, zones.id, content.position
      FROM rule CROSS JOIN content
      JOIN zones ON zones.code = content.zone_code
      LEFT JOIN locations ON locations.sort_order = content.position
)
INSERT INTO chat_channel_members (channel_id, user_id)
SELECT id, created_by FROM created
RETURNING channel_id, user_id;
