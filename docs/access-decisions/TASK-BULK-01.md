# TASK-BULK-01 — owner decision

- Finding: Mass task actions were all-or-nothing and open to every role for tasks it may change
- Area: Tasks · Severity: High · Red: yes
- Decided: 2026-12-16, by the owner (Сергій) in the release chat
- Audit: mobile audit 2026-12-12 (MOB-01/02/14)
- Implementation stream: Mobile B

## Decision

Multi-task actions (more than one id in `POST /api/tasks/bulk`) are allowed only to `creator`, `admin`
and `manager` (registry action `tasks.bulk`). `senior_instructor`, `director`, `vice_director`,
`senior_manager` and every other role work one task at a time. Task object checks are unchanged.

## How to use this record

Tests that expect `403` for a role the registry grants, allowlist entries in
`docs/access-baseline/effective-allowlist.json` and registry `narrowedBy` notes cite this id.
Change it only with a new owner decision (add a dated section below; never rewrite history).
