# Event Genix API Auth Boundary

This document records the intentional API authentication exceptions. The
machine-readable source is `config/authBoundary.js`; `npm run
check:auth-boundary` verifies that the middleware, docs, query-token callers,
and focused tests stay aligned.

## Why This Exists

Most `/api/*` routes must require a normal `Authorization: Bearer <jwt>` header.
Only a small set of endpoints are public, provider-secret guarded, bot-key
guarded, or opened by browser flows that cannot attach headers.

The rule going forward is simple: do not add a new public API route or
`?token=` JWT route directly in middleware or a route file. Add it to
`config/authBoundary.js`, document why it is safe here, and cover it with
focused tests.

## Public API Exceptions

`telegramCrm` uses `routes/telegram-crm.js`. `POST /telegram-crm/bot/link/claim`
and `GET /telegram-crm/bot/me` require the service bearer, an attested private
Telegram chat and matching sender/chat identifiers. Claiming a short-lived link
does not grant access: the original authenticated CRM browser must confirm it.
Reads additionally require an active pilot account and verified binding. The
default mode is off. No username matching or machine-administrator fallback is
accepted. Covered by `tests/telegram-crm-routes.test.js`,
`tests/telegram-crm-identity.test.js` and the isolated PostgreSQL identity suite.
Account management under `/auth/telegram-crm` owns its normal CRM JWT guard;
beginning a link or disconnecting also reauthenticates the current password.

The same contract guards `GET /telegram-crm/bot/tasks`,
`GET /telegram-crm/bot/owners`, `POST /telegram-crm/bot/tasks/preview`,
`GET /telegram-crm/bot/operations/:id`,
`POST /telegram-crm/bot/operations/:id/confirm` and
`POST /telegram-crm/bot/operations/:id/cancel`. `services/telegramCrmTasks.js`
uses fresh human membership, task visibility and assignment guards. Drafts and
receipts are bound to the human and binding generation. Task creation and receipt
commit share a PostgreSQL transaction and identity lock. A successful receipt
never expires into permission to create a second task.

`telegramCrmDelivery` uses the same service bearer in `routes/telegram-crm.js`.
Its worker acts without a Telegram update and cannot choose the recipient of a
notification. `GET /telegram-crm/bot/notifications/recipients` returns enabled
CRM bindings. `GET /telegram-crm/bot/notifications/health` returns queue and
registration diagnostics. `POST /telegram-crm/bot/notifications/heartbeat`
records which binding generations the worker has synchronized.
`POST /telegram-crm/bot/notifications/claim` checks the current binding, task,
business membership and task visibility in `services/telegramCrmNotifications.js`.
`POST /telegram-crm/bot/notifications/:id/result` requires the matching event
lease. These endpoints are exercised by
`tests/integration/telegram-crm-fullstack.integration.test.js`.

The retired attendance upload URLs return a fixed, non-cacheable HTTP 410 response
before authentication for the original exact method/path pairs. Other requests under
`/api/attendance-upload` still require CRM authentication. The isolated actual-app
attendance smoke covers this behavior.

| Entry | Owner | Reason |
| --- | --- | --- |
| `GET /omni/media/:grant/:filename` | omnichannel | `omniAttachmentGrant`: 256-bit random grant, SHA-256 only in DB, expires after one hour, authorizes exactly one attachment. Guarded by `services/omni-attachments.js` and tested in `tests/omni-completion.test.js`. |
| `ANY /auth/*` | auth | Authentication endpoints own their own login, refresh, logout, and credential guards. |
| `GET /health` | settings | Public health endpoint for uptime checks and lightweight operational smoke. |
| `GET /ready` | settings | Public readiness endpoint verifies database and schema compatibility before/after deploy. |
| `GET /health/deep` | settings | Public deep health endpoint exposes schema diagnostics for release smoke checks. |
| `GET /version` | settings | Public version endpoint used by clients and smoke checks. |
| `POST /telegram/webhook` | telegram | Telegram webhook is guarded by provider secret validation instead of JWT. |
| `POST /omni/webhook/telegram` | omnichannel | Omni Telegram inbox webhook must accept Telegram provider updates before CRM user JWT exists. |
| `POST /omni/webhook/viber` | omnichannel | Omni Viber webhook is guarded by a required provider HMAC signature before inbox processing. |
| `POST /omni/webhook/sms` | omnichannel | Omni SMS webhook is guarded by a required provider secret before inbox processing. |
| `GET /omni/webhook/meta` | omnichannel | Meta verification requires the configured provider verify token before returning a challenge. |
| `POST /omni/webhook/meta` | omnichannel | Omni Meta webhook is guarded by a required provider HMAC signature before inbox processing. |
| `GET /omni/webhook/whatsapp` | omnichannel | WhatsApp verification requires the configured provider verify token before returning a challenge. |
| `POST /omni/webhook/whatsapp` | omnichannel | Omni WhatsApp webhook is guarded by the required Meta app-secret HMAC signature before inbox processing. |
| `POST /omni/webhook/binotel` | omnichannel | Omni Binotel webhook is guarded by a required provider secret before inbox processing. |
| `POST /omni/bridge/v1/heartbeat` | omnichannel | Viber Personal Bridge authenticates with its connector-scoped Bearer credential and exact bridge/account/business tuple. |
| `POST /omni/bridge/v1/events` | omnichannel | Viber Personal Bridge authenticates before durable event processing; ACKs identify committed event IDs only. |
| `POST /omni/bridge/v1/commands/pull` | omnichannel | The authenticated bridge can lease commands only from its own account epoch and business. |
| `POST /omni/bridge/v1/commands/:commandId/result` | omnichannel | The authenticated runtime can update only a command leased to that runtime or return its existing terminal result. |
| `POST /checkbox/webhook` | checkbox | Checkbox webhook is mounted before the global JSON parser and guarded by route-specific raw-body HMAC before provider audit or fiscal mutation. |
| `POST /report-bot/webhook` | report-bot | Report-bot webhook is guarded by Telegram webhook secret validation instead of JWT. |
| `POST /report-bot/submit` | report-bot | Report-bot submit is guarded by the bot API key instead of user JWT. |
| `GET /report-bot/on-duty` | report-bot | Report bot read endpoint is guarded inside the route by bot API key policy. |
| `GET /report-bot/summary` | report-bot | Report bot read endpoint is guarded inside the route by bot API key policy. |
| `GET /report-bot/accounts` | report-bot | Report bot account lookup is guarded inside the route by bot API key policy. |
| `GET /report-bot/submissions` | report-bot | Report bot submission lookup is guarded inside the route by bot API key policy. |
| `ANY /hermes/*` | hermes | Hermes integration is public only at the central JWT boundary; `routes/hermes.js` validates `x-api-key` or Bearer secret, loads the configured actor, and removes user action overrides from the machine actor before any response. |
| `POST /personal-accounts/sync` | personal-accounts | Report-bot personal-account sync uses bot/API-key authorization inside the route. |
| `GET /personal-accounts/my` | personal-accounts | Report-bot personal account lookup uses bot/API-key authorization inside the route. |
| `POST /personal-accounts/:accountId/grant` | personal-accounts | Report-bot personal-account grant uses bot/API-key authorization inside the route. |
| `DELETE /personal-accounts/:accountId/access/:userId` | personal-accounts | Report-bot personal-account access removal uses bot/API-key authorization inside the route. |
| `GET /personal-accounts/:accountId/transactions` | personal-accounts | Report-bot transaction lookup uses bot/API-key authorization inside the route. |
| `POST /personal-accounts/:accountId/transactions` | personal-accounts | Report-bot transaction submission uses bot/API-key authorization inside the route. |
| `POST /kleshnya/webhook` | kleshnya | Kleshnya webhook is provider/bridge controlled rather than user JWT controlled. |
| `GET /kleshnya/pending-messages` | kleshnya | Kleshnya bridge polling endpoint is controlled by bridge route policy. |
| `POST /kleshnya/sync-chat` | kleshnya | Kleshnya bridge sync endpoint is controlled by bridge route policy. |
| `POST /music/library/generate-music/callback` | music | Kie.ai Suno callback is guarded by `KIE_CALLBACK_SECRET` before any payload is accepted. |
| `POST /demo/login` | demo | Demo login is intentionally public and issues its own demo session. |
| `GET /demo/scenarios` | demo | Demo scenarios are public read-only demo metadata. |
| `GET /status/public` | status | Public status page uses this read-only endpoint without user JWT. |
| `POST /leads/landing` | leads | Public landing lead capture endpoint; protected by landing lead limiter. |
| `POST /leads/webhook/universal` | leads | External lead capture webhook is guarded by `UNIVERSAL_WEBHOOK_TOKEN` instead of user JWT. |
| `POST /leads/webhook/maysternya-booking` | leads | Maysternya bot booking webhook is public for JWT boundary only; the route validates Bearer `UNIVERSAL_WEBHOOK_TOKEN` before creating CRM bookings. |
| `POST /leads/webhook/maysternya-availability` | leads | Maysternya bot availability webhook is public for JWT boundary only; the route validates Bearer `UNIVERSAL_WEBHOOK_TOKEN` before exposing scoped booking slots. |
| `GET /leads/webhook/status` | leads | Read-only webhook readiness endpoint exposes configured flags and dry-run instructions without secrets for external delivery smoke checks. |

## Query-Token JWT Exceptions

Query-token auth is not a general fallback. It exists only for `GET` endpoints
that are opened with `window.open`, where the browser cannot attach an
`Authorization` header. These routes still authenticate as normal JWT requests
after `middleware/apiAuthBoundary.js` converts the approved `?token=` value into
a bearer header.

| Entry | Example | Client | Reason |
| --- | --- | --- | --- |
| `GET /graduation/quotes/:id/proposal` | `/graduation/quotes/123/proposal` | `js/graduation.js` | Proposal HTML is opened with `window.open`, where the frontend cannot attach an Authorization header. |
| `GET /graduation/catalog/export` | `/graduation/catalog/export` | `js/graduation.js` | Print-ready catalog HTML is opened with `window.open`, where the frontend cannot attach an Authorization header. |

Generic protected endpoints must keep rejecting `?token=`. The focused coverage
for this boundary lives in `tests/auth-boundary.test.js` and route-level smoke
coverage lives in `tests/route-smoke.test.js`.

## Done Marker

This pack is considered done when all of these remain true:

- `npm run check:auth-boundary` passes.
- `npm test` includes `npm run check:auth-boundary`.
- `middleware/apiAuthBoundary.js` imports route manifests from
  `config/authBoundary.js`.
- No route file handles `req.query.token` directly for JWT auth.
- New public or query-token exceptions update `config/authBoundary.js`,
  `docs/AUTH_BOUNDARY.md`, and focused tests in the same commit.

## Task 8 Public Integration Audit Matrix

The central allowlist only skips JWT parsing. It never authenticates a machine
client. Every integration row below has a route-level guard that executes before
its business service; a user JWT, role, `action_allowlist`, or `action_denylist`
is not an integration credential.

| Method + path | Owner | Authentication mechanism | Replay / idempotency | Business context | Public response |
| --- | --- | --- | --- | --- | --- |
| `POST /telegram/webhook` | telegram | Telegram secret header, required | Provider retries; chat/thread persistence uses upserts | Configured bot scope | Empty acknowledgement or 403 |
| `POST /omni/webhook/telegram` | omnichannel | Per-channel secret, required | Omni deduplicates inbound messages by conversation + external ID | Request-scoped installed channel | Generic acknowledgement or 403 |
| `POST /omni/webhook/viber` | omnichannel | Viber HMAC, required | Omni lifecycle/inbound canonical persistence | Request-scoped installed channel | Provider acknowledgement or 403 |
| `POST /omni/webhook/sms` | omnichannel | SMS secret, required | Omni lifecycle/inbound canonical persistence | Request-scoped installed channel | Generic acknowledgement or 403 |
| `GET /omni/webhook/meta` | omnichannel | Meta verify token, required | Verification challenge only | Installed Meta channel | Challenge or 403 |
| `POST /omni/webhook/meta` | omnichannel | Meta HMAC, required | Omni canonical inbound persistence | Request-scoped installed channel | Generic acknowledgement or 403 |
| `GET /omni/webhook/whatsapp` | omnichannel | WhatsApp verify token, required | Verification challenge only | Installed WhatsApp channel | Challenge or 403 |
| `POST /omni/webhook/whatsapp` | omnichannel | Meta app-secret HMAC, required | Omni canonical inbound persistence | Request-scoped installed WhatsApp channel | Generic acknowledgement or 401 |
| `POST /omni/webhook/binotel` | omnichannel | Binotel secret, required | Omni lifecycle/inbound canonical persistence | Request-scoped installed channel | Generic acknowledgement or 403 |
| `POST /omni/bridge/v1/*` | omnichannel | Connector Bearer token + exact bridge/account/business scope | Event ID and command ID ledgers | Credential-bound Viber Personal connector | Protocol-only ACK/result without message content or secrets |

The Viber Personal machine boundary is implemented in
`services/omni-viber-personal-bridge.js` and its scope, authentication,
deduplication, and stale-heartbeat behavior are covered by
`tests/omni-viber-personal-bridge.test.js`.
| `POST /checkbox/webhook` | checkbox | EventGenix HMAC over raw body, required | Provider event ID + payload hash dedupe; lookup job idempotency | Matched fiscal operation/profile only | Generic accepted/replay/auth error |
| `POST /report-bot/webhook` | report-bot | Telegram webhook secret, required | Provider retries; submit mutations have their own key | Configured report bot | Empty acknowledgement or 403 |
| `POST /report-bot/submit` | report-bot | Bot API key, required | Deterministic submit idempotency key | Configured report bot | Scoped acknowledgement or 403 |
| `GET /report-bot/on-duty` | report-bot | Bot API key, required | Read-only | Configured report bot | Scoped bot payload or 403 |
| `GET /report-bot/summary` | report-bot | Bot API key, required | Read-only | Configured report bot | Scoped bot payload or 403 |
| `GET /report-bot/accounts` | report-bot | Bot API key, required | Read-only | Configured report bot | Scoped bot payload or 403 |
| `GET /report-bot/submissions` | report-bot | Bot API key, required | Read-only | Configured report bot | Scoped bot payload or 403 |
| `ANY /hermes/*` | hermes | Hermes API key / integration Bearer secret, required | Hermes mutation guard and idempotency keys | Narrowed configured actor role/business-context scope; user `action_allowlist` / `action_denylist` is stripped from the machine actor | Documented scoped payload or generic auth error |
| `POST /personal-accounts/sync` | personal-accounts | Report-bot API key, required | Account identity key | Personal-account owner scope | Scoped payload or 403 |
| `GET /personal-accounts/my` | personal-accounts | Report-bot API key or verified owner JWT | Read-only | Personal-account owner scope | Scoped payload or 401/403 |
| `POST /personal-accounts/:accountId/grant` | personal-accounts | Report-bot API key or verified owner JWT | Account + Telegram identity key | Personal-account owner scope | Scoped acknowledgement or 403 |
| `DELETE /personal-accounts/:accountId/access/:userId` | personal-accounts | Report-bot API key or verified owner JWT | Account + Telegram identity key | Personal-account owner scope | Scoped acknowledgement or 403 |
| `GET /personal-accounts/:accountId/transactions` | personal-accounts | Report-bot API key or verified owner JWT | Read-only | Personal-account access scope | Scoped transaction list or 401/403 |
| `POST /personal-accounts/:accountId/transactions` | personal-accounts | Report-bot API key or verified owner JWT | Canonical transaction write | Personal-account access scope | Scoped acknowledgement or 401/403 |
| `POST /kleshnya/webhook` | kleshnya | Bridge secret, required | Bridge-owned response handling | Bridge scope | Scoped acknowledgement or 403 |
| `GET /kleshnya/pending-messages` | kleshnya | Bridge secret, required | Canonical pending queue | Bridge scope | Scoped queue or 403 |
| `POST /kleshnya/sync-chat` | kleshnya | Bridge secret, required | Bridge request contract | Bridge scope | Scoped reply or 403 |
| `POST /music/library/generate-music/callback` | music | Callback secret, required | Non-destructive callback audit record | Music provider scope | Generic acknowledgement or 403 |
| `POST /leads/webhook/universal` | leads | Universal Bearer token, required | Lead upsert: context + source + external ID | Normalized public context | Lead ID/dry-run only or 401 |
| `POST /leads/webhook/maysternya-booking` | leads | Universal Bearer token, required | Canonical booking conflict/idempotency behavior | Forced `maysternya_doli` | Scoped booking/dry-run only or 401 |
| `POST /leads/webhook/maysternya-availability` | leads | Universal Bearer token, required | Read-only projection | Canonical Maysternya scope | Scoped slots only or 401 |
| `POST /guest-chat/join` | chat | Single-use link token, required | Token is consumed once, atomically | One event guest chat | Session cookie for an unconfirmed guest, or a uniform 404 |
| `GET /guest-chat/:inviteId/me` | chat | HttpOnly guest session cookie bound to one invitation, required | Read-only | One event guest chat | Own session status or 401 |
| `GET /guest-chat/:inviteId/messages` | chat | HttpOnly guest session cookie bound to one invitation, required | Read-only | One event guest chat | Own guest chat since confirmation, or 401/403 |
| `POST /guest-chat/:inviteId/messages` | chat | HttpOnly guest session cookie bound to one invitation, required | Rate limited; no retry key | One event guest chat | Own message or 401/403 |
| `GET /guest-chat/:inviteId/stream` | chat | HttpOnly guest session cookie bound to one invitation, required | Read-only; server closes it when access ends | One event guest chat | Own guest chat events or 401/403 |
| `GET /leads/webhook/status` | leads | None: public readiness state only | No mutation | No business record access | Boolean configured flags and static dry-run instructions |

All remaining entries in the public allowlist are non-integration endpoints:
`ANY /auth/*`, `GET /health`, `GET /ready`, `GET /health/deep`, `GET /version`,
`POST /demo/login`, `GET /demo/scenarios`, `GET /status/public`,
and `POST /leads/landing`. They retain their
route-owned authentication, rate-limiter, or read-only contracts and are not
machine business integrations.

### Guard and Test Ownership

Route guards: `routes/telegram.js`, `routes/omnichannel.js`,
`routes/checkbox-webhook.js`, `server.js`, `routes/report-bot.js`, `middleware/hermesAuth.js`, `routes/hermes.js`, `routes/hermes-schedule.js`,
`routes/personal-accounts.js`, `routes/kleshnya.js`, `routes/music.js`, and
`routes/leads.js`. Event guests: `routes/guest-chat.js` with `services/eventGuestChat.js`.

Focused coverage: `tests/auth-boundary.test.js`,
`tests/event-guest-chat.test.js`, `tests/integration/event-guest-chat.integration.test.js`,
`tests/omni-provider-lifecycle.test.js`, `tests/checkbox-webhook-reconciliation.test.js`, `tests/hermes-auth.test.js`, `tests/hermes-schedule-routes.test.js`,
`tests/personal-accounts-jwt-telegram.test.js`, `tests/kleshnya.test.js`, and
`tests/route-smoke.test.js`.
