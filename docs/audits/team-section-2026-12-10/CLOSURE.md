# Team Section Audit — Closure (TEAM-001 … TEAM-038)

- Audit: `ANALYSIS.md` (2026-12-10). Owner decisions: `DECISIONS.md` (all 38 accepted, 2026-12-11).
  Both live in the owner's main checkout under `docs/audits/team-section-2026-12-10/` (not committed).
- Evidence files named `team006-payload-proof/`, `streamC-payload-proof/` and `team019/` live in the
  session notes folder of the team audit chat, outside the repository.
- Updated: 2026-12-12. Live at the time of writing: 0.85.98.

## Releases and branches

| Ref | Content | State |
|---|---|---|
| 0.85.95 `b616f15e4` «Команда: нова картка працівника» | Step 0 extraction (TEAM-036/037), step 1 save model (TEAM-001…010), stream E design foundation | Live |
| 0.85.96 `fe0c60983` «Список команди, чат і ліди з Telegram» | Stream A team list (TEAM-015, 018, 019 UI, 020 reactivation, 021, 027, 038) | Live |
| 0.85.98 `13580c712` «Картка працівника: 5 вкладок» (bundle 3) | Streams B (card shell), C (Оплата UI), D (documents/history) | Live |
| `claude/team-finish` | TEAM-020 history paging, cross-stream copy fixes, flaky 44×44 smoke fix, next shift + document alerts in the list, editable hire date, TEAM-006 | Separate release after bundle 3 (owner, 2026-12-12) |
| Production data, 2026-12-12 | TEAM-019 QA fixture cleanup (Red, owner approved «Дозволяю блок TEAM-019») | Executed |

## Findings

| ID | Status | Where | Evidence |
|---|---|---|---|
| TEAM-001 | Done | 0.85.95 | One save bar per tab; `#editSaveWork` saves work → shifts → roles; old per-block buttons removed |
| TEAM-002 | Done | 0.85.95 | Saves serialized per card, revision refreshed from every response, 409 `role=alertdialog` with human choices |
| TEAM-003 | Done | 0.85.95 | No save on tab switch; visible unsaved-changes prompt |
| TEAM-004 | Done | 0.85.95 | Visible saved state per section |
| TEAM-005 | Done | 0.85.95 | No `loadTeam()` after save; row patched |
| TEAM-006 | Done (Red, owner approved «Дозволяю блок TEAM-006») | `claude/team-finish` | Hidden `[data-legacy-payroll-scheme-editor]` and its dead JS/CSS removed. Payload proof: 10/12 scenarios byte-identical; the rate-unit scenario no longer sends the unseen PUT `/payroll-scheme` |
| TEAM-007 | Done | 0.85.95 | Photo clear persists honestly |
| TEAM-008 | Done, accepted residual | 0.85.95 | `beforeunload` prompts when dirty; lifecycle links guarded. A 401 (expired session) still redirects to login: without a session the draft cannot be saved anyway |
| TEAM-009 | Done | 0.85.95 | Save disabled while clean; client never sends `PUT {}` |
| TEAM-010 | Done | 0.85.95 | Field-level 400s (`field`), limits aligned |
| TEAM-011 | Done | 0.85.98 | Training tab removed; «Готовність» strip; training block in Робота |
| TEAM-012 | Done | 0.85.98 | Strip shows only open items for the current status, blockers first |
| TEAM-013 | Done | 0.85.98 + `claude/team-finish` | Personal data in Профіль, job in Робота; hire date editable (PUT accepts `hire_date`, validated before SQL). «Відділ» is superseded by «Підрозділ» (company structure), so it is intentionally not a separate field |
| TEAM-014 | Done | 0.85.98 | One summary + one change flow; stream C payload proof (no endpoint or permission change) |
| TEAM-015 | Done | 0.85.96 + 0.85.98 | «⋯» holds only quick actions; documents and delete live in the card |
| TEAM-016 | Done | 0.85.98 | Offboarding is a dialog; ended people see read-only history |
| TEAM-017 | Done | 0.85.96 + 0.85.98 | Delete moved to the card danger zone; danger styling fixed |
| TEAM-018 | Done | 0.85.96 | Global search + profession / structure / issue filters |
| TEAM-019 | Done (Red, owner approved) | 0.85.96 + production data | UI hides fixtures in Архів. Data: 95 fixtures (ids 830–880, 883–926) deleted through the guarded DELETE `/api/hr/staff/:id`; each was re-verified (name pattern, inactive, no account, no phone, `can_delete`) and snapshotted right before deletion. After: staff 225 → 130, Архів 171 → 76 (67 real people + 9 fixtures). The 9 remaining fixtures have linked records (accounts, salary adjustments, discipline) and stay hidden in the UI; deleting them would be a new Red scope |
| TEAM-020 | Done | 0.85.96 + 0.85.98 + `claude/team-finish` | «Повернути в команду»; dead Face ID CTA removed; all offboarding events shown; history paged by a `before` cursor with no 100 cap (`tests/hr-staff-history-pagination.test.js`) |
| TEAM-021 | Done | 0.85.96 | Whole row opens the card |
| TEAM-022 | Done | 0.85.95 + 0.85.98 + `claude/team-finish` | Technical strings removed; history shows action labels, not codes |
| TEAM-023 | Done | 0.85.98 | Human history grouped by day with what changed |
| TEAM-024 | Done | 0.85.98 | Defensive microcopy removed |
| TEAM-025 | Done except owner glossary answers | 0.85.95 + `claude/team-finish` | «Архів» everywhere incl. the feature registry; one apostrophe. Open: `pastry_chef`/`confectioner`, `maintenance`, «Face ID» wording |
| TEAM-026 | Done | 0.85.95 | Shared select/date/file controls, Ukrainian formatting |
| TEAM-027 | Done | 0.85.96 + `claude/team-finish` | Dense row with one «Увага» counter; next shift and «Документи спливають» from the API |
| TEAM-028 | Done | 0.85.95 + 0.85.98 | Team/card on tokens (`css/hr-team/*`) |
| TEAM-029 | Done | 0.85.95 + 0.85.98 | One owner stylesheet per area |
| TEAM-030 | Done | 0.85.98 | Flat sections |
| TEAM-031 | Done | 0.85.95 | SVG icons via `HrTeamUi.icon` |
| TEAM-032 | Done | 0.85.98 | Orphan chip, empty box and inner scroll removed |
| TEAM-033 | Done | 0.85.95 | Shared visible focus ring |
| TEAM-034 | Done | 0.85.95 + 0.85.96 | Labels bound; designed restricted/empty states |
| TEAM-035 | Done | 0.85.98 + `claude/team-finish` | ≤640px tab select; 44px targets; flaky 44×44 smoke root cause (inherited `fadeIn` transform) fixed |
| TEAM-036 | Done | 0.85.95 | Team/card code in `js/hr-team/*.js` |
| TEAM-037 | Done | 0.85.95 + `claude/team-finish` | Dead code removed; last legacy payroll editor removed with TEAM-006 |
| TEAM-038 | Done, live check pending | 0.85.96 | `syncTeamBucketHash` keeps hash and bucket in one source of truth |

## Still open

- Live QA after bundle 3 and `claude/team-finish` ship: 1440/390 px, light/dark, ANALYSIS §6 "Not verified" items, TEAM-038.
- TEAM-025: three owner glossary answers.
