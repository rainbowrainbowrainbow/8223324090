# ACCESS-2026-12-29-event-feedback — who reads what the team answered

- Finding: Після свята ніхто не питає команду, як усе пройшло, і відповіді ніде не видно
- Area: Чат, бронювання, клієнти · Severity: Medium · Red: no (access in code, pre-approved by the owner on 2026-12-28)
- Decided: 2026-12-28, by the owner, idea 34а («відповіді лягають у бронювання й видні через картку клієнта»)
- Source: implementation branch `claude/event-chat-finish`, spec `docs/specs/chat-event-finish.md`

## Decision

One new right, `chat.event_feedback.view`: managers and above, admins, art director, creator. Which roles: our reading of the
idea, without the owner. A comment may be about a colleague, so the people who answer do not read each other.

| Who | What |
|---|---|
| Animators of the event, admins and waiters on shift at its end | The question and their own answer |
| `chat.event_feedback.view` | All answers with names, on the page of a booking they may see and in the card of a customer |
| Everybody else, also reception and accountant | Nothing: the list is empty |

The archive gives nobody anything new: the same people see and restore an archived event chat as before.

## Notes

- Rollback: switch `chat_card_feedback` and `chat_event_archive` off; take the right from a role in the access settings; restore the
  previous application for the rest. Answers and marks stay in their tables.

## How to use this record

Tests that expect an empty list for a role cite this id. Change it only with a new owner decision
(add a dated section below; never rewrite history).
