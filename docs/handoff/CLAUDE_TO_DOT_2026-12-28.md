# CLAUDE → DOT / EVENTGENIX HANDOFF

- Дата: 2026-12-28
- Remote canonical SHA: `25db474f57f33d5696c271ce7150c08dd3d0f71b` (`codex/eventgenix-production`)
- Production version/SHA: 0.86.64, `25db474f57f33d5696c271ce7150c08dd3d0f71b` — перевірено через /api/version
- Кількість пакетів: 6 READY / 4 WIP / 10 HOLD
- Порядок: пакет 1 уже містить пакети 2–8. Не зливати їх двічі.
- Claude нічого не релізив і не змінював canonical, production, Railway, БД, права чи секрети.

## Що не передано і чому

- Три скріншоти лендингу з іменами й частинами телефонів: персональні дані, репозиторій публічний.
- Внутрішні звіти аудитів і рішень (включно з гілкою claude/schedule-live-audit-2026-12-12): репозиторій публічний.
- Локальні налаштування Claude та state-файл: не код.
- Старий знімок червня в одному worktree з внутрішніми документами.
- Незакомічені зміни у worktree Codex та один stash Codex: чужа робота, не чіпали.
- Проміжні гілки (пробні merge, rebase-копії, релізні version-bump коміти): нового коду не мають або він уже в production.
- Локальні копії не видалялися.

## 1. Зібраний реліз (депреміювання, премії за задачі, посадові інструкції, посади, шаблони чату, підсумки задач, обходи локацій)

- Статус: **READY (CI), релізити тільки за рішенням власника**
- Гілка: [`claude/handoff/release-candidate-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/release-candidate-20261228)
- Base SHA: `baaaada90a4c5ede4b00757010ad2a5372052b90`
- Head SHA: `f662ac3c1c2447c52a695db52c609e07ac7f4e19`
- Що змінено: Об’єднує пакети 2–8. Версія в package.json — 0.86.58, production вже 0.86.64: перебазувати й заново підняти версію.
- Тести: CI PASS (run 52308520531).
- Ризики, конфлікти, міграції: Red: payroll, права на нову сторінку, нові повідомлення. Конфлікти з production у HTML (маркери версій). Міграції 504–512 мають менші номери, ніж уже застосовані 513–516: перевірити check:migrations і порядок запуску. Браузером не перевірено дії обходів (нагадати, перевірено, форма поломки, вікна причин, зони, повторне сканування, друк QR).
- Конфліктні файли з production (merge-tree): chat.html, dashboard.html, hr.html, profile.html
- Rollback: Відкат коду; нові колонки й таблиці лишаються (див. ROLLBACK у кожній міграції).

<details><summary>Файли (177)</summary>

- `chat.html`
- `config/accessSurface.js`
- `config/apiSurface.js`
- `config/cssSurface.js`
- `config/permissionRegistry.js`
- `config/permissionTestContracts.js`
- `config/roles.js`
- `config/schedulerSurface.js`
- `config/shiftTaskOwners.js`
- `config/staticSurface.js`
- `config/taskOverdueSignals.js`
- `config/themeSurface.js`
- `css/chat-repairs.css`
- `css/chat.css`
- `css/dark-mode.css`
- `css/hr-page.css`
- `css/job-instructions.css`
- `css/location-round.css`
- `css/profile-my-day.css`
- `css/profile-page.css`
- `dashboard.html`
- `db/migrations/504_location_rounds.sql`
- `db/migrations/505_work_zones.sql`
- `db/migrations/506_repair_tasks.sql`
- `db/migrations/507_depremium_source.sql`
- `db/migrations/508_job_instructions.sql`
- `db/migrations/509_task_outcomes.sql`
- `db/migrations/510_location_round_reminders.sql`
- `db/migrations/511_repair_reports.sql`
- `db/migrations/512_repair_chat_channel.sql`
- `docs/ACCESS_SURFACE.md`
- `docs/API_SURFACE.md`
- `docs/CSS_SURFACE.md`
- `docs/SCHEDULER_SURFACE.md`
- `docs/STATIC_SURFACE.md`
- `docs/access-baseline/MATRIX.md`
- `docs/access-baseline/matrix.json`
- `hr.html`
- `job-instructions.html`
- `js/auth.js`
- `js/chat-page.js`
- `js/chat-repairs.js`
- `js/components/sidebar.js`
- `js/crm-day-panel.js`
- `js/dashboard-page.js`
- `js/dashboard-widgets/registry.js`
- `js/dashboard-widgets/tasks.js`
- `js/hr-depremium.js`
- `js/hr-page.js`
- `js/job-instructions-page.js`
- `js/location-round.js`
- `js/profile-employee-views.js`
- `js/profile-my-day.js`
- `js/profile-page.js`
- `js/round-page.js`
- `js/round-settings.js`
- `js/settings.js`
- `js/staff-page.js`
- `js/task-create.js`
- `js/task-inspection.js`
- `js/task-ui-shared.js`
- `js/tasks-page.js`
- `js/ui.js`
- `js/ws.js`
- `middleware/security.js`
- `package.json`
- `profile.html`
- `round-settings.html`
- `round.html`
- `routes/chat-repairs.js`
- `routes/chat.js`
- `routes/dashboard.js`
- `routes/graduation.js`
- `routes/hr.js`
- `routes/job-instructions.js`
- `routes/location-rounds.js`
- `routes/notes.js`
- `routes/tasks.js`
- `scripts/check-migrations.js`
- `scripts/hardcoded-roles-allowlist.json`
- `scripts/run-isolated-postgres-tests.js`
- `server.js`
- `services/bookingCleaningTask.js`
- `services/bookingDayPreparation.js`
- `services/bookingPreparationSync.js`
- `services/bookingShiftAssignment.js`
- `services/bookingTaskOccurrence.js`
- `services/bookingTaskRulePreview.js`
- `services/chatRepairs.js`
- `services/chatService.js`
- `services/companyWorkingHours.js`
- `services/dashboardPeople.js`
- `services/dashboardSignals.js`
- `services/dashboardWidgetAccess.js`
- `services/depremium.js`
- `services/graduationOpsAutomation.js`
- `services/jobInstructions.js`
- `services/locationRoundJournal.js`
- `services/locationRoundPresence.js`
- `services/locationRoundReminders.js`
- `services/locationRoundRules.js`
- `services/locationRoundShift.js`
- `services/locationRounds.js`
- `services/parkHrMonthlyReportRead.js`
- `services/payroll.js`
- `services/professions.js`
- `services/profileEmployeeMonths.js`
- `services/recurringTaskWorker.js`
- `services/repairReports.js`
- `services/repairs.js`
- `services/scheduler.js`
- `services/shiftTaskOwner.js`
- `services/sidebarPosition.js`
- `services/staffPosition.js`
- `services/taskActionConstants.js`
- `services/taskAutomationPolicy.js`
- `services/taskBulk.js`
- `services/taskChecklists.js`
- `services/taskContract.js`
- `services/taskDetailContract.js`
- `services/taskExecution.js`
- `services/taskKpiReminder.js`
- `services/taskOutcome.js`
- `services/taskOverdueSignals.js`
- `services/taskPerformancePolicy.js`
- `services/taskReschedule.js`
- `services/taskTaxonomy.js`
- `services/websocketEventAccess.js`
- `services/workZones.js`
- `swagger.js`
- `tasks.html`
- `tests/account-access-policy.test.js`
- `tests/browser/chat-app-shell-browser-smoke.js`
- `tests/browser/chat-recipient-actual-app.js`
- `tests/browser/chat-screen-fixes-browser-smoke.js`
- `tests/browser/hr-account-onboarding-receipt-smoke.js`
- `tests/browser/hr-checklists-async-browser-smoke.js`
- `tests/browser/hr-checklists-theme-browser-smoke.js`
- `tests/browser/hr-payroll-profiles-browser-smoke.js`
- `tests/browser/hr-staff-deletion-browser-smoke.js`
- `tests/browser/hr-team-browser-smoke.js`
- `tests/browser/hr-today-metrics-browser-smoke.js`
- `tests/capability-parity-contract.test.js`
- `tests/chat-person-names.test.js`
- `tests/chat-repairs.test.js`
- `tests/chat-search-back-status.test.js`
- `tests/depremium.test.js`
- `tests/helpers/hr-page-source.js`
- `tests/helpers/location-rounds-scenario.js`
- `tests/hr-today-recovery-ui.test.js`
- `tests/integration/booking-shift-owner-postgres.integration.test.js`
- `tests/integration/booking-task-rules-postgres.integration.test.js`
- `tests/integration/chat-thread-saved.test.js`
- `tests/integration/depremium.integration.test.js`
- `tests/integration/job-instructions.test.js`
- `tests/integration/location-rounds.integration.test.js`
- `tests/integration/task-canonical-list-postgres.test.js`
- `tests/integration/task-outcomes-postgres.integration.test.js`
- `tests/isolated-postgres-test-flow.test.js`
- `tests/job-instructions.test.js`
- `tests/location-rounds.test.js`
- `tests/permission-registry-contract.test.js`
- `tests/repair-reports.test.js`
- `tests/repairs.test.js`
- `tests/scheduler-guard-contract.test.js`
- `tests/scheduler-notification-jobs-hardening.test.js`
- `tests/scheduler-static-jobs-behavior.test.js`
- `tests/shift-task-owner.test.js`
- `tests/staff-position.test.js`
- `tests/staff-schedule-history-static.test.js`
- `tests/task-kpi-reminder.test.js`
- `tests/task-outcomes.test.js`
- `tests/task-overdue-signals.test.js`
- `tests/task-scheduling.test.js`
- `tests/telegram-startup-skip.test.js`
- `tests/ui-check.js`
- `tests/websocket-event-access.test.js`

</details>

## 2. Джерело депреміювання «із зарплати» або «з премії»

- Статус: **READY (CI), Red**
- Гілка: [`claude/handoff/depremium-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/depremium-20261228)
- Base SHA: `47f06c47b7f09069324ad7e1276208c8e2c07b15`
- Head SHA: `5ddc510557c65b1e84f6e0df81cfb44f8f7b5e67`
- Що змінено: Нове поле джерела в нарахуваннях і шаблонах, розрахунок зарплати, картка HR і профіль.
- Тести: CI PASS.
- Ризики, конфлікти, міграції: Payroll і тексти Telegram-повідомлень про утримання. Міграція 507.
- Конфліктні файли з production (merge-tree): hr.html
- Rollback: Спершу повернути всім записам джерело «із зарплати», потім відкат коду; поля лишаються.

<details><summary>Файли (16)</summary>

- `css/hr-page.css`
- `db/migrations/507_depremium_source.sql`
- `hr.html`
- `js/hr-depremium.js`
- `js/hr-page.js`
- `js/profile-employee-views.js`
- `routes/hr.js`
- `scripts/check-migrations.js`
- `scripts/hardcoded-roles-allowlist.json`
- `scripts/run-isolated-postgres-tests.js`
- `services/depremium.js`
- `services/payroll.js`
- `services/profileEmployeeMonths.js`
- `tests/depremium.test.js`
- `tests/integration/depremium.integration.test.js`
- `tests/isolated-postgres-test-flow.test.js`

</details>

## 3. Премії за задачі, виконавець у задачах підготовки бронювання

- Статус: **READY (CI)**
- Гілка: [`claude/handoff/task-kpi-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/task-kpi-20261228)
- Base SHA: `565ee26460bd106eef0f4cf0e42d52f0d18841ee`
- Head SHA: `652fe131c17aa0ffefcbd36338c84932ed48675d`
- Що змінено: Нова задача підготовки бронювання отримує виконавця зі зміни на цей день.
- Тести: CI PASS на 652fe131c1. У релізному кандидаті цей пакет перенесений поверх депреміювання (8a133547a8).
- Ризики, конфлікти, міграції: Змінює автопризначення задач.
- Конфліктні файли з production (merge-tree): немає
- Rollback: Відкат коду.

<details><summary>Файли (20)</summary>

- `config/shiftTaskOwners.js`
- `routes/graduation.js`
- `routes/notes.js`
- `scripts/hardcoded-roles-allowlist.json`
- `scripts/run-isolated-postgres-tests.js`
- `server.js`
- `services/bookingCleaningTask.js`
- `services/bookingDayPreparation.js`
- `services/bookingPreparationSync.js`
- `services/bookingShiftAssignment.js`
- `services/bookingTaskOccurrence.js`
- `services/bookingTaskRulePreview.js`
- `services/graduationOpsAutomation.js`
- `services/recurringTaskWorker.js`
- `services/scheduler.js`
- `services/shiftTaskOwner.js`
- `tests/integration/booking-shift-owner-postgres.integration.test.js`
- `tests/integration/booking-task-rules-postgres.integration.test.js`
- `tests/scheduler-static-jobs-behavior.test.js`
- `tests/shift-task-owner.test.js`

</details>

## 4. Посадові інструкції та чеклісти (/job-instructions)

- Статус: **READY (CI), Red**
- Гілка: [`claude/handoff/job-instructions-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/job-instructions-20261228)
- Base SHA: `47f06c47b7f09069324ad7e1276208c8e2c07b15`
- Head SHA: `6e6523442305fa85b6fa731613e526679eae4aa6`
- Що змінено: Нова сторінка, API, підписи ознайомлення.
- Тести: CI PASS.
- Ризики, конфлікти, міграції: Нові права доступу (hr.staff.manage). Міграція 508. Конфлікти з production: access-baseline і тест паритету.
- Конфліктні файли з production (merge-tree): docs/access-baseline/MATRIX.md, docs/access-baseline/matrix.json, tests/capability-parity-contract.test.js
- Rollback: Відкат коду; за потреби експорт підписів і DROP двох нових таблиць (див. ROLLBACK).

<details><summary>Файли (25)</summary>

- `config/cssSurface.js`
- `config/permissionRegistry.js`
- `config/permissionTestContracts.js`
- `config/staticSurface.js`
- `css/job-instructions.css`
- `db/migrations/508_job_instructions.sql`
- `docs/API_SURFACE.md`
- `docs/CSS_SURFACE.md`
- `docs/STATIC_SURFACE.md`
- `docs/access-baseline/MATRIX.md`
- `docs/access-baseline/matrix.json`
- `job-instructions.html`
- `js/job-instructions-page.js`
- `js/profile-page.js`
- `middleware/security.js`
- `routes/job-instructions.js`
- `scripts/check-migrations.js`
- `scripts/run-isolated-postgres-tests.js`
- `server.js`
- `services/jobInstructions.js`
- `tests/account-access-policy.test.js`
- `tests/capability-parity-contract.test.js`
- `tests/integration/job-instructions.test.js`
- `tests/job-instructions.test.js`
- `tests/permission-registry-contract.test.js`

</details>

## 5. Єдине джерело назв посад

- Статус: **READY (CI)**
- Гілка: [`claude/handoff/positions-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/positions-20261228)
- Base SHA: `47f06c47b7f09069324ad7e1276208c8e2c07b15`
- Head SHA: `35430529d47d0cf3a5257f2979f0fc332ff2cbfe`
- Що змінено: Назви посад у меню, профілі, задачах, чаті, HR.
- Тести: CI PASS.
- Ризики, конфлікти, міграції: Зачіпає js/auth.js (лише підписи). Без конфліктів із production.
- Конфліктні файли з production (merge-tree): немає
- Rollback: Відкат коду.

<details><summary>Файли (31)</summary>

- `css/profile-page.css`
- `js/auth.js`
- `js/chat-page.js`
- `js/components/sidebar.js`
- `js/dashboard-page.js`
- `js/hr-page.js`
- `js/profile-page.js`
- `js/staff-page.js`
- `js/tasks-page.js`
- `js/ui.js`
- `services/chatService.js`
- `services/dashboardPeople.js`
- `services/professions.js`
- `services/sidebarPosition.js`
- `services/staffPosition.js`
- `services/taskExecution.js`
- `tests/browser/chat-app-shell-browser-smoke.js`
- `tests/browser/hr-account-onboarding-receipt-smoke.js`
- `tests/browser/hr-checklists-async-browser-smoke.js`
- `tests/browser/hr-checklists-theme-browser-smoke.js`
- `tests/browser/hr-payroll-profiles-browser-smoke.js`
- `tests/browser/hr-staff-deletion-browser-smoke.js`
- `tests/browser/hr-team-browser-smoke.js`
- `tests/browser/hr-today-metrics-browser-smoke.js`
- `tests/chat-person-names.test.js`
- `tests/helpers/hr-page-source.js`
- `tests/hr-today-recovery-ui.test.js`
- `tests/integration/chat-thread-saved.test.js`
- `tests/staff-position.test.js`
- `tests/staff-schedule-history-static.test.js`
- `tests/ui-check.js`

</details>

## 6. Шаблони статусів чату: 15-хв «Перекур», видалення власних шаблонів, перевірки для двох людей

- Статус: **READY (CI)**
- Гілка: [`claude/handoff/chat-templates-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/chat-templates-20261228)
- Base SHA: `47f06c47b7f09069324ad7e1276208c8e2c07b15`
- Head SHA: `2aaf1bd0463772ed93f5579c00cedf240bd24e86`
- Що змінено: Власник погодив включення Перекуру й видалення власних шаблонів.
- Тести: CI PASS (run 51993843831). Реальні телефони й пуші не перевірені.
- Ризики, конфлікти, міграції: Без міграцій. Авто-архів (С5) не реалізований.
- Конфліктні файли з production (merge-tree): немає
- Rollback: Відкат коду.

<details><summary>Файли (6)</summary>

- `chat.html`
- `css/chat.css`
- `js/chat-page.js`
- `tests/browser/chat-recipient-actual-app.js`
- `tests/browser/chat-screen-fixes-browser-smoke.js`
- `tests/chat-search-back-status.test.js`

</details>

## 7. Підсумки задач і сигнали прострочення

- Статус: **HOLD: потрібне слово власника**
- Гілка: [`claude/handoff/task-outcomes-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/task-outcomes-20261228)
- Base SHA: `47f06c47b7f09069324ad7e1276208c8e2c07b15`
- Head SHA: `0428f1bae7b8e3c6abb5259fe7e8b35780e1390b`
- Що змінено: Нові поля задач, журнал сигналів, рішення надсилають повідомлення в чат CRM.
- Тести: CI PASS (run 51988770349).
- Ризики, конфлікти, міграції: Міграція 509. Щохвилинна задача в режимі log нічого не надсилає. Конфлікт package.json.
- Конфліктні файли з production (merge-tree): package.json
- Rollback: Відкат коду; колонки й таблиця лишаються.

<details><summary>Файли (52)</summary>

- `config/schedulerSurface.js`
- `config/shiftTaskOwners.js`
- `config/taskOverdueSignals.js`
- `css/profile-my-day.css`
- `db/migrations/509_task_outcomes.sql`
- `docs/SCHEDULER_SURFACE.md`
- `js/profile-my-day.js`
- `js/profile-page.js`
- `js/ui.js`
- `package.json`
- `routes/graduation.js`
- `routes/hr.js`
- `routes/notes.js`
- `routes/tasks.js`
- `scripts/check-migrations.js`
- `scripts/hardcoded-roles-allowlist.json`
- `scripts/run-isolated-postgres-tests.js`
- `server.js`
- `services/bookingCleaningTask.js`
- `services/bookingDayPreparation.js`
- `services/bookingPreparationSync.js`
- `services/bookingShiftAssignment.js`
- `services/bookingTaskOccurrence.js`
- `services/bookingTaskRulePreview.js`
- `services/graduationOpsAutomation.js`
- `services/parkHrMonthlyReportRead.js`
- `services/payroll.js`
- `services/profileEmployeeMonths.js`
- `services/recurringTaskWorker.js`
- `services/scheduler.js`
- `services/shiftTaskOwner.js`
- `services/taskActionConstants.js`
- `services/taskAutomationPolicy.js`
- `services/taskBulk.js`
- `services/taskContract.js`
- `services/taskDetailContract.js`
- `services/taskExecution.js`
- `services/taskKpiReminder.js`
- `services/taskOutcome.js`
- `services/taskOverdueSignals.js`
- `services/taskPerformancePolicy.js`
- `services/taskReschedule.js`
- `tests/integration/booking-shift-owner-postgres.integration.test.js`
- `tests/integration/booking-task-rules-postgres.integration.test.js`
- `tests/integration/task-outcomes-postgres.integration.test.js`
- `tests/scheduler-guard-contract.test.js`
- `tests/scheduler-static-jobs-behavior.test.js`
- `tests/shift-task-owner.test.js`
- `tests/task-outcomes.test.js`
- `tests/task-overdue-signals.test.js`
- `tests/task-scheduling.test.js`
- `tests/telegram-startup-skip.test.js`

</details>

## 8. Обходи локацій по QR, зони, ремонти, звіти про поломки

- Статус: **HOLD: правило обходу вмикається лише за словом власника**
- Гілка: [`claude/handoff/location-rounds-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/location-rounds-20261228)
- Base SHA: `e12c44d6a93625c2060270a67fd7769f528940bd`
- Head SHA: `2f21696aebb9d353992785a3f03d2ef36f0704bb`
- Що змінено: Раунди, нагадування, задачі ремонту, канал поломок.
- Тести: CI PASS (run 51997254429). Частина дій не перевірена браузером.
- Ризики, конфлікти, міграції: Міграції 504–506, 510–512. Отримувачі нагадувань і звітів та канал не вибрані. Конфлікти: 3 HTML і scripts/check-migrations.js.
- Конфліктні файли з production (merge-tree): chat.html, dashboard.html, profile.html, scripts/check-migrations.js
- Rollback: Вимкнути правила обходу, відкат коду; таблиці лишаються.

<details><summary>Файли (87)</summary>

- `chat.html`
- `config/accessSurface.js`
- `config/apiSurface.js`
- `config/cssSurface.js`
- `config/permissionRegistry.js`
- `config/roles.js`
- `config/staticSurface.js`
- `config/themeSurface.js`
- `css/chat-repairs.css`
- `css/dark-mode.css`
- `css/location-round.css`
- `dashboard.html`
- `db/migrations/504_location_rounds.sql`
- `db/migrations/505_work_zones.sql`
- `db/migrations/506_repair_tasks.sql`
- `db/migrations/510_location_round_reminders.sql`
- `db/migrations/511_repair_reports.sql`
- `db/migrations/512_repair_chat_channel.sql`
- `docs/ACCESS_SURFACE.md`
- `docs/API_SURFACE.md`
- `docs/CSS_SURFACE.md`
- `docs/SCHEDULER_SURFACE.md`
- `docs/STATIC_SURFACE.md`
- `js/auth.js`
- `js/chat-repairs.js`
- `js/crm-day-panel.js`
- `js/dashboard-page.js`
- `js/dashboard-widgets/registry.js`
- `js/dashboard-widgets/tasks.js`
- `js/location-round.js`
- `js/profile-my-day.js`
- `js/profile-page.js`
- `js/round-page.js`
- `js/round-settings.js`
- `js/settings.js`
- `js/task-create.js`
- `js/task-inspection.js`
- `js/task-ui-shared.js`
- `js/tasks-page.js`
- `js/ws.js`
- `middleware/security.js`
- `profile.html`
- `round-settings.html`
- `round.html`
- `routes/chat-repairs.js`
- `routes/chat.js`
- `routes/dashboard.js`
- `routes/location-rounds.js`
- `routes/tasks.js`
- `scripts/check-migrations.js`
- `scripts/run-isolated-postgres-tests.js`
- `server.js`
- `services/chatRepairs.js`
- `services/companyWorkingHours.js`
- `services/dashboardSignals.js`
- `services/dashboardWidgetAccess.js`
- `services/locationRoundJournal.js`
- `services/locationRoundPresence.js`
- `services/locationRoundReminders.js`
- `services/locationRoundRules.js`
- `services/locationRoundShift.js`
- `services/locationRounds.js`
- `services/recurringTaskWorker.js`
- `services/repairReports.js`
- `services/repairs.js`
- `services/taskChecklists.js`
- `services/taskContract.js`
- `services/taskDetailContract.js`
- `services/taskExecution.js`
- `services/taskKpiReminder.js`
- `services/taskTaxonomy.js`
- `services/websocketEventAccess.js`
- `services/workZones.js`
- `swagger.js`
- `tasks.html`
- `tests/chat-repairs.test.js`
- `tests/helpers/location-rounds-scenario.js`
- `tests/integration/location-rounds.integration.test.js`
- `tests/integration/task-canonical-list-postgres.test.js`
- `tests/location-rounds.test.js`
- `tests/repair-reports.test.js`
- `tests/repairs.test.js`
- `tests/scheduler-notification-jobs-hardening.test.js`
- `tests/scheduler-static-jobs-behavior.test.js`
- `tests/task-kpi-reminder.test.js`
- `tests/ui-check.js`
- `tests/websocket-event-access.test.js`

</details>

## 9. Автокаталоги на сторінці дизайнів

- Статус: **HOLD: власник обирає напрям каталогів**
- Гілка: [`claude/handoff/auto-catalogs-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/auto-catalogs-20261228)
- Base SHA: `baaaada90a4c5ede4b00757010ad2a5372052b90`
- Head SHA: `f8baa0ca571d272170434a07e447d651a262f4db`
- Що змінено: routes/catalogs.js, services/autoCatalog.js, designs.html.
- Тести: CI PASS.
- Ризики, конфлікти, міграції: Конфлікт designs.html. Не входить у релізний кандидат.
- Конфліктні файли з production (merge-tree): designs.html
- Rollback: Відкат коду.

<details><summary>Файли (12)</summary>

- `config/cssSurface.js`
- `css/auto-catalog.css`
- `designs.html`
- `docs/CSS_SURFACE.md`
- `images/catalog-covers/autumn.webp`
- `images/catalog-covers/spring.webp`
- `images/catalog-covers/summer.webp`
- `images/catalog-covers/winter.webp`
- `js/auto-catalog.js`
- `routes/catalogs.js`
- `services/autoCatalog.js`
- `tests/auto-catalog.test.js`

</details>

## 10. Прихована дорожня карта на екрані входу

- Статус: **HOLD: не погоджено до релізу**
- Гілка: [`claude/handoff/secret-roadmap-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/secret-roadmap-20261228)
- Base SHA: `c396e9e598a43ac3615800d2f752d1bcdfab4424`
- Head SHA: `4a74a188927ade5e24a1bb7d8df8d027ba172e0d`
- Що змінено: Нові js/roadmap*.js, js/login-secret.js, index.html.
- Тести: CI PASS.
- Ризики, конфлікти, міграції: Старша база; конфлікти index.html, package.json, тест входу. Зачіпає сторінку входу.
- Конфліктні файли з production (merge-tree): index.html, package.json, tests/login-shell-module-split.test.js
- Rollback: Відкат коду.

<details><summary>Файли (10)</summary>

- `config/cssSurface.js`
- `css/roadmap.css`
- `docs/CSS_SURFACE.md`
- `index.html`
- `js/login-secret.js`
- `js/roadmap-data.js`
- `js/roadmap.js`
- `package.json`
- `tests/login-roadmap.test.js`
- `tests/login-shell-module-split.test.js`

</details>

## 11. Превʼю ChuWow

- Статус: **HOLD: експеримент**
- Гілка: [`claude/handoff/chuwow-preview-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/chuwow-preview-20261228)
- Base SHA: `c396e9e598a43ac3615800d2f752d1bcdfab4424`
- Head SHA: `deb7fe24be22b457fe7aa8579c3c137424004256`
- Що змінено: Нові файли js/chuwow-preview*.js, css, скрипт превʼю, content.html.
- Тести: CI FAIL.
- Ризики, конфлікти, міграції: Не готовий до релізу.
- Конфліктні файли з production (merge-tree): немає
- Rollback: Не релізити.

<details><summary>Файли (5)</summary>

- `content.html`
- `css/chuwow-preview.css`
- `js/chuwow-preview-shell.js`
- `js/chuwow-preview.js`
- `scripts/preview-chuwow.cjs`

</details>

## 12. Ранній варіант окремого PWA чату

- Статус: **HOLD: ймовірно замінений випущеним PWA-чатом**
- Гілка: [`claude/handoff/chat-app-pwa-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/chat-app-pwa-20261228)
- Base SHA: `0a92723d9a5c0342376c99dcfe4b520299fcd743`
- Head SHA: `d12eef509b107be5ae6aad278279284f6cf36716`
- Що змінено: install.html, js/install.js, js/chat-app-mode.js.
- Тести: CI FAIL.
- Ризики, конфлікти, міграції: Багато конфліктів із production; не зливати цілком.
- Конфліктні файли з production (merge-tree): chat-manifest.json, chat.html, config/cssSurface.js, config/staticSurface.js, css/install.css, docs/CSS_SURFACE.md, images/install-qr.svg, install.html, js/chat-app-mode.js, js/install.js, tasks.html
- Rollback: Не релізити.

<details><summary>Файли (16)</summary>

- `chat-manifest.json`
- `chat.html`
- `config/cssSurface.js`
- `config/staticSurface.js`
- `css/chat-app-mode.css`
- `css/install.css`
- `docs/CSS_SURFACE.md`
- `docs/STATIC_SURFACE.md`
- `images/install-qr.svg`
- `install.html`
- `js/chat-app-mode.js`
- `js/install.js`
- `server.js`
- `sw.js`
- `tasks.html`
- `tests/chat-app-pwa.test.js`

</details>

## 13. Задачі на кілька днів

- Статус: **HOLD: архів, ймовірно вже випущено**
- Гілка: [`claude/handoff/multi-day-tasks-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/multi-day-tasks-20261228)
- Base SHA: `92aabb7407ef6cf3ace1f7abe29ed8c898712250`
- Head SHA: `b2e32845eed2dcfe79761b9938a0dd6614867b4b`
- Що змінено: Міграція 455 з такою ж назвою вже є в production, 86% доданих рядків теж.
- Тести: Не запускали; CI у черзі на момент передачі.
- Ризики, конфлікти, міграції: Звірити залишок перед будь-яким перенесенням.
- Конфліктні файли з production (merge-tree): js/profile-my-day.js, js/profile-page.js, js/task-ui-shared.js, package.json, routes/dashboard.js, routes/tasks.js, services/parkScheduleDeadlineTasks.js, services/taskAutomationPolicy.js, services/taskEngine.js, services/taskReschedule.js, tests/integration/recurring-task-recovery.integration.test.js, tests/kleshnya-telegram-task-actions.test.js
- Rollback: Не релізити як є.

<details><summary>Файли (23)</summary>

- `css/pages-cabinet.css`
- `db/migrations/455_task_active_until.sql`
- `js/profile-my-day.js`
- `js/profile-page.js`
- `js/task-create.js`
- `js/task-ui-shared.js`
- `js/tasks-page.js`
- `package.json`
- `routes/dashboard.js`
- `routes/tasks.js`
- `services/kleshnya.js`
- `services/parkScheduleDeadlineTasks.js`
- `services/taskAutomationPolicy.js`
- `services/taskCabinetProjection.js`
- `services/taskContract.js`
- `services/taskOverviewProjection.js`
- `services/taskPeriod.js`
- `services/taskReschedule.js`
- `services/taskWatchdog.js`
- `tests/browser/my-day-draft-browser-smoke.js`
- `tests/integration/recurring-task-recovery.integration.test.js`
- `tests/kleshnya-telegram-task-actions.test.js`
- `tests/task-period.test.js`

</details>

## 14. Візуальні правки таймлайну (09.12)

- Статус: **WIP / HOLD: архів**
- Гілка: [`claude/handoff/timeline-visual-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/timeline-visual-20261228)
- Base SHA: `6ec7508e875006ce20810e06faacfac66eb6d781`
- Head SHA: `2a6bade78a3c07a6f5d1bfed0bed1eaa521c2b8a`
- Що змінено: Більшість рядків (81%) уже є в production.
- Тести: Не запускали; CI у черзі.
- Ризики, конфлікти, міграції: Зачіпає config/timelineProtectedSurface.js (захищений контракт, Red). Багато конфліктів.
- Конфліктні файли з production (merge-tree): config/timelineProtectedSurface.js, css/dark-mode.css, css/timeline.css, index.html, js/components/sidebar.js, js/timeline-afisha.js, js/timeline.js, tests/timeline-lifecycle.test.js
- Rollback: Не релізити як є.

<details><summary>Файли (15)</summary>

- `config/timelineProtectedSurface.js`
- `css/dark-mode.css`
- `css/responsive.css`
- `css/sidebar-aurora-profile.css`
- `css/timeline.css`
- `index.html`
- `js/components/sidebar.js`
- `js/timeline-afisha.js`
- `js/timeline-presentation.js`
- `js/timeline-promotions.js`
- `js/timeline.js`
- `tests/browser/timeline-afisha-dual-browser-smoke.js`
- `tests/timeline-lifecycle.test.js`
- `tests/timeline-presentation.test.js`
- `tests/ui-check.js`

</details>

## 15. Очищення CSS таймлайну (09.12)

- Статус: **WIP / HOLD: архів**
- Гілка: [`claude/handoff/timeline-css-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/timeline-css-20261228)
- Base SHA: `6ec7508e875006ce20810e06faacfac66eb6d781`
- Head SHA: `0e4b2ea697000715d80da992ad8b87bc43aeb62a`
- Що змінено: Спільна основа з timeline-visual, 82% уже є в production.
- Тести: Не запускали; CI у черзі.
- Ризики, конфлікти, міграції: Багато конфліктів.
- Конфліктні файли з production (merge-tree): css/dark-mode.css, css/timeline.css, index.html, js/components/sidebar.js, js/timeline-afisha.js, js/timeline.js, tests/timeline-lifecycle.test.js
- Rollback: Не релізити як є.

<details><summary>Файли (13)</summary>

- `css/dark-mode.css`
- `css/responsive.css`
- `css/sidebar-aurora-profile.css`
- `css/timeline.css`
- `index.html`
- `js/components/sidebar.js`
- `js/timeline-afisha.js`
- `js/timeline-presentation.js`
- `js/timeline-promotions.js`
- `js/timeline.js`
- `tests/timeline-lifecycle.test.js`
- `tests/timeline-presentation.test.js`
- `tests/ui-check.js`

</details>

## 16. Усі ігрові зони в ранковому обході

- Статус: **HOLD: майже повністю випущено**
- Гілка: [`claude/handoff/morning-walk-zones-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/morning-walk-zones-20261228)
- Base SHA: `aea3b8908c43336089e9c7a1973f21c127755420`
- Head SHA: `1b2836b3a3fb5e8bdbfe09ebdc839c96e1a05d8f`
- Що змінено: Не вистачає одного рядка в js/task-inspection.js.
- Тести: Не запускали; CI у черзі.
- Ризики, конфлікти, міграції: Конфлікт js/task-inspection.js; перевірити, чи залишок ще потрібен.
- Конфліктні файли з production (merge-tree): js/task-inspection.js
- Rollback: Відкат коду.

<details><summary>Файли (3)</summary>

- `js/task-inspection.js`
- `services/taskChecklists.js`
- `tests/browser/task-center-operations-actual-app.test.js`

</details>

## 17. Чернетка екрана входу

- Статус: **WIP**
- Гілка: [`claude/handoff/login-concepts-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/login-concepts-20261228)
- Base SHA: `d9da508d378f453292f87eb08c7914a2641e8123`
- Head SHA: `70942102635b85c531f61b78e2752d097cbfe07c`
- Що змінено: css/auth.css, index.html, js/login-scene.js, config/knip.js; видаляє один браузерний тест.
- Тести: CI PASS; вигляд не перевірений.
- Ризики, конфлікти, міграції: База від 09.12.
- Конфліктні файли з production (merge-tree): css/auth.css, js/login-scene.js
- Rollback: Не релізити як є.

<details><summary>Файли (5)</summary>

- `config/knip.js`
- `css/auth.css`
- `index.html`
- `js/login-scene.js`
- `tests/browser/login-signal.browser.cjs`

</details>

## 18. Оновлення лендингу

- Статус: **HOLD**
- Гілка: [`claude/handoff/landing-refresh-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/landing-refresh-20261228)
- Base SHA: `765825c418f6f5866dc01b5819a32bbb9a6009b3`
- Head SHA: `2b21e614885a32b3d38e74b49fff6c3506c6268e`
- Що змінено: Один squash-коміт без трьох скріншотів з особистими даними (вони лишилися тільки локально, index.html на них посилається). Також routes/leads.js, robots.txt, sitemap.xml.
- Тести: CI PASS.
- Ризики, конфлікти, міграції: Перед релізом потрібні знеособлені скріншоти.
- Конфліктні файли з production (merge-tree): docs/landing-review-2026-12-09.md, landing/index.html, landing/script.js, landing/style.css, routes/leads.js
- Rollback: Відкат коду.

<details><summary>Файли (16)</summary>

- `docs/landing-review-2026-12-09.md`
- `landing/images/crm-login.jpg`
- `landing/images/favicon.ico`
- `landing/images/og-cover.jpg`
- `landing/images/screen-certificates.jpg`
- `landing/images/team-anli.jpg`
- `landing/images/team-karina.jpg`
- `landing/images/team-nv.jpg`
- `landing/images/team-sasha.jpg`
- `landing/images/team-sergiy.png`
- `landing/index.html`
- `landing/script.js`
- `landing/style.css`
- `robots.txt`
- `routes/leads.js`
- `sitemap.xml`

</details>

## 19. Дублікати клієнтів без міграції

- Статус: **HOLD: ймовірно замінений**
- Гілка: [`claude/handoff/customers-nomig-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/customers-nomig-20261228)
- Base SHA: `c298924f05701667e8f01fdc8818f08093284c4f`
- Head SHA: `67b933771c231aea315d5f6656f7764164fdaefd`
- Що змінено: routes/customers.js, services/customerDuplicates.js, 2 тести.
- Тести: CI FAIL.
- Ризики, конфлікти, міграції: Не релізити без звірки.
- Конфліктні файли з production (merge-tree): routes/customers.js, tests/customer-data-quality.test.js
- Rollback: Не релізити.

<details><summary>Файли (4)</summary>

- `routes/customers.js`
- `services/customerDuplicates.js`
- `tests/customer-data-quality.test.js`
- `tests/integration/customer-data-quality-postgres.test.js`

</details>

## 20. Шлях до Git Bash у browser-smoke тесті

- Статус: **WIP**
- Гілка: [`claude/handoff/smoke-gitbash-20261228`](https://github.com/rainbowrainbowrainbow/8223324090/tree/claude/handoff/smoke-gitbash-20261228)
- Base SHA: `b8e842cf4053713c0006f9e96c56ab55cef317b6`
- Head SHA: `111329c9118c4477512685eb58f080b6d6ec7e76`
- Що змінено: tests/browser-smoke-sync.test.js (GIT_BASH_PATH).
- Тести: CI FAIL; локально не запускали.
- Ризики, конфлікти, міграції: Лише тест.
- Конфліктні файли з production (merge-tree): tests/browser-smoke-sync.test.js
- Rollback: Відкат коміту.

<details><summary>Файли (1)</summary>

- `tests/browser-smoke-sync.test.js`

</details>
