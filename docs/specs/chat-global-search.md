# Messages in the search of the whole CRM

Owner, idea 37 of «Чат як Telegram»: first what matters more, the rest as we think best. No migration.

- Order of the blocks: pages, customers, bookings, tasks, people, and «Повідомлення в чатах» at the very bottom, five newest.
- `GET /api/search/messages` (`services/globalMessageSearch.js`) is asked at the same time as `GET /api/search`, and apart from it. Only chats this person reads now
  (`loadReadableParkChatChannelIds`), limited cards through `visibleCardSql`, no archived chats, no deleted, planned or expired
  messages. In another business the block is empty: the chats belong to the Park.
- Automatic messages of shared chats are left out (`services/chatAutomatic.js`); the search inside the chat still finds them.
- A result shows the words around the match, the author, the chat and the day. It opens the chat at that message; a reply
  opens its thread.
- Customers and bookings never wait for the chats: they are shown at once, «Шукаю в чатах…» holds the place of the last block.
  The database stops the question after 4 seconds, the page after 6. Then, or after an error, the block says that the chats did
  not answer and offers to ask again. An answer to an older question is dropped.
- At most three such searches run at once in one server process; the others wait up to 2 seconds for a turn and then get 503, which
  the page shows as «Чати зараз не відповіли». The connections to the database are shared with the rest of the CRM.
- The opened message stays in the middle while photos around it load. The same holds for a link, a quote, a pinned message and
  the next mention (`_jumpToMessage`). It ends as soon as the person scrolls, sends something or goes to the end.
- Measured locally with 300,000 messages in 20 chats of one person: the rest about 0.01 s, the chats 0.6 to 1.7 s.

Check: `npm run test:integration:chat-global-search`, `npm run test:browser:chat-global-search`.
Rollback: restore the previous application.
