# Owner access decisions

One file per owner decision about who may do what (`<id>.md`, for example `AC-14.md`).
Each record says when, who decided, what was decided and why (the finding it answers).

Seeded with the 38 decisions from the 2026-12-11 access audit (decision page export, 2026-12-12).
Add a new file for every later decision that grants, narrows or removes access, using the next free id
(`AC-39`, …) or a dated id (`ACCESS-2027-01-15-<topic>`). Never rewrite an old decision: append a dated section.

Where these records are required:

1. **Tests that expect `403` for a role the registry grants.** Put the path
   `docs/access-decisions/<id>.md` in the test (comment or name). `tests/access-effective-matrix.test.js`
   fails otherwise; the few tests that did this before the rule are listed in
   `docs/access-baseline/forbidden-test-allowlist.json` and may only be removed from it.
2. **Declared ≠ effective gaps.** Each gap in `docs/access-baseline/effective-allowlist.json` names the decision
   (`ac`) it belongs to. A new deliberate narrowing must be declared in the registry with `narrowedBy`
   or allowlisted with a decision id here.
3. **Release notes.** `npm run version:access-changes` turns the snapshot diff into the «Зміни доступу» section;
   link the decision that explains each change.
