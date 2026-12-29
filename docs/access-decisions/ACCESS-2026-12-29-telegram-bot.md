# ACCESS-2026-12-29-telegram-bot — work commands of the Park bot follow the CRM account

- Area: Telegram bot of Park (`services/bot.js`, `routes/telegram.js`) · Severity: High
- Red: no (access in code, pre-approved by the owner on 2026-12-28); no account, role or record of a real person is changed
- Decided: 2026-12-29, by the owner: work commands are closed for people outside; the bot answers in the group of Park and to people with a linked Telegram
- Source: implementation branch `claude/bot-commands-access`, on top of `claude/company-data-isolation`

## Decision

1. **Who is writing** (`services/telegramWorkAccess.js`). The person is the active CRM account linked to the permanent
   Telegram number of the sender: the recorded number, or the link confirmed in the CRM profile.
   A Telegram name never identifies a person and never records a number, because a name can pass to another person.
2. **What the person may do** is what the same account may do in Park in the CRM. No new right and no role list.
3. **Where.** A private chat with the bot, or any group chosen in the CRM settings as a group of Park (`isParkGroup` in `services/outgoingCompany.js`). Other groups get no records.

| Command or button | Needs |
|---|---|
| `/today`, `/tomorrow` | person of Park, own booking visibility; the total needs `view_revenue` |
| `/programs`, `/find` | person of Park; only products of Park |
| `/alltasks` | person of Park, the visibility of the task list |
| `/tasks`, `/streak` | linked account; the own records |
| `/done` | the same right to finish the task as in the CRM |
| `/stats` | `view_revenue` |
| `/price` | `products.manage` |
| training answer buttons | `training.manage` |
| automatic order buttons | `warehouse.procurement.manage` |
| warehouse photo and its buttons | the right to change the warehouse page |
| team mood button | group of Park or person of Park |
| contractor buttons | the chat where this contractor receives orders |

4. **The group of Park** keeps the shared lists for members without a linked account: products, `/tasks`, `/alltasks`
   (shared work tasks only) and the own events by `/today` when the staff card holds the permanent number of the member. Money and changes always need the right of the person.
   Personal tasks are not shown in a group.
5. **Unchanged:** `/start`, `/start cert_…`, `/start ctr_…`, `/cert`, `/menu`, `/help`, ratings, questions of guests,
   the owner check of task buttons (the person is found by the rule of point 1) and the animator buttons (tied to their group).

## Who can see or do what

- People without a linked, active account: a short refusal instead of an answer in a private chat.
- Linked people of Park: the same as in the CRM; people without `view_revenue` or `products.manage` lose those commands.
- People who work only in another business: own tasks only.
- People whose account holds only a Telegram name: refused until a permanent number is recorded. The refusal points to the CRM profile, where the person connects the own Telegram.
- Everybody connects the own Telegram only with the current CRM password, also the first time.

## Rollback

Revert the commit of the branch. There is no migration and no stored setting.

## Addition: every employee connects the own Telegram

- Decided: 2026-12-29, by the coordinator as a prepared proposal; **the owner chose on 2026-12-29 not to release it yet**
- Red for a release: account linking is authentication under `AGENTS.md`, so the release needs the owner's exact approval
- Source: implementation branch `claude/telegram-link-all`, on top of `claude/bot-commands-access`

1. **Who.** Every active account connects its own Telegram in the CRM profile. The task pilot keeps its list of people:
   connecting does not open pilot tasks (`pilot_enabled` is still required there) and does not turn notifications on.
2. **How.** Current CRM password, a one-time link for 10 minutes, `Start` in a private chat with the bot,
   confirmation in the same CRM tab.
3. **One Telegram, one account.** A number that belongs to another active account is refused. A closed account
   cannot connect and does not hold its number.
4. **Disconnecting** needs the password and closes the bot at once. After a connection or a disconnection in the
   profile the number recorded earlier for notifications no longer identifies the account.
5. **Who sees what.** The employee sees the own number and name. People with `manage_accounts` see only
   whether Telegram is connected.
6. **Rollback.** Revert the commit; no migration. Links confirmed by people outside the pilot stay stored
   but give nothing, because the previous code requires `pilot_enabled`.
