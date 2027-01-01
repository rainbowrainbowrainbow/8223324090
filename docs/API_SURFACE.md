# Event Genix API Surface Map

This document records the intended backend route-file surface. The structural
guard is `npm run check:api-surface`, backed by `config/apiSurface.js`.

The check is not a behavior test. It verifies that every `routes/*.js` file is
mounted directly from `server.js` or registered as a nested route, that broad
`/api` route mounts are explicit exceptions, and that direct server-level API
routes are documented.

## Why This Exists

Route files are easy to create during feature work and easy to forget during
cleanup. An unmounted file is dead code; a broad `/api` mount can hide route
ownership. This map makes both cases visible before cleanup or deploy work
ships.

If a new API router is added, removed, renamed, or mounted under a different
path, update `server.js`, this document, `config/apiSurface.js` when needed, and
focused route tests in the same pack.

## Route Files Mounted From server.js

| Mount | Route File | Owner |
| --- | --- | --- |
| `/api/auth/telegram-crm` | `routes/telegram-crm.js` | Authenticated own-account Telegram binding lifecycle |
| `/api/telegram-crm/bot` | `routes/telegram-crm.js` | Service-authenticated private Telegram pilot |
| `/api/achievements` | `routes/achievements.js` | achievements |
| `/api/customers/birthday-calls` | `routes/birthday-calls.js` | call queue before a child's birthday: answers, results and the on/off switch (Park only, off by default) |
| `/api/dashboard/pages` | `routes/dashboard-pages.js` | the pages a person has put together on the dashboard «Пазл»: own set per business, revisions, conflicts between devices and which dashboard opens |
| `/api/afisha/announcements` | `routes/afisha-announcements.js` | recipient settings, previews, publication and delivery history |
| `/api/afisha` | `routes/afisha.js` | afisha, atomic schedule changes, group announcement settings and delivery history |
| `/api/agent-work/v1` | `routes/agent-work.js` | AI agents as members of the team: agents with an owner and rights, delegations bound to a CRM task, questions, approvals, reports, stop and the protected journal. Signed-in people only; an agent itself has no address and no token. While agents are off in a business everything but `/status`, `/settings`, `/people` and `/audit` answers 404. See `docs/specs/agent-work.md`. |
| `/api/agents` | `routes/agents.js` | agents |
| `/api/analytics` | `routes/analytics.js` | analytics |
| `/api/art-director` | `routes/art-director.js` | art-director |
| `/api/auth` | `routes/auth.js` | auth |
| `/api/work-access` | `routes/work-access.js` | Authenticated own-account work-read verification; fixed local APIs, no impersonation |
| `/api/backup` | `routes/backup.js` | backup |
| `/api/board` | `routes/board.js` | board |
| `/api/banquet-deposits` | `routes/banquet-deposits.js` | banquet deposit accountant workflow |
| `/api/banquets` | `routes/banquets.js` | banquet groups |
| `/api/bookings` | `routes/bookings.js` | bookings |
| `/api/job-instructions` | `routes/job-instructions.js` | job-instructions |
| `/api/kitchen-queue` | `routes/kitchen-queue.js` | kitchen-queue |
| `/api/booking-templates` | `routes/booking-templates.js` | booking-templates |
| `/api/business-cards` | `routes/business-cards.js` | business-cards |
| `/api/catalogs` | `routes/catalogs.js` | catalogs |
| `/api/center` | `routes/center.js` | center |
| `/api/certificates` | `routes/certificates.js` | certificates |
| `/api/certificate-printer` | `routes/certificatePrinter.js` | Dedicated device credential for certificate job claims and acknowledgements |
| `/api/checkbox/webhook` | `routes/checkbox-webhook.js` | Checkbox provider webhook |
| `/api/v1/checkbox/webhook` | `routes/checkbox-webhook.js` | Checkbox provider webhook v1 raw-body alias |
| `/api/chat` | `routes/chat.js` | chat |
| `/api/chat-cards` | `routes/chat-event-cards.js` | Event cards of the chat, cut per viewer: header, change card, «Бачив», kitchen «Готово», switches, the question after an event and its answers |
| `/api/chat-personal` | `routes/chat-personal.js` | Cards of the personal «CRM» conversation, answered to their owner only: announcement, start of shift, deposit, wishes for the schedule; «Ознайомився», the answer to a question |
| `/api/chat-daily` | `routes/chat-daily.js` | Shared cards of the day in one chosen chat, cut per viewer: morning summary, handover of the shift, «Передав», «Прийняв», switches |
| `/api/event-guest-chat` | `routes/event-guest-chat.js` | Managers: guest links, confirmation, revocation and the guest chat of an event |
| `/api/booking-chat-notes` | `routes/booking-chat-notes.js` | «З чату»: texts and photos of chat messages copied into a booking, given out by the rule of the booking comment; where a message can go, add, remove |
| `/api/guest-chat` | `routes/guest-chat.js` | Public guest surface: single-use link, then a session bound to one event guest chat |
| `/api/content` | `routes/content.js` | content |
| `/api/contractors` | `routes/contractors.js` | contractors |
| `/api/crm-assistant` | `routes/crm-assistant.js` | CRM assistant AI/voice |
| `/api/customers` | `routes/customers.js` | customers |
| `/api/education/groups` | `routes/education-groups.js` | education groups and memberships |
| `/api/education` | `routes/education-attendance.js` | education attendance journals and reports |
| `/api/dashboard` | `routes/dashboard.js` | dashboard |
| `/api/dashboard-assistant` | `routes/dashboard-assistant.js` | legacy alias for CRM assistant AI/voice |
| `/api/decisions` | `routes/decisions.js` | decisions |
| `/api/demo` | `routes/demo.js` | demo |
| `/api/designs` | `routes/designs.js` | designs |
| `/api/employees` | `routes/employees.js` | employees |
| `/api/events` | `routes/event-queue.js` | Event queue; publishing, reads, retry and rules need `manage_settings` and stay within the selected business |
| `/api/finance` | `routes/finance.js` | finance |
| `/api/gamification` | `routes/gamification.js` | gamification |
| `/api/graduation` | `routes/graduation.js` | graduation |
| `/api/guardian` | `routes/guardian.js` | guardian |
| `/api/hermes` | `routes/hermes.js` | Hermes task, My Cabinet, and menu photo integration |
| `/api/hermes-studio` | `routes/hermes-studio.js` | CRM-side Hermes Studio creative material jobs |
| `/api/history` | `routes/history.js` | history |
| `/api/hr` | `routes/hr.js` | hr |
| `/api/kleshnya` | `routes/kleshnya.js` | kleshnya |
| `/api/leads` | `routes/leads.js` | leads |
| `/api/lines` | `routes/lines.js` | lines |
| `/api/loyalty` | `routes/loyalty.js` | loyalty |
| `/api/marketing-agent` | `routes/marketing-agent.js` | marketing-agent |
| `/api/minigame` | `routes/minigame.js` | minigame |
| `/api/music` | `routes/music.js` | music |
| `/api/my-day` | `routes/my-day.js` | personal My Day taxonomy, task classification, time tracking, and contribution matrix |
| `/api/my-day/habits` | `routes/my-day-habits.js` | personal My Day habits and check-ins |
| `/api/notes` | `routes/notes.js` | notes |
| `/api/omni` | `routes/omnichannel.js` | omnichannel |
| `/api/organizations` | `routes/organizations.js` | organization and business membership lifecycle |
| `/api/packages` | `routes/packages.js` | packages |
| `/api/page-statuses` | `routes/page-statuses.js` | page-statuses |
| `/api/payroll` | `routes/payroll.js` | payroll |
| `/api/payments` | `routes/payments.js` | payment/fiscal ledger checkout |
| `/api/personal-accounts` | `routes/personal-accounts.js` | personal-accounts |
| `/api/points` | `routes/points.js` | points |
| `/api/presence` | `routes/presence.js` | CRM presence beacon (online = real interaction in the last 5 min) |
| `/api/print` | `routes/print.js` | print |
| `/api/procurement` | `routes/procurement.js` | procurement |
| `/api/products` | `routes/products.js` | products |
| `/api/quests` | `routes/quests.js` | quests |
| `/api/quiz` | `routes/quiz.js` | quiz |
| `/api/location-rounds` | `routes/location-rounds.js` | Authenticated daily location rounds: QR scan, item closing, repairs from an item, the journal, and `manage_settings` rules, codes, presence, reminders and repair reports. While `TEAM_ACCESS` in `config/locationRounds.js` is false, every route except `/access` (a yes/no answer) refuses everybody but the tester stored in `location_round_settings.test_user_id`. |
| `/api/recurring` | `routes/recurring.js` | recurring |
| `/api/report-bot` | `routes/report-bot.js` | report-bot |
| `/api/reports` | `routes/reports.js` | reports |
| `/api/roadmap` | `routes/roadmap.js` | internal product roadmap: `GET /` (`roadmap.view`), `PUT /` and `POST /restore` (`roadmap.manage`); the text is stored in the database only |
| `/api/room` | `routes/room.js` | room |
| `/api/sales` | `routes/sales.js` | sales |
| `/api/scripts` | `routes/scripts.js` | scripts |
| `/api/search` | `routes/search.js` | search |
| `/api` | `routes/settings.js` | settings |
| `/api/shop` | `routes/shop.js` | shop |
| `/api` | `routes/shop.js` | shop legacy aliases |
| `/api/visits` | `routes/visits.js` | Visits of a mobile party agency: the own route of a host, roads of the day for the timeline, the address of one booking, travel zones. 404 outside the agency mode |
| `/api/schedule-wishes` | `routes/schedule-wishes.js` | Which days do not suit people, for those who compose the schedule: only the people whose schedule the account may write |
| `/api/schedule-unlock` | `routes/schedule-unlock.js` | «Відкрити період» requests for past schedule days: `POST /requests` (schedule managers) creates one My Day task per approver; `POST /requests/:id/decision` (schedule supervisors) approves a 24h grant or rejects, first decision wins. |
| `/api/secret-santa` | `routes/secret-santa.js` | Authenticated exchange management, participation, and individual reveal. |
| `/api/sound-settings` | `routes/soundSettings.js` | sound-settings |
| `/api/sound-library` | `routes/sound-library.js` | sound-library |
| `/api/sidebar-favorites` | `routes/sidebar-favorites.js` | the signed-in person's own menu favorites per business: `GET /`, `PUT /` (`source: import` merges a browser list, `manual` replaces it); `GET /` also returns `tiles`, the menu counters this account switched on, and `PUT /tiles` replaces them |
| `/api/staff` | `routes/staff.js` | staff |
| `/api/staff-substitutions` | `routes/staff-substitutions.js` | Shared substitution preview, history and audited commands. `POST /:id/corrections` posts a linked amount delta for a completed Park agreement under existing schedule and payroll capabilities. |
| `/api/stats` | `routes/stats.js` | stats |
| `/api/status` | `routes/status.js` | status |
| `/api/streaks` | `routes/streaks.js` | streaks |
| `/api/subscription` | `routes/subscription.js` | subscription |
| `/api/summary` | `routes/summary.js` | summary |
| `/api/support` | `routes/support.js` | support |
| `/api/svitlana` | `routes/svitlana.js` | svitlana |
| `/api/tasks` | `routes/tasks.js` | tasks |
| `/api/task-templates` | `routes/task-templates.js` | task-templates |
| `/api/team-announcements` | `routes/team-announcements.js` | team announcements sent to each person in the «CRM» conversation (owner/HR publish, audience by role, who has read, reminders) |
| `/api/telegram` | `routes/telegram.js` | telegram |
| `/api/timeline` | `routes/timeline-resources.js` | timeline resources and informational promotion periods |
| `/api/training` | `routes/training.js` | training |
| `/api/users` | `routes/users.js` | users |
| `/api/wallet` | `routes/wallet.js` | wallet |
| `/api/warehouse` | `routes/warehouse.js` | warehouse |
| `/api/work-queue` | `routes/work-queue.js` | work-queue |
| `/api/workers` | `routes/workers.js` | workers |

The public `/santa` shell uses `services/secretSantaGuestHttp.js` for enrollment, status and individual reveal. These POST routes accept exchange-scoped keys and do not issue a CRM session.

## Nested Route Files

These routers are mounted by another route file because their middleware order
is owned by the parent router.

| Public Mount | Route File | Parent Route File | Owner |
| --- | --- | --- | --- |
| `/api/finance/costing/management` | `routes/finance-costing-management.js` | `routes/finance-costing.js` | Performance and economic reconciliation under costing/finance guards |
| `/api/finance/costing/actual` | `routes/finance-costing-actual.js` | `routes/finance-costing.js` | Append-only execution evidence and groups under costing/finance guards |
| `/api/finance/costing` | `routes/finance-costing.js` | `routes/finance.js` | Versioned service costing under existing finance access guards |
| `/api/procurement/needs` | `routes/procurement-needs.js` | `routes/procurement.js` | Needs and the comparison of offers under the purchase guards |
| `/api/procurement/orders` | `routes/procurement-orders.js` | `routes/procurement.js` | Approval and order of a purchase; a decision needs `warehouse.procurement.approve` |
| `/api/hermes` | `routes/hermes-schedule.js` | `routes/hermes.js` | Hermes staff and schedule reads after Hermes API-key authentication |

## Generic `/api` Route Mount Exceptions

Most routers must mount under a specific prefix such as `/api/tasks`. These are
the intentional broad route mounts:

| Mount | Route File | Reason |
| --- | --- | --- |
| `/api` | `routes/settings.js` | Owns generic `/api/version`, `/api/health`, `/api/ready`, `/api/health/deep`, and settings endpoints. Mounted after feature routers. |
| `/api` | `routes/shop.js` | Owns legacy gamification aliases such as `/api/inventory`, `/api/profile/:id`, and `/api/profile/equip`. |

## Server-Level API Routes

These API routes or mounts intentionally live directly in `server.js` instead of
a file under `routes/`:

| Entry | Owner | Reason |
| --- | --- | --- |
| `USE /api-docs` | swagger | Swagger UI middleware. |
| `GET /api-docs.json` | swagger | Swagger JSON export. |
| `GET /api/shifts/daily-digest` | scheduler | Operational digest trigger that still lives beside startup scheduler wiring. |

## Done Marker

This pack is considered done when all of these remain true:

- `npm run check:api-surface` passes.
- Every `routes/*.js` file is mounted from `server.js` or explicitly registered
  as a nested route in `config/apiSurface.js`.
- Any broad `/api` route mount is listed in `config/apiSurface.js` and this
  document.
- Any direct server-level API route is listed in `config/apiSurface.js` and this
  document.
- Route behavior changes still add focused route tests; this check only guards
  ownership and mounting.
