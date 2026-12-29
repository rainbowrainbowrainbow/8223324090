# Page: Dashboard

## Route / Location

- Route: `/dashboard`
- Static file: `dashboard.html`
- Page controller: `js/dashboard-page.js`
- Backend route: `routes/dashboard.js`
- Related navigation item: Today group -> `Дашборд`

## Purpose

The Dashboard («Сьогодні») is a personal start-of-day overview in tiers: one «Орієнтир дня» banner that names the
next useful step with a strip of key numbers, then the «Зараз» cards (act now), then the cards for the user's role. It is an overview, not a work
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

- Header: «Сьогодні», greeting, date and business context; weather and currency as small chips (if chosen);
  buttons «Оновити» (refreshes the whole page) and «Налаштувати» (the one settings panel).
- «Перегляд як» role preview menu (creator only).
- Tier 1: «Орієнтир дня» banner (the single most important signal, built from nearest event, my focus and funnel;
  a source problem shows behind an «i» tooltip) and the key-numbers strip: Події сьогодні, Непідтверджені, Мої задачі,
  Прострочені, Ліди чекають дії. Every number is a link to the page with the details.
- Tier 2 «Зараз»: Мій фокус / Мої задачі, Увага (alerts, exceptions, event risks), День, Найближча подія, Афіша.
- Tier 3 «Для вашої ролі»: the other chosen cards. Up to 6 show at once; «Ще N віджетів →» shows the rest.
  On phones this tier starts collapsed.
- Cards use a 12-column grid with sizes standard / wide / full; on phones they stack in one column in the phone order.
- Each card has a title and loading / empty / error / «недоступно для ролі» states. «Оновлено HH:MM» appears only
  when the shown data is stale. If every card fails, one page message offers «Оновити».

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
- Refresh the whole page with «Оновити» (a failed card also has «Спробувати ще»).
- «Налаштувати»: add or remove widgets, reorder them with ↑ ↓ or dragging, choose the card size, apply the
  recommended set for the role (at most 8 cards out of the box), then «Зберегти».
- Show or hide the rest of the role tier («Ще N віджетів →» / «Згорнути»).
- Creator only: preview the dashboard as another role.

## Data Sources

- `GET /api/dashboard/config`, `PUT /api/dashboard/config` (widget list and layout; revision-checked saves)
- `GET /api/dashboard/widgets/:type` (one request per visible widget, chip or the key-numbers source `quick_stats`;
  hidden role cards make no request)
- `PATCH /api/tasks/:id/status`, `POST /api/tasks/:id/focus`, `POST /api/tasks/:id/snooze` (my focus actions)
- `GET /api/tasks/:id` (task quick view)

## Related Files

- `dashboard.html`
- `js/dashboard-page.js`
- `css/dashboard-*.css`, linked one by one in `dashboard.html` (`dashboard-shell.css`, `dashboard-widgets.css`, `dashboard-widgets-primitives.css`, `dashboard-day.css`, `dashboard-settings.css`, `dashboard-legacy.css`)
- `routes/dashboard.js`
- `config/roles.js` (widget role defaults)

## Assistant Context

The global CRM assistant rail reads the dashboard context from `DashboardPage.getAssistantContext()`: role, visible
widgets and preview role. On Dashboard, answer through the visible widgets: urgent focus tasks, today's events and
bookings, attention signals, new leads. If the user asks "what should I do?", start from the «Орієнтир дня»
signal and the strongest visible blocker, and point to the page where the action is done. Do not describe board,
planning mode or work queue features: they no longer exist.
