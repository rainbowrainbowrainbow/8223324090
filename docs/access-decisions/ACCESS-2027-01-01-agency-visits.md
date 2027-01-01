# ACCESS-2027-01-01-agency-visits — who sees where an agency goes

- Finding: an agency works at the home of a customer, so a booking gets an address. An address of a family is more sensitive than a phone
  number and must not travel with every list of bookings
- Area: виїзна агенція · Severity: High
- Red: no. Rights in code, no new right, no account is changed, no right to payments or payroll is touched
- Decided: 2027-01-01, by the coordinator, from the specification and without a separate answer of the owner. Easy to change. The owner
  chose the timeline view
- Source: `claude/agency-mode`, docs/specs/agency-mode.md

## Decision

Only in a copy with the agency mode. In every other database `/api/visits` answers 404 and nobody gains or loses anything.

| Who | Sees and does |
|---|---|
| Holder of `bookings.contacts.view` and the timeline | addresses and roads of the company's bookings; changes them through a booking he may edit |
| The same with `view_revenue` | also the travel fee; others keep the fee of the zone and cannot set another |
| Holder of `view_revenue` and the timeline | how much more than its sum a party has paid (`AGENCY-TRAVEL-FEE-1`, point 5); others get a refusal and no line |
| Host linked by staff card | own route in «Мій день» and under the own parties on the timeline (the card of an own party has one line with the address): address, contact on site, note, times, programmes, without prices, until 7 days after the event |
| Holder of `manage_settings` and `view_revenue` | changes the travel zones |
| Everybody else, another company | nothing |

## How it is built

- The address is in the table `booking_visits`. `detachVisit` takes it out of a request before the booking code runs, so it is not in the booking,
  its history, events, chat cards or logs.
- The host is the staff card linked to the account (`employee_profiles.staff_id`), never a name.
- A refused road names both events and the minutes, never an address.

## Rollback

`npm run operating-profile:set -- --database=<name> --profile=venue`, or revert the commits. Saved addresses stay in the table and are not served.

Tests: `tests/agency-mode.test.js`, `tests/integration/agency-mode.integration.test.js`.
