# ACCESS-2026-12-29-chat-requests — owner decision

- Finding: Прохання в чаті не має відповідального: видно, що просили, але не видно, хто взяв
- Area: Чат, Задачі · Severity: Medium · Red: no (access in code, pre-approved by the owner on 2026-12-28)
- Decided: 2026-12-29, by the owner, ideas 9 and Б; «Беру» only through «+» → «Прохання»
- Source: implementation branch `claude/chat-multi-actions`, spec `docs/specs/chat-multi-actions.md`

## Decision

No new permission and no wider role.

| Action | Who |
|---|---|
| Ask («Прохання») | Whoever may write in this chat |
| See the state, who took it and when | Whoever sees the message |
| «Беру» | Whoever sees the message and has the page «Задачі»; only onto oneself |
| «Готово», «Не зможу» | Only the current owner of the task |
| Link to the task | The owner of the task and the author of the request |
| Forward, copy, make a task, delete several | Exactly the messages the person could do it with one by one |

What is new: a person whose role cannot assign or cancel tasks gets a task by «Беру» and can give back **that** task with
«Не зможу». The tasks API does not accept this from outside: `releasedByOwner` is set only by the chat card and holds only for
the own task of the person.

## Notes

- Strangers get 404 for the card and for every action; forwarding never says why a message was not found.
- Rollback: restore the previous application. Requests stay as messages with their text, but the old version shows
  «Цей запис вам недоступний.» under them. The tasks stay in «Задачі» and are closed there.

## How to use this record

Tests that expect a refused action cite this id. Change it only with a new owner decision
(add a dated section below; never rewrite history).
