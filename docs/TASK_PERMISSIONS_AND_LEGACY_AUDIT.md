# Task permissions and legacy-data audit

Date: 2026-08-28
Scope: static code audit, focused task-permission tests, aggregate-only legacy-data audit, and controlled remediation tooling.
Status: **Task 36 final legacy task-data classification completed. No runtime authorization gap found; no application roles, application permissions, auth runtime, database schema, or migrations changed. Production task-data changes remain limited to the Task 31 deterministic `typed-owner-single-active-user` cohort: 2 rows had `owner_user_id` populated from a uniquely matched active user under the current business-context policy. Task 36 found no new `AUTO_FIX_SAFE` cohort and made no production task-data writes.**

## Evidence sources

- `config/roles.js`: `getPermissions()` projects the registry task actions (`tasks.scope.*`, `tasks.create`, `tasks.delete`) into `taskVisibility`, `canCreateTasks`, `canDeleteTasks` and `canAssignAnyone`; the static per-role table was removed (access audit AC-38).
- `middleware/auth.js`: request authentication and legacy route role expansion.
- `config/permissionRegistry.js`: canonical action permissions for task route capabilities.
- `services/taskPolicy.js`: per-record read/mutate/reassign/reschedule/observer policy and explicit action allow/deny resolution.
- `services/taskExecution.js` and `services/taskReschedule.js`: mutation services used by direct task action routes.
- `services/taskDetailContract.js` and `services/taskContract.js`: server-derived drawer/card action contracts.
- `routes/tasks.js`: task route enforcement, bulk mutation ordering, and action capability guards.
- `js/tasks-page.js` and `js/profile-page.js`: frontend permission hydration and task action visibility.
- `tests/task-permissions-parity.test.js`: focused regression coverage for canonical task capabilities, explicit deny, drawer parity, hydration, and bulk guard ordering.
- `scripts/task-legacy-data-remediation.js` and `tests/task-legacy-data-remediation.test.js`: dry-run-first legacy task-data remediation tooling, redacted manifests, apply gates, and aggregate-only audit coverage.
- Task 36 redacted union classification manifest: one row per affected task, reason codes, affected field names, evidence status, and review owner path without raw task IDs or task/customer text.

## Task 15 re-baseline result

The older P0 bulk mutation finding is **closed in the current runtime**.

Current `routes/tasks.js` bulk flow:

1. authenticates the request through the router;
2. validates action and target ids;
3. loads all requested target rows using task visibility and business-scope SQL;
4. rejects missing or invisible targets before mutation;
5. rejects any target that fails `canMutateTask(req.user, task)` with `TASK_BULK_MUTATION_FORBIDDEN`;
6. for `assign`, rejects any target that fails `canReassignTask(req.user, task)` with `TASK_BULK_REASSIGN_FORBIDDEN`;
7. performs the first `UPDATE tasks t` only after those checks pass.

`tests/task-permissions-parity.test.js` statically asserts this ordering so the route cannot drift back to visibility-only bulk mutation without failing tests.

## Current effective permission matrix

| Action | Backend enforcement | Record-level policy | Frontend contract | Re-baseline result |
|---|---|---|---|---|
| Read/list/detail/history/logs | authenticated request + business scope + `buildTaskVisibilityScope` | private tasks require owner or observer; own roles only own/observed tasks | visible tasks are rendered from API payloads; unavailable records are hidden or reported as missing | Aligned. Hidden/404 remains the expected result for records outside scope. |
| Create | task creation endpoints use `requireTaskRouteCapability('create')`, canonical `tasks.create`, and writable business scope | no existing record | create/composer/template/operation-pack controls stay hidden until `/api/tasks/permissions` hydrates and `create.allowed === true` | Aligned. Explicit `action_denylist` wins over role defaults. |
| Edit/priority/subtasks/focus/commitment/observers/completion report | mutable routes use `loadMutableTask` or equivalent visible-row load before write | `canMutateTask`; private tasks are owner-only for mutation; department/all roles follow their configured scope | canonical drawer uses server `actions`/`reasons`; local quick controls remain backend-authoritative | Aligned for security. UI must not be treated as the authorization boundary. |
| Reassign | direct reassign route uses `taskExecution.reassignTaskOwner`; full edit checks owner changes; bulk assign checks every target | `canReassignTask` for department/all scope or `canAssignAnyone`; bulk also requires `canMutateTask` for every target | drawer uses `actions.reassign` directly, not `canEdit && canReassignTask` | Aligned. The older drawer P2 is closed. |
| Reschedule/schedule/snooze | reschedule service loads a visible task and checks `canRescheduleTask` before update; related writable routes use mutable-task guards | `canRescheduleTask`; explicit `control_meta.canReschedule=false` blocks | drawer uses `actions.reschedule`; other controls remain backend-authoritative | Aligned for security. Drawer parity is covered by the server-derived contract. |
| Complete/status done | `completeTask` and status-update routes load visible task, then check `canMutateTask` before write | mutation policy plus completion-report/subtask requirements where applicable | drawer/My Day controls use action state and backend responses | Aligned for authorization. Business-rule denial reasons can still differ by surface but do not create a permission bypass. |
| Archive/restore/done/priority bulk | `POST /api/tasks/bulk` loads all targets, checks target count, then checks every row before first `UPDATE` | every target must pass `canMutateTask`; `assign` additionally requires `canReassignTask` | selection toolbar is convenience UI; server is authoritative | **Closed.** The older P0 bulk mutation gap is not present in current code. |
| Delete | delete and duplicate-cleanup routes use `requireTaskRouteCapability('delete')`, canonical `tasks.delete`, and business scope | route capability owns this action; no separate per-record task-policy selector is currently part of the contract | UI consumes `/api/tasks/permissions.capabilities.delete` and drawer delete reasons | Aligned with the current canonical action-capability contract. Explicit deny wins. |
| Review | review route uses `requireTaskRouteCapability('review')`, canonical `tasks.review`, and visibility/business scope | task completion/review state still applies before writes | drawer exposes review denial reasons from the server policy | Aligned. Explicit deny wins. |

## Canonical task route capabilities

| Capability | Owner | Backend consumers | Frontend consumers | Explicit deny behavior |
|---|---|---|---|---|
| `tasks.create` | task creation actions | `routes/tasks.js` creation, operation-pack, dependency quick-create, AI-draft commit routes | Task Center create controls after permission hydration | `action_denylist: ['tasks.create']` blocks even if the role has default access. |
| `tasks.delete` | task deletion and duplicate cleanup | `routes/tasks.js` delete and dedup cleanup routes | drawer delete action and Task Center delete controls | `action_denylist: ['tasks.delete']` blocks even if the role has default access. |
| `tasks.review` | task review submission | `routes/tasks.js` review route | drawer review action and reasons | `action_denylist: ['tasks.review']` blocks even if the role has default access. |

These capabilities intentionally mirror the existing role defaults where applicable. The re-baseline did not broaden default access.

## Legacy task-data audit rules

The following queries are designed to run inside `BEGIN READ ONLY` and return aggregate counts only.

| Rule | Deterministic auto-fix candidate? | Classification |
|---|---|---|
| Legacy owner token without `owner_user_id`, matching exactly one active user | Yes, after a second uniqueness and business-scope check | typed-owner backfill candidate |
| Legacy owner token without a unique matching user | No | manual review |
| Terminal status/workflow mismatch (`done != done`, `archived != archived`) | Potentially, only after approved canonical mapping | deterministic only for terminal states |
| Active task with `completed_at` | No | manual review; could be intentionally reopened |
| `date`, `deadline`, `scheduled_start_at` date disagreement | No | manual review; schedule and deadline can intentionally differ |
| Missing/blank business context | Potentially only when source/business ownership proves the target context | otherwise manual review |
| Partial source reference | No | manual review |
| Known source entity absent | No | manual review; source entities can be intentionally archived or external |
| Active duplicate according to canonical duplicate signature | No automatic delete; at most archive a noncanonical duplicate after an approved migration rule | review first |

## Exact count status

Task 36 repeated the aggregate-only production legacy-data audit with a
dedicated read-only PostgreSQL credential exposed locally as
`TASK_AI_ROLLOUT_DATABASE_URL`.

Read-only safety proof:

- transaction mode: `BEGIN READ ONLY`;
- verified `transaction_read_only=on`;
- verified `default_transaction_read_only=on`;
- persistent CRM table write grants for the audit role: `0`;
- output policy: aggregate counts only; no task/customer text, prompts,
  filenames, raw logs, URLs, passwords, tokens, or provider responses.

Latest aggregate-only artifact:
`.codex-temp/_preserved-artifacts/task36-legacy-task-data-classification/task28-legacy-remediation-2026-08-28T08-06-07-028Z.json`.

Task 31 production remediation evidence:

- live baseline before apply: `v0.81.28`, commit `890e431cc00c0ebfc241882ca18a18d63930abd2`, branch `codex/eventgenix-production`;
- exact-SHA CI for the remediation tooling baseline: GitHub Actions run `33084814129`, conclusion `success`;
- pre-apply dry-run: candidate count `2`, manifest hash `fa015fcc8d555b46786a6af0194071d46025ded9d97c5a8ef40c798fa5257aa4`;
- apply guard: cohort `typed-owner-single-active-user`, expected count `2`, exact manifest hash above, explicit confirmation token, transaction with row locks;
- applied rows: `2`;
- post-apply dry-run: candidate count `0`, manifest hash `1633902c6cbba5e7770dbed172df754a25078bb76efe1f23474edc87f1a47655`;
- idempotency proof: second guarded apply with expected count `0` applied `0` rows;
- rollback/evidence artifacts: `.codex-temp/_preserved-artifacts/task31-typed-owner-remediation/`;
- output policy: opaque task IDs, categorical old/new values, reason codes, counts, hashes, and timestamps only.

Production aggregate counts from the 2026-08-28 Task 36 read-only audit:

| Counter | Count | Classification |
|---|---:|---|
| total tasks | 2937 | baseline only |
| missing `owner_user_id` | 1819 | legacy ownership compatibility population after the deterministic typed-owner cohort was applied |
| owner token single active user candidates | 0 | `NO_AUTO_FIX_SAFE_RECORDS`; Task 31 closed the deterministic typed-owner cohort |
| owner token manual review | 7 | manual review only; no automatic production write |
| terminal status/workflow mismatch | 925 | legacy compatibility/manual review bucket; not a permission bypass |
| active task with `completed_at` | 0 | no active completed-at inconsistency found |
| `date`/`deadline` disagreement | 1 | manual review; schedule and deadline can intentionally differ |
| `date`/`scheduled_start_at` disagreement | 0 | no mismatch found |
| `deadline`/`scheduled_start_at` disagreement | 0 | no mismatch found |
| missing/blank business context | 0 | no missing business-context rows found |
| partial source reference | 1068 | manual review/legacy source-reference bucket |
| active duplicate signature input rows | 0 | current canonical duplicate signature found no active duplicate groups |
| active duplicate signature groups | 0 | current canonical duplicate signature found no active duplicate groups |
| task action history rows | 1862 | related-table aggregate |
| task subtask rows | 239 | related-table aggregate |
| task dependency rows | 8 | related-table aggregate |
| My Day task impact rows | 372 | related-table aggregate |

Task 36 union classification result:

| Classification | Unique task records | Review owner/path |
|---|---:|---|
| `AUTO_FIX_SAFE` | 0 | no deterministic cohort available |
| `PRESERVE_VALID_LEGACY` | 0 | no remaining record is only a benign date/deadline disagreement after overlap precedence |
| `BUSINESS_OWNER_DECISION_REQUIRED` | 16 | business owner review before any status/workflow or owner-token remediation |
| `BLOCKED_MISSING_SOURCE_EVIDENCE` | 2631 | source/owner evidence recovery required before any data write |
| total unique classified records | 2647 | buckets are overlapping; this is the deduplicated union count |

Task 36 hashes:

- typed-owner safe cohort: candidate count `0`, manifest hash `1633902c6cbba5e7770dbed172df754a25078bb76efe1f23474edc87f1a47655`;
- manual-review reason rows: record count `2001`, manifest hash `af631437752807a59bc71603c86046ad091ca943355c081e0294bea5a45f87d4`;
- redacted union classification: unique record count `2647`, manifest hash `afa78a7fa57a6fb7adfa2c99e451bef3fd27e77c87bfa01b8048a95ae093bec3`;
- output policy: opaque task IDs, classifications, review owner paths, reason codes, affected field names, and evidence statuses only.

Task 31 tooling produced these redacted remediation artifacts:

- pre-apply safe cohort: `typed-owner-single-active-user`, candidate count `2`, manifest hash `fa015fcc8d555b46786a6af0194071d46025ded9d97c5a8ef40c798fa5257aa4`;
- post-apply safe cohort: `typed-owner-single-active-user`, candidate count `0`, manifest hash `1633902c6cbba5e7770dbed172df754a25078bb76efe1f23474edc87f1a47655`;
- manual-review manifest: record count `1995`, manifest hash `49c493288e63e0ac74ab7dc1d20d8263164ee62379a12b349799a597e2b23b4e`;
- output policy: opaque task IDs, reason codes, affected field names, categorical old/new values only.

Production UPDATE was executed only for the safe cohort after the exact-SHA CI
gate and process-local operator credential were available. Ambiguous rows stay
unchanged and remain `MANUAL_REVIEW_REQUIRED` or legacy-preserved records.

Task 36 did not run apply mode and did not mutate task records. The remaining
non-zero buckets are either blocked by missing source evidence or require a
business-owner decision before any deterministic remediation rule can be
approved.

## Historical implementation decisions

The 2026-07-31 approval allowed the following task-permission parity work:

- every bulk target must pass the existing `canMutateTask` policy before any bulk mutation;
- bulk reassignment also requires the existing `canReassignTask` policy for every target;
- create, delete, and review use canonical task action capabilities;
- drawer reassignment uses the canonical server-derived action contract;
- no role definitions, role expansion, backend access broadening, database change, production migration, deploy, or production data mutation were part of that scope.

The current code and focused regression tests confirm those authorization items are implemented.

## Access-system baseline after Tasks 4-8

- `view_revenue` protects financial fields in booking/banquet and subscription responses; financial-only deposit operations deny before business services.
- `manage_settings` governs subscription/package/feature-flag administration and system configuration mutations such as catalog settings, lead-assistant settings, and program-icon settings.
- `export_data` is additive: payroll, HR report, attendance PDF, and schedule XLSX exports require both their relevant domain capability and this export capability. A payroll or HR view alone is insufficient.
- Public integration exceptions are owned by explicit integration contracts with an owner, authentication mechanism, source guard, and focused tests.
- The registry, route guards, and frontend visibility are checked together by access, action-permission, permission-registry, capability-policy, auth-boundary, and API-surface checks.

## Remaining risks

- The deterministic typed-owner cohort is closed; repeated dry-run no longer
  finds auto-fix-safe records for this cohort.
- The non-zero legacy/manual-review buckets above are classified in the Task 36
  union manifest and are intentionally not approved for automatic cleanup.
- Non-drawer Task Center quick actions may still choose how much disabled-state explanation to show, but backend route/service guards remain authoritative and covered by tests.
- No runtime authorization gap was found during Task 15, so this re-baseline requires no patch release or Railway deploy.
