# Printable auto catalogs

Owner decisions: 2026-12-28, build the printed catalog first; 2027-01-01, page style "Куля", color A4 on one side, copies at the reception and in the café, the shift administrator prints, the manager takes over when nobody confirmed the print before closing time, a position that is away for up to 7 days does not trigger a reprint.

A public client page and personal offers are not part of this task.

## What it does

### The catalog

- Designs → Catalogs shows five catalogs: programs, pinatas, costumes, cakes, menu. Prices are read from the CRM on every open and again before printing. A price with a start date appears on the day it starts.
- Prices written into a description by hand are not printed; weights, volumes and counts stay. A product with several prices for several sizes shows the CRM price as "від".
- There is one page style and no layout, season or price switch: everybody prints the same pages.
- The manager picks which positions go into the catalog. The choice is stored on the server as *hidden* ids and is shared by everybody, so new products appear by themselves.
- Company name, address and phone come from the company card or, until it is used, from the saved catalog record. Editing needs the existing `catalogs.manage` action.

### Pages keep their numbers

- Page 1 is the cover. It has no list of pages and no prices, so a changed price never touches it.
- After the first print the printed pages are the base. A new position goes into free room on its section's page; without room it gets an additional page such as "2а" and the following pages stay as they are.
- A position that disappears from the CRM stays on its page for 7 days and is marked on the screen only. After that the page is stale.

### What is printed and where

- `POST /api/catalogs/auto/:type/print` stores the requested pages as numbered versions. Every printed page shows its version and the date of its prices.
- Opening or printing the PDF confirms nothing. A person presses "Надруковано і вкладено в папку" and ticks the folders. If a price changed in between, the server refuses and names the pages to print again.
- States: never printed, current, stale pages, full reprint. Full reprint starts at 3 stale pages that are at least a third of the catalog, or when all pages (2 or more) are stale.
- "PDF для клієнта" has the current prices, no version, and no positions that are away. It is not recorded.

### The task

- `checkCatalogPrints` runs every 10 minutes and keeps at most one task per catalog (`source_type = 'catalog_print'`). It waits until changes have been quiet for 30 minutes, but not longer than 2 hours, and creates tasks only from 10:00 until an hour before closing time.
- The task is in "My Day" of the person it is assigned to. Its "Відкрити каталог" button opens the catalog with the print panel right there, because the administrator of the shift may manage catalogs but has no access to the `/designs` page.
- The task lists the pages, the reasons (old → new) and the pages to take out. It is updated in place, closed by the confirmation, and cancelled when the price is changed back before the print.
- A catalog that was never printed has no task: the first print is a person's decision.
- After a missed deadline the task moves once to the manager on shift.

## Data

Migration `542_catalog_print_memory.sql` (additive): `catalog_print_sheets`, `catalog_print_folders`, `catalog_print_state`. No product, price or booking data is changed.

## Not included

- No public link, client requests, or personal offers.
- No new permission. Catalogs stay limited to the park business (`legacyBusinessSurface`).
- The older hand-made catalog pages stay where they are.
- Positions hidden earlier in one browser are not copied to the server; they are chosen once more.

## Done when

1. A changed price makes exactly its page stale, with the old and the new price on the screen and in the task.
2. Only the confirmation makes a catalog current, and it closes the task.
3. The print window has as many A4 pages as the screen, without cut text.
4. Hidden positions are absent for every user; with everything hidden, printing is disabled and the page explains why.
5. A user without `catalogs.manage` can look and make a client copy, but cannot print for the folder, confirm, hide, or edit the company (server returns 403).
6. The dialog works at 390 px and on a desktop, with keyboard and touch.

## How to check

`node --test tests/auto-catalog.test.js tests/catalog-sheets.test.js tests/catalog-print.test.js`; CI runs `tests/integration/catalog-print-postgres.integration.test.js` on a disposable PostgreSQL. Then open a catalog, print it, confirm, change one price, and repeat.
