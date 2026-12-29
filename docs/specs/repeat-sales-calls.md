# Repeat sales: birthday call queue

Status: concept chosen by the owner on 2026-12-28 ("Черга дзвінків"). The queue is
built on `claude/repeat-sales-queue` and ships switched off. See "As built" at the end.

## Goal

30 days before a child's birthday the duty manager gets the family in a call
queue, phones the parents and records the result in one or two taps. The owner
sees how many parties were booked after those calls.

## Owner decisions

1. The duty manager calls.
2. UI is the call queue: one task per day in "Мій день" opens families one by one.
3. A call is credited automatically with a party the family books within 60 days
   after it. Nobody marks this by hand.
4. Both warm and cold families are called.

Defaults set without the owner, easy to change:

- Warm: at least one past confirmed party. Cold: a customer card with a child's
  birthday and no past confirmed party; a cancelled party does not make it warm.
- No discount or gift at launch.

## Rules

- Lead time is a setting, default 30 days. A child whose birthday is added late
  enters the queue immediately if 7-30 days remain; under 7 days only the
  existing Telegram reminder applies.
- Queue order: warm families first, then cold; nearest birthday first in each.
- Cold families carry a visible "Ще не святкували" label and a different opening
  hint: introduce the park, never mention a previous party.
- Results are reported separately for warm and cold. Save the group on the call
  record when it is created; a cold family that books must not turn warm in past
  results.
- When the switch is first turned on, everyone with 7-30 days left enters at once.
  Show the owner the warm and cold counts before enabling it.
- One attempt record per child and birthday year. Closing the daily task must
  never recreate the call.
- Siblings with birthdays less than 14 days apart share one call; each child has
  its own result.
- Results: booking (opens the booking form with family and child filled in),
  thinking (callback date), no answer (next day; closes after 3 attempts on
  different days), refused (reason; no more calls for this child this birthday
  year), wrong number (fix it and stay in the queue).
- "Never call again" is a separate family-level flag and removes every child of
  that family.
- Unfinished calls move to the next day's duty manager.
- A child is already booked if a non-cancelled party linked to that child is
  within 30 days of the birthday. If the family has such a party with no child
  link and more than one child, show "whose party is it?" instead of a call.
- Children without a birthday are listed under the queue with an inline date.
- Credit needs a real conversation (booked, thinking or refused), not "no
  answer". A party counts once, for the latest conversation before it. Linked
  bookings and `extra_data.partyId` members are one party. Cancelled parties
  drop out.
- The 7-day team Telegram reminder skips children who are booked or refused and
  families flagged "never call".
- Park (`event_genix`) only. Every query is scoped by `business_context`.

## Reuse

| Need | Existing code |
| --- | --- |
| Upcoming birthdays, 29 February | `birthdayChildrenSql` in `services/customerBirthdaySegments.js`, `services/birthdayDates.js` |
| Children | `services/customerChildren.js` |
| Daily task and duplicate guard | `createTask` in `services/taskEngine.js` |
| Duty manager | `services/shiftTaskOwner.js` (in `claude/wave-20261228`, not in production yet) |
| 7-day reminder | `checkBirthdayReminders` in `services/scheduler.js` |
| Page look | `css/page-standard.css` |

## Data

Migration number is assigned by the project coordinator. Additive only, no
backfill of guessed links.

- Call record: business, customer id, child id, birthday year, warm or cold, status, attempts,
  callback date, refusal reason, conversation time, actor. Unique by business,
  child and birthday year.
- Booking-to-child link: booking id and child id, many to many.
- "Never call" flag on the family.

Traps found in the current code:

- Fixed in step 1: lead sync used to delete and re-insert children, changing their ids. Now a
  child keeps its id when one row matches unambiguously. Names are never guessed: they are equal
  only after normalising case, spaces, apostrophes and word order. The same birthday with another
  name is always a new row, because it may be a twin who must not inherit an allergy or a group.
  A birthday alone matches only when one side has no name.
- Accepted consequence: correcting a child's name in the lead creates a new row. The old row is
  deleted only if it holds nothing of its own. If it has dietary data, an education group or
  attendance, a booking, or edits made on the card, it stays on the card marked
  `needs_review` / `missing_in_source` in `source_payload`, for a person to sort out. The mark is
  cleared when the lead lists that child again. The mark is only in the data so far: showing it on
  the customer card is part of the call queue work. New tables that reference a child must be added
  to that check.
- Fixed in step 1: a synced child edited on the customer card was added again by the next lead
  save. Fields changed on the card win; the lead can still update the others but not erase them.
- Fixed in step 1: a child removed on the card came back with the next lead save. The removal is
  kept in `customer_child_removals` (migration 519) until the lead stops listing the child, so
  removing it from the lead, saving and adding it again brings it back, as does adding it on the
  card. `customers.child_name` follows the children really left on the card, so a removed only
  child does not come back through it. Removing a child in an education group on the card answers
  409 with an explanation, and the form puts the row back with all its data.
- One child can still have several rows: the same child in two leads of a family, a lead changed
  after a manual review, or a renamed child whose old row waits for review. The queue must make
  one call: group children by family and birthday, never by name, and show the manager every
  name in the group. Rows with the same name, and a `missing_in_source` row next to the others,
  may be one child: ask which one it is and give them one result, so a refusal covers them all.
  Unmarked rows with different names may be twins: still one call, but a result for each child.
- Rows that a manual review already replaced must stay out. Use `birthdayChildrenSql` from
  `services/customerBirthdaySegments.js`; `queryUpcomingBirthdayRows` and
  `queryCustomersByChildBirthday` skip them too.
- Duplicates created earlier stay in the data. The certain ones have a prepared cleanup with an undo,
  see `child-duplicates-cleanup.md`. This read-only query gives a list for manual review,
  not a count and not a basis for automatic cleanup: it includes twins, and misses the same child in
  two leads or next to a manually reviewed row.

```sql
SELECT e.business_context, e.customer_id, e.id AS edited_child_id, s.id AS duplicate_child_id,
       (EXISTS (SELECT 1 FROM education_group_members m WHERE m.child_id = s.id)
        OR EXISTS (SELECT 1 FROM education_attendance a WHERE a.child_id = s.id)) AS duplicate_in_education
FROM customer_children e
JOIN customer_children s ON s.business_context = e.business_context
 AND s.customer_id = e.customer_id AND s.lead_id = e.lead_id AND s.source_kind = 'lead_celebrant'
WHERE e.source_kind = 'customer_api'
  AND e.source_payload->>'previous_source_kind' = 'lead_celebrant'
  AND COALESCE(s.source_payload #>> '{manual_review,superseded}', 'false') <> 'true'
  AND COALESCE(e.source_payload #>> '{manual_review,superseded}', 'false') <> 'true'
  AND (LOWER(BTRIM(s.name)) = LOWER(BTRIM(e.name))
    OR s.birthday = e.birthday
    OR s.source_payload->>'input_index' = e.source_payload #>> '{previous_source_payload,input_index}')
ORDER BY 1, 2, 3, 4;
```

- `services/customerMerge.js` lists every table that references a customer. New
  tables must be added there, including the case where both cards have a record.
- `customer_children.booking_id` is the origin of the child record, not the
  party. Do not reuse it.

## Fix first, before the queue

Found by the third review of step 1 (not blocking it). Each starts with a failing test.

1. A manual review that answers with a new name creates a duplicate. Example: Dana (allergy) waits
   for review, the lead already added Diana; reviewing Dana as "Diana, nuts" leaves two Dianas.
   The review must update the child already on the card, or at least warn about them.
2. A manual review detaches the child from the education group: the card shows a new row while
   the group and attendance stay on the old id. The reviewed child must keep the old id, or the
   membership and its history must follow in the same transaction.
3. The review mark returns: saving the card clears it, the next lead save sets it again. A person's
   decision must hold until the lead's list of children changes. The comment on `markForReview`
   in `services/customerChildren.js` promises this already and is wrong today.

## Protected booking contract

Keep the child link in its own table and out of `services/booking.js` row
mapping, `/api/bookings/detail/:id` and the booking detail modal. The booking
form gains the "Чиє свято?" block. The link is saved by its own request after the booking is
saved, so the booking API and its payload do not change. No hash in `config/timelineProtectedSurface.js` should
change. If one does, stop and ask the owner for exact approval.

## Out of scope

Birthday calendar, automatic messages to parents, discounts, revenue figures,
other businesses, telephony.

## Order of work

1. Stable child ids on lead sync, with a failing test first. Done, accepted in `e24d8b4e3`.
   Next: "Fix first, before the queue", and show the review mark on the customer card.
2. Migration, call service, merge support.
3. "Чиє свято?" in the booking form.
4. Queue screen, daily task, results, Telegram filter. Starts only after
   `services/shiftTaskOwner.js` is in production.
5. Results screen.

Ship behind a switch that is off by default.

## Done when

- A child 30 days away appears once; closing the task and re-running the job
  creates nothing new.
- An existing party for that child prevents the call.
- The same child in two leads of a family gives one call. So does a renamed child with two rows,
  and the manager sees both names.
- For two siblings, refusing one and booking the other leaves both results right.
- After a refusal, neither the queue nor the 7-day reminder shows the child, also
  after a lead sync and after merging customer cards.
- A warm family with a later birthday is still shown before a cold one, and a cold
  family that books stays cold in the results.
- A party booked 60 days after a conversation is credited; day 61, a cancelled
  party and a call with no answer are not.
- Another business cannot read or change these records.

## Checks

Integration tests on a disposable PostgreSQL database for every item above, the
14 quick checks, `check:timeline-protected-surface` with unchanged hashes, real
clicks at 390 px and desktop width in both themes, Full CI on the branch, and an
independent reviewer.

## As built

- Migration 520 (tables only): `birthday_calls` (one row per child and birthday),
  `birthday_call_events` (every attempt), `customer_call_optouts` (never call),
  `booking_children` (whose party, or "not a birthday"). No settings are seeded, so 526 is not
  used. `birthday_calls_enabled` and `birthday_calls_lead_days` (14-60, default 30) appear when
  someone with `settings.advanced.manage` saves them on the screen.
- Rules: `services/birthdayCalls.js`. Links: `services/bookingChildren.js`. Daily task:
  `services/birthdayCallTasks.js`, from 09:00 Kyiv, one per day, unfinished ones are archived the
  next day. API: `/api/customers/birthday-calls`.
- Screen: "Клієнти → Дзвінки". While the switch is off the tab is visible only to people who can
  turn it on, and they see the warm and cold counts first. "Чиє свято?" is hidden too.
- A game zone visit is not a party (decided by the coordinator, easy to change): it does not take a
  child out of the queue, is not credited to a call and does not make a family warm. The one place
  for this rule is `partySql` in `services/birthdayCalls.js`. Bookings have no code for a visit, so
  it is recognised by the program name, only when the name is nothing but the game zone (or room)
  and a duration: "Ігрова зона, 2 години". Any other word makes it a party ("День народження в
  ігровій зоні"), and so does a menu or another program attached to the booking.
- A lesson or a series of lessons is not a party either (the owner left this to the coordinator).
  It is recognised by the kind of the record, never by the name: `lessonBookingSql` in
  `services/educationLessonBooking.js`. A party of the same family counts as before.
  A lesson does count as a party when a person marked a child in "Чиє свято?", when another catalog
  program (a quest) is attached to it, or when it was turned into a quest, animation, show or
  pinata: the server keeps the old lesson block there, but the label is the program's own. A
  lesson made from a quest program has the label "Заняття" or "Контроль" and stays a lesson, and so
  does a masterclass or an own category with a lesson block. A child marked in "Чиє свято?" makes a
  game zone visit a party too. "Nobody's birthday", a second teacher, an extra host, a menu and a
  visit do not turn a lesson into a party.
- Several cards with the same valid phone inside the Park are one family for the calls
  (`services/customerFamily.js`): one card in the queue with a hint about the other one, one answer
  for the same child, one conversation in the results. Links and records stay on card and child
  ids, the cards are neither merged nor changed. The phone is only a safeguard.
- A number on more than three active cards (the park's own number) or a stub of equal digits joins
  nobody: each card is its own family and a refusal stays on it.
- "Never call" belongs to the family. It is written on each of its current cards, also counts from
  an archived card, and only "Дозволити дзвінки" lifts it. No answer does.
- A failed "Чиє свято?" save never undoes the booking: the manager gets a message and can choose
  again by editing the booking. Until then the queue asks whose party it is.
- Any party the family books within 60 days is credited, including one marked "not a birthday".
  A party that took place before the conversation is not, even when entered later.
- Merging customer cards moves calls, attempts, opt-outs and links. An opt-out on either card wins.
- Both Telegram messages to the team (7 days before and on the day) leave out "never call"
  families, also while the calls are off.
- Rollback: turn the switch off. If the code is reverted, keep the tables: nothing older reads them.
