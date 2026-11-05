# Local Telegram delivery transport preparation

Base: production0.83.9/9833890d. This candidate is local only. It does not
activate a sender, discover a token, choose recipients, change bot webhooks,
create an API or register a scheduled consumer. Shared Telegram integrations
and the deployed diagnostic observer are unchanged.

## Transport contract

`createTelegramDeliveryTransport` requires an explicitly approved bot token
and a message renderer. It must be supplied to the existing one-event
`createNotificationDelivery` executor, with an independently approved
owner-only recipient resolver. Calling the transport directly bypasses the
outbox guard and is not a supported delivery workflow.

The transport performs one HTTPS POST to Telegram's fixed `sendMessage`
endpoint. Plain text and bounded callback-only inline buttons are accepted;
the renderer cannot override the chat, parse mode, method, URL or paid options.
Paid broadcasts and link previews are disabled. A successful receipt must
identify the expected private chat and a valid message ID. No group/username
fallback, token lookup, automatic retry, webhook takeover or getUpdates call
is included.

The overall deadline is at most15seconds, including rendering and response
reading. Caller cancellation is honored. Responses are capped at64KiB;
redirects, timeout, network error,5xx, malformed response and inconsistent
receipts remain unknown. No raw URL/token, API error description or task text
is returned in errors. A clear4xx rejection is distinct from an unknown send.
Telegram429requires a validated1..86400second `retry_after`; the transport
returns that delay without sleeping or sending another request.

This follows the official [Bot API request/response contract](https://core.telegram.org/bots/api#making-requests),
[sendMessage](https://core.telegram.org/bots/api#sendmessage) and
[ResponseParameters](https://core.telegram.org/bots/api#responseparameters).
Telegram does not document an event-ID deduplication guarantee for this
request; local event IDs are not treated as one.

## Durable retry scheduling

The one-event executor passes a definite rejection's `retryAfterSeconds` to
canonical `failNotificationOutboxEvent`. Its optional bounded integer defaults
to0 for existing callers. One parameterized UPDATE stores the greater of the
existing retry backoff and provider cooldown in `available_at`; no transaction
is held open over HTTP, no extra scheduling query or timer is added. Attempt
limits and dead-letter behavior remain unchanged. Unknown send/ack outcomes
retain the existing quarantine/no-expired-reclaim behavior.

## Verification and CI placement

- Transport tests use injected fake responses only; no real Telegram request.
- The existing HRfullstack entry point adds three compact delivery PostgreSQL
  cases from `crm-telegram-delivery-postgres.test.js`.
  It verifies sent replay, existing ambiguity guards,
  a900second provider cooldown, unchanged60second default, invalid delay
  rejection and durable prevention of another ambiguous send.
- The parent runner retains its fixture advisory lock throughout startup,
  testing and cleanup; this child does not acquire the same lock again.
- The transport unit file runs once in the existing `test:crm-automation`
  command. No workflow/job, dependency, lockfile, migration or permission change.
- Local PostgreSQL verification uses a newly created loopback-only owned
  database, not a production copy or the retained recovery fixture. A full
  hosted exact-SHA CI and production sender test are still future gates.

## Activation remains blocked

The owner reconfirmed the Hermes computer is unavailable. Missing facts:
actual sender/process inventory, recipient/bot ownership, a validated renderer
and recipient resolver, fencing of all older consumers, and an exact backlog
decision. Public proxy logs cannot prove process shutdown or private traffic
absence. New production sender flags remain absent; they must stay inactive.

After those facts exist, prepare a separate exact release/cutover scope with
one approved event, one confirmed personal recipient and cutoff, a dry-run
mapping, external fencing proof, a rollback that cannot reactivate two
consumers, and manual resolution for unknown receipts. Do not reuse the
completed OCR scopes, replay backlog, delete queues/history, revoke shared
tokens, or remove old adapters based only on names. Retained business functions
and independent Telegram integrations are not cancelled by this preparation.
