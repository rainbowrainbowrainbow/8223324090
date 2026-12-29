# ACCESS-2026-12-29-data-visibility — private tasks, the event queue, planned chat messages

- Finding: three reads and deliveries were wider than the rules of their own sections
- Area: Центр, черга подій, чат · Severity: High · Red: no (access in code, pre-approved by the owner on 2026-12-28)
- Decided: 2026-12-29, by the coordinator under the owner's standing approval of 2026-12-28 for access changes in code
- Source: implementation branch `claude/close-data-leaks`

## Decision

1. **Центр.** Its task lists, warnings and counters follow the Tasks section: `buildTaskVisibilityScope` for the
   people and the department, `appendTaskBusinessScopeSql` for the selected business. A task without a business
   counts as Park, as in the Tasks section; the column is `NOT NULL` since migration 237, so there are none.
2. **Черга подій** (`/api/events`: publish, list, overview, dead letters, retry). It needs `manage_settings`, like
   the rules and their log, and shows only the events of the selected business. No screen, script or bot in the
   repository uses it; the server publishes through `services/eventBus`, which is not limited.
3. **Заплановані повідомлення.** A message whose author is blocked in that chat is not sent. It stays in the
   author's «Заплановані» with the reason. It goes out when the block ends within 24 hours of the planned time;
   later the author picks a new time or cancels it.

| Who | Common tasks in the Center | Private tasks of others in the Center | Event queue |
|---|---|---|---|
| creator, director | selected business | no | read and publish, own business |
| vice_director, senior_manager, accountant | selected business | no | no |
| manager | own department, selected business | no | no |
| everybody else | no Center page | no Center page | no |

## Notes

- Before this record any signed-in account could publish an event by hand, and a test kept it so on purpose.
- Rollback: revert the commits of the branch. There is no migration and no stored data changes.

## How to use this record

Tests that expect `403` for a role the registry grants cite this id. Change it only with a new owner decision
(add a dated section below; never rewrite history).
