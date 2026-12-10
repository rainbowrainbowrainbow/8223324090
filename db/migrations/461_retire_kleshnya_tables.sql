-- MIGRATION_KIND: cleanup
-- OPERATOR_APPROVAL: required
-- DATA_SCOPE: Kleshnya assistant history only: kleshnya_media, kleshnya_chat, kleshnya_messages, chat_sessions (created by 005 for Kleshnya sessions), the kleshnya_messages retention policy row, and the public status-page component with code 'kleshnya'. Owner approved deleting Kleshnya chat history on 2026-12-09.
-- SAFETY: Idempotent (DROP TABLE IF EXISTS, scoped DELETE/UPDATE). No runtime code reads these tables after the Kleshnya persona removal. Tasks, users and points tables are untouched.
-- ROLLBACK: Irreversible for data. Restore the four tables from the pre-release full backup if history is needed; schema can be recreated from 005_kleshnya_chat_v2.sql and 340_db_startup_schema_ownership.sql.

DELETE FROM retention_policies WHERE table_name = 'kleshnya_messages';

UPDATE system_components
   SET is_public = false
 WHERE code = 'kleshnya';

DROP TABLE IF EXISTS kleshnya_media;
DROP TABLE IF EXISTS kleshnya_chat;
DROP TABLE IF EXISTS kleshnya_messages;
DROP TABLE IF EXISTS chat_sessions;
