-- Independent operator action after the release. Never executed on startup. Bind the
-- separately verified account id and login as $1 and $2. An approver who is already
-- chosen is never replaced, and other saved settings stay as they are.
-- Require exactly one returned row and verify it before committing the transaction.
-- Until this runs, or the owner chooses in the settings, nobody can approve a depremium.
INSERT INTO settings (key, value)
SELECT 'depremium_settings:event_genix', jsonb_build_object('approverUserIds', jsonb_build_array(id))::text
  FROM users
 WHERE id = $1 AND username = $2 AND id = 4 AND username = 'Sergey' AND is_active IS TRUE
ON CONFLICT (key) DO UPDATE
   SET value = (settings.value::jsonb || EXCLUDED.value::jsonb)::text
 WHERE COALESCE(settings.value::jsonb -> 'approverUserIds', '[]'::jsonb) = '[]'::jsonb
RETURNING key, value;
