# Page: Afisha

## Route / Location

- Route: `/afisha` (optional `?month=YYYY-MM`, `?date=YYYY-MM-DD`, `?event=<id>`)
- Static file: `afisha.html`
- Page controller: `js/afisha-page.js`
- Shared month workspace: `js/afisha-month-workspace.js` (also opened from the timeline dialog "Афіша ParkRozvag")
- Backend routes: `routes/afisha.js`, `routes/afisha-announcements.js`
- Related navigation item: Product group -> `Афіша`

## Purpose

Afisha is the monthly poster workspace: the public events of one month, their
materials, the poster image (layout), the month schedule import and the
publication to Telegram and CRM chats.

## Primary Entities

- Afisha event (`event`, `regular` are public; `greeting`, `birthday` are operational greetings)
- Afisha template (recurrence)
- Event materials folder
- Publication layout and announcement recipients

## Visible UI

- Month switcher; the event list loads only the selected month (`GET /api/afisha?month=`).
- Birthday greetings are folded into one summary row with a conflict count.
- Month workspace tabs: Макет (layout image), Розклад (import, overview, cleanup), Опублікувати (preview and send).
  Layout and publication need `manage_settings`; the schedule tab needs `edit_booking`.
- Event workspace with materials folder, tasks, distribution; event form; recurring templates; CSV export.

## Data Sources

- `routes/afisha.js`, `routes/afisha-announcements.js`

## Assistant Context

On Afisha, interpret questions through the selected month: public events,
their materials, the month poster and its publication.
