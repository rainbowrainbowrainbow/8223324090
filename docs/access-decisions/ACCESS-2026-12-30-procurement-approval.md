# ACCESS-2026-12-30-procurement-approval — who vouches for a supplier and approves a purchase

- Finding: anybody with the right «Закупівлі і контрагенти складу» can move a purchase to «Погоджено», and nobody can say that a
  supplier was checked
- Area: Склад, закупівлі, постачальники · Severity: High
- Red: no (a new action in code). It **narrows** what managers do today, so the owner confirms it before a release
- Decided: 2026-12-30, by the author of the branch (Claude) as a proposal, **not by the owner**. The owner has been asked through
  the coordinator; until the answer it lives only in `claude/suppliers`
- Source: owner's package 4, «замовлення не йде без погодження відповідальної людини»

## Decision

A new right `warehouse.procurement.approve`, «Погоджувати закупівлі й перевіряти постачальників»: creator and director. It needs
`warehouse.procurement.manage` and `view_revenue`, because nobody approves a sum that they do not see.

| Action | Before | Now |
|---|---|---|
| mark a supplier verified or suspended | did not exist | creator, director |
| approve a purchase | everybody with the purchases right | creator, director; purchases created before the release keep the old rule |
| AI agent | did not exist | never, also on behalf of a holder of the right |

The accountant's rights are not changed.

## Rollback

Revert the commits of the branch. The columns with verdicts and approvals stay and are not read.

Tests: `tests/integration/suppliers.integration.test.js`, `tests/browser/suppliers-actual-app.js`.

## 2026-12-31 — confirmed by the owner

The owner chose himself and the director. While the section is a trial every purchase is approved, without a minimal sum. The right now needs
`warehouse.procurement.prices` instead of `view_revenue`:
[ACCESS-2026-12-31-procurement-roles](ACCESS-2026-12-31-procurement-roles.md).
