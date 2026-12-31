# Handoff to Codex: everything not released yet

Snapshot: 2026-12-31 12:05 UTC. Production: `codex/eventgenix-production` at `9d05c6a4b` (0.86.74).

**Status: DRAFT. Do not release from this file alone.** Owner approvals marked "waiting" are not given.
Several branches are being updated right now, so take the branch tip again and check that its CI is green.
Nothing here was merged, deployed or run against production data.

Claude did not bump the version, cache markers or changelog: these are for the release chat.

## Order

"Behind" is the number of production commits the branch does not have yet.

| # | Package | Branch and commit | Behind | CI at snapshot | Migrations | Level | Waits for |
|---|---|---|---|---|---|---|---|
| 1 | Kitchen parts are kept when a party is saved (urgent) | `claude/banquet-save-keeps-parts` `d978252605` | 0 | Full running, 52959560618 | none | Yellow | green CI |
| 2 | Small fixes: booking numbers, chat file access, company notices | `claude/wave-20261231` `0299d591a9` | 0 | Full running, 52959443212 | none | Yellow | green CI |
| 3 | Graduation flow | commit `d4fdaad7b` only. The tip of `claude/graduation-full` (`ebfd65d79`) is not accepted. An updated branch `claude/graduation-full-2` is expected and is not pushed yet | old base | Full green on the old base | none | Yellow | updated branch |
| 3a | Choice of room and party in the form | `claude/room-choice-last-time` `11b726ba32`, after package 3 | 5 | Full green on the old base, 52762998802 | none | Yellow | updated branch |
| 4 | "To chat" button in the booking card | `claude/chat-booking-share-button` `994fe7eb96` | 169 | Full green on the old base, 52456151917 | none | Protected block `booking-detail-safe-open` | move to the current base. Approval CHAT-SHARE-BUTTON of 2026-12-29 is recorded in the branch; the hash changes after the move |
| 5 | Repair metric | `claude/repair-metric-fix` `3ceec08d34` | 0 | Fast running, 52960262368 | none | Red | approval REPAIR-METRIC-1 |
| 6 | Telegram bot for linked staff only | `claude/telegram-link-all-w3` `5961521d5c` | 0 | Fast running, 52960257266 | none | Red | approval TELEGRAM-LINK |
| 7 | Dashboard "Puzzle" | `claude/dashboard-puzzle` `73828e6973` | 0 | Fast running, 52960641160 | 564 | Yellow | consent to the migration |
| 8 | Day sums on "Puzzle" | `claude/dashboard-puzzle-money` `4bf95e47e6`, contains package 7, so take only one of them | 0 | Fast running, 52960938257 | 564 (same file) | Red | approval RED-EG-PUZZLE-MONEY-01 (the earlier one expired) |
| 9 | AI agents and suppliers | `claude/agents-suppliers-2` `cee77b70fb` | 0 | Fast green, 52959946207. Full not run | 552-556, 558-561 | Yellow | owner's answers, consent to the migrations, Full CI |
| 10 | Fractional money, step A | `claude/fractional-money` `5c7f8b302e` | 0 | Fast running, 52960450525 | none in the branch | Red, a separate step | approvals RED-EG-MAPPER-02 and RED-EG-MONEY-CODE, given together |

Package 1 should not wait for the others: until it is live, saving a party that has a kitchen can erase
its menu, guests and tables. The branch also has a read-only list of parties that may already be damaged:
`scripts/audit-banquet-lost-parts.js`. Restoring that data is a separate action with its own approval.

## Combined trial merge

Merged in memory on top of 0.86.74, in the order 1, 2, 3a, 4, 5, 6, 8 (with 7 inside), 9, 10. **No tests were run on the
combined tree.** Package 3 was not in the trial, because its updated branch is not pushed.
Before a common release run Full CI on the combined commit.

| Package | Conflict | How to resolve |
|---|---|---|
| 4 | `index.html`, `docs/CSS_SURFACE.md`, `tests/login-shell-module-split.test.js` | keep production cache markers and counts, add the script tag, regenerate the protected hash of `booking-detail-safe-open` |
| 7 and 8 | `package.json` | test list: keep both additions |
| 9 | `package.json`, `scripts/run-isolated-postgres-tests.js` | test lists: keep both additions |
| 9 | `scripts/check-migrations.js` | keep both sets of reserved numbers, minus the numbers that are now used |
| 10 | `services/bot.js` | sum with `addUah(sum, b.price)` and keep the `showRevenue && total > 0` condition |

Migration numbers do not clash. The last one in production is 540.

## Migrations

All ten are additive. 552-556, 558-560 and 564 create new empty tables. 561 adds empty columns and checks to
`procurement_lists` and `procurement_items`; existing purchases keep their old rules. Rollback is the previous
application; the tables and columns stay.

## What people will notice

- 5: breakages and cleaning from checklists start to count, past months included, and undone ones become
  overdue. Pay and bonus sums do not change. Unapproved final payouts need one manual recalculation.
- 6: people without a linked Telegram lose private bot commands and personal notices until they link it in the
  profile. Warn the team before the release.
- 7: the old dashboard stays the default. Each person switches with a button.
- 8: shown only to roles that see these cards and sums today.
- 9: the agents section is off after the release. It uses prepared steps, no external AI and no payments.
  Each supplier has to be confirmed once by the owner or the director.
- 10: the payment window shows due, paid and remaining. Entering fractional sums stays off.

## Rollback

Every package: return to the previous application version. For 5, recalculate unapproved payouts once more
after the rollback. For 10, release it alone so that it can be returned alone.

## Not in this release

| Item | Where | Why |
|---|---|---|
| Repair from a chat message, channel for breakages | `claude/location-rounds` `2f21696ae` | written for an old base, 38 conflicts; needs to be rebuilt |
| Cash and console on the new domain | `claude/domain-cash-console` `26d5d4946` | Red, separate step. Merges cleanly, old Full CI green |
| Links, scripts and landing on the new domain | `claude/adoring-keller-h4e64u` `9cd511be5` | goes with the previous item. Merges cleanly |
| Remaining list for the unified look | `claude/unified-look-handoff` `7673f4f7c` | one document, optional |
| Fractional money, database step | drafts 545-548 | only after step A has been live for at least a day, separate approval RED-EG-MONEY-SCHEMA |
| New look of printed catalogs | no code | owner's choice |
| Side chat, chat block in a booking, notification table, mobile agency mode | no code | owner's choice |

## Do not take

`claude/chuwow-preview`, `claude/depremium-test`, `claude/kleshnya-drop-tables-463`, `claude/dashboard-cleanup`,
`claude/chat-wallpapers-auto`, `claude/chat-backgrounds-c01ae3`, `claude/menu-a2-kitchen-queue-fix`.
They are experiments, drafts, or replaced by a newer solution in production. Keep the branches.

Not examined: `claude/*` branches from February to May and the `codex/*` branches.
