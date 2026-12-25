# Unified page standard: what is left

Written 2026-12-25, after release 0.86.45 (`961d2f6053`).

## Done and released

`customers`, `leads`, `warehouse`, `center` (also `?tab=tickets`), `timeline-settings`,
`guardian-ops`, `kitchen-queue`, `graduation`, `sound`, `art-director`.

## Left (page group, HTML, extra styles)

| Group | Pages | HTML | Styles |
|---|---|---|---|
| 2 | Фінанси, Фінзвіти команди, Оплата та чек, Перевірка завдатків | `finance.html`, `reports.html`, `cashier-payments.html`, `accounting-deposits.html` | `css/pages-finance.css`, `css/finance-redesign.css`, `css/finance-money.css`, `css/pages-reports.css`, `css/cashier-payments.css` |
| 3 | Комунікації (header and buttons only) | `omni.html` | `css/omni-workspace.css` |
| 4 | Центр задач, Графік | `tasks.html`, `staff.html` | `css/pages-tasks.css`, `css/pages-task-taxonomy.css`, `css/pages-hr-staff.css`, `css/staff-schedule-toolbar.css` |
| 5 | Дашборд, Чат (title and buttons only) | `dashboard.html`, `chat.html` | `css/dashboard.css`, `css/decision-screen.css` |
| 6 | Команда (HR tabs), Check-in, Навчання | `hr.html`, `checkin.html`, `training.html` | `css/hr-page.css`, `css/pages-hr-foundation.css`, `css/pages-hr-staff.css`, `css/training.css` |
| 7 | Продукти, Афіша, Сертифікати | `programs.html`, `afisha.html`, `certificates.html` | `css/pages-products.css`, `css/pages-afisha.css`, `css/pages-certificates.css` |
| not queued | Профіль, Demo | `profile.html`, `demo.html` | page styles |

Do not convert: timeline, Hermes Studio, Контент, Дизайн-борд, Стайлгайд.

## How to convert a page

Link `css/page-standard.css` after `css/responsive.css`, put `page-std` on `<main>`, then use
`std-head`, `std-title`, `std-sub`, `std-actions`, `std-tabs` + `std-tab`, `std-card`, `std-empty`,
`btn-page-primary` / `btn-page-secondary`. The title repeats the menu label
(`tests/page-names.test.js`). One chat at a time edits `css/page-standard.css`.
Check 1440 and 390, dark and light, no horizontal page scroll.

## Small known gaps in the released pages

- Sound: every tab shows the same heading; fixed on `claude/unified-look-sound-heading`
  (`dfb045fa57`), not released yet.
- Склад has no grey description line under the title.
- Арт is 3 px wider than the window at 1440.
