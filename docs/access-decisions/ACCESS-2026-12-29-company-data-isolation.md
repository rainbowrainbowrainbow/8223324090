# ACCESS-2026-12-29-company-data-isolation — people of one company do not see or change another one

- Finding: some sections did not check the selected business; the comparison with the earlier state is in the release handoff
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
6. **Outgoing messages.** The common Telegram group, the chat and the print queue belong to Park. Only people of Park send
   there on request: the daily digest (with the right to open the Control Center, where its button is), a design, events that
   start the common rules, and booking rules with such an action. A task text goes to a person of the task's company only,
   and the bot shows records of Park to accounts that work in Park. One check stands
   before every sender (`services/outgoingCompany.js`): the company of the rule, event or record has to own the group,
   otherwise nothing is sent. One temporary exception, `STANDARD_NOTICE_PAIRS` in that file: notices the CRM writes itself
   about bookings, tasks, deposits and events of the three older companies still go to the common group, as before, until the
   owner decides where they belong. Free texts, own rules, manual events and designs of another company are refused, and a new
   company is not added to the list.
7. **Backups and cleaning of old records** touch every business, so they need the same right in each of them.

| Who | Sees and changes |
|---|---|
| creator | everything, in every business |
| owner of the organisation | accounts of its businesses; records by the role in the selected business |
| director of Park only | Park; people who also work elsewhere are read only; no backups and no cleaning of old records |
| director of both | both companies, one selected business at a time; backups when every business is theirs |
| director of another company only | own company; common reference data read only |
| any other role of another company | own company in the sections of the role; common reference data read only |
| any other role of Park | Park in the sections of the role, as before |

## Notes

- Tests: `tests/integration/company-data-isolation.integration.test.js` and
  `tests/integration/company-records-isolation.integration.test.js`.
- Not changed here: booking writes and the protected booking contract, payments, payroll, sign-in and sessions.
- Rollback: revert the commits of the branch. There is no migration and no stored data changes.

## How to use this record

Tests that expect `403` for a role the registry grants cite this id. Change it only with a new owner decision
(add a dated section below; never rewrite history).

## Addition: an own notice group per company

- Decided: 2026-12-29, by the owner: every company of `STANDARD_NOTICE_PAIRS` gets its own Telegram group
- Source: implementation branch `claude/company-telegram-groups`, on top of `claude/company-data-isolation`

1. A person of Park who may change the Telegram routes chooses the group in the settings («Маршрути Telegram»).
   Stored as `settings.telegram_directory_company_<company>`; no migration.
2. While no group is chosen, the notices go to the group of Park as before.
3. After the choice the standard notices of the company go only to its group and the exception of point 6 stops for it.
   Its cards for the chat and the print queue of Park are no longer created.
4. A group of Park, a group of another company and a recipient of the poster are refused. The bot sends a test message
   before the choice is saved.
5. The bot gives no work commands in the group of a company: those stay with the groups of Park.
6. When Telegram gives the group a new number (it becomes a supergroup), the setting follows the number from the answer of
   Telegram and the notice is sent again. A number of Park or of another company is never taken over. The general settings
   refuse the group of a company as a group of Park.
7. Rollback: choose the group of Park again, or revert the commit; the stored setting is then ignored.
