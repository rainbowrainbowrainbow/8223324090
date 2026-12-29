# ACCESS-2026-12-29-chat-record-cards — owner decision

- Finding: Картку бронювання, клієнта чи товару не можна надіслати в чат; прибирання закривається лише на сторінці задач
- Area: Чат · Severity: Medium · Red: no (access in code, pre-approved by the owner on 2026-12-28)
- Decided: 2026-12-28, by the owner, ideas 19 and 21 («в нас все прийнято, все в роботу»)
- Source: implementation branch `claude/chat-section-cards`, spec `docs/specs/chat-record-cards.md`

## Decision

No new right and no wider role. The cards reuse existing rights.

| Card | Who sees what |
|---|---|
| Booking | Exactly the table of ACCESS-2026-12-28-chat-event-card. Everybody else in the chat: «Цей запис вам недоступний» |
| Customer: name, children | People with the page `/customers`, or with `chat.event_card.contacts` |
| Customer: phone | Only `chat.event_card.contacts`: managers, admins, art director, creator |
| Product: name, price, duration | Everybody in the chat: every login already reads the price list |
| Cleaning: room, time | Only the people the card was sent to |

Who can now do what:

- Whoever can open a record can share it. Nobody shares what they cannot open.
- «Прибрано» closes the one cleaning task of the card, for everybody the card was sent to, also when the task is written on
  a colleague of the same shift. Nothing else about the task can be changed there.

## Notes

- Cleaners first, admins when no cleaner is on shift (owner). Managers when there is no admin either: our reading, the same order
  as for the task itself.
- Rollback: switch `chat_card_cleaning` off in the settings of the general chat; restore the previous application for the rest. The
  messages stay with their neutral text.

## How to use this record

Tests that expect a closed card for a role cite this id. Change it only with a new owner decision
(add a dated section below; never rewrite history).
