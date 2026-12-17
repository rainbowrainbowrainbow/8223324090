# Schedule brush on the phone (Г23) — design

Status: design only (phase 1). Code waits for chat D's profession shift templates
(`claude/sched-cell-dialog`, Г13/Г16/Г20) and is built on top of them, not beside them.

## What exists today (wave 1, `c15ee2cc6`)

- Desktop marker (`js/staff-page.js`, «MARKER MODE», ~10676-11086): radio markers
  (`dayoff`, `typical`, `custom`, `vacation`, `sick`), capture-phase cell intercept,
  `applyScheduleMarkerToCell` → `bulkSaveSchedule([entry])` → `POST /api/staff/schedule/bulk`,
  per-cell refresh, undo stack with a version check and the guarded server `clear` for a cell
  that was empty, serial task queue, client-side protection reasons (`scheduleMarkerProtection`).
- Phone (Г19): the same `#scheduleMarkerBar` as an icon strip, sticky under the thin header, opened
  from «Ще → Маркер змін» (`body.staff-schedule-marker-open`). Its «typical» marker reads the HR
  card shift preference, not the profession templates.
- Day lock (Г21): server `services/scheduleDayLock.js` (`checkScheduleDayWritable` inside
  `services/staffScheduleMutations.js` for bulk upsert and clear); client mirror
  `scheduleDayLockedForClient(date)` from `scheduleAccess.dayLock`.
- Templates (chat D, not merged yet): `StaffState.shiftTemplates[professionKey] = [{ id, name,
  start, end, weekdays, … }]` from `GET /staff/schedule`, read with
  `scheduleShiftTemplatesForCell(professionKey, date)`.

## Principle

The brush is the phone face of the existing marker engine. One state (`ScheduleMarkerState`), one
apply path, one undo stack, one save route, one server guard. The desktop bar, its markup and its
behaviour do not change. No new endpoint, no migration.

## 1. Turning it on

- A pencil button `✎` in the thin phone header (next to search/filters/«⋯»), visible only when
  `scheduleMarkerAvailable()` and the table (not the day list) is shown. `aria-pressed` reflects the mode.
- «Ще → Маркер змін» on the phone becomes the same toggle (kept for discoverability), so there is
  one way into the mode, not two strips.
- Desktop (`body:not(.staff-schedule-compact)`): no pencil, the marker bar stays as it is.

## 2. The strip

- Phone only: `#scheduleMarkerSlot` moves from sticky-under-header to `position: fixed` at the
  bottom (`inset-inline: 0; bottom: env(safe-area-inset-bottom)`), one line, horizontal scroll,
  44 px touch targets. The table gets `padding-bottom` equal to the strip height (ResizeObserver →
  `--schedule-brush-h`), so the last row is never covered. No text input lives in the strip, so the
  keyboard never opens over it; «Свій час…» stays a desktop marker.
- Chips, left to right:
  1. profession templates for the active profession (from D: name + short time «11–20»,
     a «½» badge when D's template carries the 0.5 weight; the brush only displays it);
  2. «Вихідний» (the day-off type switch from D's Г25 if merged, else plain `dayoff`);
  3. «Гумка» (erase);
  4. «Готово».
- When the visible staff have different professions, the chips are grouped by profession with a
  small profession label in front of each group (one scrolling line). Template chips are generated
  markers `template:<id>`; `SCHEDULE_MARKERS` gets a lookup for them instead of a frozen list.
- The status line (`[data-marker-status]`: last change, «Скасувати», messages) sits on top of the
  strip as a thin second line only while it has text.

## 3. Applying

- Tap on a cell while a chip is selected → the existing capture intercept →
  `applyScheduleMarkerToCell`. For `template:<id>` the target entry is one `working` segment with
  the template's start/end and the row's profession; everything else (protection check, pending
  state, `bulkSaveSchedule`, cell refresh, undo push) is the existing code.
- Profession for a cell: the row's profession (`cell.dataset.scheduleProfession` /
  department), as the marker already does. A person with two professions (Г16): before the first
  tap in that person's row a small chooser (bottom sheet, the two professions) asks which one; the
  answer is remembered for that row until «Готово». If D ships its own chooser for the marker, the
  brush calls it instead of having its own.
- A template that does not match the chosen profession is refused with a short message
  («Шаблон іншої професії»), never silently mapped.
- Overwrite: empty cells and D's pale typical-plan cells fill at once. A cell with a saved shift is
  refused with «Тут уже 11–20 — увімкніть ⟳», reusing the existing «Перезаписувати зміни» toggle
  (an icon in the strip). Protected cells (attendance fact, substitution, freelance, several
  blocks, paid combination) are refused exactly as on desktop.

## 4. Undoing

- Second tap on the cell the brush just filled (top of the undo stack, same staff/date, unchanged
  version) undoes it instead of saving again: the existing `undoScheduleMarker()` path, so an empty
  cell goes back through the guarded `clear`, a previous plan is restored through bulk.
- «Скасувати» in the status line pops the stack, as today; the stack lives until «Готово».
- «Гумка» on a filled cell = guarded `clear` with the cell's current version
  (`scheduleMarkerClearGuard`); it is undoable the same way (restore entry pushed on the stack).
  The server already refuses clearing past days and attended/substituted days.

## 5. Saving

- Only `POST /api/staff/schedule/bulk` through `bulkSaveSchedule`, one entry per tap, serialised by
  `queueScheduleMarkerTask`; taps during a save are queued, a pending cell ignores taps.
- No client batching: every tap is saved at once, as the owner asked («кожна клітинка одразу
  заповнюється»). After save the cell is re-read (`refreshScheduleMarkerCell`), so the server
  result, not the client guess, is shown.

## 6. Locked past days

- Client: `scheduleMarkerProtection` already returns «🔒 минулий день закрито» from
  `scheduleDayLockedForClient`. In brush mode those cells get a lock style (`data-marker-protected`),
  and a tap shows the message with a disabled «Відкрити період» button, the same disabled control
  the day-plan dialog shows today (the grant request flow is not built yet).
- Server: the bulk route keeps refusing with `SCHEDULE_DAY_LOCKED` / `SCHEDULE_PERIOD_LOCKED`
  through the existing `checkScheduleDayWritable`; the brush only shows that message. No second
  guard. Grants (`dayLock.grants`) unlock days on both sides as they do now.
- The 23:50 auto-close does not go through the plan guard and is untouched.

## 7. Leaving

- «Готово», the pencil again, Esc, switching to the day list or losing edit rights clear the
  marker, the undo stack and the row profession memory, and hide the strip (no empty band).
- Rotating the phone keeps the mode; going to desktop width hides the pencil and falls back to the
  desktop bar with the same selected marker.

## 8. Files (planned)

- `js/staff-page.js` — marker section only: template markers, erase, second-tap undo, pencil
  binding, row profession memory, strip height sync. No edits to D's dialog functions or E's
  filter block (~538-547).
- `js/staff-schedule-shell.js` — pencil button and the strip chip container inside
  `#scheduleMarkerSlot` (template chips are rendered by JS).
- `css/staff-schedule-toolbar.css` — phone bottom strip under `body.staff-schedule-compact`.
- Tests: extend `tests/staff-schedule-marker-ui.test.js`; a phone browser smoke on test records
  (390×844, 844×390) plus desktop 1440/1920 screenshots to prove the desktop marker is unchanged.

## Open points for the coordinator

1. Does D ship a profession chooser for the desktop marker (Г16)? If yes, the brush reuses it.
2. Is D's day-off type switch (Г25) meant to be the brush «Вихідний» chip as well?
