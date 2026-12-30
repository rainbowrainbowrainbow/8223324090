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

## Stage 3. Prices, needs, comparison

**A price** (`supplier_offers`, 559) is a version that is never rewritten: a trigger refuses a change of a saved row, «Оновити ціну» closes it and
adds the next one with a link to it. A price has a day of the check and a source (a link, or who named it); without them it is not saved.

- It may be used until its own «діє до», but not longer than a year after the check; without «діє до» 30 days after the check, 7 days for food
  (`policy.js`). After that it is shown as old and cannot be the advice.
- One supplier has one current price for one thing: «+ Ціна» on it answers 409 `offer_exists` with that price, and the person updates it. Two prices
  live side by side only for different minimums («від 20» and «від 50»), when the person says so (`allowSecond`).
- «Є в наявності», the delivery and the term are «невідомо» when nobody asked. Unknown is never counted as zero.
- One opened form has one `requestKey`: a second press or a repeated try finds the saved price; any other value under the same key answers 409 `offer_saved`.

**A need** (`procurement_needs`, `procurement_need_sources`, 560) is what has to be bought, by which day and for how much at most.

- One open need per item (without a stock row: per name, unit, category and place): the next report of the same shortage joins it. The count to buy is not added up; the last counted rest, the earliest day
  and «терміново» are taken over, and every report stays in the list with its author.
- Sources: by hand, a stock row (🛒), a chat message (only its number is stored; the text is read from the chat for those who may read it), an agent.
- The warehouse facts are counted at every opening: on the shelf by the records, on the way (only orders that have a day and arrive in time; an
  order whose day has passed is shown as overdue and is not counted), given out in 7 days, «бракує» = minimum − shelf − on the way. A counted
  rest that differs from the records is a warning: count first, then order.
- `expectedVersion` on every change: another tab gets 409 `need_changed`.

**The comparison** (`compare.js`, exact kopecks in `money.js`): whole packs, not less than the minimum; goods + delivery + commission + tax + other payments.
Offers match by the stock item, or by the same code and unit; other goods and services by the category. «Дешевше» and «Швидше» change the order.

| Hard reason: cannot be ordered | Soft reason: a person may choose it and writes why |
|---|---|
| archived, suspended or not verified supplier; old price; another unit; a currency without a rate; unknown delivery | over the budget; later than needed or unknown term; not enough in stock; below the minimum sum |

API: `POST /api/contractors/:id/offers`, `…/offers/:offerId/withdraw`, `GET …/offers/:offerId/history`; `/api/procurement/needs` (`GET`, `POST`,
`GET|PUT /:id`, `POST /:id/close`, `GET /:id/compare`, `GET /stock/:stockItemId`). Addresses: `/warehouse#needs/<id>`, `/warehouse#procurement/<id>`.

## Who may do what

| | See the directory and needs | Edit cards, open needs | See and add prices, compare | Verify, approve |
|---|---|---|---|---|
| creator, director | yes | yes | yes | yes |
| vice director, senior manager, manager, accountant | yes | yes | yes | no |
| admin | yes | yes | no | no |
| reception, animators, cooks and other roles | no | no | no | no |

`warehouse.procurement.manage` and the page `/warehouse` are as before. The accountant already held this right; it is not changed here.

## Tests

- `npm run test:integration:suppliers` (disposable PostgreSQL); `npm run test:browser:suppliers` and `npm run test:browser:procurement` (real app
  and clicks, 320–1440, both themes); `tests/suppliers-page.test.js`, `tests/suppliers-compare.test.js`, `tests/procurement-needs-page.test.js`.
