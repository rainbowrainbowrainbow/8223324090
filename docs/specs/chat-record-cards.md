# Cards of records in the chat: «Прибрано» and «У чат»

Owner decisions: 2026-12-28 (document «Чат як Telegram», ideas 19 and 21, rules 3.2 and 3.3). Built on the event card
(`docs/specs/chat-booking-card.md`). Access record: `docs/access-decisions/ACCESS-2026-12-29-chat-record-cards.md`.

## What it does

- **«У чат» (21).** On a customer, a product, the booking summary page and in the menu «Ще» of the booking card: choose a
  chat, a card arrives there. A tap opens the record. A saved record changes its cards without a new message.
- **A booking number in a text** (`BK-2031-0001`) gets the same card under the text. Messages from before this card use it too.
- **«Прибрано» (19).** After an event the people who clean get the card «Прибрати: <room>» with one button. It closes
  the cleaning task that `services/bookingCleaningTask.js` has already created. No task is created here.

## Rules

1. The message holds `metadata.recordCard = {kind}` and a neutral text, nothing else. Which record it is stays in
   `chat_record_cards`; list, search, push, forwards and quotes therefore never hold a field or a number of a record.
2. Fields come only from `GET /api/chat-cards/records?messages=…`, computed for the viewer on every request. A field the
   viewer may not see is absent. No access and no record look the same: `state: 'closed'`.
3. `chat:card-changed` carries the ids of the channel and the message only.
4. The client names a record in `POST /api/chat/channels/:id/messages` as `recordCard: {kind, id}`. The server checks that the
   sender may open it and writes the text itself. Membership, limits, blocks and the repeated-press key are those of a message.
5. A booking card follows `canOpenEventCard` and the five rights of the event card. A linked program shows the whole event.
6. Cancelled booking, archived customer, product off sale, task no longer needed: a state without data.
7. Guests of an event chat have their own conversation and never read these messages.

## Live updates

Bookings: every booking broadcast. Customers and products: every successful write of their routers, at once. Saves made
elsewhere (leads, price list, merge): the minute job looks at `updated_at`. An open page is told; others ask when they open the chat.

## «Прибрано»

- Who gets it: everybody on shift now in the first profession that has somebody: cleaner, else admin, else manager
  (`CLEANING_PROFESSIONS`, the same order as for the task), and the person responsible for the task. The message is in the general
  chat with a limited audience.
- Nobody on shift: asked again every minute for two hours after the task appeared.
- Any of them may press, also when the task is written on a colleague. Two phones end in one closed task. The history
  of the task says who did it and that it was done in the chat.
- Closed, cancelled or reopened elsewhere: the card follows within a minute.
- Only tasks that appeared after the switch-on get a card.
- Off by default: `rule_definitions.chat_card_cleaning`, a switch in the settings of the general chat.

The question «Як пройшло свято?» is one more limited card of this kind: `docs/specs/chat-event-finish.md`.

## Not done on purpose

- Someone who starts a shift after the card was sent does not get it.
- A forwarded card is its neutral text. Share the record again instead.
- A person's own words next to a card are a separate message.

## How to check

`npm run test:integration:chat-cards`, `npm run test:browser:chat-cards`, `node --test tests/chat-record-cards.test.js`.
