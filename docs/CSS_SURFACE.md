# Event Genix CSS Surface Map

This document records the intended CSS ownership surface for Event Genix. The
machine-readable source is `config/cssSurface.js`; `scripts/check-css-surface.js`
runs `npm run check:css-surface` and verifies that CSS files, runtime
references, this document, and Service Worker app-shell CSS precache entries
stay aligned.

## Why This Exists

The static frontend has shared CSS, page-scoped CSS, root-shell CSS, and public
landing CSS. Broad consolidation without ownership can break pages that are
served directly, embedded, redirected, or cached by the Service Worker.

The rule going forward is simple: a CSS file under `css/` or `landing/` is not
allowed to exist unless it is listed here and in `config/cssSurface.js`. Any
future CSS split, removal, rename, or consolidation must update the manifest,
this document, and `npm run test:ui` coverage in the same pack.

## CSS Files

| File | Owner | Category | Status | Notes |
| --- | --- | --- | --- | --- |
| `css/account-access-editor.css` | hr-account-access | `page-scoped` | active | Effective account access side-sheet workspace, responsive layout, sticky save state, and accessibility affordances. |
| `css/achievements.css` | shop | `page-scoped` | active | Gamification achievements and shop presentation styles. |
| `css/customer-birthday-calls.css` | customers | `page-scoped` | active | Birthday call queue, family card, answers and results of the calls. |
| `css/auth.css` | shared-auth | `shared` | active | Login and authentication shell styles used by root, dashboard, and sound pages. |
| `css/assistant-rail.css` | shared-crm-assistant | `shared` | active | Aggregate entrypoint for shared CRM assistant rail styles. |
| `css/assistant-rail-base.css` | shared-crm-assistant | `shared` | active | Base shared CRM assistant rail, state tokens, ticker, panel, voice controls, and responsive shell styles imported by `assistant-rail.css`. |
| `css/assistant-rail-command.css` | shared-crm-assistant | `shared-large` | active-large | Assistant cockpit, command bar, avatar button, and stable global docking styles imported by `assistant-rail.css`. |
| `css/assistant-rail-dashboard.css` | shared-crm-assistant | `shared` | active | Dashboard-scoped assistant shell repair styles imported by `assistant-rail.css`. |
| `css/assistant-rail-handoff.css` | shared-crm-assistant | `shared-large` | active-large | Legacy Claude Design handoff layers for assistant topbar and embedded panel parity imported by `assistant-rail.css`. |
| `css/assistant-rail-motion.css` | shared-crm-assistant | `shared-large` | active-large | Assistant motion spectrum, expandable stage, product topbar, and geometry guard styles imported by `assistant-rail.css`. |
| `css/assistant-rail-panel.css` | shared-crm-assistant | `shared-large` | active-large | Expanded assistant panel, action cards, teaching runner, voice comfort, and CRM chat bridge styles imported by `assistant-rail.css`. |
| `css/assistant-rail-presence.css` | shared-crm-assistant | `shared-large` | active-large | Assistant presence constellation, compact top assistant, avatar guard, and light window contrast styles imported by `assistant-rail.css`. |
| `css/assistant-rail-timeline.css` | shared-crm-assistant | `shared` | active | Timeline-specific assistant parity and dark composer contrast styles imported by `assistant-rail.css`. |
| `css/assistant-rail-topbar.css` | shared-crm-assistant | `shared-large` | active-large | Assistant top menu docking, readable animated output, full rethink, and mini-window styles imported by `assistant-rail.css`. |
| `css/base.css` | shared-ui | `shared` | active | Global variables, reset, typography, and shared primitives. |
| `css/booking-summary.css` | bookings | `page-scoped` | active | Printable banquet summary preview and browser print/PDF styles. |
| `css/catalog.css` | catalogs | `feature-shared` | active | Catalog viewer and print/public catalog styles used by designs and catalog routes. |
| `css/auto-catalog.css` | catalogs | `page-scoped` | active | Auto catalog preview dialog and A4 print layouts with live CRM prices. |
| `css/certificate-image-export.css` | certificates | `feature-shared` | active | Shared in-page certificate PNG preview and save/share controls for standalone and legacy CRM flows. |
| `css/chat-wallpapers.css` | chat | `page-scoped` | active | Eight selectable chat wallpaper themes (inline SVG, light and dark), linked directly by `chat.html`. |
| `css/chat.css` | chat | `page-scoped-large` | active-large | Team messenger (/chat) styles in one file: chat tokens, layout, messages, attachments, panels, popups, dark mode, and responsive rules. |
| `css/chat-guests.css` | chat | `page-scoped` | active | Manager window for guests of an event chat: link terms, confirmation and guest messages, linked directly by chat.html. |
| `css/guest-chat.css` | chat | `page-scoped` | active | Public guest page of one event chat (/guest-chat), linked directly by guest-chat.html. |
| `css/chat-media.css` | chat | `page-scoped` | active | Built-in sticker/GIF picker panel and catalog sticker/GIF message styles, linked directly by `chat.html`. |
| `css/chat-notes.css` | chat | `page-scoped` | active | Channel notes tab and channel archive panel styles, linked directly by `chat.html`. |
| `css/chat-polls.css` | chat | `page-scoped` | active | Poll cards in messages and the poll creation dialog, linked directly by `chat.html`. |
| `css/chat-selection.css` | chat | `page-scoped` | active | Choosing several messages and the window «Прохання», linked directly by `chat.html`. |
| `css/chat-event-cards.css` | chat | `page-scoped` | active | Event header, sheet «Свято» and change cards, linked directly by `chat.html`. |
| `css/chat-share-target.css` | chat | `page-scoped` | active | Window that picks a chat for photos, files and text shared from the phone, linked directly by `chat.html`. |
| `css/chat-personal.css` | chat | `page-scoped` | active | Personal «CRM» conversation: its cards and announcement windows, linked directly by `chat.html`. |
| `css/event-feedback.css` | chat | `feature-shared` | active | Answers of the team after an event, linked directly by `booking-summary.html` and `customers.html`. |
| `css/agency-visits.css` | agency | `feature-shared` | active | Address, road and route of a mobile party agency, linked directly by `index.html` and `profile.html`. |
| `css/booking-chat-notes.css` | chat | `feature-shared` | active | Texts and photos from a chat kept in a booking, linked directly by `index.html`, `customers.html` and `chat.html`. |
| `css/chat-share.css` | chat | `feature-shared` | active | The window «У чат» of a booking, a customer and a product, linked directly by `index.html`, `booking-summary.html`, `customers.html` and `programs.html`. |
| `css/chat-album.css` | chat | `page-scoped` | active | Photo albums in messages and in the composer, «Медіа» of a chat and the search filters, linked directly by `chat.html`. |
| `css/chat-write.css` | chat | `feature-shared` | active | The «Написати» button beside a person, linked directly by `dashboard.html`, `profile.html`, `staff.html` and `tasks.html`. |
| `css/chat-settings.css` | chat | `page-scoped` | active | Chat settings page (/chat-settings) styles, linked directly by `chat-settings.html`. |
| `css/timeline-settings.css` | timeline | `page-scoped` | active | Standalone timeline settings center shell, block registry, preset, inspector, and responsive layout styles. |
| `css/content.css` | content | `page-scoped` | active | Content matrix page styles. |
| `css/controls.css` | shared-ui | `shared` | active | Shared form controls, buttons, and toolbar patterns. |
| `css/dark-mode.css` | shared-ui | `shared-large` | active-large | Shared dark-mode overrides across authenticated CRM pages. |
| `css/dashboard-day.css` | dashboard | `page-scoped` | active | Dashboard «День» (day_timeline) and «Афіша сьогодні» (afisha_today) widgets loaded by `dashboard.html`; scoped under `.dw` so the «Мій день» drawer can load it. |
| `css/dashboard-legacy.css` | dashboard | `page-scoped` | active | Dashboard alert and exceptions row styles loaded by `dashboard.html`. |
| `css/dashboard-puzzle.css` | dashboard | `page-scoped` | active | Dashboard «Пазл» (screens of pieces, arranging, sheets) loaded by `dashboard.html`; everything is under `.puzzle` or `pz-*` classes. |
| `css/dashboard-settings.css` | dashboard | `page-scoped-large` | active-large | Dashboard settings modal, widget manager, task widget rows, and dark-mode settings styles loaded by `dashboard.html`. |
| `css/dashboard-shell.css` | dashboard | `page-scoped-large` | active-large | Dashboard page shell, role preview, action buttons, legacy rail styles, and event-risk cards loaded by `dashboard.html`. |
| `css/dashboard-widgets.css` | dashboard | `page-scoped-large` | active-large | Dashboard widget grid, cards, task previews, booking, team, weather, currency, and widget dark-mode styles loaded by `dashboard.html`. |
| `css/empty-start.css` | dashboard-tasks | `feature-shared` | active | First-day shortcuts for confirmed empty views in `dashboard.html` and `tasks.html`. |
| `css/dashboard-widgets-primitives.css` | dashboard | `feature-shared` | active | Widget design language (D-24): `.dw` tokens and primitives shared by `dashboard.html` and the «Мій день» drawer. |
| `css/crm-day-panel.css` | dashboard | `shell` | active | «Мій день» drawer on every CRM page (D-37): edge tab, overlay drawer, phone bottom sheet; loaded by `js/crm-day-panel.js`. |
| `css/crm-side-chat.css` | chat | `shell` | active | The chat beside a working page: tabs of the right column, its edge tab and the room the page makes for it; loaded by `js/crm-day-panel.js`. |
| `css/decision-screen.css` | dashboard | `feature-shared` | active | Decision overlay styles mounted from the dashboard page. |
| `css/designs.css` | designs | `page-scoped` | active | Design catalog workspace styles. |
| `css/designer-guidebook.css` | designer | `page-scoped` | active | Design Board guidebook presentation, local theme states, tabs, examples, and downloadable template cards. |
| `css/entity-card.css` | leads-customers | `feature-shared` | active | Shared lead/customer entity workspace card shell and safe visual contract. |
| `css/features.css` | timeline | `shell-large` | active-large | Root shell feature and modal adjunct styles; large-file consolidation candidate. |
| `css/graduation.css` | graduation | `page-scoped-large` | active-large | Graduation event builder and embedded view styles. |
| `css/hermes-studio.css` | hermes-studio | `page-scoped` | active | Hermes Studio creative job queue, brief form, asset review, and decision controls. |
| `css/staff-schedule-toolbar.css` | staff-schedule | `page-scoped` | active | Staff schedule toolbar, period/filter popovers, department chips, days strip and phone day list. |
| `css/schedule-wishes.css` | staff-schedule | `feature-shared` | active | Wishes for the schedule, shown to the person who composes it, linked directly by `staff.html` and `profile.html`. |
| `css/suppliers.css` | warehouse | `page-scoped` | active | Suppliers on the warehouse page: the directory, the card, prices, comparison and their windows. |
| `css/staff-account-form.css` | staff-account-form | `page-scoped` | active | Shared Park account form and receipt across HR and the staff schedule. |
| `css/hr-page.css` | hr | `page-scoped-large` | active-large | HR workspace styles extracted from `hr.html`; large-file consolidation candidate. |
| `css/hr-team/base.css` | hr-team | `page-scoped` | active | Team section design foundation (direction A): tokens, buttons, fields, controls, focus ring. |
| `css/hr-team/list.css` | hr-team | `page-scoped` | active | Team list cards, actions and overflow menu (stream A owner). |
| `css/hr-team/card.css` | hr-team | `page-scoped` | active | Staff card shell, Profile and Work tabs (stream B owner). |
| `css/hr-team/card-payroll.css` | hr-team | `page-scoped` | active | Staff card Pay tab UI (stream C owner). |
| `css/hr-team/card-docs.css` | hr-team | `page-scoped` | active | Staff card Documents and History tabs (stream D owner). |
| `css/hr-pay-rules.css` | hr-payroll | `page-scoped` | active | Scoped compensation forms, visible keyboard focus and mobile control sizes. |
| `css/omni-workspace.css` | omnichannel | `page-scoped` | active | Pulse-aligned Omni controls, surfaces, spacing, and responsive states. |
| `css/install.css` | chat | `page-scoped` | active | Public Genix Chat install page at /install. |
| `css/kleshnya-widget.css` | kleshnya | `feature-shared` | active | Root shell Kleshnya widget styles. |
| `css/layout.css` | shared-ui | `shared-large` | active-large | Shared layout, sidebar, and content frame styles. |
| `css/sidebar-aurora.css` | shared-ui | `shared` | active | Sidebar Aurora aggregate entrypoint for shared CRM menu styles. |
| `css/sidebar-column.css` | shared-ui | `shared-large` | active-large | Sidebar column, profile menu, favorites, collapsed rail, and phone bottom panel styles imported by `sidebar-aurora.css`. |
| `css/sidebar-smart-menu.css` | shared-ui | `shared` | active | Optional smart sidebar menu customizer styles for compact dashboard shortcuts. |
| `css/minigame.css` | game | `page-scoped-large` | active-large | Gamification game styles; large-file consolidation candidate. |
| `css/modals.css` | shared-ui | `shared-large` | active-large | Shared modal and profile modal styles across CRM pages. |
| `css/pages.css` | shared-ui | `shared` | active | Aggregate entrypoint for shared static CRM page styles. |
| `css/pages-afisha.css` | shared-ui | `shared` | active | Afisha event workspace, material folder, event card, and dark-mode styles imported by `pages.css`. |
| `css/pages-analytics-vacancy.css` | shared-ui | `shared` | active | Analytics chart readout, HR vacancy workspace, and salary period picker styles imported by `pages.css`. |
| `css/pages-finance.css` | finance | `page-scoped` | active | Finance payroll transparency, role-hour breakdown, and simultaneous additional-pay styles. |
| `css/finance-redesign.css` | finance | `page-scoped` | active | Finance workspace navigation, compact overview, responsive layouts, and light/dark interaction states. |
| `css/finance-money.css` | finance | `page-scoped` | active | Manual account balances, operation forms, retry state, and responsive movement history. |
| `css/cashier-payments.css` | payments | `page-scoped` | active | Checkbox park pilot cashier page layout, payment confirmation panels, receipt links, and accessibility states. |
| `css/secret-santa.css` | art | `page-scoped` | active | Secret Santa workspace, guest registration, and envelope reveal. |
| `css/pages-art.css` | shared-ui | `shared` | active | Art standalone shell, tabs, boards, kanban, recent work, and responsive styles imported by `pages.css`. |
| `css/pages-cabinet.css` | shared-ui | `shared-large` | active-large | Personal cabinet task composer, quick metrics, completion strips, task cards, subtasks, and dark-mode styles imported by `pages.css`. |
| `css/pages-certificates.css` | shared-ui | `shared` | active | Certificate page list, create flow, preview, filters, dark-mode, and responsive styles imported by `pages.css`. |
| `css/page-standard.css` | shared-ui | `shared` | active | Shared opt-in page standard (.page-std): title row, tabs, filters, table, empty state. |
| `css/pages-customers.css` | shared-ui | `shared` | active | Customer detail hero, funnel stage, booking summary, Omni shortcut, dark-mode, and responsive styles imported by `pages.css`. |
| `css/pages-core.css` | shared-ui | `shared` | active | Shared page containers, headers, cards, buttons, tables, search, login, fatal error, and empty-state styles imported by `pages.css`. |
| `css/pages-shared-widgets.css` | shared-ui | `shared` | active | Shared event-card and booking price widget styles split from the primary page runtime shell. |
| `css/pages-shell.css` | shared-ui | `shared` | active | Small runtime entrypoint for shared page primitives and widgets; page-specific modules are linked by each HTML entrypoint. |
| `css/pages-leads.css` | shared-ui | `shared` | active | Sales funnel kanban stage hint controls and tooltip styles imported by `pages.css`. |
| `css/pages-profile.css` | shared-ui | `shared` | active | Profile avatar crop controls and compact soon-tab menu styles imported by `pages.css`. |
| `css/profile-my-day.css` | shared-ui | `shared` | active | Park profile navigation, task cards and responsive disclosures. |
| `css/telegram-crm-profile.css` | profile | `page-scoped` | active | Optional Telegram identity connection and first-login prompt. |
| `css/profile-page.css` | profile | `page-scoped` | active | Profile page styles moved out of the inline profile.html block. |
| `css/location-round.css` | tasks | `shared` | active | Location round card, QR scan page and round settings. |
| `css/global-task-timer.css` | tasks-my-day-time | `feature-shared` | active | Authenticated global task timer widget styles lazy-loaded by `auth.js` and mounted in the shared shell/sidebar. |
| `css/task-ai-draft.css` | tasks-my-day-ai | `feature-shared` | active | Shared AI draft composer preview, review, field-mask, mobile, and dark-mode styles used by Profile My Day and Tasks composer. |
| `css/my-day-impact-icons.css` | tasks-my-day | `feature-shared` | active | Shared grouped impact selector, semantic SVG icon, selected state, custom catalog link, mobile, and dark-mode styles used by Profile My Day and Tasks. |
| `css/pages-reports.css` | reports | `page-scoped` | active | Reports workspace payroll reconciliation, discrepancy badges, and dark-mode report table review styles imported by `pages.css`. |
| `css/warehouse-standard.css` | warehouse | `page-scoped` | active | Warehouse rules for the shared page standard: tab actions, filters, table and cards. |
| `css/pages-center-operations.css` | center | `page-scoped` | active | Center operations shift dashboard, staffing blockers, report/task rows, and handover notes imported by `pages.css`. |
| `css/pages-products.css` | products | `page-scoped` | active | Products kitchen menu photo cards, product-side AI actions, and menu image prompt studio styles. |
| `css/pages-hr-foundation.css` | shared-ui | `shared` | active | HR employee-card foundation, lifecycle checklist, offboarding readiness, payroll hybrid config, role assignment, and dark-mode styles imported by `pages.css`. |
| `css/pages-hr-staff.css` | shared-ui | `shared-large` | active-large | HR payroll toolbar, staff pulse navigation, schedule replacement controls, HR team tabs, team filters, and onboarding assignment styles imported by `pages.css`. |
| `css/pages-task-taxonomy.css` | shared-ui | `shared` | active | Task print rules, taxonomy chips, operations summary, operational packs, and dark-mode taxonomy styles imported by `pages.css`. |
| `css/pages-tasks.css` | shared-ui | `shared-large` | active-large | Task cards, task action surfaces, filters, work rows, dark-mode task controls, and responsive task shell styles imported by `pages.css`. |
| `css/panel.css` | timeline | `shell` | active | Root shell side panel styles. |
| `css/mobile-navigation.css` | shared-ui | `shared` | active | Installed workspace, preferences and mobile navigation settings. |
| `css/pwa-hints.css` | chat | `page-scoped` | active | PWA push-permission banner, install-the-app hint, and the reduced Genix Chat app menu. |
| `css/responsive.css` | shared-ui | `shared` | active | Shared responsive overrides across authenticated CRM pages. |
| `css/sound.css` | sound | `page-scoped` | active | Sound library page styles. |
| `css/education-schedule.css` | timeline | `shell` | active | Education schedule entry, Today list, filters, and responsive/dark presentation in the shared timeline shell. |
| `css/category-look.css` | timeline | `shell` | active | Shared colours and icon chip of a product category, by its chosen or default colour. |
| `css/timeline-board.css` | timeline | `shell` | active | Desktop presentation of the park animator timeline: heading, toolbar, grid frame, event cards and legend. |
| `css/roadmap.css` | shared-sidebar | `shared` | active | Internal product roadmap overlay, loaded on demand from the profile menu. |
| `css/timeline.css` | timeline | `shell` | active | Root booking timeline styles. |
| `css/agent-delegate.css` | agents | `shared` | active | AI agents: the delegation window, the agent line in a task card and the state of the work under a chat message. |
| `css/agents.css` | agents | `page-scoped` | active | AI agents: the page «Агенти». |
| `css/job-instructions.css` | job-instructions | `page-scoped` | active | Job instructions page styles. |
| `css/training.css` | training | `page-scoped` | active | Training workspace styles for materials, tests, progress, leaderboard, and onboarding. |
| `landing/style.css` | landing | `landing-scoped-large` | active-large | Public landing site styles outside the authenticated CRM CSS directory. |

## Service Worker App-Shell CSS

The Service Worker currently pre-caches only the minimal offline shell CSS
subset from `sw.js`: `css/base.css`, `css/auth.css`, `css/layout.css`,
`css/dark-mode.css`, and `css/responsive.css`. Page, timeline, sidebar, and
feature CSS is cache-first only after a client requests it at runtime.

Changing that list is a cache behavior change. Update
`config/cssSurface.js`, this document, and focused verification in the same
commit.

## Current Large-File Candidates

The current high-value CSS consolidation candidates are `css/chat.css`, `css/hr-page.css`, `landing/style.css`,
`css/features.css`, `css/dark-mode.css`, `css/pages-cabinet.css`,
`css/minigame.css`, `css/modals.css`,
`css/layout.css`, and `css/graduation.css`.

Do not start with a broad reformat. Prefer page-scoped extraction or removal
with `npm run check:css-surface`, `npm run test:ui`, and browser smoke for the
touched page.

## Done Marker

This pack is considered done when all of these remain true:

- `npm run check:css-surface` passes.
- `npm test` includes `npm run check:css-surface`.
- `npm run test:ui` remains green after CSS ownership changes.
- New, renamed, or removed CSS files update `config/cssSurface.js`,
  `docs/CSS_SURFACE.md`, HTML/runtime references, and focused UI verification
  in the same commit.
