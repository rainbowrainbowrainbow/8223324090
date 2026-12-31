# Shared event card in the chat (chat pack 2)

Owner decisions: 2026-12-28 (document «Чат як Telegram», sections 3, 5, 10). Access record:
`docs/access-decisions/ACCESS-2026-12-28-chat-event-card.md`.

## What it does

- **Header (idea В).** An event chat shows date, time, room, program and host under its name. A tap opens the
  sheet «Свято» with every field this person may see, the servings and, for people who can open the booking,
  the link to it. Everything is read live from the booking.
- **Change card (17).** A changed confirmed event posts one card «було, стало» with the button «Бачив».
- **Kitchen «Готово» (23).** Pressed in the serving queue or in the sheet; one state for both; can be cancelled.
  Pressed again after that, it closes the old card and sends a new one, so it rings again. The card keeps the time of the press it was
  made for (`changed_at` = `kitchen_ready_marks.ready_at`): a double press or a repeated event sends nothing more.
  The mark counts only for the day, dishes and quantities it was given for, compared on every read. Other dishes take it
  off; two servings moved into one stay ready only when both were; a page with old dishes cannot confirm new ones.
- **«Написати» (18).** Opens the direct dialog from the schedule, a task and the dashboard.

## Rules

1. A chat message holds only `metadata.card = {id, kind}` and a neutral text («Зміна у святі»). Search, push,
   forwards, quotes, summaries and the chat list therefore never hold a booking field.
2. Fields come only from `GET /api/chat-cards`, computed for the viewer on every request
   (`services/chatCards/access.js`). A field the viewer may not see is absent, and is not hinted at.
3. Live events (`chat:card-changed`) carry ids only. The client asks again.
   What changed never travels through the event queue, which every login can read: `booking.card_changed` and
   `booking.kitchen_ready` carry the id of a row (`chat_event_changes`, `kitchen_ready_marks`), the server takes the
   values from there. `POST /api/events/publish` refuses both types: only the server writes them. While a card is switched off, no event is stored.
4. One function decides who may open a card: `canOpenEventCard`. Open = may already read the booking, or is
   on the event, or works a non-freelance shift on the event date. To narrow it, edit that function only.
5. Fields are five rights in the registry: `chat.event_card.place`, `.program`, `.menu`, `.sum`, `.contacts`.
6. A cancelled event, or a card that no longer belongs to the person, shows a state without any field.
7. The card never gives access to the booking, the timeline or the event chat.

## Where a card goes

- Event chat exists: its readers get the card there. Nobody creates a chat for a card.
- People who may open the card but cannot read that chat (waiters, kitchen, cleaning), and everybody when there
  is no event chat, get it in the general chat as a message with a **limited audience**. Others get no message,
  no unread count, no preview, no search result, no pin and no push (`visibleCardSql`).
- A thread under a limited message has the same audience, and its replies cannot be quoted into the feed. AI summaries
  and the daily digest of a chat skip limited messages and their threads.
- The direct address of a file asks the same question (`canReadParkChatUpload`): a file of a limited message or of a reply under it
  opens only for that audience, a file of a planned message only for its author. Everybody else gets the 404 of a missing file.
- Without an event chat the holder of `chat.event_card.follow_all` (the creator) gets the card also off shift, to know:
  «Бачив» is not asked.
- The limited message, its audience and the mark «limited» are written in one transaction.

## «Бачив» and the task

- Must press: people on the event or on shift that day who got the card. Not the author. Managers without a shift
  only watch.
- Due after 2 hours; 30 minutes when the event is in less than 24 hours; at once when less than 2 hours.
- Then one task per person and event. «Бачив» closes it; opening the chat does not. Cancellation or the end of the
  event closes it too. A change saved after the event has ended makes no card and no task.
- Changes within 30 minutes go into the same card and reset «Бачив». A later change makes a new card and closes the
  old one. If somebody has not seen the old one, the new card keeps its differences, so nothing is lost.
- Quick saves are folded into one change: the first event takes every waiting row, so «було» is the first value.
- A press carries the card revision. A press on an older revision is refused and the newer card is shown.
- A change that was put back closes the card.

## Off by default

Three inactive rows in `rule_definitions`: `chat_card_booking_changed`, `chat_card_unseen_task`,
`chat_card_kitchen_ready`. The future «куди що приходить» table can control the same rows. Until then they are
switches in the settings of the general chat, for people with `manage_settings`.
Existing `booking.changed` rules, their texts and Telegram are not changed: the card uses its own event
`booking.card_changed`.

## Not done on purpose

- Contacts and the child's name are shown live, but their edits do not post a change card.
- Only the main booking of an event is compared. A change in a linked program alone posts nothing.
- When the date moves, people on shift on the old date do not get the card; people on the event do.
- The protected booking contract is not touched.

## How to check

`npm run test:integration:chat-cards`, `npm run test:browser:chat-cards` (real clicks), `node --test tests/chat-event-cards.test.js`, and by hand at 390, 320,
tablet and desktop in both themes: each role of the table in the access record.
