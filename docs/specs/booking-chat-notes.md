# «З чату»: a message or a photo kept in a booking

Owner decision: 2026-12-31, idea 24 («2а»). Access record: `docs/access-decisions/ACCESS-2026-12-31-booking-chat-notes.md`.

## What it does

- **«В бронювання»** in the menu of a chat message with a text or photos. A window offers the event of this chat first, then the
  nearest events, and a search (day and month, programme, room, number; names for people who work with customers). One tap adds.
- **«З чату»** in the card of a booking, under the comment, and in the history of a customer: the text, the photos, who added
  it and when. Without notes nothing is shown.
- **«Прибрати»** beside a note, for whoever added it and for people who may delete a booking.

## Rules (`services/bookingChatNotes.js`)

1. A note is a copy. Editing or deleting the message in the chat does not change it.
2. It belongs to the main booking by its id. A linked copy (second host) leads there. The kitchen and the programme of one banquet
   show the notes of each other. A cancelled booking does not open, but while its banquet goes on, its notes stay in the card of
   the banquet, also when the programme was taken out of it (the history keeps which banquet it was). A part that was
   detached and lives on, or was brought back, is an event of its own and takes its notes along.
3. The same message is kept once per event, also after two presses at once or a lost answer.
4. Adding needs both: the message is readable in its chat now, and the booking opens for this person.
5. Reading follows the comment of the booking (`services/bookingFieldAccess.js`): the free text needs `bookings.details.view` and
   `bookings.contacts.view`. Everybody else who opens the card gets only the notes they have added themselves.
6. Never copied: messages and cards with a limited audience and replies under them, messages and cards of the CRM, messages that
   vanish by themselves, polls, stickers, voice, video, files. A text of the CRM that a person has forwarded to another chat is a
   message of that person and can be added.
7. Photos are copied from the files of that very message and are given out only by `GET /api/booking-chat-notes/photos/:id`,
   with the same check as the text.
8. A removed note stays in the table with `removed_at`; nobody can read it. It can be added again.
9. Only the Park has a chat: in any other business the address answers 404 and the page does not ask.

## Not done on purpose

- The chat a message came from is not named: it may be a private one.
- Nobody is notified about a new note.
- Photos from before the files moved into the database (2026) cannot be added.
- The public page and the PDF of a booking do not show notes.

## How to check

`npm run test:integration:booking-chat-notes`, `npm run test:browser:booking-chat-notes`, `node --test tests/booking-chat-notes.test.js`.
