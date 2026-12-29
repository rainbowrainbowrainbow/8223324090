# Cards of the day in the chat of the managers

Ideas 34b (without sums) and 20 of the chat plan. Two shared cards in one chat chosen by the owner («Керівники»).
Both are off after the release. Access: `docs/access-decisions/ACCESS-2026-12-29-chat-daily-cards.md`.

## Switches

- They live in the settings of the target chat, «Картки дня в цьому чаті», for holders of `manage_settings` who read it.
  Switching a card on is also the choice of its chat (`rule_definitions.conditions.channel_id`). On in another chat, the
  switch says so and moves the card here. No chat is found by its name and none is created.
- Offered only in ordinary chats: not the general or a self-joinable one, not a private conversation, not the chat of an event.
- A card switched on after today's hour starts with the next one, so a switch never sends at once.

## One message a day

- Morning summary: from 9:00 Kyiv time until the park closes. Handover: from 30 minutes before closing until midnight.
- `chat_daily_cards` is unique by business, kind and day. The row comes first, the message second, in one transaction with
  `delivered_at`. A restart, a second process or another chat gives nothing more.
- The message is a neutral text and `{ dailyCard: { id, kind } }`; the row keeps numbers of records. Titles come from
  `GET /api/chat-daily/cards` for one reader at that moment. The push, the live event and the event queue have none.

## Morning summary, about yesterday

Every day, also a quiet one: how many events there were, breakages reported that day, tasks whose day it was and that
are still open or were missed. No sums, and none are read.

## Handover (trial)

Open breakages, tasks past their time, events until the end of tomorrow; five of each and how many more. The list is
fixed when the card comes; the state of a line is live. Anybody in the chat adds a note of up to 1000 characters if needed
and presses «Передав»; another person presses «Прийняв». The first press counts. When the next card comes, one that nobody
handed over is closed. «Нотатки передачі зміни» in the operations center shows these notes to the readers of the chat, so
there is one place to write them.

## Rules of the text

- An empty list says so in words. A list this person may not see fully says that there is more, never «немає».
- Tasks of the closed test of the location rounds, private tasks and protected signals never appear.

## Not done

Sums (34v, Red, separately), answers about problems of an event (34a does not exist yet: they join the summary with it),
reminders to press, hours in settings.
