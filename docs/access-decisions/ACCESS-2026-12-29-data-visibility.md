# ACCESS-2026-12-29-data-visibility — private tasks, the event queue, planned chat messages

- Finding: three reads and deliveries were wider than the rules of their own sections
- Area: Центр, черга подій, чат · Severity: High · Red: no (access in code, pre-approved by the owner on 2026-12-28)
- Decided: 2026-12-29, by the coordinator under the owner's standing approval of 2026-12-28 for access changes in code
- Source: implementation branch `claude/close-data-leaks`

## Decision

1. **Центр.** Its task lists, warnings and counters follow the Tasks section: `buildTaskVisibilityScope` for the
   people and the department, `appendTaskBusinessScopeSql` for the selected business. A task without a business
   counts as Park, as in the Tasks section; the column is `NOT NULL` since migration 237, so there are none.
   Bookings, the action log and reports are those of the selected business (`resolveBusinessScope` and
   `pushBusinessScopeCondition`, as in the bookings, history and reports sections). A person with two businesses
   sees each of them after switching. Read only: no booking field or write changes.
2. **Черга подій** (`/api/events`: publish, list, overview, dead letters, retry, rule log). It needs
   `manage_settings`, like the rules, and shows and counts only the events of the selected business.
   - The business of an event is the one of the record it points to (booking, task, income, review, customer), else
     the one the server wrote into it (`eventBusinessSql`). Where neither exists, as for certificates and support
     tickets, the event is only for the platform owner: `events.unscoped.view`, creator, not delegable.
   - An event published by hand gets the selected business from the server; another business in the request or in a
     linked record is refused.
   - A retry claims a failed event atomically and runs it at once; the scheduler cannot take the same event.
   - No screen, script or bot in the repository uses these routes; the server publishes through
     `services/eventBus`, which is not limited.
3. **Заплановані повідомлення.** A message whose author is blocked in that chat is not sent. It stays in the
   author's «Заплановані» with the reason. It goes out when the block ends within 24 hours of the planned time;
   later the author picks a new time or cancels it.

| Who | Common tasks in the Center | Private tasks of others | Bookings, action log, reports in the Center | Event queue |
|---|---|---|---|---|
| creator | selected business | no | selected business | read, retry, publish: selected business; read also events of an unknown business |
| director | selected business | no | selected business | read, retry, publish: selected business |
| vice_director, senior_manager, accountant | selected business | no | selected business | no |
| manager | own department, selected business | no | selected business | no |
| everybody else | no Center page | no Center page | no Center page | no |

## Notes

- Before this record any signed-in account could publish an event by hand, and a test kept it so on purpose.
- Rollback: revert the commits of the branch. There is no migration and no stored data changes.

## How to use this record

Tests that expect `403` for a role the registry grants cite this id. Change it only with a new owner decision
(add a dated section below; never rewrite history).
