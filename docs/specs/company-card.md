# Company card

Each business that buys the CRM runs its own copy of the same code. The company's name, address, phone, site, mail, sign and Microsoft Clarity code must come from settings, not from the code.

## One record

The card is the record the auto catalogs already use: `settings` key `catalog_company:event_genix` (name, address, phone). It gains `website`, `email`, `clarityId` and a mark `full`. The sign is one more row, `company_logo:event_genix` (PNG or JPEG, up to 300 KB). No migration.

`services/companyCard.js` is the only reader and writer. `config/firstCompanyTexts.js` keeps the wording the first business has today, because its pages spell the name and address in several ways. A place uses that wording only while the fields it is made of are unchanged; after a change it is composed from the card.

- No record, or a record saved before the card existed (no `full`): everything looks as it does now. An older record still affects only the auto catalogs.
- A prepared clean copy starts with a card that has only the company name. Empty fields are left out, never filled with the first business's data.
- Pages get the values from the server when they are served (`middleware/versionedHtml.js`), so browser code holds no company data.

## Who may change it

Holders of `manage_settings` in Park's own settings, as with the company working hours. Once the full card is saved, the "Company" panel of the auto catalogs asks for the same right, because it edits the same record. Until then it works as before (`catalogs.manage`). A catalog editor without that right sees the details and an explanation instead of the form. Recorded in `docs/access-decisions/ACCESS-2026-12-29-company-card.md`.

## Steps

**Step 1, this branch**

| Place | Files |
| --- | --- |
| Microsoft Clarity on 34 pages, only with an own code | root `*.html`, `services/companyPage.js` |
| Business name in menus, control centre, status, timeline and its picture export, products, HR, warehouse | `services/businessContext.js`, `js/api.js`, `js/timeline-context.js`, `js/timeline-settings-page.js`, `js/timeline-visibility.js`, `js/ui.js`, `js/programs-page.js`, `js/hr-page.js`, `js/warehouse-page.js` |
| Printed: auto catalogs, saved catalogs, public catalog link, certificate picture, banquet sheet on screen and PDF | `services/autoCatalog.js`, `js/designs-page.js`, `services/publicCatalogPage.js`, `js/certificate-preview.js`, `services/banquetSummary.js`, `services/banquetSummaryPdf.js`, `js/booking-summary-page.js` |
| Guest invitation | `js/invite-config.js` |
| Telegram texts and prompts | `services/bot.js`, `services/report-bot.js`, `services/guardian.js`, `routes/telegram.js`, `js/settings.js` |
| Post drafts, hashtag hints and prompt | `routes/content.js`, `lib/marketing-agent.js`, `content.html` |
| Business label in communications | `omni.html` |
| Privacy policy, terms, data deletion | the three pages |
| Settings: section "Company" next to the working hours | `index.html`, `js/settings.js`, `routes/settings.js` |

**Step 2, chat** (another task edits these files now): company wording in `js/chat-page.js`, `routes/chat.js`.

**Step 3, a buyer's separate copy** (`services/separateCopy.js`). `window.CrmCompany.separateCopy` is true only there, and
`<!-- company:first-only -->…<!-- company:first-only-end -->` in a page is cut out only there. Done:

- the other built-in businesses in lists, presets, sources, warehouse owners, report categories and hashtags, style guide examples;
- the install page: address and QR code (`middleware/separateCopyPages.js`), the push check; `/landing` leads to `/`;
- animator names; built-in programmes, prices and costumes: an empty state instead;
- the timeline of the other business in search, the access list and the assistant; the change log, `robots.txt`, `sitemap.xml` and the site link on the login page;
- the pilot label with the owner's name in the round composer; the first company's address in requests to OpenRouter.

**Act and cash desk of a separate copy** (RED-EG-COPY-REQUISITES-01, approved 2027-01-01). Only there the card also has
`documentName`, `documentCode`, `documentIban`, `documentAddress` (`<!-- company:copy-only -->` in `index.html`). The act in
`routes/finance.js` prints them and answers 409 with an explanation while the name is empty. The cash desk shows the short name
instead of «ПАРК» and has no «ДАР». The first business's act and cash desk are unchanged, proved by
`tests/copy-requisites.test.js`. Amounts, payments, shifts and Checkbox are not touched. The register name «Середня каса» stays.

**Not about the card, still to decide**

- the notice that catalogs belong to Park in `services/businessModuleRegistry.js`;
- the internal word «ПАРК» in refusal messages such as `middleware/businessScopeGuard.js`;
- the word «Парк» as a kind of business or an internal label: timeline modes (`index.html`, `js/timeline-context.js`, `js/timeline-settings-page.js`, `js/settings.js`), the report template and the stored hashtag «СШ-Парк» (`reports.html`, `js/reports-page.js`), task context «Робота: Парк» (`js/my-day-impact-icons.js`, `services/myDayImpactCatalog.js`), the lead note (`routes/leads.js`), the `park` key in `js/dashboard-widgets/registry.js` and `js/global-task-timer.js`, location rounds (`js/location-round.js`, `js/round-settings.js`, `services/locationRoundReminders.js`), sound and search hints, the pinata source in a booking (`js/booking.js`), the brand guide (`js/guidebook-materials.js`), access names and refusals about staff accounts;
- artwork: own certificate backgrounds and catalog covers (another company gets plain ones, because the present pictures carry the first business's sign), seasonal mascots;
- the training seed, sales scripts in `data/` and `landing/`: they belong to the seller of the CRM.

**Red, only listed.** Each needs the owner's separate approval:

- graduation: prices and rates in `js/graduation.js`;
- payment settings in `services/payments/`.

## Done when

1. On a database without a full card every page, print and message is the same as before the change. Proved by a comparison of served pages, printed documents and message texts.
2. With a card, none of the step 1 places shows the first business's name, address, phone, mail, sign or Clarity code.
3. Without a Clarity code no page loads Clarity.
4. A user without `manage_settings` cannot read or change the card in settings (403).
5. The section works at 390 px and 1280 px, in light and dark themes.

## How to check

`node --test tests/company-card.test.js`; `npm run test:integration:clean-install:isolated`.

## Rollback

Revert the branch. The record stays readable for the old code, which ignores the extra fields.
