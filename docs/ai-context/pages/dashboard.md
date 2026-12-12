# Page: Dashboard

## Route / Location

- Route: `/dashboard`
- Static file: `dashboard.html`
- Page controller: `js/dashboard-page.js`
- Backend route: `routes/dashboard.js`
- Related navigation item: Today group -> `Дашборд`

## Purpose

The Dashboard («Сьогодні») is a personal start-of-day overview: one «Орієнтир дня» banner that names the next
useful step, and a flat grid of widget cards the user can choose and reorder. It is an overview, not a work
surface: details open on the page that owns the data (timeline, tasks, sales funnel, profile «Мій день»).

There is no board, drawing canvas, planning mode, work queue console or dashboard-local assistant panel any more.
Older saved layouts may still carry legacy board data; the page ignores it and keeps it unchanged.

## Primary Entities

- Widget (one card per widget type)
- Task (my focus tasks, team tasks)
- Booking / nearest event (read-only summaries)
- Lead and sales funnel summary
- Alert / exception signal
- User role and «Перегляд як» role preview (creator only)

## Visible UI

- Header: «Сьогодні», greeting, date and business context.
- «Орієнтир дня» banner: the single most important signal of the day, built from nearest event, my focus and funnel.
- Buttons «Налаштувати» (layout edit mode) and «Додати віджет» (widget manager with recommended set for the role).
- «Перегляд як» role preview menu (creator only).
- Widget grid: 12-column flat grid of cards; card sizes standard / wide / full. On phones the cards stack in one column
  in the saved mobile order.
- Each card has a title, refresh button, loading / empty / error / «недоступно для ролі» states and, in edit mode,
  drag handle, «Вище / Нижче», size select and «Приховати».

## Widgets

Available types (visibility depends on role and permissions; finance widgets need the revenue capability):
Швидка статистика, Мої задачі, Мій фокус, Найближча подія, Бронювання сьогодні, Мій графік, Команда онлайн,
Сповіщення, Ризики подій, Що потребує уваги, Ліди на етапі «Нові», Воронка, Фінанси сьогодні, Погода, Курси валют,
Оголошення, Звіти сьогодні, Хто на зміні, Задачі команди, HR дайджест, Вартість бронювань.

Removed from the dashboard (December 2026): Акаунти CRM, Авто-каталоги, Стан задач, Особисті задачі, Операції,
Бронювання на тиждень, Контент-пайплайн. Saved layouts that still list them load without these cards.

## Available User Actions

- Read widget summaries and follow their links to the owning page.
- Complete, focus or snooze a «Мій фокус» task (canonical task endpoints).
- Refresh one widget.
- Turn on edit mode, drag or move widgets, change card size, hide a widget; changes save automatically.
- Open the widget manager, add or remove widgets, apply the recommended set for the role.
- Creator only: preview the dashboard as another role.

## Data Sources

- `GET /api/dashboard/config`, `PUT /api/dashboard/config` (widget list and layout; revision-checked saves)
- `GET /api/dashboard/widgets/:type` (one request per visible widget)
- `PATCH /api/tasks/:id/status`, `POST /api/tasks/:id/focus`, `POST /api/tasks/:id/snooze` (my focus actions)
- `GET /api/tasks/:id` (task quick view)

## Related Files

- `dashboard.html`
- `js/dashboard-page.js`
- `css/dashboard.css` and its imports (`dashboard-shell.css`, `dashboard-widgets.css`, `dashboard-settings.css`, `dashboard-legacy.css`)
- `routes/dashboard.js`
- `config/roles.js` (widget role defaults)

## Assistant Context

The global CRM assistant rail reads the dashboard context from `DashboardPage.getAssistantContext()`: role, visible
widgets and preview role. On Dashboard, answer through the visible widgets: urgent focus tasks, today's events and
bookings, attention signals, new leads. If the user asks "what should I do?", start from the «Орієнтир дня»
signal and the strongest visible blocker, and point to the page where the action is done. Do not describe board,
planning mode or work queue features: they no longer exist.
