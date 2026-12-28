-- MIGRATION_KIND: mixed
-- SAFETY: Additive and idempotent. Adds one boolean column with a constant default (no table rewrite), so the switch is off in every existing and future chat. Then creates one closed chat for the CRM owner alone, only when account 4 is still the active login 'Sergey'; elsewhere nothing is created. A repeated run finds the slug and changes neither the chat, its switch nor its members. No existing row is updated or deleted.
-- DATA_SCOPE: One new row in chat_channels (slug 'task-outcomes-test') and one new row in chat_channel_members, both for users.id = 4 with the login 'Sergey'. Nothing existing is changed.
-- ROLLBACK: Restore the previous application; it ignores the column and posts no task decisions. The owner can archive the chat 'task-outcomes-test' in its settings. To stop the posts without a release, switch them off in the chat settings.

ALTER TABLE chat_channels ADD COLUMN IF NOT EXISTS task_outcomes_enabled boolean NOT NULL DEFAULT false;

-- is_default = false keeps everybody else out; the owner is the creator, so the owner invites people.
WITH owner_account AS (
    SELECT id FROM users WHERE id = 4 AND username = 'Sergey' AND is_active IS TRUE
), created AS (
    INSERT INTO chat_channels (slug, name, description, is_default, type, created_by, task_outcomes_enabled)
    SELECT 'task-outcomes-test', '#Рішення по задачах (тест)',
           'Сюди приходять рішення по задачах. Поки що чат бачить лише власник.', false, 'general', id, true
      FROM owner_account
    ON CONFLICT (slug) DO NOTHING
    RETURNING id, created_by
)
INSERT INTO chat_channel_members (channel_id, user_id)
SELECT id, created_by FROM created
ON CONFLICT DO NOTHING;
