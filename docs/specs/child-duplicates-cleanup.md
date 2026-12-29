# Cleanup of children stored twice on one card

Status: prepared, not run. Real customer records change only after the owner approves the block
below with real numbers in it. This is a **Red** action under `AGENTS.md`: a bulk change of real
customer records, outside any ordinary release approval. No migration, release step or server code starts the cleanup.

Code: `services/customerChildDuplicates.js`, command `scripts/customer-child-duplicates.js`.

## Where new duplicates come from

- Step 1 of `repeat-sales-calls.md` (migration 519) stopped repeats from saving the same lead again.
- Another lead of the same family with the same name and full birthday no longer adds a second row
  (`isSameShownChild` in `services/customerChildren.js`). The card keeps one child, and a row in
  `customer_child_removals` with `duplicate_of` remembers that this lead lists the child too.
- A second row still appears when the new lead spells the name differently, has another birthday or
  none, has a placeholder instead of a name, or brings a note the card does not have. Names are never
  guessed and a note is never lost, so these stay for a person. It also appears when a lead that
  already has its own row is corrected to match a child of another lead.
- After a lead stands behind another row, a later change of the note in that lead is visible in the
  lead only, not on the card. `audit:lead-customer-children` may list such a lead as
  `missing_customer_child`; that is expected.

## What counts as a certain duplicate

All of these hold:

- the same business, the same customer card (not archived), both rows visible;
- the same full birthday and the same name. Only letter case, spaces, apostrophes and word order are
  ignored (`childIdentityName`). Another name with the same date is another child: twins stay two rows;
- the hidden row is a plain copy made by a lead sync or the old child fields. It has no dietary data,
  booking, education group or attendance, card edits, review or review mark. An unknown source counts
  as a person's row;
- no other row would lose sight of a note, and the hidden copy cannot come back with the next save.

At most one row of the group may hold data of its own, and that row stays. Everything else is doubtful:
the script counts it and never touches it.

## What the cleanup does

- Nothing is deleted. The copy gets the existing `manual_review.superseded` mark, which hides it from
  the card, birthdays and the call queue. Its id, name, date, lead and all other data stay.
- `source_kind` gets the suffix `_duplicate`, so the lead sync no longer pairs with it, and a row in
  `customer_child_removals` stops the lead from adding the child again.
- The previous source kind, time of change, run id, actor, kept child and removal id are stored in
  `source_payload.duplicate_cleanup`. That is why no undo table is needed.
- One transaction per business. It locks the cards, decides again on the locked rows, and stops
  without a trace if there are more rows or families than approved, or if a table it does not know
  points at children. A second run changes nothing.
- If the lead of the kept row drops the child while the hidden row's lead still lists it, the child
  stays on the card with the review mark (`childrenOfOtherSources` in `services/customerChildren.js`,
  which reads `duplicate_of` in `customer_child_removals`).
  **The release with this function must be live before the cleanup runs.**

The undo returns the rows of one run exactly, dates included, except two groups. It skips and counts
them, and the rest still comes back:

- `removedSince`: after the cleanup the child was removed from the card, or the kept row was replaced
  in a manual review;
- `changedSince`: the hidden copy was changed since, or the old child form wrote a new row in its place.

## Steps for the operator

Take the branch or the release that contains the script. `DATABASE_URL` is never used. Set
`CHILD_DUPLICATES_READONLY_DATABASE_URL` for counting (`PRODUCTION_READONLY_DATABASE_URL` also works).

1. Count. Read-only transaction, prints numbers only, no names, phones or ids:

   ```bash
   node scripts/customer-child-duplicates.js report
   ```

2. Put `certainRows` and `certainFamilies` of one business into the block below and ask the owner.
   Check that a recent database backup exists and note its time.
   Choose a time outside working hours: the cleanup locks the customer cards it changes.
3. After the approval, with `CHILD_DUPLICATES_WRITE_DATABASE_URL` set for this process only:

   ```bash
   node scripts/customer-child-duplicates.js clean --business-context event_genix --apply --max-rows N --max-families M --actor "NAME" --confirm CLEAN_CUSTOMER_CHILD_DUPLICATES
   ```

   Keep the printed `runId`: the undo needs it.
4. Run the report again: `certainRows` is 0 and the doubtful numbers are the same as before.
5. Undo, first without `--apply` to see the count:

   ```bash
   node scripts/customer-child-duplicates.js restore --business-context event_genix --run-id ID
   node scripts/customer-child-duplicates.js restore --business-context event_genix --run-id ID --apply --max-rows N --confirm RESTORE_CUSTOMER_CHILD_DUPLICATES
   ```

   The answer shows how many rows return and how many are skipped (`removedSince`, `changedSince`).
   If the run id is lost, it is in `source_payload.duplicate_cleanup.run_id` of the hidden rows.

## Report fields

| Field | Meaning |
| --- | --- |
| `certainRows`, `certainFamilies` | copies the cleanup would hide, and their families |
| `doubtfulCases`, `doubtfulFamilies` | cases for a person, and their families |
| `affectedFamilies` | families with either of the two |
| `sameBirthdayOtherNamesPairs` | same date, different names: separate children, for information only |

Reasons in `doubtfulByReason`: `several_rows_with_own_data`, `different_notes`, `note_only_on_copy`,
`old_form_would_restore_copy`, `placeholder_name` ("Дитина", "Іменинник"), `same_name_birthday_missing`,
`same_name_other_birthday`, `same_birthday_name_missing`, `renamed_on_card`, `renamed_in_lead`.

## Approval text for the owner

Replace N and M with the numbers from step 1.

```text
Що зміниться: на картках клієнтів зникнуть з очей зайві копії тієї самої дитини.
Кого зачепить: M сімей, N зайвих записів. Самі діти лишаються на картках.
Як повернути: командою за номером запуску. Не повернуться копії дітей, яких після чистки прибрали з картки або уточнили вручну, і копії, які після чистки змінили.

УВАГА · CHILD-DUPLICATES-CLEANUP

Дія: приховати N точних копій записів дітей у M сімей Парку.

Наслідки:
1. Дитина, записана двічі з тим самим ім'ям і датою, буде на картці один раз.
2. Записи з алергією, бронюванням, групою чи ручними правками лишаються.
3. Близнюки й діти з різними іменами лишаються окремими записами.
4. Копія не видаляється з бази. Звичайне збереження старого ліда її не повертає. Новий лід із тим самим ім'ям і датою другого запису не створить, але інше написання імені, інша чи відсутня дата або нова примітка ще можуть його створити.
5. Сумнівні випадки не змінюються, їх потім розбере менеджер.

Межі: лише записи дітей у картках клієнтів Парку, не більше N записів і M сімей. Бронювання, гроші, інші компанії не змінюються.
Відкат: команда повернення за номером запуску. Вона пропустить і порахує копії дітей, яких після чистки прибрали з картки або уточнили вручну, і копії, які після чистки змінили.
Потрібний дозвіл: «Дозволяю блок CHILD-DUPLICATES-CLEANUP».
```

## Doubtful cases: proposal for the manager

Not built. No new page is needed: the customers page already has the tab "Уточнення даних дітей"
(`GET /api/customers/children-review`, permission `customers.children.review`).

- Add a block "Можливо, це одна дитина": one line per case with both rows side by side (name, birthday,
  allergy, note, group, booking, where the row came from) and one sentence saying why it is asked.
- Three answers: "Одна дитина" (choose the row to keep), "Різні діти", "Не знаю" (asks the parents at
  the next conversation). Never preselect an answer.
- "Одна дитина" hides the other row with the same mark and undo as here. If both rows hold data, the
  manager first sees what each has; allergies are always joined, never dropped. A row in an education
  group must be the one kept.
- "Різні діти" must be remembered by the two child ids, or the question returns. That needs a small
  table and a migration number from the coordinator.
- Fix the three review defects in `repeat-sales-calls.md` ("Fix first, before the queue") first: today a
  review detaches a child from its group.

## Birthday lists

The Telegram birthday messages (`queryCustomersByChildBirthday`) and the upcoming birthdays list
(`queryUpcomingBirthdayRows`) skip hidden rows. The fix is in this same branch and must be live before
the cleanup: otherwise a child removed from the card, or an old birthday that was corrected, would
still be announced from the hidden copy.

Known and not changed here: the search and enrolment of education groups (`routes/education-groups.js`,
`services/educationGroups.js`) still accept hidden rows, from a review or from this cleanup.

## Checks

`tests/customer-child-duplicates.test.js` (rules and command) and
`npm run test:integration:child-duplicates:isolated` (PostgreSQL, invented families; also part of the
`omni-links` step of Full CI).
