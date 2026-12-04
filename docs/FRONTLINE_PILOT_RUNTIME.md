# Frontline pilot runtime

Run the same CRM artifact in a dedicated pilot runtime and PostgreSQL service. It must contain only synthetic data. Accounts, fixtures, audit evidence and sessions are held in the pilot database. The ordinary CRM database and service receive no fixture writes. Use a separate browser origin, isolated storage and a fresh JWT secret. Keep all production provider credentials, shared volumes and outbound provider access out of the pilot environment.

## Local proof

Run with Node 22 and a disposable loopback database named `frontline_pilot_<12 lowercase hex digits>_test`. Set the repository's `TEST_DATABASE_URL` and `TEST_DATABASE_RESET_CONFIRM` for that database only. The isolated runner starts the app with its own JWT key and pilot target configuration.

```powershell
node scripts/run-isolated-postgres-tests.js frontline-pilot-isolation
```

The test starts an operator subprocess, commits the manifest of four roles and 32 registry entries, and uses the application API in each account. It then terminates the operator without calling finish. The server denies sessions at expiry and its watchdog retires the exact inventory. The test also attempts a foreign task, event, kitchen item, context and unregistered login, and checks that a synthetic record outside the run is preserved.

## Hosted preflight and operation

Hosted provisioning and execution require separate owner authorization. Use an independently provisioned Railway environment named `frontline-pilot` with a unique `frontline-pilot-<suffix>.up.railway.app` origin. Use a dedicated database and dedicated PostgreSQL login both named `frontline_pilot_<targetId>`. The database login is limited to the pilot PostgreSQL service and uses verified TLS. Initialize from migrations and a synthetic Park/operator/room, without a production snapshot. The QA operator must pass the existing scoped Park operator check and has no browser login on the pilot runtime.

Configure `FRONTLINE_PILOT_MODE=hosted`, `FRONTLINE_PILOT_TARGET_ID`, `FRONTLINE_PILOT_ORIGIN`, `TEST_MODE=true`, the dedicated `DATABASE_URL` and a fresh `JWT_SECRET`. The pinned PostgreSQL CA is a public certificate stored with the release. The driver uses it for hostname verification on the private host. The runtime checks manifest SHA and branch, Railway project, environment and service IDs, and database identity before migrations. It isolates the JWT key and starts only the frontline cleanup watchdog. The proof endpoint is `GET /api/frontline-pilot/proof` on the pilot origin. Its instance identifier is stored in the pilot database and binds the HTTP runtime to the operator's database.

Use the `frontline-pilot-first-release` protected workflow and the `pilot-first-deploy`
action documented in the production runbook. The first pilot upload reads the empty
target from Railway itself and uses the primary production version for its
pre-upload proof. The post-upload proof must come from the dedicated pilot domain
and report the same SHA, pilot environment, service and database instance.

The runtime compares the configured pilot environment and origin with Railway's `RAILWAY_ENVIRONMENT_NAME` and `RAILWAY_PUBLIC_DOMAIN`. [Railway variable reference](https://docs.railway.com/variables/reference)

Pilot startup applies the schema while omitting reviewed legacy employee, contractor and account seed data. The legacy migration bodies stay unchanged for production. Before an authorized browser run, provision the synthetic operator, Park membership and room in the pilot database.

The reviewed JSON plan contains `runId`, `operatorId`, `businessId`, `releaseSha`, `date`, `roomId`, `ttlMinutes`, `targetId`, `pilotOrigin` and `targetInstance`. Use the current Kyiv date, a dedicated active Park QA room, four distinct temporary passwords and a window of 5–90 minutes. The two scheduled test days are the plan date and the next day.

Set the same mode, target ID and origin in the operator process with `FRONTLINE_PILOT_DATABASE_URL` for the dedicated database. Use the four process-local `FRONTLINE_QA_<ROLE>_PASSWORD` variables only for apply. Plan and apply check the local Git SHA, verified live production SHA and branch, pilot artifact SHA and instance, and exact database identity. Plan is read-only. Compare its inventory and hash with the approved manifest.

```powershell
node scripts/trusted-qa-frontline-pilot.js --mode plan --plan-file <absolute-path>
node scripts/trusted-qa-frontline-pilot.js --mode apply --plan-file <absolute-path> --approved-hash <hash> --confirm EXECUTE_EXACT_FRONTLINE_PILOT
node scripts/trusted-qa-frontline-pilot.js --mode status --plan-file <absolute-path> --approved-hash <hash>
node scripts/trusted-qa-frontline-pilot.js --mode finish --plan-file <absolute-path> --approved-hash <hash> --confirm EXECUTE_EXACT_FRONTLINE_PILOT
```

Status and finish use the exact reviewed manifest and database instance and remain available when the HTTP runtime is unavailable or the live SHA changes. If the operator stops, the watchdog closes the run after expiry. After a server restart it checks for expired runs again. Reconcile `cleaned` before retiring the pilot runtime. For `cleanup_pending` or `blocked`, inspect the exact run and preserve its registry. Resolve the unexpected dependency with its own approval before repeating cleanup. The physical attendance terminal is outside this runtime's permitted API scope.
