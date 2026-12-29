# ACCESS-2026-12-29-chat-daily-cards — owner decision

- Finding: Керівники дізнаються про проблеми випадково, зміну передають усно
- Area: Чат · Severity: Medium · Red: no (access in code, pre-approved by the owner on 2026-12-28; no sums)
- Decided: 2026-12-29, by the owner (a summary every morning; the handover as a trial). From his document: «проблеми
  бачать усі в чаті «Керівники»», the handover card is in the chat of the managers
- Source: implementation branch `claude/chat-daily-cards`, spec `docs/specs/chat-daily-cards.md`

## Decision

| Who | What |
|---|---|
| members of the chosen chat who may read it now | both cards |
| the same people | new: titles and state of breakages, also of those that are not their tasks. The executor and the link stay with the right to the task |
| the same people | tasks past their time: only those they may open; otherwise the card says that there are more |
| the same people with `chat.event_card.place` | events they may open; the number of yesterday's events only when they may open all of them |
| the same people, unless blocked in the chat | new: «Передав» with a note, «Прийняв» |
| holders of `manage_settings` who read the chat | the two switches |
| members of the chosen chat who may open the operations center | the notes of handed over shifts there |

Everybody else, people of another business included, gets an empty answer, even as a member of the chat by mistake.

Chosen without the owner, as the narrowest circle: the pressers are the members of the chat, because a new right would
only repeat its list; the tasks are not opened wider than they are.

## Rollback

Switch both cards off in the settings of the chat, or set `is_active = false` for `chat_daily_summary` and
`chat_daily_handover`. To take the code back, restore the previous application: stored messages hold only a neutral text.

## How to use this record

Tests that expect `403` for a role the registry grants cite this id. Change it only with a new owner decision
(add a dated section below; never rewrite history).
