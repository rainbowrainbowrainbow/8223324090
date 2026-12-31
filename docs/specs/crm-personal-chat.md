# Personal messages from the CRM

Ideas 25, 32 and 39 of the chat plan. What matters to one person comes to that person, in one conversation «CRM»,
not to a general chat.

## The conversation

- One per person: `chat_channels.type = 'crm'`, `linked_entity_type = 'crm_personal'`, id and key of its owner. It appears
  with the first message, or earlier for publishers and for people who have a current announcement to read.
- Only the CRM writes there. Every way of sending is refused (`chat_read_only`), nobody is added, removed or can leave.
  Muting works. «Помічник» is another conversation and is not touched.
- A message holds a neutral text and `{ personalCard: { id, kind } }`. Texts, names and times come from
  `GET /api/chat-personal/cards` for the owner of the card at that moment, so they are not in the message, the push,
  the live event or the event queue.
- `chat_personal_cards` has one row per person, kind and subject. The row is made first and the message second, so a
  repeated event gives one message and an interrupted one is sent within 24 hours.

A new kind (wishes for the schedule, questions after an event) is one server entry in `KINDS`
(`services/chatCards/personal.js`: `text`, `view`, optionally `rule`, `collect`, `acknowledges`) and one function in
`VIEWS` (`js/chat-personal-cards.js`).

## Announcements

- «Нове оголошення» and the list «Оголошення» live under the header of «CRM». The dashboard block is gone.
- A published announcement goes to every working person of the chosen roles except its author, at once or at its start.
  The people are fixed at that moment; who joins later finds it in the list.
- When the answer is lost, pressing «Надіслати» again repeats the same attempt (`request_key`) and sends nothing twice.
- The reader presses «Ознайомився». The publisher sees how many did, who did not, and «Нагадати» writes only to those,
  at most once in 10 minutes.
- «Прибрати» archives it: open cards say that it was taken back and lose its text.
- Announcements published before this version are not sent on their own. Everybody finds them in the list; «Надіслати
  кожному» sends them.
- The chat exists in the park only, so another business cannot publish.

## Start of the shift — rule `chat_personal_shift_start`, off

One card per shift, at the marked arrival or, without a mark, at the planned start. Until when, own events of the day,
own tasks for today and overdue ones (five, then «Усі задачі»). Every line opens its section. No advice of AI. A card
more than an hour late is not sent.

## Deposit — rule `chat_personal_deposit`, off

- Payment code is not changed. Once a minute the CRM reads confirmed deposits of events, so every way of confirming one
  counts and only a committed payment is told.
- One deposit is told once, whoever confirms it again. Deposits confirmed before the switch-on are not told.
- Date, time, room and program by the rights of the reader, and «Відкрити бронювання». No sum, no client.
- Cancelled, finished and QA events are skipped.

## Purchases — no switch

For everybody who approves purchases (`docs/specs/suppliers.md`, «Who is told»). «Закупівля чекає вашого погодження»: what, from whom, for how much, who asks and
until when, with a link to the purchase; it is decided there, where all terms are seen. «Закупівля вийшла дорожчою, ніж погодили»: the difference, line by
line. The right is asked when the card is read: whoever has lost it sees no name and no sum.

## Not done

Banners and pinned announcements, a dashboard block, a settings screen (two switches are next to the event cards in
the general chat settings), messages to other businesses.
