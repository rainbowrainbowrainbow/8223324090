# Suppliers and purchases

Owner request: 2026-12-29, package 4 «Постачальники». Prototype and rules: `/mnt/project-files/paketi-20261230/04-suppliers/`.
Goal: it is visible who sells what and for how much, offers are easy to compare, and no order goes out without the
approval of a responsible person. Branch `claude/agents-suppliers-2`, migrations 558–561.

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
7. Sums (`minOrderAmount`, `lastPrice`, totals) are absent for people without `warehouse.procurement.prices`; the form then does not send them.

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
- Sources: by hand, a stock row («Ще дії», «Треба купити»), a chat message (only its number is stored; the text is read from the chat for those who may read it), an agent.
- The warehouse facts are counted at every opening: on the shelf by the records, on the way (only orders that have a day and arrive in time; an
  order whose day has passed is shown as overdue and is not counted), given out in 7 days, «бракує» = minimum − shelf − on the way. A counted
  rest that differs from the records is a warning: count first, then order.
- `expectedVersion` on every change: another tab gets 409 `need_changed`.

**Automatic needs** (`lowStock.js`, the hourly job `checkAutoOrdering`). An active rule in `auto_order_rules` and a rest at the minimum or below open a need from
CRM with the count of the rule. It replaces the requests with buttons in Telegram, which ordered from the supplier without an approval.

- It only writes down. A person chooses the offer, asks for the approval and orders, as with every other need. Nobody gets a message about it.
- An open need of the item is never doubled nor changed. What is on the way in time counts: enough on the way means no need.
- A need that a person closed is not opened again for 7 days (`QUIET_DAYS`). One that ended with a receipt was not refused and keeps nothing quiet.
- Only the park. An item that fails does not hold the others and is tried again in the next hour.
- Old buttons in Telegram (`order_approve`, `order_reject`) answer where purchases are now and change nothing. `auto_order_requests` stays as history. There is no
  screen for the rules, here or before.

**The comparison** (`compare.js`, exact kopecks in `money.js`): whole packs, not less than the minimum; goods + delivery + commission + tax + other payments.
Offers match by the stock item, or by the same code and unit; other goods and services by the category. «Дешевше» and «Швидше» change the order.

| Hard reason: cannot be ordered | Soft reason: a person may choose it and writes why |
|---|---|
| archived, suspended or not verified supplier; old price; another unit; a currency without a rate; unknown delivery | over the budget; later than needed or unknown term; not enough in stock; below the minimum sum |

API: `POST /api/contractors/:id/offers`, `…/offers/:offerId/withdraw`, `GET …/offers/:offerId/history`; `/api/procurement/needs` (`GET`, `POST`,
`GET|PUT /:id`, `POST /:id/close`, `GET /:id/compare`, `GET /stock/:stockItemId`). Addresses: `/warehouse#needs/<id>`, `/warehouse#procurement/<id>`.

## Stage 4. Order, approval, receipt

**One purchase.** «Підготувати замовлення» in the comparison makes a draft purchase (`procurement_lists`, 561) of the need. A need has one live
purchase: a second press finds it, another offer replaces the terms inside it after a question, a newer price of the same supplier just does.
A purchase made by hand, by «Авто з нестач» or by the kitchen goes the same way. Purchases that existed before keep `requires_approval = false`,
their old window and, while they are open, their old rules.

**A finished purchase is history** (decided on 2026-12-30 by the coordinator, the owner may change it). `delivered` or `cancelled`, also made by the
old rules: no new lines, edits, receipts or another status, 409 `purchase_delivered` / `purchase_cancelled`; its window is only read. The data stays as it is.

`draft → waiting → approved → ordered → partial → delivered`, and aside `rejected`, `changed`, `expired`, `cancelled` (`purchaseState.js`).

**Approval.** The table and the rules are shared with AI agents: `action_approvals` (552) and `services/agentWork/approvals.js`, action
`procurement.place_order`, only through `services/suppliers/approval.js`. The files are copied byte for byte from `claude/ai-agents`; never edit them here.

- An approval is for facts: supplier, lines, quantities, prices, delivery and other payments, budget, needed and promised day, place, reason. Nothing
  marks a purchase as changed; before the order the facts are built again from the base and compared. Other facts = no approval. The title and the notes are not facts.
- `requires_approval` purchases need the right `warehouse.procurement.approve` (creator, director), whatever the sum. Such a person may approve an own
  purchase in one press. An agent never approves.
- The request lives 72 hours, not longer than the price. A refusal needs a written reason; the same terms are not asked again (409 `already_rejected`).
- What cannot be ordered cannot be asked for: no lines, no price, a supplier that is archived, suspended or not verified, a closed or old price, unknown
  delivery. Over the budget, late, not enough, a second order of the same goods: a written reason, which the approver sees.

**Order.** «Позначити як замовлене» is a mark of a person who has ordered, with the number and the promised day. It spends the approval in the same
transaction; a second press changes nothing. Nothing here writes to a supplier or pays. After it only a smaller quantity may be set.

**Receipt.** In parts, with the price on the invoice, under an `operationId`: a repeated press or a lost answer counts once, another tab is told what is
left. A line that has its item or supplier takes no other one (409 `other_item`, `other_supplier`). A dearer invoice is not blocked, it is shown: sums are
counted from every part in the story, not from the last price. «Отримати все, що лишилось» takes the approved price. A price twice the approved one or
half of it is asked about in the window («Точно?») before the goods are taken: a receipt cannot be taken back. «Решти не буде» closes a line. When nothing more is expected, the need closes. A service has no stock row.

**The price on the invoice is the price of the supplier** (decided by the owner on 2026-12-31: `offers.takeInvoicePrice`). A receipt closes the current price
and adds the next version with the source «Рахунок або накладна» and the number of the purchase; the other terms stay. Nobody types it a second time.

- The same price only becomes fresh again, and a purchase that was made or approved with the earlier check loses nothing by it (`offers.confirmedBy`). Another
  price does stop the purchases that are not ordered yet, as every change of a price does.
- The whole line decides between «від 20» and «від 50», not the part that came. An invoice as agreed does not undo a price that the supplier has
  named since the order. When the parts of one purchase have different prices, the last one stays.
- An invoice has two digits after the point, half a kopeck goes up here and in the field, so 24,13 confirms 24,125. A line typed by hand gives the supplier its first price for this item.
- Not written down: a price that somebody has withdrawn (no other price of the supplier changes instead), fewer pieces than every price of the supplier asks for, another unit than the price has («ящик» is not «шт»), a purchase by the old rules. The goods are taken all the same.
- 30 and 7 days stay. A new price may be entered on any day.

**Who is told** (decided by the owner on 2026-12-31). Everybody who may approve and sees purchase prices gets a personal card in the own conversation «CRM»
(`services/chatCards/personalPurchase.js`, `docs/specs/crm-personal-chat.md`):

- a purchase waits for a decision: at once and at any hour when a person asks, 09:00–20:00 when an agent does. An own request of a person who may approve is told
  only when it is still open after half a minute. The card follows the purchase: decided by whom, taken back, out of time;
- a price on an invoice is higher than the approved one, even when the whole purchase came cheaper: once per purchase and day, with the difference and who took them. Nothing waits for an answer.

API: `POST /api/procurement/needs/:id/draft`, `GET /api/procurement/orders/:id`, `POST …/:id/request`, `…/decision`, `…/place`; the receipt, edits and
cancelling go through the old `/api/procurement/:id` routes, which ask `services/suppliers/orders.js` first. The screen is `js/procurement-orders.js`.

## Stage 5. From the words in the chat to the shelf

«Закінчуються капці, залишилось 100 шт» → the menu of the message → «Потреба в закупівлі» (for people with the right, not in the chat of CRM and not on a
poll) → `/warehouse#needs/message-<id>` → the form of a need, filled in.

- **What CRM understands** (`services/suppliers/messageHint.js`, `GET /api/procurement/needs/message/:messageId`): the count that the message calls the rest
  and one item of the warehouse when only one fits best; otherwise words for the search. It never guesses another number, writes nothing, and a person
  checks the form. A message that this person may not read and a deleted one look the same: 404. A need that this message has already begun is named.
- **What the chat says back** (`services/suppliers/chatCard.js`, kind `purchase_need` in `chat_record_cards`): under the message everybody who reads the chat
  sees what is bought and where it is now, from «Записано, шукаємо постачальника» to «Отримано». No supplier, sum or reason; a link only for people who work
  with purchases. The line is counted when it is asked; the message and its text do not change. A message that already has a card keeps it.
  Every saved change of a need or a purchase tells the open chats to ask again (only numbers travel).
- **«Доручити агенту»** in the window of a need: the button appears when `window.AgentWork` (branch `claude/ai-agents`) is on the page and switched on for this
  person. An agent has the actions of `services/suppliers/agentActions.js`; it may prepare a draft and never orders.

## Who may do what

| | See the directory and needs | Edit cards, open needs | See and add prices, compare | Verify, approve |
|---|---|---|---|---|
| creator, director | yes | yes | yes | yes |
| admin, accountant, art director, vice director | yes | yes | yes | no |
| managers, reception, animators, cooks and other roles | no | no | no | no |

The state of a need under its chat message is seen by everybody who reads that chat.
Decided by the owner: `docs/access-decisions/ACCESS-2026-12-31-procurement-roles.md`. Who buys (`warehouse.procurement.manage`), who sees what it costs
(`warehouse.procurement.prices`) and who approves (`warehouse.procurement.approve`) are three rights; none of them opens a sum in another section. Managers have
the page «Склад» without the two tabs, the art director and the accountant only read the list of stock.

## Tests

- `npm run test:integration:suppliers` (disposable PostgreSQL); `npm run test:browser:suppliers` and `npm run test:browser:procurement` (real app
  and clicks, 320–1440, both themes); `tests/suppliers-page.test.js`, `tests/suppliers-compare.test.js`, `tests/procurement-needs-page.test.js`,
  `tests/procurement-orders-page.test.js`, `tests/supplier-chat.test.js`, `tests/procurement-access.test.js`. The whole way of the slippers by clicks, from the chat to the shelf:
  `npm run test:browser:supplier-chat`.
