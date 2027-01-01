# ACCESS-2027-01-01-separate-copy-sections — what a buyer's own copy opens

- Finding: a copy prepared for another park starts with one registered company, and older code then closes HR sections
  whose records have no company owner, although there is nobody to separate
- Area: HR, staff, check-in · Severity: High
- Red: no. Salary, accounts, sign-in and real records are not touched
- Decided: 2026-12-31, by the owner, answer 17a: open all closed sections in the buyer's copy, except salary
- Source: `claude/park-copy`

## Decision

Only in a database prepared by `scripts/prepare-clean-install.js`, and only while it has exactly one organization and one
business. The first park's own database has no such mark: nothing changes there for Park or Dar.

Who can now see or do what in a buyer's copy (default roles; a personal allow or deny works as everywhere):

| What | Roles | Right |
|---|---|---|
| Add a profession | creator, director, vice director, manager (and senior), HR, admin | `hr.staff.manage` |
| Full profession card, its edit and checklist | creator, director, vice director, HR | `hr.staff.manage` + `hr.payroll.view` |
| Same card, shortened and read-only | other roles with `hr.staff.view` | as before |
| Shift templates of a profession: see | roles with `hr.staff.view` | `hr.staff.view` |
| Shift templates: change (they also set how a shift is paid) | creator, director, HR | the full card + `manage_payroll_rules` |
| Close a shift by plan, cancel an absence, confirm a late mark | those who manage the schedule, inside their own part of it | `hr.schedule.manage` |
| KPI | creator, director, vice director, HR, accountant | `hr.payroll.view` |
| Export of the hours report (pay columns only with `hr.payroll.view`) | creator, director, vice director, manager, HR, admin, security | `hr.reports.export` |
| Check-in terminal | roles with the page | page `/checkin` |
| Register a face | creator, director, vice director, manager, HR, admin | page `/checkin` + `hr.staff.manage` |
| Free animators of a day, while booking | everybody who sees the schedule | `hr.schedule.view` |

What stays closed and why: the table in `docs/specs/clean-start.md`.

## Rollback

Revert the commits. There is no migration. Records made in the opened sections stay in the copy; the sections close again.

Tests: `tests/clean-install.test.js`, `tests/integration/clean-install-postgres.test.js`.
