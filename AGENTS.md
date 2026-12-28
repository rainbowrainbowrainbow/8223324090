# Event Genix CRM - Codex Working Rules

These rules are the current repository authority for Codex and other coding agents.
Keep them short and operational. Historical handoffs in `docs/archive/` are evidence,
not authority.

## Project Baseline

- Node.js `22.x`, npm `10.x`, Express, PostgreSQL through raw `pg`, static HTML/CSS/JavaScript.
- Runtime entrypoint: `server.js`.
- Main areas: `routes/`, `services/`, `middleware/`, `db/`, `js/`, and root static pages.
- Canonical package/version source: `package.json`.
- Use English for code, identifiers, commits, and technical documentation. Use Ukrainian for owner-facing progress, warnings, release notes, and final summaries.

## Instruction And Runbook Loading

- Read this file before changing the repository.
- Read `docs/CODEX_PRODUCTION_AUTONOMY.md` before any production release, migration, production data-fix, or live-site QA task.
- Read `DB_MIGRATION_GOVERNANCE.md` before schema or data migration work.
- Read `docs/TIMELINE_PROTECTED_SURFACE.md` before touching protected timeline/booking contracts.
- More specific nested `AGENTS.md` instructions override this file for their directory.

## Autonomy Policy

### Green - continue without confirmation

Green work includes:

- reading code, configuration, tests, logs, production status, and public/live version metadata;
- scoped edits in a clean worktree;
- targeted tests and `npm test`;
- commits on a feature/release branch explicitly placed in scope;
- pushing the task's own work branch (never `codex/eventgenix-production`) to origin to get GitHub CI, right after committing, without asking;
- read-only GitHub CI, Railway status, `/api/version`, and browser QA;
- scoped fixes for failing tests;
- preparation of a release manifest;
- screenshots that contain no secrets or real-customer sensitive data.

For Green work, send at most a short `УВАГА · LOCAL BLOCK` update and continue.
Do not wait for a reply.

### Yellow - one bounded authorization envelope

Yellow work includes:

- push to the production branch;
- additive/idempotent schema or bounded data-fix migrations;
- Railway deploy through the repository release helper;
- creation of disposable QA records;
- exact cleanup of registry-owned records from the approved QA run;
- at most three scoped hotfix release cycles inside the same authorization block.

A Yellow authorization is valid only:

- in the same task;
- for the named branch, production service, action scope, and data boundaries;
- for no longer than six hours;
- for no more than three release attempts.

An explicit request or Goal to ship this task to production authorizes the
ordinary release below. Record the request and its deadline, prepare the
controller manifest, and proceed without asking the owner to repeat approval.
Implementation-only requests and Goals authorize local work by default.

An ordinary release covers the task's code, tests, release metadata, commit,
production push, exact-SHA CI, Railway helper deploy, and read-only live QA. It
uses the fixed production branch and service below. Migrations, data-fixes,
disposable production writes and cleanup need exact bounded approval. Red scope
and protected release workflows require their own exact approval. See the
runbook for binding the owner authorization to the controller manifest.

Role, permission, and authorization changes made in code need no separate owner
approval, in development or in a release (owner decision, 2026-12-28). An
ordinary release may include them. Each such change requires:

- an independent review by an agent that did not write it;
- a stated rollback path;
- a line in the release handoff saying who can now see or do what.

For these changes, this rule supersedes Red wording in other repository docs.
It does not cover other Red items or migrations. Recorded decisions in
`docs/access-decisions/` stay in force: changing one, or deliberately narrowing
access, needs an owner decision. The release controller's protected-path checks
are unchanged and still stop changes to `middleware/auth.js` and `routes/auth.js`.

Once authorization is supplied, continue while all envelope boundaries match.
Managed policy or tool approval may still require platform-level review.

### Red - always require separate explicit approval

Red work includes:

- mutation of real customer, booking, staff, finance, payroll, or operational records;
- broad or unscoped delete/cleanup;
- editing the role, permission or access records of specific real user or staff accounts by any means, including startup code (changing what a role may do in code follows the access rule above);
- authentication of any kind (login, passwords, tokens, account creation or linking, making a route public) or sessions;
- payments, invoices, billing, or payroll, including who holds permissions that can change money or payroll
  (for example `payments.confirm_received`, `hr.payroll.manage`);
- production secrets or environment variables;
- Railway/GitHub project, service, environment, or deployment settings, and
  changes to GitHub workflows;
- force-push, destructive rollback, dropping data, or rewriting shared history;
- changing the protected booking contract or protected-surface manifest.

Stop with an exact blocker before a Red action, even when a Yellow envelope exists.

## Warning Format

When exact owner approval is still needed for a Yellow or Red block, show:

```text
УВАГА · <BLOCK-ID>

Дія: <одне речення>.

Наслідки:
1. <коротко>
2. <коротко>
3. <коротко>
4. <коротко>
5. <коротко>

Межі: <які дані/сервіси дозволені>.
Відкат: <rollback path>.
Потрібний дозвіл: «Дозволяю блок <BLOCK-ID>».
```

Do not fragment one production release into repeated approval questions.
Before executing an already authorized ordinary release, share the target and
scope as a short status update and proceed. Before preparing any Yellow release
block, check the current live/remote refs, parallel release markers, and the
release helper's same-version guard. When the
owner has not pinned an exact version, propose the next free patch and state any
allowed descendant rule in that one block. Keep the approved scope and all
existing drift, expiry, CI, and Red stop conditions intact.

## Before Editing

- Run `git status --short --branch`.
- Inspect relevant diffs and nearby implementation/tests before editing.
- Do not overwrite, revert, stash, delete, or reformat changes you did not make.
- If the main checkout is dirty, use a clean isolated worktree from the correct upstream branch.
- Keep unrelated changes out of the task diff.
- Prefer minimal changes that follow existing project patterns.
- Do not add dependencies or lockfile churn unless explicitly approved and required.

## Runtime And Core Commands

- Canonical runtime: Node `22.x`, npm `10.x`.
- Verify runtime: `npm run check:runtime`.
- Full local baseline for Fast CI: `npm test`.
- First stage of that baseline: `npm run verify`. The remaining stages are `test:sys-mb`, `test:timeline-marketing`, and `test:telegram-crm`.
- Syntax: `npm run check:syntax`.
- Unit tests: `npm run test:unit`.
- UI smoke: `npm run test:ui`.
- Migration governance: `npm run check:migrations`.
- Timeline/booking protected surface: `npm run check:timeline-protected-surface`.
- Focused test: `node --test tests/<file>.test.js`.
- Certificate CI gate: `npm run test:integration:certificates:ci`,
  `npm run test:unit:certificates-legacy`, and
  `npm run test:browser:certificates`; see `docs/CERTIFICATE_CI_GATE.md`.
- If the host runtime is wrong, use:
  `npx -y -p node@22 -p npm@10 -c "<command>"`.

Do not report Node 18 or Node 24 verification as representative.

## Delivery

The normal delivery path is:

`implement -> commit -> push -> exact-SHA CI -> deploy -> live-site QA`

- Every push to a work branch runs only the fast baseline ("Fast CI" in the run title).
  A branch is ready for the release chat when "Fast CI" is green. For migrations, payments,
  access, bookings or browser-heavy changes, also push a head commit whose message contains
  `[full-ci]` (`git commit --allow-empty -m "ci: [full-ci] <topic>"`) and wait for "Full CI".
  Branches with `release` in the name and the production branch always run the full suite.
  "Fast CI" is green with skipped jobs; it is never release evidence.
- Push the release branch and wait for green "Full CI" before preparing a production block. Prepare the block only when CI is green and the production queue is free (live `/api/version` equals the remote production tip and no parallel release is in flight). The production push and deploy still need the owner's block approval.
- The controller runs `npm test` once per attempt; locally run only focused tests before it instead of a duplicate full run.

- For a long unattended EventGenix task explicitly launched with
  `$eventgenix-production-autopilot`, use the Goal and heartbeat templates in
  `docs/templates/`. The skill coordinates existing policy; it grants no new
  production permission.

- If the user explicitly asks to ship to production, use the bounded controller
  and proceed through the authorized stages without repeated confirmation.
- Production-write stages still require a valid Yellow envelope; Red actions are never implied.
- Run focused checks during development. The production controller runs the
  local `npm test` baseline once per attempt before push. Run only additional
  checks required by the change, then require green CI for the exact release SHA.
- Release one candidate at a time. When several work branches are green and
  waiting, prefer one combined release: cherry-pick them onto the fresh
  production tip in one release branch, run its CI, and present one block.
  Otherwise the first branch with green CI on the current tip goes next.
- Before `execute`, confirm the release environment: a git author/committer
  identity is set for the process, and the release helper can resolve Railway
  (set `RELEASE_RAILWAY_BIN` to `railway.exe` when it cannot). A migration
  release cannot use `release-resume`, so each environment failure costs a new
  version bump and a full CI run.
- Diagnose failed CI before deployment.
- Do not claim checks ran when they did not.
- Do not commit, push, create a PR, or deploy unless the current request or active authorization includes that stage.
- Production auto-deploy is disabled; use only the documented manual release helper.

## Production Boundaries

- Canonical production branch: `codex/eventgenix-production`; verify it and live `/api/version` before every release or rollback.
- Production Railway service ID: `8223324090`; verify project/environment/service read-only before upload.
- Never run raw `railway up` from an unlinked worktree.
- Use `npm run release:railway-up` only within an authorized Yellow block.
- Never change Railway/GitHub settings or production secrets without Red approval.
- Follow `docs/CODEX_PRODUCTION_AUTONOMY.md` for CI, deploy, proof, migration, QA, retry, and rollback details.

## Database And Migrations

- Startup is `initDatabase() -> runMigrations(pool) -> initDatabase()`.
- Inspect `db/index.js`, `db/migrations/`, and migration governance before schema work.
- Prefer explicit durable SQL migrations.
- New migrations numbered `162_*.sql` or higher require `MIGRATION_KIND`, `SAFETY`, and `ROLLBACK` headers.
- Destructive/date-scoped migrations need the additional governance headers.
- Additive/idempotent work is Yellow; cleanup, destructive changes, unknown SQL, or real-data mutation is Red.
- Never use startup/bootstrap code to reset existing user passwords.

## Secrets And Live QA

- Load test credentials locally only from
  `%USERPROFILE%\.eventgenix\codex-crm-secrets.ps1` (the current Windows user's home folder) when needed.
- Do not dot-source that file (`. "...codex-crm-secrets.ps1"`): PowerShell's execution policy on the owner's PC blocks it.
  Live-QA Node scripts parse it directly (`path.join(os.homedir(), '.eventgenix', 'codex-crm-secrets.ps1')`);
  for env-only runners, load it process-locally as in `docs/CAKE_DECORATIONS_LIVE_SMOKE_RUNBOOK.md`.
- Never print, commit, copy, screenshot, or persist secret values, database URLs, tokens, passwords, or customer PII.
- If the local secrets file is unavailable, report live QA as blocked.
- Live QA uses test accounts and disposable registered records only.
- Do not create, edit, delete, invoice, charge, message, export, or otherwise mutate real business data without exact Red approval.
- Exact cleanup may target only registry-owned disposable entities from the approved run.

## Protected Booking And Timeline Contract

- `#bookingModal` and `#bookingDetails` are owned by canonical booking modules, primarily `js/booking.js`, with supporting renderers in `js/booking-banquet-detail.js` and `js/booking-package-renderer.js`.
- Timeline code may call `showBookingDetails(...)`; it must not add an alternate booking-details renderer.
- Protected identity/detail fields and sources include:
  `id`, `linkedTo`, `linked_to`, `lineId`, `line_id`, `resourceId`,
  `resource_id`, `date`, `time`, `duration`, `room`, `status`,
  `programId`, `program_id`, `programName`, `program_name`,
  `programCode`, `program_code`, `label`,
  `/api/bookings/detail/:id`, `apiGetBookingById(...)`,
  `resolveBookingDetailsRecord(...)`, and `showBookingDetails(...)`.
- Changing field priorities, endpoint sources, DB mapping, modal ownership, or the protected manifest is Red.
- Fix the canonical path or add guarded diagnostics; do not ship a parallel recovery UI.

## Shared Auth, Access, And UI

- Shared page access/navigation is split across:
  - `middleware/auth.js` `PAGE_ACCESS`;
  - `js/auth.js` `PAGE_ACCESS`;
  - `js/components/sidebar.js` `NAV_ITEMS` and `SIDEBAR_ACCESS`.
- Role/permission changes follow the access rule under Yellow: no separate approval, but independent review,
  a rollback path and a "who can now see or do what" handoff line. Authentication, session, real-account record and money or
  payroll permission changes are Red.
- No hardcoded role lists in authorization (AC-37). Decide access only with `requireAction`/`resolveCapability`
  and scope resolvers declared in `config/permissionRegistry.js` (`narrowedBy`). Do not add `requireRole(`,
  `requireMinRole(`, `role === '…'`, `.includes(req.user.role)` or `new Set([...roles])` checks;
  `npm run check:hardcoded-roles` fails on new ones and its allowlist may only shrink.
- "Responsible for X" is not "may edit X": responsibility maps (deadlines, notifications, profession owners)
  choose who is asked or notified, never who is authorized.
- Keep declared = effective: `npm run test:access-effective-matrix` runs the real narrowers for every role ×
  profession × membership mode. A deliberate narrowing needs an owner decision in `docs/access-decisions/<id>.md`;
  a test that expects `403` for a role the registry grants must cite that file. After an access change run
  `npm run access:snapshot` and put `npm run version:access-changes` output («Зміни доступу») in the release notes.
- Preserve loading, error, empty, disabled, focus, keyboard, and ARIA behavior.
- Reuse `js/ui.js`, `js/api.js`, `js/auth.js`, and sidebar patterns before adding one-off UI behavior.

## Versioning

- `package.json` `version` and `eventGenix.releaseLabel` are canonical.
- Use `npm run version:current` before reporting the active version.
- For a release, keep functional and version/cache/changelog commits separate when practical.
- Canonical patch release: `npm run version:bump -- patch --label "<Release Label>"`.
- Synchronize generated version markers only when intentionally preparing a release.
- Documentation-only work normally does not need a version bump.
- Write user-visible changelog and release notes in Ukrainian.

## Verification And Final Report

- Run the smallest targeted checks first; use broader checks proportional to risk.
- Responsive UI changes require real clicks, a small viewport, and screenshots that a person reviewed. A skipped check is not a pass; explain any weakened criterion or accepted visual-baseline change.
- CI is the normal automated gate after push. Local API/integration tests require a running PostgreSQL-backed app and are diagnostic tools, not automatic substitutes for live QA.
- CI keeps separate disposable PostgreSQL/browser jobs for HR/payroll and My Day, including the payroll profile/simultaneous-pay gate and `test:browser:my-day-actual-app:isolated`.
- After code changes, report:
  - implementation/root-cause decision;
  - changed files;
  - verification actually performed;
  - CI/deploy/live QA evidence when in scope;
  - remaining risks;
  - one recommended next action.

## Documentation Sources

- `README.md` is the human entrypoint.
- `docs/CODEX_PRODUCTION_AUTONOMY.md` is the operational production/migration/live-QA runbook.
- `DB_MIGRATION_GOVERNANCE.md` owns migration metadata and safety rules.
- `docs/TIMELINE_PROTECTED_SURFACE.md` owns the protected booking/timeline source contract.
- Trust current code and `package.json` over stale archived handoffs.
