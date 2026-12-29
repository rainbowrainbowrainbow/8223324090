# Clean start for a separate copy of the CRM

Each business that buys the CRM gets its own copy: the same code, its own database, its own settings. Until now a new empty database filled itself with the first business's staff, prices and decisions, because released migrations and the startup seeds carry them. This task prepares an empty database without that data.

## What it does

- `npm run clean-install:prepare` runs once, against a new empty database, before the application first starts on it.
- It applies the full schema and every migration unchanged, then removes the first business's rows and adds the company, its owner and the owner's membership. The last part is one transaction.
- What stays, is adjusted or is cleared is listed per table in `config/cleanInstallTables.js`. A table that has rows and is not listed stops the preparation, so a later migration cannot leak data into a new copy silently.
- A `settings` row, `installation_profile`, exists only in a prepared copy. With it, startup skips the seeds of products, staff, automation rules and the contractor. A database without the row starts exactly as before.

## Safety

- The script refuses any database that already has a table, view, sequence, function or type of its own, before it writes anything.
- `--database=<name>` must equal the database it is connected to.
- It takes the same lock as normal startup.
- If preparation stops halfway, the application refuses to start on that database. Create a new empty database and repeat; there is nothing to repair.

## Not included

- No migration and no change to a released migration.
- Names, contacts, logos and texts written in the code itself (page titles, bot messages, printed forms, the list of businesses). They need the separate company card.
- Payments, invoices, company legal details, keys, bots and hosting settings. They are set by hand for each copy.
- Cleaning a database that already works. The script never does that.

## Closed in a prepared copy

The copy registers its company, because chat, HR and training open only for a member of a registered company. In that mode older code keeps closed the sections whose records have no company owner, so that one company cannot read another's. They answer 403 with a `*_not_migrated` code. Preparation does not cause or change this: the same happens in any database after its company is registered. Checked by calling every route of these routers as the owner.

| Section | Closed | Still open | Guard |
| --- | --- | --- | --- |
| Recurring bookings | everything | - | `routes/recurring.js` |
| Booking templates | everything | - | `routes/booking-templates.js` |
| Contractors, procurement | everything | - | `routes/contractors.js`, `routes/procurement.js` |
| Warehouse photo intake | everything | the rest of the warehouse | `routes/warehouse.js` |
| Salary report in finance | `GET /finance/report/salary` | other finance reports | `routes/finance.js` |
| Payroll | generating, settlement, installments, payments and reversals, closing a period, editing schemes | preview, schemes list, export, freelance pay | `routes/payroll.js` |
| HR salary | commit, reverse, period lock, installments, adjustments (bonuses, deductions), depremium templates and summary, bulk profile changes | salary view and reconciliation, pay profiles | `routes/hr.js` |
| HR shifts | shift list and templates, bulk and copy-week through `/hr/shifts`, replacement, auto-assign, availability | the schedule page and its own shift editing | `routes/hr.js` |
| HR attendance | unclosed shifts, close by plan, cancel absence, confirm after shift | clock in and out, mark absent, correction, OCR | `routes/hr.js` |
| HR people | leave requests, reserve pool, certifications, ratings, KPI, discipline log, costumes, daily report and its export, editing professions and their checklists | staff cards, documents, medical book, onboarding, structure | `routes/hr.js` |
| Staff | editing or deleting through `/staff/:id`, face check-in and check-out, unlinking an account, bulk PDF, account statistics, `/staff/payroll`, schedule OCR | list, adding, schedule, check-in journal | `routes/staff.js` |

To open a section, one of these is needed:

1. Give its tables a company owner (`business_context`), filter every query by it, then replace the guard. This is safe for any number of companies.
2. Decide that a database with exactly one registered company may open these sections, because there is nobody to separate. One rule in `services/legacyBusinessSurface.js`; it must close again when a second company appears. It also affects the first business's own database, so it needs the owner's decision and an access review.

Payroll, salary and their permissions are Red in `AGENTS.md` and need separate approval either way.

## Run

```bash
export DATABASE_URL=...                  # the new empty database
export BOOTSTRAP_CREATOR_USERNAME=...    # 3-50 latin letters, digits, . _ -
export BOOTSTRAP_CREATOR_PASSWORD=...    # at least 12 characters
export BOOTSTRAP_CREATOR_NAME=...
npm run clean-install:prepare -- --database=<database name> --company="<company name>"
```

Then remove the three `BOOTSTRAP_CREATOR_*` variables and start the application. The owner adds employees, rooms, products and prices from the screens.

## Later versions

A prepared copy receives new migrations like any other database. A migration that inserts the first business's data would add it there too. Such rows belong in a script for that business, not in a migration; the integration test below fails when a new table with rows is not classified.

## Done when

1. A prepared database has no names, phones, prices or decisions of the first business in any table. The migration ledger is the exception: it keeps file names.
2. The owner signs in, and the main sections open empty and usable at 390 px and 1280 px.
3. On a database with anything in it the script stops and every table stays the same.
4. An ordinary database starts with the same content as before this change.
5. Restarting a prepared copy does not bring the data back.

## How to check

`node --test tests/clean-install.test.js` and `npm run test:integration:clean-install:isolated` (disposable PostgreSQL).

## Rollback

Revert the commit. Ordinary databases are not affected. A copy already prepared must not be started on code without this change while its product, staff or rule tables are empty: the old startup would fill them.
