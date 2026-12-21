# Trusted lead handoff QA

## Boundary

The server adapter runs through the normal authenticated CRM routes. The QA registry and all test business data live in a separate single-use PostgreSQL database. The normal application database remains the authority for authentication and business access. No token issued by this operator is valid for the generic booking fixture controller. The adapter requires an explicit server configuration and an active run. Neither the QA database nor the SQL guards belong in the application database or in its migrations.

The dedicated path is `/api/trusted-lead-qa` followed by an allowed suffix. The server checks a single active event_genix senior_manager by user ID, username and role against the disposable fixture. It verifies the deployment SHA and production branch, database name, run owner, marker, TTL, trigger inventory, endpoint, payload and referenced IDs before entering the regular route. Normal capabilities remain in force. All other routes are outside the adapter. Each request needs the signed-in user's normal authorization, an opaque X-Lead-QA-Token and a fresh UUIDv4 X-QA-Run-Request-Id. Never log these credentials. Use a fresh transport ID for a retry and keep the booking leadRequestId stable for business idempotency.

| Accepted suffix | Scope |
|---|---|
| GET /leads | List in the single-use database, only if every lead is registered |
| GET /leads/:id/workspace | Registered workspace, optionally with the exact handoff=1 query |
| GET /lines/2027-02-16, GET /bookings/2027-02-16, GET /timeline/resources | Dedicated timeline reads for the single approved fixture day and resource catalog |
| POST /leads | Exact synthetic label, source, date and optional synthetic handle |
| GET /leads/:id/booking-context | Registered lead only |
| POST /leads/:id/link-customer | Explicit creation or selection of a registered customer |
| POST /bookings | One-hour preliminary kv1 booking on the test line in room-marvel on 2027-02-16. Only 14:00 and 16:00 can persist. 18:00 exercises the archived-lead rejection. |
| DELETE /leads/:id | Archive only the registered EG-L72 lead |

The request scope selects a separate connection pool using AsyncLocalStorage. A dedicated API audit row is written in this database. Registration, row fingerprints and ownership checks run inside the same transaction as each change. External effects, deposit synchronization, warehouse, automatic jobs, chat, broadcasts and outbox enqueue are gated off. The ordinary lead handoff, customer choice, conflict checks, history and replay receipts still run. Other public business tables reject writes on the disposable database. The server never reads an alternate database address from a request.

## Reproduce locally

Use Node 22, npm 10 and installed project dependencies. Supply TEST_DATABASE_URL and QA6_CONTROL_DATABASE_URL through the local test environment. Both must point at empty databases with different names on one dedicated 127.0.0.1 PostgreSQL instance, with explicit port and user. Each name must be qa6_test_ followed by 12 unique lowercase hexadecimal digits. The control database models the primary CRM. No application data should be imported. Leave DATABASE_URL, PGOPTIONS and PGSERVICE unset. The existing safety validator requires TEST_DATABASE_RESET_CONFIRM, but this runner never resets an existing schema.

```powershell
$env:TEST_DATABASE_RESET_CONFIRM = 'RESET_DISPOSABLE_TEST_DATABASE'
node --test tests/trusted-qa-*.test.js
node scripts/run-trusted-qa-leads.js
```

To include the desktop and mobile checks, set QA6_BROWSER=true and make the existing Playwright installation with Chromium available through Node module resolution. Set QA6_EVIDENCE to a private output directory outside the checkout. This launches two nonpersistent contexts with service workers and WebSockets blocked. The test client allows only same-origin page assets, ordinary session bootstrap reads and a fixed subset of adapter calls. It adds the QA token in the Node process. Only the explicit create-customer click can confirm one link request for the selected lead. The test checks a denied ordinary write and opens the booking drawer with the same customer ID. Unrelated widgets and optional ancillary reads are intentionally unavailable. Booking persistence is exercised by the separate API tests.

Repeat with two fresh databases and QA6_TZ set to UTC. The default is Europe/Kyiv. TEST_URL defaults to the loopback HTTP server on port 34683. The runner starts the application on each disposable database for schema initialization, then serves the control CRM with a separate QA pool. It uses synthetic users and simulated deployment metadata. The server's Node TCP guard permits only local PostgreSQL. Keep external integrations and remote workers disconnected. The guard does not replace host network isolation.

The test injects faults including trigger loss, receipt corruption, request replay, role mismatch, incorrect SHA and a mid-cleanup exception. Only this test restores deliberately damaged fixtures and simulates expiration. Do not perform fault injection on live infrastructure.

## Operational prerequisites for a future approved run

1. Ship and verify the adapter separately. Bind an exact deployed SHA, service, branch, account, business, disposable database, limits and release window in the authorization. Never copy a real database or credential into the fixture.
2. Provision one empty synthetic database with the current schema and reference fixtures, without workers or external integrations. A fixture identity must match the approved test account ID, username and senior_manager role. No login to the fixture account is needed. Use a dedicated database principal and verified TLS for nonlocal connections. The server needs TRUSTED_LEAD_QA_DATABASE_URL at process startup. It must be a plain PostgreSQL URL without query or fragment. The server refuses the primary database name. Secret configuration and any account or access changes require separate approval.
3. Run the operator on the isolated database host through its loopback connection. Keep the local safety variables as in the runner, including NODE_ENV=test, ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER=true, REQUIRE_ISOLATED_TEST_TARGET=true, BACKUP_OUTBOUND_HOLD=true and a loopback TEST_URL. This operator has no production business DB configuration. Never apply its triggers to shared tables.
4. Derive the run ID as qa6- followed by the 12 hexadecimal digits of the approved database suffix. Invoke `node scripts/trusted-qa-leads.js prepare <runId> PREPARE-<runId> <accountId> <deployedSha>` from a private parent process. Supply 32 random bytes encoded as base64url on stdin through a pipe. Keep that token only in process memory for the scoped request client. No token is printed. The operator creates one line and two synthetic customers for the ambiguous-choice case inside the registration transaction.
5. Verify the receipt and exact inventory before any API request. Use a client restricted to the approved origin and the dedicated path. Never add the QA header to generic traffic. The browser test is deliberately loopback-only. The ordinary web UI does not automatically select this path. Do not perform live browser writes without separately approved, origin-bound routing and verification for every request.

## Recovery

Use the original dedicated target and exact run ID. Stop issuing requests on timeout or drift. The controller keeps exact receipts and the synthetic bootstrap database for inspection. Do not start a second run on the same database.

```powershell
$runId = Read-Host 'Exact approved run ID'
node scripts/trusted-qa-leads.js status $runId
node scripts/trusted-qa-leads.js recover $runId "CLEAN-$runId"
node scripts/trusted-qa-leads.js status $runId
```

Recovery requires expiration of the original 90-minute TTL and a valid authorization. Cleanup takes locks, checks guards and registered fingerprints, compares the complement with the initial baseline and removes only exact keys in dependency order. Any disputed inventory blocks deletion. There is no operator override. A retry after successful recovery deletes zero rows. If a token is lost, use the control receipt for recovery after TTL and never mint a substitute for the same run.
