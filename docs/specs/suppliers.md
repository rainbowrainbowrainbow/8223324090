# Suppliers and purchases

Owner request: 2026-12-29, package 4 «Постачальники». Prototype and rules: `/mnt/project-files/paketi-20261230/04-suppliers/`.
Goal: it is visible who sells what and for how much, offers are easy to compare, and no order goes out without the
approval of a responsible person. Branch `claude/suppliers`, migrations 558–563.

## One list of companies

A supplier **is** a contractor. `contractors` stays the only table of companies and people; ids, invites, ratings, stock links and
purchases keep pointing at it. `contractor_supplier_profiles` (one row per contractor, only when somebody fills it) holds what the old
card had no place for. The old rows are not changed by any migration.

## Stage 1. Access

`docs/access-decisions/ACCESS-2026-12-30-park-procurement-open.md`: the section works again for members of Park, and only there. Stock,
places and dishes do have a business, so every query of a purchase or a card joins them through `services/suppliers/parkWarehouse.js`, and
a number that comes with a request is checked there: a purchase of Park never reads or moves the warehouse of another company.

## Stage 2. Directory and card

- «Склад» → «Постачальники»: search (name, phone, Telegram, notes, company code, contact person, name or code of an item), filters (goods or
  services, verification, category, archive), 100 rows at a time.
- Address of a card: `/warehouse#contractors/<id>`. On a wide screen it opens beside the list, on a narrow one in its place.
- Card: contacts, contact persons, terms, items of the stock with the last price, purchases, documents (links), ratings, responsible person, history.
- **Not verified / verified / suspended** is a decision of a person with `warehouse.procurement.approve`, with a written ground. An active card
  is not a verified one. Everything that existed before reads as «Не перевірено»; nobody is suspended by the migration.
- API: `GET /api/contractors/directory`, `GET /api/contractors/:id/card`, `POST /api/contractors/:id/verification`; saving goes through the old
  `POST /api/contractors` and `PUT /api/contractors/:id` with an extra part `supplier`.

Rules of saving:

1. `PUT` changes only the fields that were sent. Before, the settings page and the warehouse page erased each other's fields.
2. `supplier.expectedRevision` is a fingerprint of the editable fields. A card changed meanwhile answers 409 `supplier_changed`; the text stays in the form.
3. The same name, phone, company code or Telegram as in another card answers 409 `supplier_exists` with the existing card: for a new card, for
   a changed field of an old one, and from the settings page too. The person can say it is another company (`supplier.allowDuplicate`).
4. A change of the legal name or the company code of a verified supplier takes the verification back: whoever vouched for the old details has not
   seen the new ones. A change of the name, phone, Telegram, legal name or code is written into the history with both values.
5. A card with purchases, prices, work, ratings or a verdict is not deleted (409 `supplier_has_history`): it goes to the archive. Editing on
   the settings page does not bring it back.
6. A responsible person is an active account that works in Park now. When the person leaves, the card says so.
7. Sums (`minOrderAmount`, `lastPrice`, totals) are absent for people without `view_revenue`; the form then does not send them.

## Who may do what

| | See the directory | Edit cards | See prices | Verify, approve |
|---|---|---|---|---|
| creator, director | yes | yes | yes | yes |
| vice director, senior manager, manager, accountant | yes | yes | yes | no |
| admin | yes | yes | no | no |
| reception, animators, cooks and other roles | no | no | no | no |

`warehouse.procurement.manage` and the page `/warehouse` are as before. The accountant already held this right; it is not changed here.

## Tests

- `npm run test:integration:suppliers` (disposable PostgreSQL), `npm run test:browser:suppliers` (real app and clicks, 320–1440, both themes),
  `tests/suppliers-page.test.js`.
