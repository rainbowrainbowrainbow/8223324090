# ACCESS-2026-12-29-schedule-wishes — owner decision

- Finding: Люди кажуть про незручні дні усно, керівник збирає це вручну
- Area: Графік, чат · Severity: Medium · Red: no (access in code, pre-approved by the owner on 2026-12-28)
- Decided: 2026-12-29, by the owner's document: people answer in the chat, the decision stays with the manager. The circle of
  readers comes from the task: only those who compose the schedule, never another business
- Source: implementation branch `claude/schedule-wishes`, spec `docs/specs/schedule-wishes.md`

## Decision

| Who | What |
|---|---|
| a person who was asked | new: their own question and answer in the «CRM» conversation, nobody else's |
| holders of `hr.schedule.manage` in the park | new: wishes of exactly the people whose schedule they may write (`staffScheduleScope`) |
| the same people who may open the task «Виставити графік» | the same wishes in the task, only of its groups |
| those who may only read the schedule | nothing: the server returns no wishes |
| holders of `manage_settings` who read the general chat | the switch |

Another business gets nothing, also when its manager works with a task or a person of the park by number.

Chosen without the owner: a colleague does not see that somebody asked for a free day; the time of the question
(from 10:00); «пізно» means a later day than the question.

## Rollback

Switch the card off in the settings of the general chat, or set `is_active = false` for `chat_personal_schedule_wishes`.
To take the code back, restore the previous application and keep the table; the messages hold only a neutral text.

## How to use this record

Tests that expect `403` for a role the registry grants cite this id. Change it only with a new owner decision
(add a dated section below; never rewrite history).
