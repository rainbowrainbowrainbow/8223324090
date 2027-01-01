# Dashboard «Пазл»

Everybody puts together a compact working desk and sees at once what needs a decision.
The look is «Мозаїка», chosen by the owner on 2026-12-30 from three concepts: pieces of four sizes that fill the screen without gaps.

## Pages

- Starting pages: «Огляд», «Команда», «Бізнес». Own pages with own names. A person changes the set, the order and the sizes.
- The first page opens. The last page cannot be removed. At most 12 pages, 30 cards on a page, a name of 40 characters.
- One card type stands once on a page and may stand on several pages.
- A person who has saved nothing sees the starting pages. They follow the rights of the person, not a list of roles: a card that
  may not be opened is skipped, «Команда» and «Бізнес» exist only with two cards about their subject.
- `js/dashboard-pages-model.js` is the one description of a set for the server and the browser.

## Look

- A page is a row of screens as high as the window: 6×4 cells on a big monitor, 4×4 on a tablet, 2×4 on a phone (2×6 on a tall
  one, 4×2 lying). What has no place goes to the next screen; nothing scrolls endlessly. `js/dashboard-mosaic.js` places the
  pieces in the person's own order and is used on the server too: a starting page fills exactly one screen of a big monitor.
- Sizes: `s` one number, `m` a number and a row, `l` a card, `x` a wide card. On a narrow screen a piece never gets wider than it.
- Nothing is cut: where there is less room, a part goes away whole, a hidden row is counted in the title («ще 4»), a long
  sum gets smaller. A piece measures its own words, again when the web font has come: with a long name or a wider font of the
  device the note goes under its row. Everything that is tapped is at least 44 px high.
- Screens turn by a swipe, the arrows below, the keys and the tabs, and the last act of the person wins. «Назад» and a reload
  return to the same screen. A swipe opens the screen it stops at; our own smooth turning is finished even when a loaded phone
  pauses in the middle, and what the browser moves by itself right after it goes back.
- The saved set is shown at once and compared with the server behind it. While the server answers nothing is said and nothing
  moves; «Сервер не відповів» comes only after a failure.
- The grid follows the window only: a notice, the tools of arranging and a zoom by two fingers leave every card in its place.
  Letters enlarged by the phone count as a smaller window: fewer and larger cards, whole sums.
- Arranging needs no mouse: pick a piece by a tap or from the keyboard, move it by «Раніше» / «Далі» or the arrows, also over
  the edge to the neighbour page, choose the size by buttons, `Delete` removes, `Escape` finishes. Dragging works by a mouse and a finger.
- The old dashboard stays the default. «Спробувати «Пазл»» opens the new one, «Старий дашборд» brings the old one back at once.

Files: `js/dashboard-puzzle.js` (the page), `js/dashboard-puzzle-cards.js` (what a card says), `css/dashboard-puzzle.css`.

## Storage

- `dashboard_page_versions` (564): one set per person and business. Every save adds a row with the next revision.
  In «Усі бізнеси» the set of the main business is shown.
- The client sends the revision it has started from. Another revision on the server means a conflict (409): the answer holds the
  current set, the refused variant is kept aside, and the person chooses. Nothing is overwritten silently.
- The same set sent twice is one version, so a lost answer does not create a conflict with oneself.
- History: the last 30 versions and 5 variants put aside, for this person and business only.
- `dashboard_views`: which dashboard opens. Without a row it is the old one, so nobody is moved without asking.
- `dashboard_configs`, the settings of the old dashboard and of the side panel, is never read or written by the pages.

`GET|PUT /api/dashboard/pages`, `GET /api/dashboard/pages/versions`, `PUT /api/dashboard/pages/view`.

## On the device

- `js/dashboard-pages-store.js` holds the set in the browser and has no DOM. The request goes through the shared sign-in of
  `js/api.js` and names one business, so a person may arrange the own pages in «Усі бізнеси» too.
- Every change is kept on the device at once as a draft with the revision it started from. One arranging is one version: it is
  saved by «Готово» or when the tab is hidden. «Крок назад» and «Скасувати» work also after such a save.
- Without a connection the set is shown from the device, the draft waits and goes by itself later. A refused save keeps the
  draft and says why.
- Another device was faster: the person takes one of the two variants, the other stays among the earlier ones.
- A set changed elsewhere appears on return to the tab, unless something is still unsent here.
- An account that may not read the pages (403) or a server without them (404) opens the old dashboard without a message.

## Rights

- A set holds only names and places of cards. Every number comes from its own address with its own right.
- A card whose right was taken away stays in its place and says «Немає доступу». It is not offered in the catalogue.
- A card is offered only where the business keeps such data: leads and tasks need their module, marks of arrival exist in the park.

## Data of the cards

- Three different questions, three cards: «Команда онлайн» (activity in the CRM), «Хто на зміні» (plan of shifts),
  «Прихід на роботу» (marks in the HR journal, `GET /api/hr/today`, right `hr.today.view`). Nothing is matched by a name.
- «Прихід на роботу» counts the marks against those who should be here by now. A shift that has not begun is not a missing mark.
  Personal details of the HR answer are dropped before anything is kept.
- «Команда онлайн» counts everybody online, also those beyond the limit of the list.
- Four different answers of a card: nothing for today, no right, this business does not keep such data, the source failed.
  A failure offers a retry and never shows a number.

## Money

Display only, within the owner's permission RED-EG-PUZZLE-MONEY-01 of 2026-12-30. No payment, price, record or right changes.

- «Фінанси сьогодні»: «вже проведено» (confirmed bookings of today whose end has passed by the Kyiv clock), «Ще попереду» (the
  rest of today) and «Отримано грошей» (payments, deposits and the register of today minus refunds, may be negative). The first
  two together are the day total the card had before; the third is the number of the reconciliation in «Центр».
- «Вартість бронювань»: the week, the month and bars of the last seven days, today included. Income without a booking (a kiosk)
  is not in the bars, while the daily chart of «Фінанси» adds it.
- `services/dashboardMoney.js` calculates nothing: it asks the readers of `services/financeReceivedMoney.js`.
- Rights are those of the cards: `finance_today` for creator, director, vice_director, senior_manager, accountant,
  `director_pnl` for creator and director. «Отримано» also needs the page `/center`. Others get 403.
- A person who sees only a part of the bookings gets «недоступно» for these sums; a source that failed says «не вдалося
  оновити». Neither is ever a zero. Kopecks are printed with two digits.

## From a number to the list

- A number opens the list it was counted from. Above the list stands a strip: «2 із 14 · Фільтр із дашборду», the reason and
  «Показати всі». One click removes only this filter; the business, search and the person's own filters stay. A reload keeps
  the filter, «Назад» brings it back, the counters follow the data.
- Tasks: `dashboardFilter=my-overdue` (then «all» are my tasks), `dashboardFilter=team-overdue` (the team card), booking
  preparation. Leads: no contact for more than 48 hours. The second number is shown only when it is known.
- «Прихід на роботу» opens the «Сьогодні» tab of HR, which has no filter in its address.

## Adding a card (the incident centre, for example)

The page knows nothing about single cards, so another package adds one without touching `js/dashboard-puzzle.js`:

1. `DASHBOARD_WIDGET_REGISTRY` in `services/dashboardSignals.js`: type and title. `services/dashboardWidgetAccess.js`: its right.
2. The answer: `GET /api/dashboard/widgets/<type>` like its neighbours, with `meta.sourceStates`, so that a failure is not a zero.
3. `DW.registry.register(type, render)` in `js/dashboard-widgets/`: the old dashboard and the names of the data layer.
4. `CARDS[type]` in `js/dashboard-puzzle-cards.js`: `read(data)` returns `value` (one number), `caption`, `rows`, `total`, `href`. The number
   equals the list behind `href`; that list shows its filter by `dashboardFilter`, see «From a number to the list».
5. `MODULE` in `services/dashboardPages.js` when a business may have the section switched off; `START` when it belongs to a starting page.

## Not done

New page rights, new calculations, changes in HR, links between journals by a name, an incident centre.

## Checks

- `node --test tests/dashboard-pages.test.js tests/dashboard-pages-store.test.js tests/dashboard-mosaic.test.js
  tests/dashboard-puzzle-cards.test.js tests/dashboard-attendance.test.js tests/dashboard-widgets-ui.test.js
  tests/dashboard-task-drilldown.test.js tests/dashboard-leads-drilldown.test.js`
- With a disposable database: `npm run test:integration:dashboard-pages` (pages and money).
- In a browser with an invented CRM: `npm run test:browser:dashboard-puzzle` (every card in every size on 11 gadgets, both engines;
  an absent engine is skipped; GitHub has no Inter, so there the same is checked with the wider DejaVu), `node --test tests/browser/dashboard-task-filters.test.cjs tests/browser/dashboard-lead-filters.test.cjs`.
- In a browser with the real app and a disposable database: `npm run test:browser:dashboard-puzzle:isolated`.
