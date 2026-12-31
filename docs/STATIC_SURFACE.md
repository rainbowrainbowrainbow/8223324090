# Event Genix Static Surface Map

This document records the intended static HTML surface for Event Genix. The
machine-readable source is `config/staticSurface.js`; `npm run
check:static-surface` verifies that root HTML files, documented paths, and
`server.js` static routes stay aligned.

## Why This Exists

Root HTML pages are served both by explicit routes and by the broad root static
mount in `server.js`. That makes cleanup risky: a file can look unused while a
bookmark, sidebar link, iframe, or legacy redirect still depends on it.

The rule going forward is simple: a root HTML file is not allowed to exist
unless it is listed here and in `config/staticSurface.js`. If a new static page
is added, renamed, redirected, or removed, update the manifest, this document,
and focused tests in the same pack.

## Root HTML Pages

| File | Canonical Path | Owner | Status | Notes |
| --- | --- | --- | --- | --- |
| `analytics.html` | `/analytics` | analytics | canonical-page | Operational analytics dashboard. |
| `afisha.html` | `/afisha` | afisha | canonical-page | Standalone product page for Afisha events, import/export, recurring templates, and task generation. |
| `booking-summary.html` | `/booking-summary.html` | bookings | canonical-page | Printable banquet summary preview for booking details. |
| `art-director.html` | `/art` | art-director | canonical-page | Legacy `/art-director` and `/art-director.html` redirect to `/art`. |
| `center.html` | `/center` | center | canonical-page | Entertainment center operations page. |
| `chat.html` | `/chat` | chat | canonical-page | `/kleshnya` redirects to this messenger surface. |
| `chat-settings.html` | `/chat-settings` | chat | canonical-page | Dedicated Chat AI, Guardian, and integrations settings page. |
| `timeline-settings.html` | `/timeline-settings` | timeline | canonical-page | Dedicated timeline settings center for visibility, visual presets, and display modes. |
| `checkin.html` | `/checkin` | checkin | canonical-page | Staff check-in page. |
| `round.html` | `/round` | tasks | canonical-page | Location round scan page opened from a printed QR code. |
| `round-settings.html` | `/round-settings` | tasks | canonical-page | Location round schedule, checklist, QR code and presence settings. |
| `content.html` | `/content` | content | canonical-page | Content matrix page. |
| `customers.html` | `/customers` | customers | canonical-page | Customer CRM page. |
| `data-deletion.html` | `/data-deletion.html` | legal | public-page | User-data deletion instructions for Meta integrations. |
| `dashboard.html` | `/dashboard` | dashboard | canonical-page | Authenticated dashboard page. |
| `demo.html` | `/demo` | demo | canonical-page | Demo mode page. |
| `designer.html` | `/designer` | designer | canonical-page | Designer production workspace. |
| `designs.html` | `/designs` | designs | canonical-page | Also served at `/embed/designs` for embedded art-director views. |
| `hermes-studio.html` | `/hermes-studio` | hermes-studio | canonical-page | Creative material job queue, brief intake, asset review, and human decisions. |
| `certificates.html` | `/certificates` | certificates | canonical-page | Also serves `/certificates/new`, `/certificates/batch`, and authenticated mobile `/certificates/check` flows. |
| `kitchen-queue.html` | `/kitchen-queue` | kitchen-queue | canonical-page | Park kitchen serving queue. |
| `finance.html` | `/finance` | finance | canonical-page | Finance operations page. |
| `cashier-payments.html` | `/cashier-payments` | payments | canonical-page | Scoped Checkbox park pilot cashier UI for cash and manual card-terminal payment confirmation. |
| `accounting-deposits.html` | `/accounting-deposits` | finance | canonical-page | Accounting review page for banquet booking deposits. |
| `game.html` | `/game` | game | canonical-page | Gamification game page. |
| `graduation.html` | `/graduation` | graduation | canonical-page | Also served at `/embed/graduation`. |
| `guardian-ops.html` | `/guardian-ops` | guardian | canonical-page | Guardian operations console. |
| `hr.html` | `/hr` | hr | canonical-page | HR operations page. |
| `index.html` | `/` | timeline | root-shell | Main CRM shell and final non-API fallback. |
| `guest-chat.html` | `/guest-chat` | chat | public-page | Public shell for one invited guest of one event chat; no staff scripts, and no data without a confirmed guest session. |
| `install.html` | `/install` | chat | public-page | Public steps for adding the Genix Chat app to a phone. No auth scripts, API calls, or internal data. |
| `invite.html` | `/invite` | invite | public-page | Invite/onboarding page. |
| `leads.html` | `/sales-funnel` | leads | canonical-page | `/leads` redirects to `/sales-funnel`. |
| `omni.html` | `/omni` | omnichannel | canonical-page | Omnichannel inbox page. |
| `profile.html` | `/profile` | profile | canonical-page | Gamification profile page. |
| `programs.html` | `/programs` | programs | canonical-page | Also served at `/embed/programs`. |
| `privacy-policy.html` | `/privacy-policy.html` | legal | public-page | Privacy policy for EventGenix CRM and Meta integrations. |
| `quiz.html` | `/quiz` | quiz | canonical-page | Quiz page. |
| `report-agent.html` | `/report-agent` | reports | canonical-page | Report agent page. |
| `reports.html` | `/reports` | reports | canonical-page | Reports page. |
| `room.html` | `/room` | room | canonical-page | Room page. |
| `shop.html` | `/shop` | shop | canonical-page | Gamification shop page. |
| `sound.html` | `/sound` | sound | canonical-page | Sound library page. |
| `staff.html` | `/staff` | staff | canonical-page | Staff operations page. |
| `secret-santa.html` | `/secret-santa.html` | art | public-page | Static shell. CRM management and participant envelopes require an authenticated session. |
| `secret-santa-organizer.html` | `/santa/create` | art | public-page | Public organizer shell. Event management requires the private key for that event. |
| `secret-santa-guest.html` | `/santa` | art | public-page | Guest enrollment and private envelope shell. Guest keys are checked by exchange-scoped POST routes. |
| `status.html` | `/status` | status | canonical-page | Status page. |
| `tasks.html` | `/tasks` | tasks | canonical-page | Task management page. |
| `terms-of-service.html` | `/terms-of-service.html` | legal | public-page | Terms for EventGenix CRM communication channels. |
| `agents.html` | `/agents` | agents | canonical-page | AI agents: what waits for my decision, the work in progress and the agents themselves. |
| `job-instructions.html` | `/job-instructions` | job-instructions | canonical-page | Job instructions with versions and acknowledgements. |
| `training.html` | `/training` | training | canonical-page | Training page. |
| `warehouse.html` | `/warehouse` | warehouse | canonical-page | Warehouse operations page. |

## Landing Pages

| File | Canonical Path | Owner | Status | Notes |
| --- | --- | --- | --- | --- |
| `landing/index.html` | `/landing` | landing | public-page | Public landing site root. |

The internal manager guide and sales deck were removed from the site (audit
KS-04). Their old URLs (`/manager-guide`, `/manager-guide.html`, `/sales-deck`,
`/sales-deck.html` and the same names under `/landing/`) answer 404 through
`middleware/staticDocGuard.js`. Any other unknown path under `/landing/` also
answers 404 instead of the CRM shell.

## Legacy Redirects And Modal Bridges

| Path | Target | Owner | Reason |
| --- | --- | --- | --- |
| `/art-director` | `/art` | art-director | Old art URL. |
| `/art-director.html` | `/art` | art-director | Old root HTML URL. |
| `/leads` | `/sales-funnel` | leads | Old sales funnel URL. |
| `/kleshnya` | `/chat` | chat | Assistant surface now lives in chat. |

## Exposure Classification

`attendance-upload.html` at `/attendance-upload.html` is a public HTML shell for
worker upload links. It exposes no roster, attendance result or provider key.
Scoped upload-token API authentication remains mandatory; ordinary HR operations
still require the current JWT and capabilities. The upload feature is default-off.

Static root files are not all equivalent:

- Public root pages: `install.html` at `/install`, `invite.html` at `/invite`, `privacy-policy.html` at
  `/privacy-policy.html`, `terms-of-service.html` at `/terms-of-service.html`,
  and `data-deletion.html` at `/data-deletion.html`.
- CRM exchange shell: `secret-santa.html` at `/secret-santa.html`. All exchange data uses authenticated CRM routes.
- Public game creation: `secret-santa-organizer.html` at `/santa/create`. Only the owner link permits management.
- Guest registration: `secret-santa-guest.html` at `/santa`. The shell contains no participant data.
- Event guest chat: `guest-chat.html` at `/guest-chat`. The shell contains no event data; the API answers only a manager-confirmed guest session.
- Root shell: `index.html` at `/`.
- Public landing files: `landing/index.html`.
- Embedded aliases: `/embed/designs`, `/embed/programs`, and
  `/embed/graduation`.

All other root HTML pages are authenticated CRM surfaces and must be protected
through `PAGE_ACCESS` or a separate documented exception in
`docs/ACCESS_SURFACE.md`. Do not add a new public root page by only placing an
`.html` file in the repository root.

## Repository Source Guard

The broad root static mount must not expose repository source, config, scripts,
tests, generated QA output, internal docs, or package metadata. Keep
`middleware/staticDocGuard.js` in front of `express.static(...)` and cover this
with `tests/static-doc-guard.test.js`.

Allowed public static surfaces are the documented HTML pages, `landing/`,
`js/`, `css/`, `images/`, `assets/`, `sounds/`, `uploads/`, `favicon.ico`,
`logo.png`, and `manifest.json`. Internal paths such as `routes/`, `services/`,
`middleware/`, `db/`, `config/`, `scripts/`, `tests/`, `docs/`, `utils/`,
`lib/`, `data/`, `prompts/`, `output/`, `tmp/`, plus root `server.js`,
`swagger.js`, `package.json`, and `package-lock.json` must return 404 from the
static layer.

## Done Marker

This pack is considered done when all of these remain true:

- `npm run check:static-surface` passes.
- `npm run cleanup:inventory` shows only documented root HTML pages.
- Root markdown and repository source exposure remain limited by
  `tests/static-doc-guard.test.js`.
- Any future static page addition/removal updates `config/staticSurface.js`, this
  file, and focused tests in the same commit.
