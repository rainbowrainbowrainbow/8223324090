# Page: Client / Customers

## Route / Location

- Route: `/customers`
- Static file: `customers.html`
- Page controller: `js/customers-page.js`
- Backend route: `routes/customers.js`
- Communication context service: `services/customerCommunicationHub.js`
- Related navigation item: sidebar Sales group -> `Клієнти`
- Tabs (`?tab=`): `list`, `repeat` (old links with `rfm` open it), `nps`, `children-review`, `duplicates`, `bulk` (birthday greetings), plus the detail/edit modals in `customers.html`.
- Repeat sales service: `services/customerRepeatSales.js`.

## Purpose

The Client page is the CRM customer registry. It lets managers/reception/admin users search customers, view client details, inspect booking/certificate history, maintain tags, add CRM communication notes, and route to live communication context in Omni.

## Primary Entities

- [Client](../entities/client.md)
- [Call](../entities/call.md)
- [Communication](../entities/communication.md)
- [Conversation](../entities/conversation.md)
- [Booking](../entities/booking.md)
- [Certificate](../entities/certificate.md)
- [Lead](../entities/lead.md)
- [Note](../entities/note.md)

## Visible UI

- Title row with «Клієнтів: N» from `/api/customers/stats` (no stat tiles).
- Filter bar: search (`#customerSearchInput`), tag, birthday month («Іменинники»), source, sort, last-party date range.
- One row of chips: «Знайдено: N» first, then removable filter chips and «Скинути фільтри».
- Customer table: name with 🎂 child birthdays (no birthday auto-tags in rows), `tel:` phone link, channel icons (an Omni conversation wins over an external link), source, bookings, spend (revenue access only), nearest and last party.
- Mobile (≤768px): a card with name · phone · nearest party.
- «Повторні продажі»: groups «Давно не були» (last party over 6 months ago, nothing booked) and «Постійні» (2+ parties, last within 6 months), each row with «Написати в Omni» in a new tab.
- «Відгуки»: the 0–10 recommendation index in Ukrainian (Прихильники 9–10, Нейтральні 7–8, Критики 0–6) plus legacy 1–5 ratings; colours come from theme tokens.
- «Уточнення даних дітей»: plain reasons, what was recorded, and an inline «Виправити» editor.
- «Привітання іменинників»: month, template, per-family «Копіювати текст» and «Відкрити розмову» (new tab). Preview only, nothing is sent.
- Customer detail modal with:
  - contact fields;
  - social identities;
  - child data;
  - statistics;
  - communication hub;
  - tags;
  - LTV;
  - CRM communication timeline;
  - certificates;
  - booking history.
- Customer edit modal with name, phone, Instagram, child name/birthday, source, social identities, and notes.
- Import/export actions: CSV/XLSX/vCard.

## URL State

- `businessContext` is always written.
- Filters: `q`, `tag`, `month`, `source`, `sort` (omitted for the default), `from`, `to`, `minVisits`, `maxVisits`.
- `page` (list only), `tab`, `open` (the open card; removed when the card closes).
- Old birthday tag links (`tag=Іменинники жовтня`) become `month=10`.
- Switching business resets page, `open`, tool caches, tag and month; the typed search stays.

## Available User Actions

- Search and filter clients.
- Open a client detail modal.
- Create/edit/delete a client if role allows.
- Add/remove tags.
- Open a `tel:` call link for a client if phone exists.
- Open exact/suggested Omni conversation or Omni search for the client.
- Open related lead workspace.
- Open related booking on the timeline.
- Add an internal CRM communication note.
- View CRM communication timeline entries.
- Export customers or import vCard data.
- Review possible duplicates and open both cards (no merge in the UI).
- Write to lapsed or regular customers from «Повторні продажі».
- Prepare birthday greetings and open each conversation.

## Important Terminology

- `Client` and `Customer` refer to the same source object in this codebase: table/API `customers`.
- `Call / дзвінок` on this page can mean:
  - a phone action via `tel:` link;
  - a CRM communication log entry with `type = 'call'`;
  - a live conversation in Omni related to the client;
  - a note about a past or planned call.
- `CRM-журнал комунікацій` is internal CRM history stored in `communication_log`; it is not the live Omni message history.
- `Live Omni` means conversation data from `conversations` and `conversation_messages`.
- `Exact conversation` means `conversations.customer_id` matches the customer.
- `Suggested conversation` means phone/name matching found an Omni conversation not yet linked by `customer_id`.

## Data Sources

- `GET /api/customers`
- `GET /api/customers/:id`
- `POST /api/customers`
- `PUT /api/customers/:id`
- `DELETE /api/customers/:id`
- `GET /api/customers/:id/communication-context`
- `GET /api/customers/:id/communications`
- `POST /api/customers/:id/communications`
- `GET /api/customers/search`
- `GET /api/customers/stats`
- `GET /api/customers/repeat-sales?segment=lapsed|regular&page=N`
- `GET /api/customers/nps-stats`
- `GET /api/customers/children-review`, `POST /api/customers/children-review/:id/resolve`
- `GET /api/customers/rfm` (legacy, not used by the page)
- `GET /api/customers/tags`
- `POST /api/customers/:id/tags`
- `DELETE /api/customers/:id/tags/:tagId`
- `GET /api/customers/duplicates`
- `POST /api/customers/:primaryId/merge`
- `GET /api/customers/export`, `/export-xlsx`, `/export-vcf`
- `POST /api/customers/import-vcf`
- `POST /api/customers/bulk-message` (dry run only: 50 families per page, `omniHref` per family)
- Database tables: `customers`, `customer_tags`, `communication_log`, `bookings`, `certificates`, `conversations`, `conversation_messages`, `leads`.

## Permissions / Roles

- Page access is configured in `middleware/auth.js` and `js/auth.js` as `/customers`: admin-up roles plus `reception`.
- API route `routes/customers.js` uses `authenticateToken` and `requireRole('admin', 'reception')` for the route module, with stricter manager-level guards for merge/delete/bulk messaging.
- Frontend management buttons and the greetings tab are hidden for users outside `creator`, `director`, `vice_director`, `senior_manager`, `manager` (the server requires manager for the preview).
- The children review tab is hidden for `reception` (server: `requireRole('manager', 'admin')`).

## Edge / Empty / Error States

- Empty table uses filter-aware empty text in `customerEmptyHtml()`.
- List, repeat sales, reviews and children review show a Ukrainian error with «Повторити»; browser error text is never shown.
- Communication hub failure shows fallback text while keeping the client card and CRM journal usable.
- If no exact Omni conversation exists, the hub may show suggested or search links.
- If there are no CRM communication entries, the timeline explicitly says the CRM journal is empty and live history is in Omni.
- Edit modal uses unsafe-dismiss guard to avoid losing dirty form data.

## Related Files

- `customers.html`
- `js/customers-page.js`
- `routes/customers.js`
- `services/customerCommunicationHub.js`
- `services/customerRepeatSales.js`
- `css/pages-customers.css`
- `db/migrations/008_customers.sql`
- `db/migrations/076_crm_improvements.sql`
- `db/migrations/108_customer_lead_link.sql`
- `db/migrations/176_client_pinata_service_split_v1.sql`
- `js/components/sidebar.js`
- `middleware/auth.js`
- `js/auth.js`

## Assistant Context

When the user is on `/customers` and asks about a call:

1. Prefer the currently selected/open customer if visible.
2. If a customer is open and has a phone, explain that the page can start a phone call through the `Подзвонити` / `tel:` action.
3. If the user asks about call history, point to the `CRM-журнал комунікацій`; mention that live message history is opened in Omni.
4. If the user asks to create a call record, explain that source evidence shows an internal communication journal endpoint and `call` type support, but the current UI button creates `note`; ask whether they want a CRM note for the call or to open the phone/Omni channel.
5. If no current customer is known, ask: "По якому клієнту дивимось дзвінок?"

Status: dedicated call-status editing is unclear from codebase; do not claim it exists.
