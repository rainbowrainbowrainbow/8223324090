# ACCESS-2026-12-26-urgent-mentions — owner decision

- Finding: every unread @mention repeated the push and then wrote to Telegram, so ordinary mentions became noise
- Area: Чат · Red: yes (new access right)
- Decided: 2026-12-26, by the owner (Сергій) in the chat about unfinished work

## Decision

«Розділити, термінові від керівників»: an ordinary mention is one push. The repeated push and the Telegram
message are only for an urgent mention, and only leaders may send one.

## Implementation

- New right `chat.mentions.urgent`. Defaults follow `chat.announcements.post`: creator, director, admin, senior_manager.
- The server enforces it when a message is sent (`services/chatUrgentMentionAccess.js`). Without the right the
  message is still sent, as an ordinary one.
- Scheduled, thread, self-deleting and file messages carry ordinary mentions only.
