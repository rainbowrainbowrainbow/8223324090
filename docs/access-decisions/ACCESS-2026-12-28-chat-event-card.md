# ACCESS-2026-12-28-chat-event-card — owner decision

- Finding: Офіціанти, кухня й прибирання не бачать змін у святі, бо не мають доступу до бронювання
- Area: Чат · Severity: High · Red: no (access in code, pre-approved by the owner on 2026-12-28)
- Decided: 2026-12-28, by the owner («в нас все прийнято, все в роботу»)
- Source: implementation branch `claude/chat-cards-core`, spec `docs/specs/chat-booking-card.md`

## Decision

Everybody on shift can open the card of an event of that day. A freelancer opens only the events they are on.
This is one rule, `canOpenEventCard` in `services/chatCards/access.js`, so it can be narrowed in one place.

| Who | Date, time, room | Program, host, child, number of children | Menu | Sum | Client and phone |
|---|---|---|---|---|---|
| creator, directors, managers, admin | yes | yes | yes | yes | yes |
| art_director | yes | yes | yes | yes | yes |
| waiter | yes | yes | yes | yes | no |
| animator, reception | yes | yes | no | no | no |
| accountant | yes | yes | yes | yes | no |
| cook, head_chef | yes | no | yes | no | no |
| cleaning | yes | no | no | no | no |
| everybody else, other businesses, event guests | no | no | no | no | no |

Rights: `chat.event_card.place`, `.program`, `.menu`, `.sum`, `.contacts`; `kitchen.queue.mark_ready` for
creator, manager, cook, head_chef.

`chat.event_card.follow_all` (creator): when an event has no chat, its change cards come also off shift. It adds a
message, never a field. Coordinator's decision of 2026-12-29 for the owner's wish to see everything; easy to change.

## Notes

- The owner named animators, waiters, kitchen, cleaning, managers, admins and the art director. Accountant and
  reception are our reading: they already read bookings.
- The card opens nothing else: not the booking, not the timeline, not the event chat.
- Rollback: switch the three rules off in the general chat settings; to remove the access, take the roles out of
  the five rights or make `canOpenEventCard` return only `canReadParkChatBooking`.

## How to use this record

Tests that expect `403` for a role the registry grants cite this id. Change it only with a new owner decision
(add a dated section below; never rewrite history).
