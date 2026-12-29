# ACCESS-2026-12-29-company-data-isolation — people of one company do not see or change another one

- Finding: accounts, shared settings and tables without a business column were open to every business
- Area: Акаунти, налаштування, афіша, контент, клієнти, задачі та інші розділи · Severity: High
- Red: no (access in code, pre-approved by the owner on 2026-12-28); no record of a real person is changed
- Decided: 2026-12-29, by the coordinator under the owner's standing approval of 2026-12-28 for access changes in code
- Source: implementation branch `claude/company-data-isolation`

## Decision

1. **One rule.** The business of a request is the selected one (`resolveBusinessScope`), and rows follow
   `pushBusinessScopeCondition`. No new rule was added. Roles and permissions are unchanged: the role is the one the
   person has in the selected business.
2. **Accounts** (`services/accountBusinessScope.js`). A manager of accounts sees people who work in at least one
   business where the manager may manage accounts. A change needs that right in every business of the person,
   because the name, password, role and activity are one for the whole CRM. An account that waits for access belongs
   to the businesses written in its card. The platform owner and the owner of the organisation keep all accounts.
3. **Records without a business** (`requireParkRecords`) belong to Park, as the event poster and an empty
   `business_context` already do. Three kinds:
   - *Park only*: content, business cards, scripts, sounds and announcements, workers, tickets, meetings, print jobs,
     demonstrations with names, decisions, Telegram chats and sending, moderation, agents, chat and assistant settings.
   - *Everybody reads, Park changes*: packages, statuses, loyalty tiers, support terms, print templates, demo scenarios,
     interface language, the day lock, the icon style, the lead assistant, the receiver of reports.
   - *Empty answer in another business*, because a common screen asks for them: the poster, pending decisions,
     costumes, pinata designs, the subscription banner, accountants on duty, Center report and goals.
4. **Records with a business** are read and changed in the selected one: loyalty customers and recalculation, tasks and
   people in the search, period totals, sales helpers, prices of the Center (through the linked product), histories and
   actions of the work queue, people offered to answer clients, automation rules.
5. **Shared notes** are the board of Park. A note is not shown when its author works only in another business.
6. **Backups and cleaning of old records** touch every business, so they need the same right in each of them.

| Who | Could before | Can now |
|---|---|---|
| creator, owner of the organisation | everything, in every business | the same |
| director of Park only | also accounts, settings and records of the other company; backups | Park; people who also work elsewhere are read only; no backups and no cleaning of old records |
| director of both | both companies | the same, one selected business at a time |
| director of another company only | accounts, settings, poster, content, tickets, clients and staff of Park | own company; common reference data read only |
| vice_director, senior_manager, manager, accountant, art_director, marketer, admin and others of another company | records of Park in the sections their role opens | own company; common reference data read only |
| the same roles in Park | the same sections | the same |

## Notes

- Tests: `tests/integration/company-data-isolation.integration.test.js` and
  `tests/integration/company-records-isolation.integration.test.js`.
- Not changed here: booking writes and the protected booking contract, payments, payroll, sign-in and sessions.
- Rollback: revert the commits of the branch. There is no migration and no stored data changes.

## How to use this record

Tests that expect `403` for a role the registry grants cite this id. Change it only with a new owner decision
(add a dated section below; never rewrite history).
