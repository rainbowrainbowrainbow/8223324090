# ACCESS-2026-12-26-event-chat-choice — owner decision

- Finding: Чати свят створювалися автоматично для кожного свята з працівниками
- Area: Чат · Severity: Medium · Red: yes (narrows who may create an event chat)
- Decided: 2026-12-26, by the owner («Вирішує менеджер»); the capability is the stated default, see Notes
- Source: implementation branch `claude/event-chat-choice`

## Decision

- The manager decides in the event card whether the event gets a chat and who joins it.
- Nothing is created automatically any more. Chats that already exist stay.

## Notes

- Creating an event chat needs the existing `edit_booking`. Before this, any chat user who could see the
  booking created the chat by pressing the button. No role or person gets a new right.
- Opening an existing event chat still needs only membership.
- Only people who can already read the event can be chosen as participants.
- The owner said «менеджер» and did not name a capability. `edit_booking` is our reading of it.

## How to use this record

Tests that expect `403` for a role the registry grants, allowlist entries in
`docs/access-baseline/effective-allowlist.json` and registry `narrowedBy` notes cite this id.
Change it only with a new owner decision (add a dated section below; never rewrite history).

## Chats created automatically before this decision

On 2026-12-26 the owner asked to delete or archive them so they do not clutter the system. Migration
`502_archive_auto_event_chats.sql` archives them (reversible, nothing is deleted). Chats made by a
manager from the event card are not touched.
