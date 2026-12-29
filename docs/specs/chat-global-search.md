# Messages in the search of the whole CRM

Owner, idea 37 of «Чат як Telegram»: first what matters more, the rest as we think best. No migration.

- Order of the blocks: pages, customers, bookings, tasks, people, and «Повідомлення в чатах» at the very bottom, five newest.
- `GET /api/search` adds `results.messages` (`services/globalMessageSearch.js`). Only chats this person reads now
  (`loadReadableParkChatChannelIds`), limited cards through `visibleCardSql`, no archived chats, no deleted, planned or expired
  messages. In another business the block is empty: the chats belong to the Park.
- Automatic messages of shared chats are left out (`services/chatAutomatic.js`); the search inside the chat still finds them.
- A result shows the words around the match, the author, the chat and the day. It opens the chat at that message; a reply
  opens its thread.
- When the chat part fails, everything else is still found.

Check: `npm run test:integration:chat-global-search`, `npm run test:browser:chat-global-search`.
Rollback: restore the previous application.
