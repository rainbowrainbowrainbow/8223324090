# Kleshnya retirement plan

Status: audit + plan only. No code was changed in this branch.
Source ref: `origin/codex/eventgenix-production` @ `bbc8e959d` (package 0.85.78).
Date: 2026-12-09.

## Коротко для власника (Ukrainian)

Клешня — це не лише чат-персонаж. Файл `services/kleshnya.js` фактично є **рушієм задач** усієї CRM:
через нього створюються задачі (`createTask` викликають ~20 модулів: бронювання, HR, Hermes, Telegram,
таск-автоматизація, Таємний Санта тощо), змінюється статус, пишуться логи, йдуть Telegram-кнопки задач і
сповіщення. Тому «просто видалити Клешню» зламає задачі.

Пропозиція:
1. Перенести бізнес-частину (задачі, нагадування, Telegram-дії) у нейтральний модуль `services/taskEngine.js`
   без зміни поведінки — Клешня зникає з імен, але все працює як раніше.
2. Завести один нейтральний «слот помічника» (`services/assistantSlot.js`): усі місця, де бізнес-код
   кличе AI-агента (відповідь у чаті на @згадку, вебхук зовнішнього агента), ідуть тільки через нього.
   Поки агента немає — слот повертає «помічник вимкнений». Новий агент підключається одним файлом.
3. Видаляти персонаж (віджет, сторінку `/kleshnya`, API `/api/kleshnya`, OpenClaw-міст) малими PR.
4. Таблиці історії (`kleshnya_chat`, `kleshnya_messages`, `kleshnya_media`) не чіпати, доки ви не вирішите.

Важлива знахідка: **нагадування по задачах у продакшені зараз не працюють**. Запит
`getTasksNeedingReminders` падає з помилкою `ORDER BY "deadline" is ambiguous`, помилка
ковтається, і функція повертає порожній список. Тобто люди нагадувань не отримують давно.

Рішення, потрібні від вас — див. розділ «Open questions» внизу (Q1–Q7).

## 1. Inventory

### 1.1 Kleshnya-owned files

| File | Lines | What it is |
|---|---|---|
| `services/kleshnya.js` | 1036 | **Task engine** (create/status/log/escalate/remind, Telegram task buttons, owner digest) + points |
| `services/kleshnya-chat.js` | 1601 | AI chat persona: `generateChatResponse`, `SKILLS`, `AI_ENABLED` |
| `services/kleshnya-greeting.js` | 347 | Daily greeting cache, chat history (`kleshnya_messages`, `kleshnya_chat`), `cleanupExpired` |
| `services/kleshnya-bridge.js` | 302 | OpenClaw bridge: pending messages, webhook, stale-message fallback. On only if `KLESHNYA_WEBHOOK_SECRET` set |
| `routes/kleshnya.js` | 704 | `/api/kleshnya/*`: sessions, messages, greeting, chat, media, skills, generate-image, bridge endpoints (`/pending-messages`, `/sync-chat`, `/webhook`) |
| `js/kleshnya-widget.js` | 89 | Already a "legacy bridge" that hides the old widget and forwards to the CRM assistant rail |
| `css/kleshnya-widget.css` | 461 | Old floating terminal widget styles |
| `db/migrations/005_kleshnya_chat_v2.sql` | 67 | Chat sessions / chat v2 schema |
| `tests/kleshnya.test.js`, `kleshnya-cleanup-hardening`, `kleshnya-notification-outbox`, `kleshnya-telegram-task-actions` | 1367 | Tests; the last two test **task engine** behaviour, not the persona |

Tables: `kleshnya_chat`, `kleshnya_messages`, `kleshnya_media` (plus chat-session tables from 005).
Read/written by `routes/kleshnya.js`, `services/kleshnya-greeting.js`, `services/kleshnya-bridge.js`,
`routes/support.js`, `services/ai-config.js`, `services/scheduler.js` (streak job reads `kleshnya_chat`), `server.js`
(startup `DELETE FROM kleshnya_messages WHERE scope='daily_greeting'`).

### 1.2 Other references (`git grep -il kleshnya` = 220 files)

About 110 are docs/archive/workstream reports and ~50 are tests; they need no action beyond the final doc sweep.
Code references that matter:

**Callers of the task engine (`require('./kleshnya')` / `getKleshnya()`):**
`routes/tasks.js` (create, status, log, delete), `routes/telegram.js` (actor check, acknowledge, status),
`routes/hermes.js`, `routes/afisha.js`, `routes/catalogs.js`, `routes/graduation.js`, `routes/leads.js`,
`routes/notes.js`, `routes/reports.js`, `routes/svitlana.js`, `services/scheduler.js` (reminders, pinata tasks,
work-day triggers, monthly reset), `services/bot.js` (status, points), `services/eventBus.js`,
`services/hrOnboarding.js`, `services/attendanceReviewTasks.js`, `services/banquetMenuTaskSync.js`,
`services/bookingAutomation.js`, `services/bookingDayTaskRuns.js`, `services/bookingTaskRuleWorker.js`,
`services/recurringTaskWorker.js`, `services/secretSanta.js`, `services/staffSubstitutionOperationalWork.js`,
`services/taskAiDraftCommit.js`, `services/taskAiDraftBundleCommit.js`, `services/telegramCrmTasks.js`,
`services/omniLeadAssistant.js`, `services/kleshnya-chat.js` (skills).

**Callers of the persona:** `services/chat-bot.js` (answers `@openclaw/@kleshnya/@помічник/@бот` in chat
channels via `generateChatResponse`), `server.js` (bridge fallback interval, greeting cleanup interval,
startup greeting delete, `/kleshnya` → `/chat` redirect, `/api/kleshnya` mount), `routes/chat.js`
(`POST /api/chat/kleshnya` → external `KLESHNYA_BRIDGE_URL`), `services/websocketEventAccess.js`
(`kleshnya:thinking|reply|media` events).

**Points:** `routes/points.js` (`getUserPoints`, `getAllPoints`), `services/bot.js` (`/points` command).

**Config / registries:**
- `config/permissionRegistry.js:242` — `/chat` page has alias `/kleshnya` and api consumer `routes/kleshnya.js`.
- `js/auth.js:105,1692` — `kleshnya` in safe static route lists; `js/api.js:666–698` — `kleshnya` in role page lists (`PAGE_ACCESS`-style).
- `config/schedulerSurface.js:107–108` — `openclawBridgeStaleMessages`, `cleanupKleshnyaMessages` (owner `kleshnya`).
- `config/authBoundary.js:19,254–271` — `kleshnyaBridge` integration contract for the three unauthenticated bridge endpoints.
- `config/serviceWorkerPolicy.js:42`, `sw.js:67,209` — `/api/kleshnya` network-only.
- `config/staticSurface.js`, `config/cssSurface.js`, `config/dbStartupSurface.js` — file/table ownership lists.
- `services/legacyBusinessSurface.js:32` — `kleshnya` legacy surface (`kleshnya_not_migrated`), `services/businessModuleRegistry.js:14`.
- `routes/agents.js:88` — `kleshnya` as a valid commit/agent tag (dev-intelligence, not runtime agent).

**Frontend:** `index.html:37,305–366,2342` (widget markup + CSS/JS tags), `js/timeline.js:871–1000`
(old widget logic, already skipped when `CrmAssistantRail` exists), `js/api.js:5324–5430`
(`apiGetKleshnyaGreeting`, `apiSendKleshnyaMessage`), `js/components/sidebar.js:1502`, `js/search.js:90`,
`js/settings.js:942`, `js/chat-settings-page.js:234`, `js/agents-panel.js:10`, `js/center-page.js:572`,
`js/assistant-rail.js:47`, `js/timeline-visibility.js:59`, `chat.html:415`, CSS mentions in `base`, `layout`,
`timeline`, `dark-mode`, `catalog`, `decision-screen`, `assistant-rail-*`; `landing/index.html` (marketing copy).

**Data values:** `'kleshnya'` is stored as `tasks.created_by` / `task_logs.actor` for system-created tasks
(`services/scheduler.js:793,823`), and `routes/tasks.js:1233–1253` + `scheduler.js:921` treat it as a
system actor. This is persisted data and must stay recognised.

Note: the current CRM assistant (`js/assistant-rail.js`) already talks to `/api/crm-assistant/*`, not to
`/api/kleshnya`. The old widget is already hidden by `js/kleshnya-widget.js` when the rail is present.

## 2. Classification

### (a) Agent persona / chat / widget — removable

| Item | Live in production? |
|---|---|
| `services/kleshnya-chat.js` (`generateChatResponse`, skills) | Yes when an AI key is set; reached via `/api/kleshnya/chat`, chat-bot @mentions, bridge fallback |
| `services/kleshnya-greeting.js` greeting + history | Yes: `/api/kleshnya/greeting`, 30-min cleanup interval, startup delete |
| `services/kleshnya-bridge.js` (OpenClaw) | Only if `KLESHNYA_WEBHOOK_SECRET` is set (check Railway env, Q5) |
| `routes/kleshnya.js` (all 19 endpoints) | Mounted; gated by `requireLegacyBusinessSurface('kleshnya')` + JWT; bridge endpoints by secret |
| `POST /api/chat/kleshnya` (`routes/chat.js:2375`) | Only if `KLESHNYA_BRIDGE_URL` is set |
| `services/chat-bot.js` @mention replies | Yes (default channels), uses persona chat |
| Widget: `index.html` markup, `css/kleshnya-widget.css`, `js/kleshnya-widget.js`, `js/timeline.js` widget block, `js/api.js` kleshnya fns | Loaded on every index page; visually hidden by the rail bridge |
| `/kleshnya` page alias + redirect, sidebar/search/settings labels | Yes (redirect to `/chat`) |
| WebSocket `kleshnya:*` events | Yes, emitted by routes/kleshnya |

### (b) Business functions that run through Kleshnya

| Function | Where | Live? | Notes |
|---|---|---|---|
| `createTask` | `services/kleshnya.js:167`, ~25 callers | **Yes, critical** | Also emits Hermes notification outbox (`emitTaskCreatedHermesOutbox`, l.93–102, 271–281) and personal Telegram notice when Hermes does not own delivery |
| `updateTaskStatus`, `checkDependencies`, `logTaskAction` | `routes/tasks.js`, `routes/telegram.js`, `services/bot.js` | **Yes** | Status changes from UI, Telegram buttons, bot |
| Telegram task actions: `getTaskInlineButtons`, `acknowledgeTask`, `isTelegramTaskActorAllowed` | `routes/telegram.js:232,660–707` | **Yes** (if Telegram bot webhook is set) | Tested by `tests/kleshnya-telegram-task-actions.test.js` |
| Notification outbox hook | `createTask` → Hermes outbox | **Yes** | Tested by `tests/kleshnya-notification-outbox.test.js` |
| Task reminders: `processReminders` → `getTasksNeedingReminders`, `sendReminder`, `escalateTask` | scheduler `checkTaskReminders` every 60 s (`server.js`, dedup 5min) | **Scheduled, but broken** | `SELECT tasks.*, COALESCE(...) AS deadline ... ORDER BY deadline` — `deadline` matches both `tasks.deadline` and the alias, Postgres raises "ambiguous"; the catch returns `[]`, so no reminders or escalations are sent |
| `registerTelegramChatId` | Telegram onboarding | Yes | |
| Scheduler-created tasks with `created_by: 'kleshnya'` (pinata print etc.) | `services/scheduler.js:769–823` | Yes | Actor string only |
| Gamification points: `evaluateAndAwardPoints`, `awardPoints` (l.487–564), `getUserPoints`, `getAllPoints`, `resetMonthlyPoints` | `updateTaskStatus`, `routes/points.js`, `services/bot.js`, scheduler | **Effectively off** | `services/parkProfileModules.js:9` sets `gamification: 'disabled-for-park'`: `awardPoints` returns early, `checkMonthlyPointsReset` and `checkStreakUpdates` are not registered. Reads (`/api/points`, bot `/points`) still serve old totals |

### (c) Dead or near-dead code

- `js/timeline.js:871–1000` old widget (`initKleshnyaWidget` returns early whenever the rail or legacy bridge is present).
- `index.html:305–366` widget markup and `css/kleshnya-widget.css` (always hidden).
- `js/api.js` `apiGetKleshnyaGreeting` / `apiSendKleshnyaMessage` (only callers are the dead `js/timeline.js` widget block).
- `getOverdueTasks`, `buildOwnerTaskDigestText` in `services/kleshnya.js`: exported, no non-test callers.
- Points writes (`awardPoints` path) while gamification is `disabled-for-park`.
- `checkStreakUpdates` reading `kleshnya_chat` (not registered while gamification is disabled).
- OpenClaw bridge + `routes/chat.js` bridge proxy if the env vars are absent in production (Q5).
- `routes/agents.js` `kleshnya` tag — historical dev-intelligence label, harmless; keep for old log rows.

## 3. Target design: one assistant slot

Two separate moves, so the business code never names an agent again:

**3.1 Neutral task engine.** Move the group-(b) functions from `services/kleshnya.js` to
`services/taskEngine.js` with the same signatures. `services/kleshnya.js` becomes a one-line re-export shim
for one release so lazy `require('./kleshnya')` callers keep working, then callers switch and the shim goes.
The string `'kleshnya'` stays accepted as a legacy system actor (export `SYSTEM_TASK_ACTORS` from the engine;
new rows use `'system'`).

**3.2 Assistant slot.** New `services/assistantSlot.js`, the only module business code may call for agent
behaviour:

```js
// services/assistantSlot.js
// provider = null  -> assistant disabled; every call is a safe no-op.
register(provider)             // called once at startup by the active agent adapter
isEnabled()                    // false when no provider
reply({ text, username, history, channel })   // -> { text, media? } | null
onTaskEvent(event)             // optional: task created/overdue/escalated (fire-and-forget)
inboundWebhook(req)            // optional: external-agent webhook, provider verifies its own secret
```

- `services/chat-bot.js` calls `assistantSlot.reply()` instead of `kleshnya-chat.generateChatResponse`.
  With no provider it does not answer @mentions (or answers a fixed "помічник вимкнений" line — Q6).
- The task engine may call `assistantSlot.onTaskEvent()` after commit (fire-and-forget), never inside a
  transaction and never for delivery; delivery stays with Hermes outbox / Telegram.
- One mount point `/api/assistant/webhook` (only if a provider declares it) replaces `/api/kleshnya/webhook`
  and the `kleshnyaBridge` auth-boundary contract.
- `/api/crm-assistant` (the current rail) is a candidate first provider; deciding that is out of scope here.
- Provider adapters live in `services/assistants/<name>.js`; a future agent = one adapter file + one
  `register()` line + its env vars.

## 4. Staged removal (small PRs)

Every stage: no DB drop, CI green, `config/*Surface.js` registries updated in the same PR so the contract
tests stay meaningful.

| # | PR | Content | Risk | Rollback |
|---|---|---|---|---|
| 0 | Fix reminders query | Qualify `ORDER BY` in `getTasksNeedingReminders` (e.g. alias the computed column `reminder_deadline` and order by it). Add a Postgres test. **Turns reminders back on → staff will suddenly get Telegram reminders/escalations.** | **Red-ish** (production behaviour change, Q1) | Revert PR |
| 1 | Task engine extraction | `services/taskEngine.js` + `services/kleshnya.js` re-export shim; rename `tests/kleshnya-telegram-task-actions` / `-notification-outbox` to task-engine names. Pure move | Green | Revert PR (shim means callers untouched) |
| 2 | Switch callers | All ~25 callers `require('./taskEngine')`; `SYSTEM_TASK_ACTORS` constant replaces hard-coded `'kleshnya'` lists in `routes/tasks.js`, `scheduler.js`; new scheduler tasks use `created_by: 'system'` | Yellow (touches many files, same behaviour) | Revert PR |
| 3 | Assistant slot | Add `services/assistantSlot.js` (null provider); `chat-bot.js` uses it; temporary `services/assistants/kleshnya.js` adapter wraps `kleshnya-chat` so behaviour is unchanged | Green | Revert PR |
| 4 | Remove dead widget | `index.html` markup + CSS/JS tags, `css/kleshnya-widget.css`, `js/kleshnya-widget.js` (keep `KleshnyaWidget` alias in rail if any page still calls it), `js/timeline.js` widget block, `js/api.js` kleshnya fns, `config/staticSurface.js`/`cssSurface.js`, `sw.js` cache list, version bump | Yellow (UI, SW cache) | Revert PR + bump SW version |
| 5 | Unplug persona | Drop the adapter → slot has no provider; remove `kleshnya-chat.js`, `kleshnya-greeting.js` greeting part, `routes/kleshnya.js` chat/session/media/skills/generate-image endpoints; `server.js` greeting cleanup + startup delete; websocket `kleshnya:*` events; `routes/chat.js` `/kleshnya` proxy | **Red** (scheduler + production settings + API removal) | Revert PR; tables untouched so history returns |
| 6 | Remove OpenClaw bridge | `kleshnya-bridge.js`, bridge endpoints, `openclawBridgeStaleMessages` scheduler, `authBoundary` `kleshnyaBridge` contract; unset `KLESHNYA_WEBHOOK_SECRET`/`KLESHNYA_BRIDGE_*` on Railway (owner) | **Red** (auth boundary, scheduler, env) | Revert PR + restore env |
| 7 | Permissions & page keys | Remove `/kleshnya` alias and `routes/kleshnya.js` consumer from `permissionRegistry`, `kleshnya` from `js/auth.js`, `js/api.js` role lists, `legacyBusinessSurface`, `businessModuleRegistry`, sidebar/search/settings labels; keep `/kleshnya` → `/chat` redirect one more release | **Red** (`PAGE_ACCESS` / permission registry) | Revert PR; stored per-user page grants untouched |
| 8 | Points decision | Per Q3: either move points to `services/points.js` (keep reads), or remove writes + `/api/points` + bot `/points` | Red if routes/permissions removed | Revert PR |
| 9 | Data | Per Q4: export `kleshnya_chat`, `kleshnya_messages`, `kleshnya_media` (+005 tables) to backup, then a migration drops them | **Red** (DB drop, irreversible) | Restore from the export; drop only after a full backup |
| 10 | Docs sweep | `CLAUDE.md`, `PROJECT_PASSPORT`, surface docs, landing copy (Q7) | Green | Revert |

Stages 4, 5, 6 can go in parallel once 3 is merged; 7 after 5 and 6; 9 last.

## 5. Red items under AGENTS.md (need separate owner approval)

- **Permissions / `PAGE_ACCESS`:** `config/permissionRegistry.js` `/kleshnya` alias + api consumer;
  `js/auth.js` and `js/api.js` page-key lists; `legacyBusinessSurface` / `businessModuleRegistry` entries (stage 7).
- **Auth boundary:** removing the `kleshnyaBridge` unauthenticated-endpoint contract (stage 6).
- **Schedulers:** `cleanupKleshnyaMessages`, `openclawBridgeStaleMessages`, startup greeting delete (stages 5–6);
  re-enabling real reminders/escalations via the query fix (stage 0); monthly points reset (stage 8).
- **Production settings:** Railway env `KLESHNYA_WEBHOOK_SECRET`, `KLESHNYA_BRIDGE_URL`, `KLESHNYA_BRIDGE_TOKEN`
  (owner removes; we never deploy).
- **DB drops:** `kleshnya_chat`, `kleshnya_messages`, `kleshnya_media`, 005 chat-session tables, and
  `user_points` / `point_transactions` if points are dropped (stages 8–9).

## 6. Open questions for the owner

- **Q1. Reminders.** Task reminders/escalations have not been sent for a long time (query bug). Do you want
  them back (staff will start getting Telegram reminders 60/30/10 min before deadline and escalations to the
  director), or should the reminder job be removed?
- **Q2. Telegram task actions.** Do people still press the task buttons in Telegram (accept / done / reschedule)?
  If yes they move to the task engine unchanged.
- **Q3. Gamification points.** Already switched off for the park (no new points). Keep the old totals readable
  (`/api/points`, bot `/points`), or remove points completely including the tables?
- **Q4. Kleshnya chat history.** Keep `kleshnya_chat` / `kleshnya_messages` / `kleshnya_media` read-only,
  export to a file and drop, or drop without export?
- **Q5. OpenClaw bridge.** Are `KLESHNYA_WEBHOOK_SECRET` / `KLESHNYA_BRIDGE_URL` set on Railway now? If not,
  stage 6 is pure dead-code removal.
- **Q6. Chat @mentions.** Until the new agent exists, should `@помічник` in chat stay silent or reply
  "помічник тимчасово вимкнений"?
- **Q7. Landing and marketing.** `landing/index.html` sells "AI-координатор Клешня". Rewrite to a neutral
  "AI-помічник" now, or wait for the new agent's name?
- **Q8. Current CRM assistant rail** (`/api/crm-assistant`): should it become the first provider of the assistant
  slot, or stay separate?

## 7. Owner decisions (2026-12-09) and follow-up findings

Owner answers: Q1 reminders "do it, carefully"; Q2 Telegram task buttons now go through the Second Brain bot,
legacy ones may be a duplicate; Q3 delete points; Q4 delete Kleshnya chat history; Q5 check Railway and remove
if needed; Q7 keep the landing copy (a new agent is coming soon). Q6 and Q8 unanswered.

Findings after the answers:

- **Reminders already have a newer owner.** `services/taskWatchdog.js` (quiet hours 20:00–09:00, cooldown 4 h,
  max 2 self-reminders and 1 escalation per task per day, max 10 notifications per owner per day) is exposed to
  Hermes / Second Brain via `GET /api/hermes/task-watchdog/preview` and `POST /api/hermes/task-watchdog/callback-dry-run`.
  `services/notificationOutbox.js` already reserves `task_reminder_due` and `task_overdue` event types.
  Reviving the legacy `checkTaskReminders` (60/30/10 min, escalation every 2 h, director at level 3, no quiet
  hours, legacy inline buttons) would duplicate that path and could flood staff. Recommended: do **not** revive it;
  remove `checkTaskReminders`, `processReminders`, `sendReminder`, `escalateTask` with the persona, and route any
  missing reminder types through the watchdog/outbox. Needs owner confirmation (Red: scheduler).
- **Legacy Telegram task buttons are a duplicate.** `services/telegramCrmTasks.js` + `routes/telegram-crm.js`
  (Second Brain) complete/reassign/reschedule/cancel via `services/taskExecution.js`. The legacy
  `task_ack|task_confirm|task_done|task_reschedule` callbacks in `routes/telegram.js` use
  `kleshnya.updateTaskStatus`/`acknowledgeTask`. Recommended: stop attaching legacy buttons, keep the callback
  handlers one release (old messages), then remove.
- **Railway (production, read names only):** `KLESHNYA_WEBHOOK_SECRET` and `KLESHNYA_BRIDGE_CHAT_ID` are set,
  so the OpenClaw bridge and its 30 s stale-message fallback are **live**. `KLESHNYA_BRIDGE_URL` is not set, so
  `POST /api/chat/kleshnya` is dead. Removing a variable makes Railway redeploy the service, so the variables
  are removed only after the bridge-removal PR is released, as a separate owner-approved step.

## 8. Execution status (2026-12-10)

Owner decisions: remove the old reminders; Kleshnya is unused, keep only what the system really uses;
Telegram buttons left to Claude's judgement; permission to remove Kleshnya; remove Railway variables if
redundant, around 17:00.

| Branch | Content | Base |
|---|---|---|
| `claude/kleshnya-1-task-engine` | `services/taskEngine.js` (moved from `kleshnya.js`, alias kept one release); legacy reminders/escalations and `checkTaskReminders` removed | production tip |
| `claude/kleshnya-2-remove-points` | Points code, `/api/points`, bot `/points` `/rating`, `checkMonthlyPointsReset` removed | branch 1 |
| `claude/kleshnya-3-remove-persona` | `services/assistantSlot.js`; persona chat/greeting/bridge, `/api/kleshnya`, `/api/chat/kleshnya`, widget, bridge and greeting intervals removed | branch 2 |
| `claude/kleshnya-4-drop-tables` | Migration 461: drop `kleshnya_media`, `kleshnya_chat`, `kleshnya_messages`, `chat_sessions`; retention row removed; status component hidden | branch 3 |

Decisions taken during execution:

- **Legacy Telegram task buttons kept.** They act through the task engine with actor checks and canonical
  task history, and only appear when Hermes does not own delivery. Removing them gives no benefit and could leave
  a person without any Telegram action. Revisit once Second Brain covers every staff member.
- **`/kleshnya` page alias kept** in the permission registry, `js/auth.js` and `sw.js`. Stored per-user
  page allow/deny lists contain `/kleshnya`; the alias maps them to `/chat`. Removing it would silently drop a
  deny entry and grant chat access. The URL keeps redirecting to `/chat`.
- **`user_points` / `point_transactions` tables kept.** The profile (`routes/auth.js`) and the gamification
  module still read them ("keep what is used").
- **Timeline visibility block `assistantWidget` kept** (protected timeline settings surface); it now matches
  no element.
- Dead CSS selectors for `.kleshnya-widget` in `base/layout/catalog/timeline.css` are left for a CSS cleanup pass.
- Railway: `KLESHNYA_WEBHOOK_SECRET` and `KLESHNYA_BRIDGE_CHAT_ID` scheduled for deletion at 17:00 Kyiv
  (deletion triggers a redeploy of the current release, which then disables the bridge).

## 9. Release status (2026-12-11)

- **Branches 1–3 shipped** together as `0.85.85` "Прибрано Клешню" (production `c6af19b59`, 2026-12-10,
  owner block `EG-20261210T153521Z-6f28a89a`). The candidate was rebuilt on the audit release `0.85.84`; the audit
  had moved the root shell scripts into a lazy `<template>`, so the widget script was dropped there too and the
  module counts in `tests/login-shell-module-split.test.js` were lowered by one.
- **Railway**: `KLESHNYA_WEBHOOK_SECRET` and `KLESHNYA_BRIDGE_CHAT_ID` were deleted on 2026-12-10 16:15 Kyiv.
  Railway did not redeploy; the variables left the running service with the `0.85.85` deploy.
- **Branch 4 rebuilt** as `claude/kleshnya-4-drop-tables-v2` on production `0.85.88`. It also removes the
  one-release `services/kleshnya.js` alias, which no caller uses after `0.85.85`.

### Before releasing branch 4

The owner decided to release it a few days after 1–3 have run on the site.

1. **Red approval.** Migration 461 drops tables with data (`DROP TABLE`), so it needs the owner's separate
   `Дозволяю блок …` for that exact block.
2. **Full backup first.** The data cannot be restored from the migration itself. Take and verify a full database
   backup (or a dump of the four tables) right before the release.
3. **Release controller path.** `scripts/production-block-policy.js` classifies any `DROP`/`DELETE FROM` migration as
   `cleanup` (Red) and `prepare` refuses it. A reviewed protected workflow is needed, modelled on
   `freelance-cancel-424`: pin the exact live base and versions known at release time, `qa-scope none`, one
   migration `463_retire_kleshnya_tables.sql` with its SQL hash, `kind: cleanup`. Add it on the release day,
   because the base SHA and versions must be the live ones.
4. **Renumber if needed.** If another migration takes number 461 first, rename the file to the next free number.
