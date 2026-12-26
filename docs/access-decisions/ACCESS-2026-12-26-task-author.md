# ACCESS-2026-12-26-task-author — owner decision

- Finding: The author of a task given to somebody else could not find it in the ordinary task list and could miss its completion
- Area: Tasks · Severity: Medium · Red: no (read access to one's own delegated tasks)
- Decided: 2026-12-26, by the owner (Сергій) in the coordinator chat
- Implementation stream: `claude/delegated-tasks`

## Decision

The author sees a task they created for someone else, also after completion, and is notified once when
it is completed. This covers only tasks they created themselves. It gives no right to edit, reassign,
close or delete another person's task.

## Boundaries

- Team tasks only: personal and private tasks of another person stay hidden from the author.
- The personal lists (`GET /api/tasks?mine=1`, `view=my`) and the task card include these tasks. Other
  list views, dashboards and bulk actions keep the role scope of `buildTaskVisibilityScope`.
- The author does not see participants, observers, checklist, blocking tasks or the action history.
- No notice when the author completed the task, and none for tasks without an author.
- Cancelling one's own delegated task (`POST /api/tasks/:id/cancel`) existed before and is unchanged.
- No role grants or registry permissions changed. Business scope still applies first.

## How to use this record

Tests that expect `403` or `404` for an author's write to a delegated task cite this file.
Change it only with a new owner decision (add a dated section below; never rewrite history).
