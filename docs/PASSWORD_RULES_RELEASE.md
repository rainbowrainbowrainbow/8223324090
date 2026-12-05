# Password rules protected release

The bounded controller mode is `password-rules-release`. It accepts only the reviewed paths, live base `696507e179b44dd2c2dc7107966002a9783ad4e5` at v0.85.35, a matching production ref, no migrations, and one attempt. The controller prepares the exact candidate, runs the repository checks, bumps the patch once, requires successful exact-SHA CI and runtime-artifact smoke, and proves the Railway upload. No controller setting changes are required.

The controller uses `--qa-scope none` because this account QA is a separately bounded, manually invoked runner with an automatic fixture and grant lifecycle. Its read-only preflight is mandatory before the controller can push. Use only isolated test operator 48, with an active Park membership, and only the approved scoped QA database credential. Map that operator credential to the runner's process-local `LIVE_CREATOR_USER` and `LIVE_CREATOR_PASS` variables. The environment variable names do not authorize using a real platform creator. The authorization is an expiring Park-only grant for one exact registered create request. It never modifies operator roles, permissions lists, or any other endpoint. The standard account-create route still requires the normal account-management permission. The grant is consumed by the account transaction and closed by cleanup.

After the exact release SHA is live, run:

```text
node scripts/trusted-qa-password-account.js --mode run --sha <release-sha> --block-file <absolute-manifest-path> --confirm PASSWORD_QA_ONE_ACCOUNT_<release-sha>
```

The operator logs in using the normal API. The runner reserves one QA registry scope for 10 minutes. The QA-only endpoint uses the same account-create handler as the regular endpoint. It validates the registered actor, exact name and role, one-character password and no staff or membership input. Account creation and registry attribution commit together. Default chat memberships are suppressed for this fixture. The normal sign-in route requires both the scoped QA token and the correct password for a reserved fixture identity. The fixture login and cleanup are checked independently. The runner never prints passwords, tokens, or raw responses.

The runner always attempts exact cleanup in a finally block. The scheduler handles abandoned/expired runs through the same locked registry cleanup. Cleanup verifies ownership and identity, retires the account, overwrites its test credential, revokes all fixture sessions, and keeps the inactive tombstone and audit history. An unexpected staff, business or chat affiliation blocks cleanup instead of extending it to unknown records. The runner prints a sanitized run identifier for recovery if immediate cleanup fails.

Do not roll back to an image without `scrypt-v1` verification if real users have already set new initial passwords. Once such accounts exist, use a reviewed compatibility-preserving rollback build. Do not run rollback or production QA outside their approved scope.

The password-rules-ci-recovery mode is bound to failed production push 65112ddc6 and GitHub CI run 47541757504. It accepts a single correction commit that adds the missing shared UI script to the synthetic HR receipt fixture and preserves the exact runtime source from the failed build. It requires the same live v0.85.35 build, no migrations, new exact-SHA CI and artifact smoke, and the same one-account cleanup scope.

## Standard Park form acceptance

The browser grant uses `FORM_ENDPOINTS` in the same registry and is separate from the API-only grant. It authorizes only the exact Park operator and reserved identity at the standard creation-access, account creation, and login endpoints. The existing staff account form opens from `/staff?qa=password-account` after server confirmation. The URL contains no credential. A browser test attaches the run token only to those same-origin requests, keeping it out of browser storage and evidence.

Use the disposable loopback PostgreSQL runner with its normal `TEST_DATABASE_URL` and `TEST_DATABASE_RESET_CONFIRM` guard. Provide Playwright on the Node module path and run `node scripts/run-isolated-postgres-tests.js password-form-qa`. The browser test creates one account, verifies the exact registry entry, signs in through the regular form, and calls the existing cleanup transaction. It checks that the account, sessions, and grant are retired.
