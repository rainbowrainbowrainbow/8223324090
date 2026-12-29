# Wishes for the schedule

Idea 31 of the chat plan. People say which days do not suit them before the manager composes the schedule.
Off after the release. Access: `docs/access-decisions/ACCESS-2026-12-29-schedule-wishes.md`.

## The question

- Switch: «Особисто: побажання до графіка» in the settings of the general chat (`chat_personal_schedule_wishes`).
- Sent one day before the task «Виставити графік» is created, 10:00–21:00 Kyiv time. If the server was down that day, the
  question comes on the day of the task. The days come from the rule of the task (`parkScheduleRule`), never from its text.
- Asked: active people of the enabled groups of the task whose schedule for the period still has open days, once per person
  and period (`schedule_day_wishes`). People without a CRM account in the park cannot be asked; the manager sees their names.
- A card in the personal «CRM» conversation: a small calendar of exactly those days, «Готово» and «Мені все підходить».
  The message holds a neutral text and the number of the card; the days come from the server for its owner only.

## The answer

- May be changed until every day of the person in this period is filled, or until the period begins. The server checks it.
- A choice not sent yet stays on the screen when the network is lost.
- An answer given on a later day than the question is marked «відповідь пізно» for the manager.
- No days and «Мені все підходить» are the same answer.

## The manager

- `/staff`: a list above the schedule (who asks for what, who has not answered, who is fine, who could not be asked) and
  «просить вільний» in the cells of these days.
- The task «Виставити графік»: the same list, only for the groups of this task.
- Nothing is written into the schedule, attendance or payroll. A wish does not block a shift.

## Not done

Reminders to those who did not answer, reasons for a wish, swaps of shifts and changes of a ready schedule in the chat
(rejected by the owner on 2026-12-16), other businesses (they have no schedule rule and no chat).

## Checks

`npm run test:integration:schedule-wishes`, `npm run test:browser:schedule-wishes` (local only),
`node --test tests/schedule-wishes.test.js`.
