# ACCESS-2026-12-30-park-procurement-open — contractors and purchases open again for members of Park

- Finding: since Park works by memberships, «Закупівлі» and «Підрядники» in «Склад» answer
  `contractors_procurement_not_migrated` to everybody, the owner included
- Area: Склад, закупівлі, підрядники · Severity: High
- Red: no (access in code, pre-approved by the owner on 2026-12-28); no record is changed
- Decided: 2026-12-30, by the coordinator under the owner's standing approval of 2026-12-28 for access changes in code.
  The owner is asked separately whether the section opens on the site today
- Source: implementation branch `claude/suppliers`: the commit that opens the section and the one that adds the border of the warehouse
  (`services/suppliers/parkWarehouse.js`). The first must not be released without the second

## Why it was closed, and what closes it now

The tables `contractors*`, `procurement_*` have no business column. They were closed on purpose when the businesses were
divided (`docs/BUSINESS_SPLIT_UI_RECOVERY_20261106.md`, «Genuine containment»). Later the owner's rule gave such records
an owner: records without a business belong to Park
([ACCESS-2026-12-29-company-data-isolation](ACCESS-2026-12-29-company-data-isolation.md), point 3).

The section opens the same way as Сертифікати, Art and Чат (`services/parkLegacyModuleAccess.js`). All of this is needed at once:

1. a current membership in Park, checked by the server on every request;
2. Park is the one selected business: «усі» or several businesses are refused;
3. the page «Склад» (`/warehouse`);
4. the right «Закупівлі і контрагенти складу» (`warehouse.procurement.manage`); prices also need `view_revenue`.

Another business is refused as before, also the owner who has it selected, and also by a guessed number.

## The border of the warehouse

Stock, places and dishes do have a business, and the routes of purchases did not look at it: while the section was closed, nobody
noticed. An independent review found that Park could read and move the stock of another company through a purchase. Now:

- every query of `routes/procurement.js`, `routes/contractors.js` and of the supplier card takes only the warehouse of Park;
- a number of a foreign item or place is refused on every write with the same answer as a missing one, and a receipt never moves it;
- the other way round, the stock of another company neither accepts nor shows a contractor of Park (`routes/warehouse.js`): this was
  possible on the site before;
- only a person who works in Park can be responsible for a supplier.

## Decision

| Who works in Park | Before | Now |
|---|---|---|
| creator, director, vice director, senior manager, manager | refused | contractors and purchases, with prices |
| admin | refused | the same without prices |
| accountant | refused | the same as before the division; its rights are not changed |
| art director, marketer, HR, IT | refused | refused: they hold the right, but not the page |
| everybody else and every other business | refused | refused |

## Notes

- Not checked, because nobody here reads the live database: whether people of another business added contractors or
  purchases before 2026-09-13, when the check of the business appeared. Such rows, if any, are now seen in Park.
- Still closed: handing a purchase over to a substitute (`services/staffSubstitutionSources.js`) and photo drafts of the warehouse.
- A purchase that already holds a foreign number, if there is one, stays readable without the foreign name. It is received after an own item is chosen.
- Tests: `tests/integration/park-procurement-access.integration.test.js`,
  `tests/integration/procurement-company-borders.integration.test.js`, `tests/park-legacy-module-access.test.js`,
  `tests/legacy-containment-frontend.test.js`.

## Rollback

Revert the commit. There is no migration, and no stored data changes.

## 2026-12-31 — other roles, by the owner

The section stays open for members of Park only. Who of them buys and sees prices was decided by the owner and replaces the table above:
the administrator, the accountant and the art director, not managers
([ACCESS-2026-12-31-procurement-roles](ACCESS-2026-12-31-procurement-roles.md)).
