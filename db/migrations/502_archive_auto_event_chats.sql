-- MIGRATION_KIND: cleanup
-- OPERATOR_APPROVAL: required
-- DATA_SCOPE: Only active event chats the scheduler created by itself before ACCESS-2026-12-26-event-chat-choice: chat_channels with linked_entity_type 'booking', a linked_entity_key and no linked_booking_id. Chats a manager made from the event card carry linked_booking_id and are not touched. The owner asked on 2026-12-26 to delete or archive these chats; archiving is the reversible choice.
-- SAFETY: Idempotent: a second run matches no active row. Only is_archived and updated_at change; channels, messages, members and files stay. Ship together with or after claude/event-chat-choice, otherwise the old scheduler job creates such chats again. An archived row does not block a manager from creating a new chat, because the two kinds use different slugs.
-- ROLLBACK: All rows archived here share one updated_at value. Read it with SELECT updated_at, count(*) FROM chat_channels WHERE linked_entity_type = 'booking' AND linked_entity_key IS NOT NULL AND linked_booking_id IS NULL AND is_archived = true GROUP BY updated_at; then set is_archived = false for the rows with that value.

UPDATE chat_channels
   SET is_archived = true,
       updated_at = NOW()
 WHERE linked_entity_type = 'booking'
   AND linked_entity_key IS NOT NULL
   AND linked_booking_id IS NULL
   AND COALESCE(is_archived, false) = false;
