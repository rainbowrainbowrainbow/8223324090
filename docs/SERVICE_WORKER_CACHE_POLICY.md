# Event Genix Service Worker Cache Policy

This document records the intended Service Worker API cache and offline
mutation policy for Event Genix. The machine-readable ownership manifest is
`config/serviceWorkerPolicy.js`; `npm run check:service-worker-policy` verifies
that `sw.js`, this document, and `tests/service-worker-policy.test.js` stay
aligned.

## Why This Exists

Event Genix is an authenticated CRM. Private API data must not be served from
stale Cache Storage by default, and failed mutations must not be replayed later
unless a specific endpoint has reviewed conflict behavior.

The rule going forward is simple: `sw.js` pre-caches only a minimal offline
shell, while runtime assets use an `explicit-public-allowlist`. API GET and
static runtime caching are both `default-deny`. Offline mutation replay is
`disabled-until-reviewed`.

## Runtime Files

| Area | File | Notes |
| --- | --- | --- |
| Service Worker runtime | `sw.js` | Contains the browser-executed policy copy and fetch strategies. |
| Ownership manifest | `config/serviceWorkerPolicy.js` | Defines reviewed API cache entries, sensitive prefixes, and disabled mutation replay. |
| Focused tests | `tests/service-worker-policy.test.js` | Exercises runtime policy helpers in a VM context. |
| Guard script | `scripts/check-service-worker-policy.js` | Compares runtime policy, manifest, docs, and test anchors. |

The Service Worker also keeps `park-offline` as the legacy offline IndexedDB
name and supports explicit `CLEAR_PRIVATE_CACHES` and `INVALIDATE_CACHE`
messages for private cache cleanup. `js/auth.js` owns the single guarded
registration entrypoint; it registers `/sw.js` only after authentication has
succeeded.

`CLEAR_PRIVATE_CACHES` must run through `event.waitUntil(clearPrivateCaches())`
and delete every `event-genix-api-*` and `event-genix-v*` Cache Storage
namespace plus the legacy `park-offline` database. It then best-effort restores
only the reviewed public app shell. This keeps logout/account switches from
leaving stale API responses, authenticated navigations, private uploads, or
old offline mutations behind.

## Offline Shell and Static Assets

`APP_SHELL_POLICY` in `config/serviceWorkerPolicy.js` is the reviewed install
manifest. It contains only `/index.html`, `/manifest.json`, `/chat-manifest.json`, and the base,
auth, layout, dark-mode, and responsive CSS required to render a useful
offline login shell. `/index.html` is the sole canonical document key: `/` is
not precached, and a successful root navigation is written under the same
`/index.html` cache key.

Shell files are always requested with `cache: 'reload'`. The server allows browsers
to keep `.css` for a week, and the shell URLs carry no `?v=`, so a plain request
could copy the previous release's styles into the new release's cache.

Cache Storage errors never replace a network answer: a failed read counts as a
miss and a failed write is only logged.

Navigations stay `network-first`. When offline, they fall back to the cached
`/index.html` shell. Only `/` and `/index.html` network responses may refresh
that canonical document key.

`/chat` is the one other page kept for offline use. `chat.html` is a public
static file, the same for everyone; messages and people come from `/api`, which
stays network-only. A successful `/chat` or `/chat.html` navigation is stored
under the single key `/chat`, so ids in the address are never written to the
cache, and that copy answers any `/chat?...` address offline. A new release
drops the previous cache, so its install stores the page again together with the
scripts and styles named in its markup, but only on a device that has used the
chat. That step has a time limit and cannot fail the install. Sign-out removes
the copy with the other runtime caches. No other page navigation is retained.

Runtime static caching is an explicit public allowlist: `/manifest.json`, `/chat-manifest.json`,
`/css`, `/js`, `/images`, `/assets`, and `/landing`. These paths may use the
cache only without an `Authorization` header. `/uploads` and every unknown
runtime asset path remain network-only, so future private asset locations do
not become cacheable by accident.

## Shared To The Chat

`chat-manifest.json` declares a `share_target`, so Android offers «Genix Чат» in its share menu. The system
posts to `/chat-share`; the worker answers it itself and nothing reaches the server. The shared files and text
wait in the `genix-chat-share` cache, outside the release caches, because the person may have to sign in first.
`js/chat-share-target.js` shows them only in the chat after sign-in and deletes them after sending or cancelling.
Leftovers are deleted an hour later, when the chat is next opened. Files over 10 MB are named but never
copied. The worker never sends anything by itself.

`bindSharedChatFiles` in `js/auth.js` is the only place that decides whose the files are:

- Sign-out on any page deletes the whole cache.
- The entry `/__chat-share/account` holds the id of the last signed-in account. The worker writes it into every
  new share. When another account signs in or opens the chat, shares of the previous one are deleted and the
  chat says so.
- After an expired session the files stay for the same person. Nobody else is shown them.
- Files shared after a sign-out, when nobody is signed in, have no owner. They go to the first person who signs
  in within 15 minutes; the phone cannot tell who shared them. Older ones are deleted at the sign-in.

If the phone has no room for the chat outbox, the share stays until its messages have been sent.

## API GET Cache Allowlist

Only public, non-user-specific GET endpoints may be cached by the Service
Worker:

| Entry | Owner | Reason |
| --- | --- | --- |
| `/api/version` | settings | Public version metadata is non-user-specific and safe for offline smoke reads. |
| `/api/status/public` | status | Public status metadata is intentionally unauthenticated and non-user-specific. |

Even these endpoints must stay network-only when the request has an
`Authorization` header.

## Sensitive API Prefixes

These prefixes are documented as sensitive guardrails and must remain
network-only for Service Worker API GETs and disabled for offline mutation
replay:

`/api/auth`, `/api/backup`, `/api/telegram`, `/api/report-bot`,
`/api/finance`, `/api/chat`, `/api/hr`, `/api/customers`, `/api/reports`,
`/api/report-agent`, `/api/dashboard`, `/api/analytics`, `/api/leads`,
`/api/staff`, `/api/tasks`, `/api/bookings`, `/api/warehouse`,
`/api/designs`, `/api/sound`, `/api/profile`, `/api/users`, `/api/settings`,
`/api/search`, `/api/notifications`, `/api/push`, `/api/kleshnya`,
`/api/copilot`, and `/api/omni`.

This list is not the only protection. The runtime policy is still default-deny
for every `/api/*` GET that is not in the explicit allowlist.

## Offline Mutation Replay

`MUTATION_QUEUE_ALLOWLIST` is intentionally empty. Mutations under `/api/*`
should fail with an offline-aware `503` response when the network is down
unless a future pack reviews a specific endpoint, user conflict handling,
idempotency, and focused tests.

## Done Marker

This pack is considered done when all of these remain true:

- `npm run check:service-worker-policy` passes.
- `npm test` includes `npm run check:service-worker-policy`.
- New Service Worker API cache entries update `config/serviceWorkerPolicy.js`,
  `sw.js`, `docs/SERVICE_WORKER_CACHE_POLICY.md`, and focused tests in the same
  commit.
- App-shell changes update `APP_SHELL_POLICY`, `sw.js`, this document,
  `config/cssSurface.js`, `docs/CSS_SURFACE.md`, and focused tests in the same
  commit.
- `MUTATION_QUEUE_ALLOWLIST` remains empty unless a reviewed endpoint has
  conflict handling, idempotency, and tests.
