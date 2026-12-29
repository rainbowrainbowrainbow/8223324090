# ACCESS-2026-12-29-crm-personal-chat — owner decision

- Finding: Важливе губиться в загальному чаті й на дашборді; автор оголошення не знає, хто його прочитав
- Area: Чат · Severity: Medium · Red: no (access in code, pre-approved by the owner on 2026-12-28)
- Decided: 2026-12-29, by the owner («Прибираємо» about the dashboard block; ideas 25, 32, 39 accepted)
- Source: implementation branch `claude/crm-personal-chat`, spec `docs/specs/crm-personal-chat.md`

## Decision

Important things come to one person, in one conversation. Who now sees or does what:

| Who | What |
|---|---|
| every working person of the park | their own «CRM» conversation; nobody else can open, join, search or list it, managers of chats included |
| readers of an announcement | its text, as before, now in the chat instead of the dashboard |
| holders of `team.announcements.publish` (creator, hr) | new: the names of people who have not pressed «Ознайомився», and «Нагадати» for them |
| a person on shift (rule off by default) | own hours, own events by the `chat.event_card.*` rights, own tasks |
| manager of the event (rule off by default) | that a deposit is confirmed, without a sum, a payment method or a client |

«Manager of the event» is not a stored field. The card goes to the first of: manager of the lead, author of the
booking, the person who reported the money, who works in the park now and may read this booking.

People who have left and other businesses get nothing: the participants are checked when the cards are made and
again when each message is sent.

## Rollback

Switch `chat_personal_shift_start` and `chat_personal_deposit` off in the general chat settings. To return the
dashboard block, restore the previous application: `team_announcements` keeps every announcement.
Stored messages hold only a neutral text and a card number, so an older application shows nothing personal.

## How to use this record

Tests that expect `403` for a role the registry grants cite this id. Change it only with a new owner decision
(add a dated section below; never rewrite history).
