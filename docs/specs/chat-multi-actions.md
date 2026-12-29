# Several messages at once and requests with «Беру»

Owner decisions: document «Чат як Telegram», ideas 9 and Б; 2026-12-29 (card): «Беру» appears only on messages written
through «+» → «Прохання». Access record: `docs/access-decisions/ACCESS-2026-12-29-chat-requests.md`. No migration.

## Several messages (9)

- A long press or the menu of a message → «Вибрати». Every message gets a circle, the bar with four actions takes the place
  of the composer. The draft in the composer stays. Up to 30 messages. Escape, Back and «✕» close it.
- **«Переслати»** is one way for one and for many: the same window and `POST /api/chat/messages/forward`. Order is kept, each
  message stays a message of its own, one push for the batch. The key of one attempt covers every message, so a lost answer
  sends only what is missing. `/messages/:id/forward` is kept for pages opened before the release.
- **«Копіювати»**: who, when, what.
- **«Задача»**: one task form with the texts together. Requests are left out, they have their own task.
- **«Видалити»**: only what the person may delete; the question says how many of the chosen ones.

## Requests (Б)

1. The message holds `metadata.recordCard = {kind: 'request'}` and the words of the author. The row in `chat_record_cards` holds
   the number of the task, empty until somebody takes it. Owner, time and «Зроблено» are read from the task, never copied.
2. «Беру» locks the row. The first person gets a task: owner is that person, author is who asked, no date. Everybody else gets
   «Уже взяли: …». A second press of the same person changes nothing.
3. An open task without an owner is assigned, not doubled. A cancelled one, or one archived without being done, frees the request. A done task stays done in the archive.
4. «Готово» closes the task as on the tasks page. «Не зможу» cancels the task made here and frees the request.
5. A change on the tasks page reaches open pages within a minute (job of the cards). The live event carries only ids.
6. The task form cannot make another task of a request (409 `CHAT_REQUEST_TASK`).

## Not done on purpose

- «Беру» on an ordinary message (owner). Checklists and shift swaps in the chat (owner, rejected).
- Editing a request that is taken does not change the task. Deleting the request leaves the task.

## How to check

`npm run test:integration:chat-multi-actions`, `npm run test:browser:chat-multi-actions`, `node --test tests/chat-multi-actions.test.js`.
