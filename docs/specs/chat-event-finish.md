# After an event: the chat goes to the archive, the team is asked how it went

Owner decisions: 2026-12-29 (archive after 7 days) and 2026-12-28 (document «Чат як Telegram», idea 34а). Built on the event card
(`docs/specs/chat-booking-card.md`) and the record cards (`docs/specs/chat-record-cards.md`).
Access record: `docs/access-decisions/ACCESS-2026-12-29-event-feedback.md`.

Both rules are off after the release. The owner switches them on in the settings of the general chat.

## The chat of an event goes to the archive (`chat_event_archive`)

- 7 days after the end of the event the minute job sets the flag that «Архівувати» sets. No message, file or member is deleted.
- The date is the one the booking has now. A moved event counts from its new date, a cancelled one from the date it had.
  A booking without a proper date or a deleted booking: the chat stays.
- «Відновити» in «Архів» returns the chat with one press, for whoever may archive it (`canManageChatChannel`). There is no
  question before it any more, for every channel: a restore loses nothing.
- The rule archives a chat once at most (`chat_event_archive_marks.archived_at`). A chat a person returned after the event stays also
  when nobody writes there again.
- People who write there now are not interrupted: a message of a person in the last 24 hours postpones the archive.
- A guest is never cut off by the rule. Any archiving ends the access of guests for good, also after a restore (migration 500,
  ACCESS-2026-12-26-chat-guests), so the rule does nothing while the chat has a link that is neither expired nor revoked, used or
  not. The longest term is 30 days. A message in the guest chat in the last 24 hours postpones the archive like one of the team.
  A person who archives by hand still ends guest access, as before.
- **Switching on.** `GET /api/chat-cards/rules` says how many chats would go at once (`backlog`), the person confirms the number, and
  `PATCH` refuses (409) without a number or when there are more by now. The job takes 50 chats a minute.

## The question to the team (`chat_card_feedback`)

- When the last program of a confirmed event is over, one card «Як пройшло свято?» goes to the general chat with a limited audience:
  the animators written into the event, and the admins and waiters on shift at its end. They must be members of the general chat
  and able to open the event card (`canOpenEventCard`).
- Two buttons save at once: «Усе добре», «Були проблеми». Then a line of text (up to 500 characters) with its own button.
- One answer per person and event (`event_shift_feedback`). It can be changed for 7 days. A repeated press changes nothing.
- A person sees only their own answer on the card. Other answers are on the page of the booking (`booking-summary.html`, never
  printed) and in the card of the customer, for `chat.event_feedback.view`.
- Nobody to ask: tried again every minute for two hours after the end.
- **Switching on.** Only events that end after it are asked about, so there is no backlog.
- Customers get nothing. The request for a review (`checkAutoReviewRequests`) is separate and not touched.
- Cancelled: «Свято скасовано». Moved ahead after the question: «Свято ще не завершилось», and the same card opens again after the
  new end. No second message is sent.
- Answers are never in messages, events, queues, push or search.

## Not here

- The immediate alert about a problem and the morning summary (34б), sums (34в). A reader takes the rows of `event_shift_feedback`
  with `outcome = 'problem'`; the index is on `(business_context, updated_at)`.
- The booking window on the timeline is protected (`docs/TIMELINE_PROTECTED_SURFACE.md`), so the answers are not in it.
- The booking does not say which waiter served it, so every waiter on shift at the end is asked.

## How to check

`npm run test:integration:chat-cards`, `npm run test:browser:chat-cards`, `node --test tests/chat-event-finish.test.js`.
