# Mobile party agency mode

A company that buys the CRM may have no venue: its teams drive to the customer's home, kindergarten or cafe. The same code runs for it in its own copy (docs/specs/clean-start.md) with the agency mode on.

## What must be

- **One switch.** The `settings` row `operating_profile` of a prepared clean copy. `services/operatingProfile.js` is its only reader and writer. Without the row, and in any database that is not a prepared clean copy, everything works as before. The mode covers the company of the copy, never another registered business.
- **Menu.** Afisha, tickets, kitchen, cakes, serving queue and graduation are hidden from everybody, the owner too. A holder of `manage_settings` can bring a section back. Hiding is not an access rule: the server keeps its own checks.
- **Hours.** Bookings follow «Робочий час компанії», not the fixed hours of the first business.
- **A party at an address.** The service place «У клієнта» (`room-offsite`) works like «На виніс»: it is never busy and satisfies the mandatory room. The form asks for the kind of place, the address and what to know on arrival. A preliminary party may be saved without an address; a confirmed one may not. One show may run in two places at once with different teams.
- **Road.** Zones are typed by hand: name, minutes, fee. The party keeps its own copy of minutes and fee, so a later change of a zone does not rewrite it. Setup 30 min and packing 20 min by default, both editable.
- **Clashes.** Between two parties of one host there must be enough time to pack, drive and set up. The drive between two parties is the longer of their two roads. A party without an address in between does not hide the road: the last known address counts. The same address, or one party of several programmes, needs no drive. Saving is refused and says how many minutes are missing. Checked in the transaction of every write that changes time, host or place, before commit.
- **Graduation.** When the section is brought back, a graduation made in an agency is preliminary until its address is saved in the booking.
- **Settings keys.** `installation_profile`, `operating_profile` and `travel_zones` are refused by the generic `POST /api/settings`: they have their own writers.
- **Views** (chosen by the owner on 2027-01-01): the timeline for a manager, with the road drawn next to the party; for a host, the own route of the day with address, contact and a map link. On the timeline a host sees the same roads and addresses, only under the own parties. The booking card has one line «Адреса» with a map link for the same people (`AGENCY-CARD-ADDRESS-1`, approved by the owner on 2027-01-01).
- **Invitations** for a guest name no room, no address of the company and do not ask to come earlier. The banquet summary has no line about a room either.
- **Who sees an address.** People who may see customer contacts of a booking, and the hosts of that party until 7 days after it. Nobody else, by any request. The address lives in its own table `booking_visits` and never travels with a booking, event, chat card, history row or log.

- **Travel fee** (`AGENCY-TRAVEL-FEE-1`, approved by the owner on 2027-01-01). The sum of a party has a line «Виїзд»: debt, deposit, receipt and reports count from the whole sum. One rule: `bookings.price` holds the fee exactly when `extra_data.travelFee` is there. Whoever counts a price counts it without the fee (`withoutTravelFee` in js/booking-form-parts.js) and the last step of the transaction puts it back (services/travelFee.js). So a request cannot lose it, double it or discount it. One party pays once: the booking that holds the address carries the fee. When that booking is cancelled, a part that is left takes it; a part that leaves the party does not take it along. Whole hryvnias. A person without `view_revenue` neither sees the fee nor erases it, and the zone decides it for them. Two bookings made apart for one customer and never joined pay a fee each. The card of a party with several programmes shows «Виїзд» apart from their prices. When a party has paid more than its sum, people with `view_revenue` see «Переплата» in its card; the CRM returns and writes nothing.

## What we do not do

- No change to the protected booking contract (docs/TIMELINE_PROTECTED_SURFACE.md). The road is calculated next to `checkServerConflicts`, never inside.
- Opening the sections that are closed in a copy (all but payroll, decided on 2027-01-01) is separate work, not a part of this mode.
- The mode is never assumed: a prepared copy is a venue unless `--profile=agency` is given. Parks are buyers too.
- Not checked for roads: two parties on both sides of midnight, recurring bookings, education series and a manual change of an absent host.
- No paid maps, tracking, cars, route optimisation, pay for the road, or a mix of own rooms and visits.
- Later steps: equipment list for the car; «Виїхали», «Ми на місці», «Завершено» buttons.

## Migration

`569_booking_visits.sql`: the table, no rows. Zones are a `settings` row. 570 and 571 are reserved for this work and unused so far.

## Who can now see or do what

Only in agency mode. Hosts of a party see its address, contact on site, note, road and times, without prices. Holders of `bookings.contacts.view` see all visits of their company, the fee and an overpayment only with `view_revenue`. Holders of `manage_settings` change zones and hidden sections. In other databases nobody gains or loses anything.

## How to check

On a clean copy in agency mode, 390 px and 1280 px, invented data:

1. Create a party with an address and no room; a second one at the same time with another host: both are saved, also with the same show.
2. Wednesday 10:00 is saved when the company's hours allow it and refused when they do not.
3. A host is free at 15:20 and the road takes 45 min: a party at 15:30 is refused with the missing minutes. The same through editing, moving, replacing the host, a second host and the full form.
4. Two people give the same host clashing parties at once: one is saved.
5. Confirming without an address is refused.
6. A host sees only the own route. Another host, a role without contacts and another company get no address from any endpoint.
7. A database without the mode: the same booking tests, menu and refusals as before; `check:timeline-protected-surface` is green.

Tests: `tests/agency-mode.test.js`, `npm run test:integration:agency-mode:isolated`.

## Rollback

`npm run operating-profile:set -- --database=<name> --profile=venue`. Saved parties stay with the place «У клієнта»; addresses stay in the table and are no longer served. Nothing is deleted.
