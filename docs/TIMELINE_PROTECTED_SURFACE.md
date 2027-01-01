# Timeline Protected Surface

This document owns the protected contracts around timeline booking identity and
booking detail opening. These areas caused production-visible failures when the
timeline and booking detail render paths drifted.

## Rule

The canonical booking detail UI is owned by `js/booking.js` with supporting
renderers in `js/booking-banquet-detail.js` and `js/booking-package-renderer.js`.
`js/timeline.js` may call `showBookingDetails(...)` and collect diagnostics, but
it must not render a parallel booking detail card.

The protected identity/source fields are `id`, `linkedTo`, `linked_to`,
`lineId`, `line_id`, `resourceId`, `resource_id`, `roomResourceId`,
`room_resource_id`, `date`, `time`, `duration`, `room`, `status`,
`programId`, `program_id`, `programName`, `program_name`,
`programCode`, `program_code`, `label`, `/api/bookings/detail/:id`,
`apiGetBookingById(...)`, `resolveBookingDetailsRecord(...)`, and
`showBookingDetails(...)`.

Any change to those priorities, DB mapping, endpoint source, timeline projection,
or modal ownership requires explicit product/owner approval before code edits.

## Guard

`npm run check:timeline-protected-surface` reads
`config/timelineProtectedSurface.js`, extracts the critical source blocks, and
checks their `sha256` hashes. If one of those blocks changes, CI fails until the
manifest is updated with an explicit approval record.

Protected blocks:

| Block | Owner | File | Purpose |
| --- | --- | --- | --- |
| `booking-detail-identity` | `booking-detail` | `js/booking.js` | Detail modal identity resolution and line/resource fallbacks. |
| `booking-detail-safe-open` | `booking-detail` | `js/booking.js` | Canonical detail open path and safe optional section rendering. |
| `timeline-open-diagnostics` | `timeline` | `js/timeline.js` | Timeline block click, fallback, and diagnostic codes. |
| `route-attach-timeline-identity` | `bookings-api` | `routes/bookings.js` | Backend timeline identity attachment for created/linked bookings. |
| `route-project-timeline-identity` | `bookings-api` | `routes/bookings.js` | Timeline projection and visibility rules for animator/room views. |
| `service-booking-row-map` | `booking-service` | `services/booking.js` | DB row to frontend booking identity mapping. |

| `afisha-greeting-animator-projection` | `timeline` | `js/timeline.js` | Day timeline distribution by the animator assigned to each greeting occurrence. |
| `booking-afisha-occurrence-conflict` | `booking-service` | `services/booking.js` | Park booking overlap uses the effective occurrence time and slot’s assigned animators. |

Forbidden timeline details fallbacks:

- `TL-BK-DETAIL-RECOVERY-OPENED`
- `Recovery після detail API`
- direct `bookingDetails.innerHTML` writes from `js/timeline.js`

## Approval Flow

1. State why the protected contract must change.
2. Add or update focused regression tests first.
3. Change the code.
4. Recompute the affected block hash.
5. Update `config/timelineProtectedSurface.js` with `approvedBy`,
   `approvedOn`, and `reason`.
6. Run `npm run check:timeline-protected-surface`, focused tests, and then
   `npm test`.

Do not update the hash just to make CI green.

## Approval Log

- 2027-01-01, `AGENCY-CARD-ADDRESS-1`: owner explicitly approved one line in
  `showBookingDetails(...)`, right after the comment: «Адреса» with a link to
  a map, only in the agency mode. The content lives in `js/agency-visits.js`,
  comes from `/api/visits` and is rendered through
  `bookingDetailSafeRender(...)`: in a venue, without an address or when it
  does not load, the card is the same as before. It is seen by the same people
  as on the timeline: who may see customer contacts, and a host in the own
  party until 7 days after it. Identity fields, detail sources, the order of
  the other fields, prices, payments, saving and modal ownership are
  unchanged. Only the `booking-detail-safe-open` hash and approval record
  change. Rollback: revert this one commit.

- 2027-01-01, `RED-EG-MAPPER-02`: owner explicitly approved one line in
  `mapBookingRow(...)` (protected block `service-booking-row-map`): `price` is
  read as a number. With the whole-hryvnia column nothing changes; a column with
  kopecks would otherwise give text and prices would be glued together. Empty
  stays empty, zero stays zero, a hidden price stays hidden. Only the price
  field, the hash and the approval record of this block change. Rollback:
  restore the line and the record.

- 2026-12-31, `CHAT-NOTES-IN-BOOKING`: owner explicitly approved one line in
  `showBookingDetails(...)`, right after the comment: a place for the block
  «З чату» with messages and photos people have added to the booking from a
  chat. The content lives in `js/booking-chat-notes.js`, comes from
  `/api/booking-chat-notes` and is rendered through
  `bookingDetailSafeRender(...)`: without notes, or when the file does not
  load, the card is the same as before. Identity fields, detail sources, the
  order of the other fields, prices, payments, saving and modal ownership are
  unchanged. Only the `booking-detail-safe-open` hash and approval record
  change; the other protected hashes are unchanged. Rollback: revert this one
  commit, the notes stay in their tables.

- 2026-12-29, `CHAT-SHARE-BUTTON`: owner explicitly approved one more button,
  «У чат», in the menu «Ще» of the booking card, next to «Чат команди»
  (protected block `booking-detail-safe-open`). It opens the window of
  `js/chat-share.js`, which sends a live card of the booking to a chosen chat.
  One line changed. Identity, `/api/bookings/detail/:id`, field priorities,
  fields, prices, saving and modal ownership are unchanged. Only the
  `booking-detail-safe-open` hash and approval record change; the other seven
  protected hashes are unchanged. Rollback: revert this one commit.
  Regression proof: `tests/browser/chat-record-cards-actual-app.js`.

- 2026-12-10, `TIMELINE-ERROR-TEXTS-2`: owner explicitly approved plain
  Ukrainian texts for the booking-open failure notification in
  `openTimelineBookingDetailsFromBlock` (protected block
  `timeline-open-diagnostics`). Nine of the ten `reasonByCode` values, the
  fallback text and the notification tail changed; `TL-BK-FORBIDDEN` and the
  `TL-BK-NO-ID` message are unchanged. Every text now ends with what to do;
  the `TL-BK-*` code stays in the notification. Diagnostic codes and their
  classification, `apiGetBookingById(...)`, `resolveBookingDetailsRecord(...)`,
  `/api/bookings/detail/:id`, `showBookingDetails(...)`, field priorities,
  linked-booking fallback and modal ownership are unchanged. Supersedes the
  first attempt (`b9e245582`, reverted by `41b635975` on 2026-12-09 without a
  recorded reason) and corrects its `TL-BK-SERVER` and `TL-BK-NOT-FOUND`
  wording. Only the `timeline-open-diagnostics` hash and approval record
  change; the other seven protected hashes are unchanged.

- 2026-11-18, `EG-BASE-ZONES-20261118`: owner explicitly approved the local
  game-zone read projection proposed in `docs/access-baseline/game-zone-scope.proposed.patch`
  (SHA256 `ADC3BEC1A3EE6EFEBA57C87FFA84CE0B425DCFF7AFB69ECB07BF707C9E23FC43`).
  Active Park room resources with persisted `metadata.workArea = game_zone` and
  canonical `bookings.room_resource_id` authorize instructor/senior-instructor
  reads; active membership, module/page/capability checks and explicit denials
  still apply. Resource catalogs/room rows use the same classification. Existing
  assignment and independent broad scopes remain additive. Contact/revenue/write
  permissions stay separate. Mapper/detail source/modal ownership and all eight
  protected hashes remain unchanged. This authorizes no production resource
  classification or deployment. Regression proof: `tests/game-zone-access.test.js`,
  `tests/integration/timeline-membership-postgres.test.js` and
  `tests/browser/game-zone-actual-app-smoke.js`.

- 2026-11-14, `RED-SUBSTITUTION-AFISHA-LOCAL-05`: the owner approved local Park
  occurrence-level greeting assignment in the timeline projection and booking
  availability checks. The approved flow follows the automatic slot only when
  the replacement is available. Booking detail and identity retain their existing
  sources. Regression coverage is in `tests/afisha-birthday-slots.test.js` and
  `tests/integration/staff-substitution-actual-db.integration.test.js`.

- 2026-11-13, `RED-SUBSTITUTION-BANQUET-LOCAL-04`: owner approved local
  assignment changes for an animator slot on a Park banquet booking. The
  existing booking root and technical second-animator child remain the
  assignment source. Regression coverage is in
  `tests/integration/staff-substitution-actual-db.integration.test.js`.

- 2026-11-13, `RED-SUBSTITUTION-DAR-LOCAL-03`: owner approved the local
  DAR teacher substitution adapter and occurrence write guard. The adapter
  writes the teacher ID and name in the existing lesson aliases on one
  occurrence. The protected detail entry points and hashes remain intact.
  Regression coverage is in
  `tests/integration/staff-substitution-actual-db.integration.test.js`.

- 2026-11-13, `RED-SUBSTITUTION-BOOKING-LOCAL-02`: owner approved the local Park
  animator substitution adapter and booking write guards. Booking IDs, field
  priorities, detail renderer, endpoint source and the six protected hashes are
  preserved. Regression coverage is in
  `tests/integration/staff-substitution-actual-db.integration.test.js`.

- 2026-10-03, `booking-detail-safe-open` and `timeline-open-diagnostics`: explicit product-owner EDU-FIX-04 approval. Canonical booking details use the shared Escape/focus modal lifecycle, and day/week timeline openers pass their trigger for focus return. Booking identity, API sources, linked fallback, and renderer ownership remain unchanged. Focused regression: `tests/timeline-resources.test.js` canonical detail modal test.
- 2026-08-14, `booking-detail-safe-open`: explicit product-owner Tasks 1-5 approval. Canonical booking detail now renders destructive cancellation actions only after server readiness, routes active banquet members to canonical banquet cancellation endpoints, and keeps timeline from owning any alternate booking detail renderer.
- 2026-08-02, `booking-detail-identity`: explicit product-owner Task 5 approval for `view_revenue` redaction in canonical banquet deposit detail UI. Booking identity priorities, endpoint sources, and modal ownership are unchanged.
- 2026-07-24, `service-booking-row-map`: explicit product-owner delivery approval for preserving explicit zero banquet ticket counts. `services/booking.js` now maps `banquet_guests`, `banquet_adults`, and `banquet_tables` with nullish semantics so `0` survives detail and timeline projections.
- 2026-07-21, `booking-detail-identity` and `booking-detail-safe-open`: explicit product-owner Task 4 approval. Active banquet groups with a cancelled or missing primary remain readable, but canonical detail/edit flow suppresses mutation controls and can open only a clean standard replacement form without restoring the primary or transferring customer, deposit, or membership data.
- 2026-07-17, `route-project-timeline-identity` and `service-booking-row-map`: explicit product-owner approval for room identity Task 3. `room_resource_id` is now the first room projection identity and is exposed by the canonical booking row mapper; legacy room text remains a recovery/display snapshot.
- 2026-07-13, `booking-detail-safe-open`: explicit product-owner approval for the arrival consistency task. Canonical banquet detail now reads guest arrival from the banquet group snapshot and never relabels the opened kitchen/activity member time as arrival.
- 2026-07-13, `route-project-timeline-identity`: explicit product-owner approval for Task 5. Room timeline projection now resolves active rooms to durable resource IDs, preserves legacy room text separately, and sends unmatched or inactive room identities to a non-assignable quarantine lane instead of the takeaway row.
- 2026-07-12, `booking-detail-safe-open`: explicit product-owner approval for a security fix. Customer name, phone, and Instagram copy actions now use encoded `data-*` attributes with one delegated handler instead of inline JavaScript; canonical booking detail identity, API source, and modal ownership are unchanged.
- 2026-07-07, `booking-detail-safe-open`: booking detail invite generation now receives the resolved banquet snapshot so public invite links can carry canonical banquet arrival time while keeping private booking/customer fields out of the URL.

- 2026-10-09, `booking-detail-safe-open`: owner approved EDU-CARD-PRESENTATION. Canonical education presentation has one heading/topic and core detail block; empty package and decorative image omitted only for education. Customer, notes, nonempty paid/package data, actions and Park retained. Focused regression: `tests/education-card-presentation.test.js` and actual-app teacher/card smoke.
