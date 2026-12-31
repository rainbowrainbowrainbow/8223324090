# ACCESS-2026-12-31-procurement-roles — who buys for the park and who sees what it costs

- Finding: the proposal of 2026-12-30 gave purchases to everybody who had the old right and the page «Склад». That included managers,
  who do not buy, and left the administrator, who does, without prices
- Area: Склад, закупівлі, постачальники · Severity: High
- Red: no. Rights in code, no account is changed, no right to payments or payroll is touched
- Decided: 2026-12-31, by the owner, in a call with the coordinator. The section is a trial, so it is tested exactly like this
- Source: `claude/agents-suppliers-2`

## Decision

1. The administrator, the accountant and the art director buy. Managers and senior managers have nothing to do with purchases.
2. The owner of the CRM and the director approve. Every purchase needs it, there is no minimal sum.
3. Whoever buys sees purchase prices, only in purchases and suppliers. Sums in the other sections stay hidden from the administrator.
4. The price on an invoice becomes the price of the supplier. A dearer one needs no second approval: the two who approve get a personal
   message with the difference.

The vice director was not discussed with the owner and keeps what the branch had: purchases with prices, without approval.

| Role in Park | In the branch before | Now |
|---|---|---|
| creator, director | purchases, prices, approval | the same |
| vice director, accountant | purchases with prices | the same |
| admin | purchases without prices | purchases with prices, no other sum |
| art director | the right without the page, so nothing | purchases with prices; the list of stock for reading |
| manager, senior manager | purchases with prices | the list of stock as before, nothing of purchases and suppliers |
| marketer, HR, IT | the right without the page, so nothing | no right |

On the site (0.86.75) both tabs are closed to everybody since the division of the businesses, so nobody loses what they use today.

## How it is built

- `warehouse.procurement.manage` — buys; `warehouse.procurement.prices` — new, sees and writes purchase prices; `warehouse.procurement.approve`.
  Purchase prices do not depend on `view_revenue` any more, and the new right opens nothing outside `/api/procurement` and `/api/contractors`.
- The price in the card of a stock item still needs `view_revenue`: the administrator sees what an item costs in a purchase, not in the list of stock.
- The page `/warehouse` has the art director among its default roles, for reading, like the accountant (`readOnlyRoles` in `routes/warehouse.js`).
- The Excel file of purchases still needs `export_data`: creator, director, vice director.
- An AI agent has the rights of its owner and of the person who gave the work, so an agent shows no price to somebody who may not see it.
- Who supplies an item (`preferredContractorId` in `/api/warehouse`) is changed only with `warehouse.procurement.manage`; a manager edits the rest of the item.
- A personal «allow» or «deny» in the card of a user works as everywhere, for the accountant too, reading included. That is how one manager could be let in, or one buyer left without prices.

## Rollback

Revert the commits. There is no migration and no stored data changes. Managers get purchases back, the administrator loses prices.

Tests: `tests/procurement-access.test.js`, `tests/integration/park-procurement-access.integration.test.js`,
`tests/integration/suppliers.integration.test.js`, `tests/integration/procurement-notices.integration.test.js`.
