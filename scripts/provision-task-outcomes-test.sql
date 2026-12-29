-- Independent operator action. Never executed on startup. Bind the separately
-- verified account id and login as $1 and $2. An existing slug is never adopted.
-- Require one returned membership and verify it before committing the transaction.
WITH verified AS (
    SELECT id FROM users
     WHERE id = $1 AND username = $2 AND id = 4 AND username = 'Sergey'
       AND is_active IS TRUE
       AND NOT EXISTS (SELECT 1 FROM chat_channels WHERE slug = 'task-outcomes-test')
     FOR UPDATE
), created AS (
    INSERT INTO chat_channels (slug, name, description, is_default, type, created_by, task_outcomes_enabled)
    SELECT 'task-outcomes-test', '#Рішення по задачах (тест)',
           'Закритий чат власника для рішень по задачах.', false, 'general', id, true
      FROM verified
    ON CONFLICT (slug) DO NOTHING
    RETURNING id, created_by
)
INSERT INTO chat_channel_members (channel_id, user_id)
SELECT id, created_by FROM created
RETURNING channel_id, user_id;
