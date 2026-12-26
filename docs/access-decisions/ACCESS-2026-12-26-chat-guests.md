# ACCESS-2026-12-26-chat-guests — owner decision

- Finding: Окремий гостьовий чат події з доступом за посиланням
- Area: Чат · Severity: High · Red: yes
- Decided: 2026-12-26, by the owner (feature scope); the capability is the stated default, see Notes
- Source: chat package 4, item 6; implementation branch `claude/chat-guests`

## Decision

- An event chat may have a separate guest chat. A guest never reaches the internal chat.
- One link admits one guest, for 1, 7 or 30 days. A manager confirms each guest first.
- Access ends when the term expires, when a manager revokes it, and when the event chat is archived.
  Restoring the chat does not bring guests back.
- Events only.

## Notes

- Inviting, confirming, revoking and reading the guest chat need the existing `chat.channels.manage`
  **and** access to that event chat. No role or person gets a new right.
- Having created the channel is not enough: since ACCESS-2026-12-26-event-chat-choice anyone with `edit_booking`
  can create an event chat, which is a wider group.
- The owner did not name who gets the right. A separate «Може запрошувати гостей» capability would be a new
  decision.
- A guest is not a CRM user. The credential is a random token in a cookie limited to `/api/guest-chat`;
  staff routes and the staff WebSocket accept only staff JWTs.

## How to use this record

Tests that expect `403` for a role the registry grants, allowlist entries in
`docs/access-baseline/effective-allowlist.json` and registry `narrowedBy` notes cite this id.
Change it only with a new owner decision (add a dated section below; never rewrite history).
