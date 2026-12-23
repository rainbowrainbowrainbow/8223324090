const CSS_SURFACE_DOC = 'docs/CSS_SURFACE.md';

const CSS_APP_SHELL_PRECACHE = [
    'css/base.css',
    'css/auth.css',
    'css/layout.css',
    'css/dark-mode.css',
    'css/responsive.css'
];

const CSS_SURFACE = [
    { file: 'css/secret-santa.css', owner: 'art', category: 'page-scoped', status: 'active',
        reason: 'Responsive exchange management, guest registration, and reduced-motion envelope reveal.' },
    { file: 'css/hr-pay-rules.css', owner: 'hr-payroll', category: 'page-scoped', status: 'active',
        reason: 'Scoped compensation forms with visible keyboard focus and mobile control sizes.' },
    { file: 'css/telegram-crm-profile.css', owner: 'profile', category: 'page-scoped', status: 'active',
        reason: 'Optional Telegram connection, first-login prompt, accessible confirmation forms.' },
    { file: 'css/profile-page.css', owner: 'profile', category: 'page-scoped', status: 'active',
        reason: 'Profile header, tabs, salary, work base and settings styles moved out of the inline profile.html block.' },
    {
        file: 'css/finance-money.css',
        owner: 'finance',
        category: 'page-scoped',
        status: 'active',
        reason: 'Manual account balances, operation forms, retry state, and responsive movement history.'
    },
    {
        file: 'css/omni-workspace.css',
        owner: 'omnichannel',
        category: 'page-scoped',
        status: 'active',
        reason: 'Pulse-aligned Omni workspace surfaces, controls, spacing, and responsive states.'
    },
    {
        file: 'css/account-access-editor.css',
        owner: 'hr-account-access',
        category: 'page-scoped',
        status: 'active',
        reason: 'Effective account access side-sheet workspace, responsive layout, sticky save state, and accessibility affordances.'
    },
    {
        file: 'css/achievements.css',
        owner: 'shop',
        category: 'page-scoped',
        status: 'active',
        reason: 'Gamification achievements and shop presentation styles.'
    },
    {
        file: 'css/auth.css',
        owner: 'shared-auth',
        category: 'shared',
        status: 'active',
        reason: 'Login and authentication shell styles used by root, dashboard, and sound pages.'
    },
    {
        file: 'css/assistant-rail.css',
        owner: 'shared-crm-assistant',
        category: 'shared',
        status: 'active',
        reason: 'Aggregate entrypoint for shared CRM assistant rail styles.'
    },
    {
        file: 'css/assistant-rail-base.css',
        owner: 'shared-crm-assistant',
        category: 'shared',
        status: 'active',
        reason: 'Base shared CRM assistant rail, state tokens, ticker, panel, voice controls, and responsive shell styles imported by assistant-rail.css.'
    },
    {
        file: 'css/assistant-rail-command.css',
        owner: 'shared-crm-assistant',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Assistant cockpit, command bar, avatar button, and stable global docking styles imported by assistant-rail.css.'
    },
    {
        file: 'css/assistant-rail-dashboard.css',
        owner: 'shared-crm-assistant',
        category: 'shared',
        status: 'active',
        reason: 'Dashboard-scoped assistant shell repair styles imported by assistant-rail.css.'
    },
    {
        file: 'css/assistant-rail-handoff.css',
        owner: 'shared-crm-assistant',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Legacy Claude Design handoff layers for assistant topbar and embedded panel parity imported by assistant-rail.css.'
    },
    {
        file: 'css/assistant-rail-motion.css',
        owner: 'shared-crm-assistant',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Assistant motion spectrum, expandable stage, product topbar, and geometry guard styles imported by assistant-rail.css.'
    },
    {
        file: 'css/assistant-rail-panel.css',
        owner: 'shared-crm-assistant',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Expanded assistant panel, action cards, teaching runner, voice comfort, and CRM chat bridge styles imported by assistant-rail.css.'
    },
    {
        file: 'css/assistant-rail-presence.css',
        owner: 'shared-crm-assistant',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Assistant presence constellation, compact top assistant, avatar guard, and light window contrast styles imported by assistant-rail.css.'
    },
    {
        file: 'css/assistant-rail-timeline.css',
        owner: 'shared-crm-assistant',
        category: 'shared',
        status: 'active',
        reason: 'Timeline-specific assistant parity and dark composer contrast styles imported by assistant-rail.css.'
    },
    {
        file: 'css/assistant-rail-topbar.css',
        owner: 'shared-crm-assistant',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Assistant top menu docking, readable animated output, full rethink, and mini-window styles imported by assistant-rail.css.'
    },
    {
        file: 'css/base.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Global variables, reset, typography, and shared primitives.'
    },
    {
        file: 'css/booking-summary.css',
        owner: 'bookings',
        category: 'page-scoped',
        status: 'active',
        reason: 'Printable banquet summary preview and browser print/PDF styles.'
    },
    {
        file: 'css/catalog.css',
        owner: 'catalogs',
        category: 'feature-shared',
        status: 'active',
        reason: 'Catalog viewer and print/public catalog styles used by designs and catalog routes.'
    },
    {
        file: 'css/certificate-image-export.css',
        owner: 'certificates',
        category: 'feature-shared',
        status: 'active',
        reason: 'Shared in-page certificate PNG preview and save/share controls for standalone and legacy CRM flows.'
    },
    {
        file: 'css/chat-wallpapers.css',
        owner: 'chat',
        category: 'page-scoped',
        status: 'active',
        reason: 'Eight selectable chat wallpaper themes (inline SVG, light and dark), linked directly by chat.html.'
    },
    {
        file: 'css/chat.css',
        owner: 'chat',
        category: 'page-scoped-large',
        status: 'active-large',
        reason: 'Team messenger (/chat) styles in one file: chat tokens, layout, messages, attachments, panels, popups, dark mode, and responsive rules.'
    },
    {
        file: 'css/chat-media.css',
        owner: 'chat',
        category: 'page-scoped',
        status: 'active',
        reason: 'Built-in sticker/GIF picker panel and catalog sticker/GIF message styles, linked directly by chat.html.'
    },
    {
        file: 'css/chat-notes.css',
        owner: 'chat',
        category: 'page-scoped',
        status: 'active',
        reason: 'Channel notes tab and channel archive panel styles, linked directly by chat.html.'
    },
    {
        file: 'css/chat-polls.css',
        owner: 'chat',
        category: 'page-scoped',
        status: 'active',
        reason: 'Poll card and new-poll window styles, linked directly by chat.html.'
    },
    {
        file: 'css/chat-settings.css',
        owner: 'chat',
        category: 'page-scoped',
        status: 'active',
        reason: 'Chat settings page (/chat-settings) styles, linked directly by chat-settings.html.'
    },
    {
        file: 'css/timeline-settings.css',
        owner: 'timeline',
        category: 'page-scoped',
        status: 'active',
        reason: 'Standalone timeline settings center shell, block registry, preset, inspector, and responsive layout styles.'
    },
    {
        file: 'css/content.css',
        owner: 'content',
        category: 'page-scoped',
        status: 'active',
        reason: 'Content matrix page styles.'
    },
    {
        file: 'css/controls.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Shared form controls, buttons, and toolbar patterns.'
    },
    {
        file: 'css/dark-mode.css',
        owner: 'shared-ui',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Shared dark-mode overrides across authenticated CRM pages.'
    },
    {
        file: 'css/dashboard.css',
        owner: 'dashboard',
        category: 'page-scoped',
        status: 'active',
        reason: 'Aggregate entrypoint for Dashboard page styles.'
    },
    {
        file: 'css/dashboard-announcements.css',
        owner: 'dashboard',
        category: 'page-scoped',
        status: 'active',
        reason: 'Dashboard team announcements widget, publish modal and list modal.'
    },
    {
        file: 'css/dashboard-day.css',
        owner: 'dashboard',
        category: 'page-scoped',
        status: 'active',
        reason: 'Dashboard «День» (day_timeline) and «Афіша сьогодні» (afisha_today) widgets imported by dashboard.css; scoped under .dw so the «Мій день» drawer can load it.'
    },
    {
        file: 'css/dashboard-legacy.css',
        owner: 'dashboard',
        category: 'page-scoped',
        status: 'active',
        reason: 'Dashboard alert and exceptions row styles imported by dashboard.css.'
    },
    {
        file: 'css/dashboard-settings.css',
        owner: 'dashboard',
        category: 'page-scoped-large',
        status: 'active-large',
        reason: 'Dashboard settings modal, widget manager, task widget rows, and dark-mode settings styles imported by dashboard.css.'
    },
    {
        file: 'css/dashboard-shell.css',
        owner: 'dashboard',
        category: 'page-scoped-large',
        status: 'active-large',
        reason: 'Dashboard page shell, role preview, action buttons, legacy rail styles, and event-risk cards imported by dashboard.css.'
    },
    {
        file: 'css/dashboard-widgets.css',
        owner: 'dashboard',
        category: 'page-scoped-large',
        status: 'active-large',
        reason: 'Dashboard widget grid, cards, task previews, booking, team, weather, currency, and widget dark-mode styles imported by dashboard.css.'
    },
    {
        file: 'css/dashboard-widgets-primitives.css',
        owner: 'dashboard',
        category: 'feature-shared',
        status: 'active',
        reason: 'Widget design language (D-24): .dw tokens and primitives shared by dashboard.css and the «Мій день» drawer.'
    },
    {
        file: 'css/crm-day-panel.css',
        owner: 'dashboard',
        category: 'shell',
        status: 'active',
        reason: '«Мій день» drawer on every CRM page (D-37): edge tab, overlay drawer, phone bottom sheet; loaded by js/crm-day-panel.js.'
    },
    {
        file: 'css/entity-card.css',
        owner: 'leads-customers',
        category: 'feature-shared',
        status: 'active',
        reason: 'Shared lead/customer entity workspace card shell and safe visual contract.'
    },
    {
        file: 'css/decision-screen.css',
        owner: 'dashboard',
        category: 'feature-shared',
        status: 'active',
        reason: 'Decision overlay styles mounted from the dashboard page.'
    },
    {
        file: 'css/designs.css',
        owner: 'designs',
        category: 'page-scoped',
        status: 'active',
        reason: 'Design catalog workspace styles.'
    },
    {
        file: 'css/designer-guidebook.css',
        owner: 'designer',
        category: 'page-scoped',
        status: 'active',
        reason: 'Design Board guidebook presentation, local theme states, tabs, examples, and downloadable template cards.'
    },
    {
        file: 'css/features.css',
        owner: 'timeline',
        category: 'shell-large',
        status: 'active-large',
        reason: 'Root shell feature and modal adjunct styles; large-file consolidation candidate.'
    },
    {
        file: 'css/graduation.css',
        owner: 'graduation',
        category: 'page-scoped-large',
        status: 'active-large',
        reason: 'Graduation event builder and embedded view styles.'
    },
    {
        file: 'css/hermes-studio.css',
        owner: 'hermes-studio',
        category: 'page-scoped',
        status: 'active',
        reason: 'Hermes Studio creative job queue, brief form, asset review, and decision controls.'
    },
    {
        file: 'css/staff-schedule-toolbar.css',
        owner: 'staff-schedule',
        category: 'page-scoped',
        status: 'active',
        reason: 'Staff schedule toolbar, period and filter popovers, department chips, days strip and phone day list for /hr#schedule and /staff.'
    },
    {
        file: 'css/staff-account-form.css',
        owner: 'staff-account-form',
        category: 'page-scoped',
        status: 'active',
        reason: 'Shared single-account form and receipt for the Park HR and staff schedule pages.'
    },
    {
        file: 'css/hr-substitution-actions.css',
        owner: 'hr',
        category: 'page-scoped',
        status: 'active',
        reason: 'HR substitution action group and its menu on the Schedule tab.'
    },
    {
        file: 'css/hr-page.css',
        owner: 'hr',
        category: 'page-scoped-large',
        status: 'active-large',
        reason: 'HR workspace styles extracted from hr.html; large-file consolidation candidate.'
    },
    { file: 'css/hr-team/base.css', owner: 'hr-team', category: 'page-scoped', status: 'active',
        reason: 'Team section design foundation (direction A): tokens, buttons, fields, controls, focus ring.' },
    { file: 'css/hr-team/list.css', owner: 'hr-team', category: 'page-scoped', status: 'active',
        reason: 'Team list cards, actions and overflow menu (stream A owner).' },
    { file: 'css/hr-team/card.css', owner: 'hr-team', category: 'page-scoped', status: 'active',
        reason: 'Staff card shell, Profile and Work tabs (stream B owner).' },
    { file: 'css/hr-team/card-payroll.css', owner: 'hr-team', category: 'page-scoped', status: 'active',
        reason: 'Staff card Pay tab UI (stream C owner).' },
    { file: 'css/hr-team/card-docs.css', owner: 'hr-team', category: 'page-scoped', status: 'active',
        reason: 'Staff card Documents and History tabs (stream D owner).' },
    {
        file: 'css/install.css',
        owner: 'chat',
        category: 'page-scoped',
        status: 'active',
        reason: 'Public Genix Chat install page at /install.'
    },
    {
        file: 'css/layout.css',
        owner: 'shared-ui',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Shared layout, sidebar, and content frame styles.'
    },
    {
        file: 'css/sidebar-aurora.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Sidebar Aurora aggregate entrypoint for shared CRM menu styles.'
    },
    {
        file: 'css/sidebar-aurora-shell.css',
        owner: 'shared-ui',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Sidebar base shell, brand, quick counters, groups, and mobile rail styles imported by sidebar-aurora.css.'
    },
    {
        file: 'css/sidebar-aurora-cockpit.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Sidebar AI cockpit, focus deck, navigation group, and mobile base override styles imported by sidebar-aurora.css.'
    },
    {
        file: 'css/sidebar-aurora-design-system.css',
        owner: 'shared-ui',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Sidebar Claude-design system layer, brand shell, design extras, and navigation restyle imported by sidebar-aurora.css.'
    },
    {
        file: 'css/sidebar-aurora-today.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Sidebar today dock, quick day menu, extra badges, and related responsive rules imported by sidebar-aurora.css.'
    },
    {
        file: 'css/sidebar-aurora-legacy-shell.css',
        owner: 'shared-ui',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Legacy sidebar shell geometry, logo restoration, collapsed rail, profile typography, and Additional editor styles imported by sidebar-aurora.css.'
    },
    {
        file: 'css/sidebar-aurora-compact.css',
        owner: 'shared-ui',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Compact sidebar density, laptop width, light theme, alert carousel, and collapse button styles imported by sidebar-aurora.css.'
    },
    {
        file: 'css/sidebar-aurora-identity.css',
        owner: 'shared-ui',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Sidebar identity card, status rail, quick access submenu, and profile signal styles imported by sidebar-aurora.css.'
    },
    {
        file: 'css/sidebar-aurora-enterprise.css',
        owner: 'shared-ui',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Enterprise sidebar redesign, passive time widgets, refreshed theme, and role identity styles imported by sidebar-aurora.css.'
    },
    {
        file: 'css/sidebar-aurora-rail.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Collapsed sidebar utility rail, contextual flyout, and compact business controls imported by sidebar-aurora.css.'
    },
    {
        file: 'css/sidebar-aurora-rhythm.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Sidebar rhythm, spacing, visual density, and nav readability polish imported by sidebar-aurora.css.'
    },
    {
        file: 'css/sidebar-aurora-profile.css',
        owner: 'shared-ui',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Sidebar profile readability, mobile entry reliability, identity meta, and business selector polish imported by sidebar-aurora.css.'
    },
    {
        file: 'css/sidebar-smart-menu.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Optional smart sidebar menu customizer styles for compact dashboard shortcuts.'
    },
    {
        file: 'css/minigame.css',
        owner: 'game',
        category: 'page-scoped-large',
        status: 'active-large',
        reason: 'Gamification game styles; large-file consolidation candidate.'
    },
    {
        file: 'css/modals.css',
        owner: 'shared-ui',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Shared modal and profile modal styles across CRM pages.'
    },
    {
        file: 'css/pages.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Aggregate entrypoint for shared static CRM page styles.'
    },
    {
        file: 'css/pages-afisha.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Afisha event workspace, material folder, event card, and dark-mode styles imported by pages.css.'
    },
    {
        file: 'css/pages-analytics-vacancy.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Analytics chart readout, HR vacancy workspace, and salary period picker styles imported by pages.css.'
    },
    {
        file: 'css/pages-finance.css',
        owner: 'finance',
        category: 'page-scoped',
        status: 'active',
        reason: 'Finance payroll transparency, role-hour breakdown, and simultaneous additional-pay styles.'
    },
    {
        file: 'css/finance-redesign.css',
        owner: 'finance',
        category: 'page-scoped',
        status: 'active',
        reason: 'Finance workspace navigation, compact overview, responsive layouts, and light/dark interaction states.'
    },
    {
        file: 'css/cashier-payments.css',
        owner: 'payments',
        category: 'page-scoped',
        status: 'active',
        reason: 'Checkbox park pilot cashier page layout, payment confirmation panels, receipt links, and accessibility states.'
    },
    {
        file: 'css/pages-art.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Art standalone shell, tabs, boards, kanban, recent work, and responsive styles imported by pages.css.'
    },
    {
        file: 'css/pages-cabinet.css',
        owner: 'shared-ui',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Personal cabinet task composer, quick metrics, completion strips, task cards, subtasks, and dark-mode styles imported by pages.css.'
    },
    {
        file: 'css/pages-certificates.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Certificate page list, create flow, preview, filters, dark-mode, and responsive styles imported by pages.css.'
    },
    {
        file: 'css/pages-customers.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Customer detail hero, funnel stage, booking summary, Omni shortcut, dark-mode, and responsive styles imported by pages.css.'
    },
    {
        file: 'css/pages-core.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Shared page containers, headers, cards, buttons, tables, search, login, fatal error, and empty-state styles imported by pages.css.'
    },
    {
        file: 'css/pages-shared-widgets.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Shared event-card and booking price widget styles split from the primary page runtime shell.'
    },
    {
        file: 'css/pages-shell.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Small runtime entrypoint for shared page primitives and widgets; page-specific modules are linked by each HTML entrypoint.'
    },
    {
        file: 'css/pages-leads.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Sales funnel kanban stage hint controls and tooltip styles imported by pages.css.'
    },
    {
        file: 'css/pages-profile.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Profile avatar crop controls and compact soon-tab menu styles imported by pages.css.'
    },
    {
        file: 'css/profile-my-day.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Park profile navigation, task cards and responsive disclosures.'
    },
    {
        file: 'css/global-task-timer.css',
        owner: 'tasks-my-day-time',
        category: 'feature-shared',
        status: 'active',
        reason: 'Authenticated global task timer widget styles lazy-loaded by auth.js and mounted in the shared shell/sidebar.'
    },
    {
        file: 'css/task-ai-draft.css',
        owner: 'tasks-my-day-ai',
        category: 'feature-shared',
        status: 'active',
        reason: 'AI draft editor styles retained for the standalone composer contract. Park task pages use the shared task marker styles.'
    },
    {
        file: 'css/my-day-impact-icons.css',
        owner: 'tasks-my-day',
        category: 'feature-shared',
        status: 'active',
        reason: 'Shared grouped impact selector, semantic SVG icon, selected state, custom catalog link, mobile, and dark-mode styles used by Profile My Day and Tasks.'
    },
    {
        file: 'css/pages-reports.css',
        owner: 'reports',
        category: 'page-scoped',
        status: 'active',
        reason: 'Reports workspace payroll reconciliation, discrepancy badges, and dark-mode report table review styles imported by pages.css.'
    },
    {
        file: 'css/pages-center-operations.css',
        owner: 'center',
        category: 'page-scoped',
        status: 'active',
        reason: 'Center operations shift dashboard, staffing blockers, report/task rows, and handover notes imported by pages.css.'
    },
    {
        file: 'css/pages-products.css',
        owner: 'products',
        category: 'page-scoped',
        status: 'active',
        reason: 'Products kitchen menu photo cards, product-side AI actions, and menu image prompt studio styles.'
    },
    {
        file: 'css/pages-hr-foundation.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'HR employee-card foundation, lifecycle checklist, offboarding readiness, payroll hybrid config, role assignment, and dark-mode styles imported by pages.css.'
    },
    {
        file: 'css/pages-hr-staff.css',
        owner: 'shared-ui',
        category: 'shared-large',
        status: 'active-large',
        reason: 'HR payroll toolbar, staff pulse navigation, schedule replacement controls, HR team tabs, team filters, and onboarding assignment styles imported by pages.css.'
    },
    {
        file: 'css/pages-task-taxonomy.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Task print rules, taxonomy chips, operations summary, operational packs, and dark-mode taxonomy styles imported by pages.css.'
    },
    {
        file: 'css/pages-tasks.css',
        owner: 'shared-ui',
        category: 'shared-large',
        status: 'active-large',
        reason: 'Task cards, task action surfaces, filters, work rows, dark-mode task controls, and responsive task shell styles imported by pages.css.'
    },
    {
        file: 'css/panel.css',
        owner: 'timeline',
        category: 'shell',
        status: 'active',
        reason: 'Root shell side panel styles.'
    },
    {
        file: 'css/mobile-navigation.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Installed workspace, launch preferences and mobile navigation policy editor.'
    },
    {
        file: 'css/pwa-hints.css',
        owner: 'chat',
        category: 'page-scoped',
        status: 'active',
        reason: 'PWA push-permission banner, install-the-app hint, and the reduced Genix Chat app menu.'
    },
    {
        file: 'css/responsive.css',
        owner: 'shared-ui',
        category: 'shared',
        status: 'active',
        reason: 'Shared responsive overrides across authenticated CRM pages.'
    },
    {
        file: 'css/sound.css',
        owner: 'sound',
        category: 'page-scoped',
        status: 'active',
        reason: 'Sound library page styles.'
    },
    {
        file: 'css/education-schedule.css',
        owner: 'timeline',
        category: 'shell',
        status: 'active',
        reason: 'Education schedule entry, Today list, filters, and responsive/dark presentation in the shared timeline shell.'
    },
    {
        file: 'css/timeline.css',
        owner: 'timeline',
        category: 'shell',
        status: 'active',
        reason: 'Root booking timeline styles.'
    },
    {
        file: 'css/training.css',
        owner: 'training',
        category: 'page-scoped',
        status: 'active',
        reason: 'Training workspace styles for materials, tests, progress, leaderboard, and onboarding.'
    },
    {
        file: 'landing/style.css',
        owner: 'landing',
        category: 'landing-scoped-large',
        status: 'active-large',
        reason: 'Public landing site styles outside the authenticated CRM CSS directory.'
    }
];

module.exports = {
    CSS_APP_SHELL_PRECACHE,
    CSS_SURFACE,
    CSS_SURFACE_DOC
};
