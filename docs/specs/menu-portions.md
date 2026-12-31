# Portions of a dish in a booking

Owner decision (2026-12-31): portions are whole by default, the form says so in one simple hint, and the product card
decides which parts of a dish may be ordered.

## Problem

`bookings.price` is `INTEGER`. A menu of 0.5 x 25 UAH adds up to 12.50, PostgreSQL refused the value and the manager saw
"Internal server error". The form accepted any decimal and said nothing about it.

## Rule

- `products.portion_step` (migration 568, nullable) is the smallest part of the dish: `1`, `0.5`, `0.25` or `0.1`.
- An empty value means whole portions, or `0.1` when the serving unit is a measure (`100 г`, `кг`, `л`, `мл`): cakes are
  sold per 100 g and 12.5 x 100 g is a normal order. `services/menuPortions.js` -> `effectivePortionStep`.
- The unit is a free text: "100 грам", "за 100 г", "грн/100г" and "кілограм" are measures too.
- The product form always sends the step that it shows. When the unit becomes a measure (or stops being one) and nobody
  has touched the step in this form, the form switches it to the default of the new unit.
- A position without a product card follows the same default by its serving unit.
- A quantity that was already saved in the same party stays valid when the card changes later. Only a new or a changed
  quantity has to follow the card.
- A menu whose total has kopecks is refused (`422 MENU_TOTAL_HAS_KOPECKS`), the text names the dish and the sum.
  Two halves that add up to a whole sum are accepted.
- A part that the card does not allow is refused (`422 MENU_PORTION_NOT_ALLOWED`).

The server decides. The form repeats the rule early: a hint under the dish, and a notice when the catalogue closes with a
refused number. "+" and "-" move by a whole portion; from one down, "-" goes to a half or a quarter. A comma and a dot
are both read.

The product card shows the price of the smallest part and warns when it has kopecks. An older page that does not send
`portionStep` does not reset the saved choice.

## Which steps

Halves cover pizza, salads and children's portions. Quarters are for big shared dishes. The 0.1 step is for goods sold by
weight or volume. Free fractions are not offered: a kitchen cannot cook 0.37 of a portion.

## Where a fraction goes

| Place | What happens |
| --- | --- |
| Booking JSON (`extra_data.bookingPackage.menuPositions`) | quantity with two decimals, no schema change |
| Booking price | integer; a kopeck sum is refused before the database |
| Kitchen queue, event cards in the chat | the number is shown with a comma |
| Banquet summary, PDF, timeline | already show "0,5 порції" |
| Warehouse | written off by programme, not by menu: a half portion does not write off a half |
| Graduation quote | has no fractional menu quantity |
| Reports | none adds up menu quantities |

## Not included

- Kopecks in a booking. That changes money columns and the protected booking contract, so it is Red and needs its own
  owner approval. When money columns learn kopecks, this check stays until the owner decides otherwise.
- Writing off ingredients of a dish by the ordered portion.
- A different price for a half (for example 60 % of the whole): the price stays proportional.

## How to check

- `node --test tests/menu-portions.test.js`
- `node scripts/run-isolated-postgres-tests.js menu-portions` (every way a menu is saved; it also runs with `my-day` in CI)
- `npm run test:browser:menu-portions:isolated` (real clicks at 1440 and 390 px; not a part of CI)

By hand: Products -> a dish -> "Дії" -> "Редагувати" -> "Порції в замовленні"; then a booking -> "Додати з меню" -> type
`0,5`.

## Rollback

Release the previous code. The column may stay: the old code does not read it. Bookings keep their quantities.
