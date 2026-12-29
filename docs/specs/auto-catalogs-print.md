# Printable auto catalogs

Owner decision, 2026-12-28: build the printed catalog first. A public client page and personal offers are not part of this task.

## What it does

- Designs → Catalogs shows five catalogs: programs, pinatas, costumes, cakes, menu. Prices are read from the CRM on every open and again before printing.
- Prices written into a description by hand are not printed; weights, volumes and counts stay. A product with several prices for several sizes shows the CRM price as "від".
- The manager picks a layout, a seasonal cover, whether prices are shown, and which positions go on the sheet.
- Position choices are stored per catalog in this browser as *hidden* ids, so new products appear by themselves. The panel always says how many positions are shown.
- Company name, address and phone come from one saved record (`settings` key `catalog_company:event_genix`). Until it is saved, the park's current details are used. Editing needs the existing `catalogs.manage` action.

## Not included

- No public link, client requests, or personal offers.
- No migration, no new permission, no change to product data or prices.
- Catalogs stay limited to the park business (`legacyBusinessSurface`). Opening them to other companies needs the separate catalog data split.
- Cover pictures still carry the park's own artwork.

## Done when

1. Hidden positions are absent from the preview and the printed PDF, and pages are recounted.
2. A saved company name and contacts appear on every page, including after reload.
3. A user without `catalogs.manage` cannot change the company details (server returns 403) and does not see the button.
4. With everything hidden, printing is disabled and the page explains why.
5. The dialog works at 390 px and on a desktop, with keyboard and touch.

## How to check

`node --test tests/auto-catalog.test.js`, then open each catalog, hide a few positions, change the company, and print to PDF.
