# Booking error prevention

## Core rule

Check every dependency as soon as the operator changes it, explain a blocked action beside the field and offer the next safe action. Recheck authoritative records under the write transaction before committing money, occupancy, a stock movement or a promotion. A preliminary reservation can hold a room without promising an unavailable animator. Confirmation requires a real program and available staff. Never silently turn missing data into a zero-price celebration, an inferred customer, or a one-child sale.

## Operator choices

- A party uses the selected programs and their actual staff intervals. A room rental uses the entered price for the whole interval. A free rental requires explicit confirmation with a reason.
- Without a roster, explain why confirmation is blocked. Offer a preliminary room hold and, when the operator has access, open the selected day in the staff schedule in a new tab to preserve the draft. Its author receives a private assignment reminder seven days before the reservation at 10:00 Kyiv time, or on the next reminder pass for shorter notice. The reminder follows the date and closes after assignment or cancellation.
- Child-priced products require an integer from 1 to 50. An identical normalized phone in two active profiles calls for an explicit choice.
- A paid host is separate from an included second animator. The rate comes from the existing second_host price rule. Bill the union of selected intervals, with no charge for gaps. Round the cumulative amount once to whole UAH. Income belongs to the program rows. Technical rows reserve staff time.
- New standalone multi-program bookings receive a server-generated party ID. The explicit whole-party action preserves the relative schedule, checks each slot and applies all changes in one transaction. Use the canonical group editor for banquets, menus and tickets. Do not infer membership from the room, phone, group label or date.

## Operations

| Event | Shared booking chat and animator notification | Preparation |
|---|---|---|
| Draft creation, draft edit or draft cancellation | Silent | No print or birthday announcement |
| Confirmed creation or first confirmation | One announcement per event | Run confirmed program rules |
| Change to staff, program, date, time, duration or room | Show changed fields and previous values | Move applicable open preparation tasks |
| Note-only edit | Silent | Preserve work |
| Return to preliminary | Status update | Release reserved stock and promotion, retire pending preparation |
| Confirmed cancellation | One cancellation per event | Retire pending preparation and scheduled greeting |

The kitchen queue shows serving changes for the selected day on its existing refresh cycle. The screen does not expose booking IDs or versions to read-only kitchen users. The scheduler consumes UTC timestamps. Birthday reminders use the Kyiv civil time minus five minutes and are keyed by booking ID. Legacy announcements with no such key stay untouched. Automatic stock returns use the stored actual allocation. Unknown legacy allocations cannot establish a return quantity.

## Promotions

The booking form chooses one catalog program per quote. Keep host, menu and admission charges outside the eligible program price. The cashier uses the same rule service for catalog and ticket lines, excluding reduced-price child tickets. Compare code, loyalty and eligible existing cashier offers without stacking. A blank code checks loyalty. Recheck the quote and limits at save. A booking confirmation reserves one use and a cancellation frees an unpaid reservation. A sale uses a short hold. Only a complete monetary and fiscal refund releases a paid sale use. Preserve historical financial records.

## Verification

Use Node 22 and npm 10. Run the repository test suite and the following tests against a disposable local database with the repository test safety variables set.

```text
node --test tests/booking-commercial-rules.test.js tests/booking-room-reservations.test.js tests/booking-preparation-task-sync.test.js tests/promotions.test.js
node --test tests/integration/booking-birthday.integration.test.js tests/integration/booking-stock-allocation.integration.test.js tests/integration/promotions.integration.test.js
```

Use synthetic customers, stub Telegram and payment delivery, and verify the income, active reservations, tasks, stock, history and customer projections after creation, edit, transfer and cancellation. No historical repair is part of these migrations.
