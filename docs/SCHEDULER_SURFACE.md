# Event Genix Scheduler Surface Map

This document records the background jobs started from `server.js`. The
machine-readable source is `config/schedulerSurface.js`; `npm run
check:scheduler-surface` runs `scripts/check-scheduler-surface.js`.

## Why This Exists

Scheduler cleanup is risky because most jobs create side effects: Telegram
messages, database writes, WebSocket broadcasts, event processing, storage
refreshes, or filesystem/git inspection. A job can look like a small interval
but still duplicate customer messages or partially update operational tables.

The rule going forward: any scheduler addition, removal, retiming, dedup change,
or raw interval conversion must update `config/schedulerSurface.js`, this
document, and test coverage when behavior changes.

Do not remove retry or fallback paths until failure semantics are documented.

Omni diagnostic checks are read-only against providers and never send messages
or configure webhooks. A PostgreSQL advisory lock prevents concurrent sweeps.
Coverage: `tests/omni-completion.test.js`.

## Guarded Jobs

These jobs are wrapped with `guardScheduler` and are tracked in
`scheduler_executions`.

| Job | Function | Source | Owner | Interval | Dedup |
| --- | --- | --- | --- | --- | --- |
| `recheckActiveOmniConnections` | `recheckActiveOmniConnections` | `services/omni-health.js` | omni | `5 * 60 * 1000` | none |
| `checkAutoDigest` | `checkAutoDigest` | `services/scheduler.js` | bookings | `60000` | `daily` |
| `checkAutoReminder` | `checkAutoReminder` | `services/scheduler.js` | bookings | `60000` | `daily` |
| `checkAutoBackup` | `checkAutoBackup` | `services/scheduler.js` | backup | `60000` | none |
| `checkRecurringTasks` | `checkRecurringTasks` | `services/recurringTaskWorker.js` | tasks | `60000` | none |
| `checkAfishaAnnouncements` | `checkAfishaAnnouncements` | `services/afishaAnnouncementWorker.js` | afisha | `30000` | none |
| `checkRecurringAfisha` | `checkRecurringAfisha` | `services/scheduler.js` | afisha | `60000` | `daily` |
| `checkScheduledDeletions` | `checkScheduledDeletions` | `services/scheduler.js` | telegram | `60000` | `daily` |
| `checkCertificateExpiry` | `checkCertificateExpiry` | `services/scheduler.js` | certificates | `60000` | `hourly` |
| `checkReplyAutoEscalations` | `checkReplyAutoEscalations` | `services/scheduler.js` | tasks | `60000` | `hourly` |
| `checkWorkDayTriggers` | `checkWorkDayTriggers` | `services/scheduler.js` | staff | `60000` | `daily` |
| `checkBookingTaskRules` | `checkBookingTaskRules` | `services/bookingTaskRuleWorker.js` | tasks | `60000` | none |
| `checkHrAutoClose` | `checkHrAutoClose` | `services/hr.js` | hr | `60000` | none |
| `checkHrNoShow` | `checkHrNoShow` | `services/hr.js` | hr | `60000` | none |
| `checkStreakUpdates` | `checkStreakUpdates` | `services/scheduler.js` | gamification | `60000` | `daily` |
| `checkBirthdayGreetings` | `checkBirthdayGreetings` | `services/scheduler.js` | customers | `60000` | `daily` |
| `checkBirthdayReminders` | `checkBirthdayReminders` | `services/scheduler.js` | customers | `60000` | `daily` |
| `checkBirthdayTagSync` | `checkBirthdayTagSync` | `services/scheduler.js` | customers | `60000` | `daily` |
| `checkDormantCustomers` | `checkDormantCustomers` | `services/scheduler.js` | customers | `60000` | `daily` |
| `checkUpcomingBookings` | `checkUpcomingBookings` | `services/scheduler.js` | bookings | `60000` | `daily` |
| `checkEventQueue` | `checkEventQueue` | `services/scheduler.js` | event-queue | `60000` | none |
| `checkSLABreach` | `checkSLABreach` | `services/scheduler.js` | sla | `60000` | `hourly` |
| `checkScheduledAnnouncements` | `checkScheduledAnnouncements` | `services/scheduler.js` | announcements | `60000` | `hourly` |
| `checkTaskOverdue` | `checkTaskOverdue` | `services/scheduler.js` | tasks | `60000` | `hourly` |
| `runTaskLifecycle` | `runTaskLifecycle` | `services/taskLifecycle.js` | tasks | `60 * 1000` | `daily` |
| `checkCustomerRetention` | `checkCustomerRetention` | `services/scheduler.js` | customers | `60000` | `daily` |
| `checkAutoReport` | `checkAutoReport` | `services/scheduler.js` | reports | `60000` | `daily` |
| `checkHotLeads` | `checkHotLeads` | `services/scheduler.js` | leads | `60000` | `hourly` |
| `checkScheduledChatMessages` | `checkScheduledChatMessages` | `services/scheduler.js` | chat | `30000` | none |
| `checkChatMentionLadder` | `checkChatMentionLadder` | `services/chatMentionLadder.js` | chat | `30000` | none |
| `checkChatEventCards` | `checkChatEventCards` | `services/chatCards/cards.js` | chat | `60000` | none |
| `checkPersonalCards` | `checkPersonalCards` | `services/chatCards/personal.js` | chat | `60000` | none |
| `checkDailyCards` | `checkDailyCards` | `services/chatCards/daily.js` | chat | `60000` | none |
| `checkAgentWork` | `checkAgentWork` | `services/agentWork/dispatcher.js` | agents | `60000` | none |
| `checkExpiredChatMessages` | `checkExpiredChatMessages` | `services/scheduler.js` | chat | `60000` | none |
| `checkAutoReviewRequests` | `checkAutoReviewRequests` | `services/scheduler.js` | reviews | `60000` | `hourly` |
| `checkTeamPulseReminder` | `checkTeamPulseReminder` | `services/scheduler.js` | team-pulse | `60000` | `daily` |
| `checkAutoOrdering` | `checkAutoOrdering` | `services/scheduler.js` | warehouse | `60000` | `hourly` |
| `checkBookingPushReminders` | `checkBookingPushReminders` | `services/scheduler.js` | bookings | `60000` | none |
| `checkCertExpiryReminders` | `checkCertExpiryReminders` | `services/scheduler.js` | staff | `60000` | `daily` |
| `checkChatDailyDigest` | `checkChatDailyDigest` | `services/scheduler.js` | chat | `60000` | `daily` |
| `checkRecurringAnnouncements` | `checkRecurringAnnouncements` | `services/scheduler.js` | announcements | `60000` | none |
| `checkEventPipeline` | `checkEventPipeline` | `services/scheduler.js` | events | `60000` | `5min` |
| `checkNpsFollowUp` | `checkNpsFollowUp` | `services/scheduler.js` | customers | `60000` | `hourly` |
| `checkCleaningTasks` | `checkCleaningTasks` | `services/scheduler.js` | tasks | `60000` | `5min` |
| `checkGraduationOpsAutomation` | `checkGraduationOpsAutomation` | `services/scheduler.js` | graduation | `60000` | `hourly` |
| `checkSecretSantaDraws` | `checkSecretSantaDraws` | `services/secretSanta.js` | tasks | `60000` | none |
| `checkLeadBookingStageSync` | `checkLeadBookingStageSync` | `services/leadBookingStageSync.js` | leads | `60000` | `hourly` |
| `checkEventChats` | `checkEventChats` | `services/eventChatSync.js` | chat | `60000` | none |
| `checkBusinessGeneralChat` | `checkBusinessGeneralChat` | `services/businessGeneralChat.js` | chat | `60000` | none |
| `checkTaskKpiReminders` | `checkTaskKpiReminders` | `services/taskKpiReminder.js` | tasks | `60000` | none |
| `checkTaskOverdueSignals` | `checkTaskOverdueSignals` | `services/taskOverdueSignals.js` | tasks | `60000` | none |
| `checkTaskReminderSounds` | `checkTaskReminderSounds` | `services/taskReminderSound.js` | tasks | `60000` | none |
| `checkBirthdayCalls` | `checkBirthdayCalls` | `services/scheduler.js` | customers | `10 * 60000` | none |
| `checkAttendanceReviewTasks` | `checkAttendanceReviewTasks` | `services/scheduler.js` | hr | `60000` | none |
| `checkTrainingPrompts` | `checkTrainingPrompts` | `server.js:inline` | training | `60000` | `daily` |
| `checkTrainingSummary` | `checkTrainingSummary` | `server.js:inline` | training | `60000` | `daily` |
| `checkGuardianReports` | `checkGuardianReports` | `server.js:inline` | guardian | `60000` | `daily` |
| `syncAgentActivities` | `syncAgentActivities` | `services/agentTracker.js` | agent-tracker | `30 * 60 * 1000` | `hourly` |
| `runCheckboxReadinessProbeScheduler` | `runCheckboxReadinessProbeScheduler` | `services/payments/paymentReadinessService.js` | payments | `60000` | none |
| `processPaymentOutboxJobs` | `processPaymentOutboxJobs` | `services/payments/paymentOutboxWorker.js` | payments | `30000` | none |
| `runTrustedQaCleanupWatchdog` | `runTrustedQaCleanupWatchdog` | `services/trustedQaRuns.js` | trusted-qa | `60000` | `5min` |
| `cleanupOutbox` | `cleanupOutbox` | `services/eventBus.js` | event-bus | `60000` | `daily` |
| `cleanupRefreshTokens` | `cleanupRefreshTokens` | `middleware/auth.js` | auth | `60000` | `daily` |

All guarded jobs must pass an explicit `dedup` option. Do not rely on the
`guardScheduler` default because the default is daily and can silently change a
minute-based job into a once-per-day job.

Supported `guardScheduler` dedup modes:

- `daily`: skips when `last_run_date` matches the current `YYYY-MM-DD` key.
- `hourly`: skips when `last_run_date` matches the current `YYYY-MM-DDTHH` key.
- `5min`: skips when `last_run_date` matches the current five-minute
  `YYYY-MM-DDTHH:MM` bucket, with minutes floored to `00`, `05`, `10`, etc.
- none / `null`: never skips by `last_run_date`; successful runs still write a
  minute-level `YYYY-MM-DDTHH:MM` tracking key for observability.

Unsupported dedup values are rejected before the scheduler function can run.

The Afisha worker claims delivery parts with `FOR UPDATE SKIP LOCKED` and a lease. An expired lease leaves an uncertain result because the provider might already have accepted the message.

`runCheckboxReadinessProbeScheduler` runs every minute without guard-level dedup because readiness freshness is scoped by `checkbox_readiness_snapshots.expires_at`. It records sanitized Checkbox readiness only; raw secrets, PINs, and tokens are not stored. Direct coverage lives in `tests/payment-readiness.test.js`.

`processPaymentOutboxJobs` runs every 30 seconds without guard-level dedup because durable locking is owned by `payment_outbox_jobs`. It claims bounded batches with `FOR UPDATE SKIP LOCKED`, recovers expired locks, applies exponential backoff, moves exhausted jobs to dead-letter status, and performs receipt status lookup before retrying any sale after unknown provider responses. Direct coverage lives in `tests/checkbox-webhook-reconciliation.test.js`.

`runTrustedQaCleanupWatchdog` runs every minute with a `5min` guard-level dedup.
It atomically claims bounded batches of expired `active` runs and ready
`cleanup_pending` retries with `FOR UPDATE SKIP LOCKED`, retries with capped
backoff, and marks exhausted runs `blocked` instead of hiding cleanup failures.
Cleanup fails closed and is strictly driven by the exact server-issued ID
manifest in `trusted_qa_run_entities`; client-supplied `disposableQa` or
`skipNotification` fields are not treated as authorization. Direct coverage
lives in `tests/trusted-qa-runs.test.js`.

`checkSecretSantaDraws` claims due exchanges with `FOR UPDATE SKIP LOCKED` and
commits recipient assignments and private CRM tasks together. Coverage lives in
`tests/secret-santa.test.js`.

`checkLeadBookingStageSync` runs hourly and moves open leads after their
linked booking: a confirmed booking whose date passed in the last three days
moves the lead to `completed`, and a booking cancelled in the last three days
through another path (banquet set, lesson series) returns a booked lead to
`deal`. Each booking is synced in its own transaction through
`transitionLeadStage` with a drift guard; older leads are never realigned here
(see `scripts/lead-stage-sync.js`, Red block LEAD-STAGE-SYNC). Coverage lives in
`tests/lead-booking-stage-sync.test.js`.

`checkTaskKpiReminders` sends one reminder an hour before the deadline of an open checklist task, to the owner and, once, to the person who set it. The trigger is derived every minute from the current deadline, so a moved deadline never fires the old one; each (task, deadline, person, channel) is claimed in `task_kpi_reminders` before sending, and the task is re-checked as open right before delivery. Everyone the task concerns receives it; the channel (CRM, Telegram or both) is the `kpi_reminder_channel` setting. Coverage lives in `tests/task-kpi-reminder.test.js`.

`checkChatEventCards` looks after open event cards: it closes the cards of cancelled and finished events, adds people who joined the shift, creates one task per person who has not pressed «Бачив» in time and closes tasks nobody needs any more. New messages and tasks appear only while their `chat_card_*` rules are active; all of them are off after the migration. It also asks the team how an event went (`chat_card_feedback`) and archives event chats 7 days after the event (`chat_event_archive`), both off, see `docs/specs/chat-event-finish.md`. Tests: `tests/chat-event-cards.test.js`, `tests/integration/chat-event-finish.integration.test.js`, `tests/integration/chat-event-cards.integration.test.js`, `tests/integration/chat-record-cards.integration.test.js`.

`checkPersonalCards` writes to people in their personal «CRM» conversation: announcements whose time has come, the start of a shift, a confirmed deposit and the question about wishes for the next schedule (one day before the task «Виставити графік» is created, 10:00–21:00 Kyiv time). One row of `chat_personal_cards` per person and subject keeps a repeated run from sending twice. The shift, the deposit and the question are sent only while `chat_personal_shift_start`, `chat_personal_deposit` and `chat_personal_schedule_wishes` are active; all are off after the migration. Tests: `tests/chat-personal-cards.test.js`, `tests/integration/chat-personal-cards.integration.test.js`, `tests/integration/schedule-wishes.integration.test.js`.

`checkAgentWork` keeps the work of AI agents moving: it closes approvals whose time is over, returns to the queue a run whose process died (the lease is over), stops the agents of a person who has left, follows changes of the CRM tasks and starts what waits in the queue. While `ai_agent_settings.mode` is `off` in every business it only looks at that one table and expires old approvals. Every step is a transaction with a row lock, so a restart or a second instance does not run the same work twice. Tests: `tests/agent-work.test.js`, `tests/integration/agent-work.integration.test.js`.

`checkAutoOrdering` opens a purchase need from CRM for an item of the park that has an active automatic rule and is at its minimum. It orders nothing, asks for no approval and writes to nobody. An open need is not doubled, one that a person closed is not opened again for 7 days, see `docs/specs/suppliers.md`. A lock per item keeps a second instance from adding another one. Tests: `tests/integration/low-stock-needs.integration.test.js`.

`checkDailyCards` posts the shared cards of the day into the one chat chosen in its settings: the morning summary from 9:00 Kyiv time and the handover of the shift from 30 minutes before the park closes. One row of `chat_daily_cards` per kind and day keeps a restart, a second instance or another chat from getting a second one. A rule switched on after today's hour starts with the next one. Both rules, `chat_daily_summary` and `chat_daily_handover`, are off after the migration. Tests: `tests/chat-daily-cards.test.js`, `tests/integration/chat-daily-cards.integration.test.js`.

`checkChatMentionLadder` follows up unread chat mentions: it claims due rows of `chat_mentions` by moving `ladder_step` on with `FOR UPDATE SKIP LOCKED`, then repeats the push (0 to 1) or writes to Telegram (1 to 2). The claim comes before the send, so a restart or a second instance never doubles a step. Both intervals are the `chat_mention_ladder` setting; a step found more than 24 hours late is closed silently.

`checkTaskOverdueSignals` tells the assignee 60, 30 and 10 minutes before a task deadline, and the person on shift once the task is late: at the deadline for work before an event, after 120 working minutes for the rest. A late task of the administrator goes to the manager. Each (task, deadline, person, kind, channel) is claimed in `task_overdue_signals` before sending and the task is re-checked as open. `MODE` in `config/taskOverdueSignals.js` is `off`, `log` (the shipped value: the journal is written and nobody is messaged) or `send`. Coverage: `tests/task-overdue-signals.test.js` and, against real PostgreSQL, `tests/integration/task-outcomes-postgres.integration.test.js`.

`checkTaskReminderSounds` signals an in-CRM reminder: every minute it claims open tasks whose `remind_at` came due in the last 15 minutes and are not snoozed (`remind_at` and `snoozed_until` are zone-less `TIMESTAMP` columns holding UTC clock time, so the query reads them `AT TIME ZONE 'UTC'`, never as Europe/Kyiv), stamps `tasks.sound_reminded_for` so each `remind_at` is signalled once, and sends a `task:reminder` WebSocket event to the owner, which the client turns into the Prism «reminder» sound. It sends no Telegram message and creates no notification row. Coverage: `tests/sound-prism-policy.test.js` and, against real PostgreSQL, `tests/integration/task-reminder-sound.integration.test.js` (My Day isolated job).

`checkEventChats` keeps the event (booking) chat members equal to the staff on the event. Each tick first looks at bookings created or edited in the last 20 minutes, then runs a silent backfill (`BACKFILL_ENABLED`, at most `BACKFILL_MAX_PER_TICK` = 10 bookings per tick, inside the shared `MAX_PER_TICK` budget) over upcoming non-cancelled bookings within `LOOKAHEAD_DAYS` that still lack a chat or staff members; the backfill writes no system notice, message or push, skips archived chats (also a legacy archived channel that owns the event slug without a `linked_entity_key`) and never unarchives them, and sets aside a booking whose sync failed for 30 minutes. It derives staff users from the booking lines through `employee_profiles.staff_id`, and calls `syncBookingChatMembers` (one transaction per event) only when a staff user is in none of the chat members (members added by hand count as present) or a managed member (`chat_channel_members.managed_by = 'event_staff'`) is no longer staff. It never writes to `bookings`. `EVENT_CHAT_ENABLED` in `config/eventChat.js` is the rollback switch. Coverage lives in `tests/event-chat-sync.test.js` and, on the real migrated PostgreSQL schema, `tests/integration/event-chat-backfill.integration.test.js` (modes `my-day` and `event-chat` of `scripts/run-isolated-postgres-tests.js`).

`checkBusinessGeneralChat` keeps one general chat per business whose modules include chat, with every active member of that business (active user, business membership, organization membership, business and organization) as a member. Each tick, per business and in one transaction under an advisory lock, it creates the channel when missing (`linked_entity_type = 'business'`, `linked_entity_key = <context_key>`), adds missing staff and removes only the members it added itself (`chat_channel_members.managed_by = 'business_staff'`); people who joined by hand stay. It writes no message and sends no push or WebSocket event, and it leaves an archived channel archived. `BUSINESS_GENERAL_CHAT_ENABLED` in `config/businessGeneralChat.js` is the rollback switch: false stops the sync and hides the chats from every chat read path (`services/parkChatAccess.js`) without deleting the channel, messages or members. Coverage lives in `tests/business-general-chat.test.js` and `tests/integration/business-general-chat.test.js`.

`checkBirthdayCalls` does nothing until the owner turns the birthday calls on (`settings.birthday_calls_enabled`). From 09:00 Europe/Kyiv it records the children whose time to be called has come and creates at most one task a day (`source_type = 'birthday_calls'`, `source_id = <date>`, checked across every status under a transaction advisory lock) for the manager on shift, or the administrator when there is no manager. An unfinished task of an earlier day is archived, because its calls are already in today's queue. The task goes through the usual task notification; no customer is ever messaged. Coverage: `tests/integration/birthday-calls.integration.test.js`.

`checkAttendanceReviewTasks` performs an immediate startup catch-up and then
runs every minute. Before 08:30 Europe/Kyiv it returns without scheduler
tracking. After the cutoff, `services/attendanceReviewTasks.js` targets the
previous full Kyiv calendar day, takes a transaction-scoped advisory lock, and
checks `attendance_daily_review:<reportDate>:<ownerUserId>` ownership through
the task `source_type`/`source_id` fields across every status, including
completed tasks. It creates one private routine task per active director or
art-director account, including roles from `extra_roles`; director reports use
the company scope, while art-director reports are restricted to the
`animators`/`creative` staff departments. Task creation disables both legacy
notifications and Hermes notification outbox delivery, so the employee list is
not sent to Telegram. Direct behavior coverage lives in
`tests/attendance-review-tasks.test.js`.

`checkBookingPushReminders` intentionally uses no guard-level dedup so the
60-second interval can evaluate bookings due in the next 30 minutes. Its direct
test covers the in-process same-minute send marker and the missing configured
chat retry path.

`tests/scheduler-notification-jobs-hardening.test.js` covers the high-risk
Telegram/booking notification scheduler pack: `checkAutoDigest`,
`checkAutoReminder`, `checkAutoBackup`, `checkScheduledDeletions`,
`checkCertificateExpiry`, `checkUpcomingBookings`,
`checkSLABreach`, `checkScheduledAnnouncements`, and
`checkCertExpiryReminders`. The pack is self-contained and mocks DB, Telegram,
backup, Kleshnya reminders, Afisha distribution, and event bus publishing. It
does not change scheduler timing or guard-level dedup; `guardScheduler` remains
the dedup owner.

`checkBirthdayTagSync` normally runs at 03:20 Kyiv, but before the
`customer_birthday_tags_backfill_done` settings marker exists it is allowed to
run once on the next scheduler tick after deploy. That first run backfills
existing customer birthday tags and then writes the marker after a clean sync.

## Raw Intervals And Starters

These background jobs are not tracked through `scheduler_executions`.

| Name | Kind | Function | Source | Owner | Interval | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `openclawBridgeStaleMessages` | `setInterval` | `processStaleMessages` | `server.js` | kleshnya | `30000` | Conditional on `OPENCLAW_BRIDGE`; calls `processStaleMessages` with an in-process overlap guard. |
| `cleanupKleshnyaMessages` | `setInterval` | `cleanupKleshnyaMessages` | `server.js` | kleshnya | `30 * 60 * 1000` | Local greeting cache cleanup with an in-process overlap guard. |
| `telegramRetryQueue` | `setInterval` | `processRetryQueue` | `server.js` | telegram | `30000` | Calls `processRetryQueue`. |
| `eventBusProcessOutbox` | `setInterval` | `processOutbox` | `server.js` | event-bus | `5000` | Calls `processOutbox`; fast transactional outbox relay. |
| `marketingPublishScheduled` | `setInterval` | `runMarketingScheduledPublish` | `server.js` | marketing | `5 * 60 * 1000` | Calls `publishScheduled`. |
| `taskLifecycleStartup` | `setTimeout` | `guardedTaskLifecycle` | `server.js` | tasks | `30000` | One startup delay before `guardedTaskLifecycle`. |

Raw intervals need extra care before refactoring because they do not have the
pause/dedup/error accounting from `guardScheduler`.

`openclawBridgeStaleMessages` remains a raw 30-second interval that only starts
when `OPENCLAW_BRIDGE` is enabled. It still calls
`processStaleMessages(generateChatResponse, addChatMessage, getChatHistory,
sendToUsername)` from `server.js`. `processStaleMessages()` now has an
in-process overlap guard and returns structured results for success, overlap
skip, and top-level error paths. The stale fallback still clears
`kleshnya_chat.is_generating`, calls the local fallback generator, saves the
assistant reply, updates `chat_sessions`, and sends the `kleshnya:reply`
WebSocket payload. It still has no durable multi-instance lock and no
`scheduler_executions` pause/error accounting, so multiple app instances may
still race on the same stale rows.

`cleanupKleshnyaMessages` remains a raw 30-minute interval from `server.js`.
It calls `cleanupExpired()` in `services/kleshnya-greeting.js`, which deletes
expired `kleshnya_messages` cache rows. `cleanupExpired()` now has an
in-process overlap guard and returns structured results for success, overlap
skip, and query error paths. It still has no durable multi-instance lock and no
`scheduler_executions` pause/error accounting, but its only runtime mutation is
removing expired local greeting cache rows.

`telegramRetryQueue` remains a raw 30-second retry loop for failed Telegram
notifications. Its queue is in-memory only: queued retries are lost on process
restart and are not shared across app instances. `processRetryQueue()` now has
an in-process overlap guard, so a second tick in the same Node.js process skips
while the first retry pass is still running. It still has no durable
multi-instance lock and no `scheduler_executions` pause/error accounting.

`eventBusProcessOutbox` remains a raw 5-second relay, but its duplicate
protection lives inside `services/eventBus.js`: `processOutbox()` opens a
transaction, claims unpublished rows with `FOR UPDATE SKIP LOCKED`, ignores
rows at `publish_attempts >= 5`, inserts into `event_queue` with
`ON CONFLICT (idempotency_key) DO NOTHING`, and marks claimed rows as published.
Rule processing is scheduled only after a successful `COMMIT`, so downstream
side effects are not started for a relay transaction that rolls back or fails
to commit. It still has no `scheduler_executions` pause/error accounting.

`marketingPublishScheduled` remains a raw 5-minute interval. It calls a
scheduler-facing wrapper in `lib/marketing-agent.js` with an in-process overlap
guard and `finally` reset. The wrapper does not add durable multi-instance
locking and does not write `scheduler_executions` pause/error accounting.

`marketingWeeklyPlan` was switched off by the owner's decision of 2026-12-25: it
created ten draft posts every Wednesday that nobody used. The server no longer
starts it. `runMarketingWeeklyPlanScheduler` stays in `lib/marketing-agent.js`,
and the manual "generate weekly plan" action still works.

`dashboardAlertBroadcaster` was removed in the dashboard audit (D-33): every alert
source it could broadcast globally was already hard-coded empty for privacy, so it only
ever emitted an empty list. The alert bell reads `GET /api/dashboard/alerts` per user.

`taskLifecycleStartup` remains a raw startup `setTimeout` after 30 seconds, but
it calls the same `guardedTaskLifecycle` runner as the minute interval. The
guarded `runTaskLifecycle` job is deduplicated daily in `scheduler_executions`.
The lifecycle runner updates `tasks.health_score` only when the calculated score
changes and runs the strict cancelled-booking machine auto-archive policy. That
archive path uses a transaction-scoped advisory lock, repeats the safety
predicates in the `UPDATE`, writes canonical task history, and does not delete
or mark tasks done. Generic score-zero archive remains report-only.

## Test Anchors

The manifest records test files where direct coverage exists:

- `tests/checkbox-webhook-reconciliation.test.js`
- `tests/event-queue.test.js`
- `tests/customer-birthday-tags.test.js`
- `tests/reply-escalation.test.js`
- `tests/scheduled-chat-dispatch.test.js`
- `tests/booking-push-reminders.test.js`
- `tests/scheduler-guard-contract.test.js`
- `tests/event-bus-outbox-hardening.test.js`
- `tests/telegram-retry-queue-hardening.test.js`
- `tests/scheduler-notification-jobs-hardening.test.js`
- `tests/marketing-scheduler-hardening.test.js`
- `tests/dashboard-alert-broadcaster-hardening.test.js`
- `tests/task-lifecycle-scheduler-hardening.test.js`
- `tests/integration/booking-task-rules-postgres.integration.test.js`
- `tests/afisha-announcement-delivery.test.js`
- `tests/scheduler-static-jobs-behavior.test.js`
- `tests/integration/recurring-task-recovery.integration.test.js`
- `tests/telegram-callbacks.test.js`
- `tests/graduation-ops-automation.test.js`
- `tests/hr-attendance-document-automation.test.js`
- `tests/attendance-review-tasks.test.js`
- `tests/training.test.js`
- `tests/guardian-ops.test.js`
- `tests/guardian-convergence.test.js`
- `tests/chat-mention-ladder.test.js`
- `tests/integration/chat-mention-ladder.integration.test.js`

`tests/event-queue.test.js` is a live API suite and requires the configured app
credentials/env described in `README.md`; it is not part of the self-contained
`npm test` baseline.

`tests/scheduler-static-jobs-behavior.test.js` closes direct behavior coverage
for the legacy scheduler exports that can be called without changing runtime
shape. It covers time-gated no-op behavior, duplicate in-process ticks,
database-backed idempotency keys, failure-as-failed announcement recording, and
DB/WebSocket/Telegram side effects only after eligibility checks pass.

`tests/integration/hr-scheduler-jobs.integration.test.js` closes disposable
PostgreSQL behavior coverage for `checkHrAutoClose` and `checkHrNoShow`:
empty windows, eligible mutations, duplicate tick suppression, row-lock
blocking, overlapping tick skips, failure rollback, and terminal compensation
snapshot idempotency. Since the owner block RED-SCHEDULE-ABSENCE (2026-12-11)
`checkHrNoShow` runs every minute and writes no attendance rows: «не вийшов» is
computed by `js/hr-attendance-rule.js` (planned start + 5 min, Europe/Kyiv), the job
only sends the Telegram notice «Не відмітились на роботі» once per overdue shift
(marker `last_hr_no_show_notice` in `settings`); the suite also compares the SQL
form of the rule (`services/hrAttendanceRuleSql.js`) with the JS rule.

`tests/scheduler-static-jobs-behavior.test.js` also covers the extracted
`syncAgentActivities` scheduler wrapper with mocked parser/filesystem/database
boundaries: empty scans, successful syncs, repeated windows, overlap skips,
parse/DB failure propagation to `guardScheduler`, and finally cleanup.

Add direct tests before changing timing, idempotency, retry behavior, or
notification targets.

## Static-Only Coverage Debt

`STATIC_ONLY_SCHEDULER_JOBS` is intentionally empty. Every guarded scheduler job
and raw interval/starter in `config/schedulerSurface.js` has at least one direct
behavior test anchor.

If a future scheduler job is added without direct behavior tests, it must appear
here with a concrete blocker so the production risk remains visible.

## Done Marker

This pack is considered done when all of these remain true:

- `npm run check:scheduler-surface` passes.
- `npm test` includes `npm run check:scheduler-surface`.
- Every `guardScheduler` job in `server.js` exists in `config/schedulerSurface.js`.
- Every raw `server.js` interval/starter is listed here and in
  `config/schedulerSurface.js`.
- Any future scheduler behavior change has a direct test or an explicit
  cleanup-register note explaining the remaining gap.

## Catalog Images Are On Demand

The former nightly stale catalog image refresh is retired by owner decision.
Catalog image generation starts only through an explicit authenticated manual
request in `routes/catalogs.js`; polling and apply remain separate operations.
No periodic catalog image job, provider catch-up, or regeneration on image age
is registered. Existing images and historical settings/scheduler records are
retained. See `docs/CATALOG_IMAGE_GENERATION.md`.

## Location rounds inside checkRecurringTasks

`checkRecurringTasks` also creates the daily location round (`services/locationRounds.js`), sends its reminders
(`services/locationRoundReminders.js`) and the repair reports (`services/repairReports.js`). The round rule and both reports are
off until somebody enables them on `/round-settings`. A reminder is claimed in `task_kpi_reminders` and a report in
`repair_report_deliveries` before sending, so a restart or a second worker never repeats a message.

While `TEAM_ACCESS` in `config/locationRounds.js` is false, all of it belongs to one tester: tasks are private to that person and
every message goes only to the closed chat stored in `location_round_settings.test_channel_id`. Without the tester or the chat
nothing is created or sent. Coverage: `tests/integration/location-rounds.integration.test.js`.
