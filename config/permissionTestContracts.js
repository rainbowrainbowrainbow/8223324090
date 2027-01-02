'use strict';

function freezeContract(contract) {
    return Object.freeze({
        ...contract,
        responseAssertion: Object.freeze({ ...(contract.responseAssertion || {}) })
    });
}

function pageContract(key, options = {}) {
    return freezeContract({
        key,
        type: 'page',
        frontendScenario: options.frontendScenario || 'sidebar/navigation decision',
        backendScenario: options.backendScenario || 'GET /api/auth/permissions page snapshot',
        canonicalUrl: options.canonicalUrl || key,
        directUrl: options.directUrl || options.canonicalUrl || key,
        allowExpectation: options.allowExpectation || 'explicit_allow_or_role_preset',
        denyExpectation: options.denyExpectation || 'explicit_deny_when_configurable',
        mutation: false,
        fixture: options.fixture || 'isolated-disposable-account',
        responseAssertion: {
            allowStatus: 200,
            denySource: options.configurable === false ? 'not_configurable' : 'explicit_deny',
            directUrlStatus: options.directUrlStatus || 'protected_or_public_static_shell'
        },
        configurable: options.configurable !== false,
        notes: options.notes || ''
    });
}

function actionContract(key, options = {}) {
    return freezeContract({
        key,
        type: 'action',
        frontendScenario: options.frontendScenario || 'capability-aware UI gate',
        backendScenario: options.backendScenario || 'real route guard plus /api/auth/permissions snapshot',
        allowExpectation: options.allowExpectation || 'explicit_allow_or_role_preset',
        denyExpectation: options.denyExpectation || 'explicit_deny_403_or_shaped_response',
        mutation: Boolean(options.mutation),
        fixture: options.fixture || 'isolated-disposable-account',
        responseAssertion: {
            allowStatus: options.allowStatus || 200,
            denyStatus: options.denyStatus || 403,
            denyBody: options.denyBody || 'permission-denied-or-shaped',
            source: options.source || 'explicit_allow_or_role_preset'
        },
        sensitive: Boolean(options.sensitive),
        testFiles: Object.freeze(options.testFiles || []),
        notes: options.notes || ''
    });
}

const PAGE_PERMISSION_TEST_CONTRACTS = Object.freeze({
    '/dashboard': pageContract('/dashboard', { configurable: false, notes: 'Authenticated universal shell, not a role-editor toggle.' }),
    '/': pageContract('/', { canonicalUrl: '/', directUrl: '/' }),
    '/maysternya-doli': pageContract('/maysternya-doli'),
    '/tasks': pageContract('/tasks'),
    '/agents': pageContract('/agents', {
        frontendScenario: 'The menu entry appears only while agents are on for this person, or for a person who may turn them on',
        backendScenario: 'GET /api/agent-work/v1/status answers for this person; every other address is closed while agents are off'
    }),
    '/chat': pageContract('/chat'),
    '/chat-settings': pageContract('/chat-settings'),
    '/center': pageContract('/center'),
    '/promos': pageContract('/promos'),
    '/art': pageContract('/art'),
    '/content': pageContract('/content'),
    '/designer': pageContract('/designer'),
    '/designs': pageContract('/designs'),
    '/hermes-studio': pageContract('/hermes-studio'),
    '/graduation': pageContract('/graduation'),
    '/customers': pageContract('/customers'),
    '/staff': pageContract('/staff'),
    '/warehouse': pageContract('/warehouse'),
    '/training': pageContract('/training'),
    '/timeline-settings': pageContract('/timeline-settings'),
    '/booking-summary.html': pageContract('/booking-summary.html', { directUrl: '/booking-summary.html' }),
    '/demo': pageContract('/demo'),
    '/programs': pageContract('/programs'),
    '/kitchen-queue': pageContract('/kitchen-queue', {
        frontendScenario: 'Park navigation; serving editor visible only to the manager',
        backendScenario: 'Park-scoped GET /api/kitchen-queue and manager-only PATCH',
        allowExpectation: 'park_membership_and_kitchen_queue_role_preset'
    }),
    '/hr': pageContract('/hr', { frontendScenario: 'sidebar + HR tab/hash decision' }),
    '/checkin': pageContract('/checkin'),
    '/finance': pageContract('/finance'),
    '/cashier-payments': pageContract('/cashier-payments'),
    '/accounting-deposits': pageContract('/accounting-deposits'),
    '/status': pageContract('/status'),
    '/guardian-ops': pageContract('/guardian-ops'),
    '/omni': pageContract('/omni'),
    '/sound': pageContract('/sound'),
    '/afisha': pageContract('/afisha'),
    '/certificates': pageContract('/certificates'),
    '/certificates/new': pageContract('/certificates/new'),
    '/certificates/batch': pageContract('/certificates/batch'),
    '/certificates/check': pageContract('/certificates/check'),
    '/sales-funnel': pageContract('/sales-funnel'),
    '/report-agent': pageContract('/report-agent'),
    '/reports': pageContract('/reports'),
    '/game': pageContract('/game', { configurable: false, notes: 'Personal/gamification surface, governed by session rules.' }),
    '/profile': pageContract('/profile', { configurable: false, notes: 'Self-service profile, governed by session ownership.' }),
    '/job-instructions': pageContract('/job-instructions', { configurable: false, notes: 'Own job instructions, governed by the linked staff card.' }),
    '/quiz': pageContract('/quiz', { configurable: false, notes: 'Personal/gamification surface, governed by session rules.' }),
    '/room': pageContract('/room', { configurable: false, notes: 'Personal/gamification surface, governed by session rules.' }),
    '/shop': pageContract('/shop', { configurable: false, notes: 'Personal/gamification surface, governed by session rules.' })
});

const ACTION_PERMISSION_TEST_CONTRACTS = Object.freeze({
    'timeline.game_zones.view': actionContract('timeline.game_zones.view', { sensitive: true,
        testFiles: ['tests/game-zone-access.test.js', 'tests/integration/timeline-membership-postgres.test.js'],
        notes: 'The capability scopes room resources; Park instructor event reads require their own assignment.' }),
    'decisions.manage': actionContract('decisions.manage', {
        frontendScenario: 'Decision Center opens for the leadership queue on the dashboard',
        backendScenario: 'Leadership can read and resolve decisions; a staff account can only submit',
        mutation: true, sensitive: true,
        testFiles: ['tests/decision-screen-navigation.test.js', 'tests/browser/baseline-access-actual-app-smoke.js']
    }),
    'hr.attendance.view': actionContract('hr.attendance.view', { sensitive: true,
        testFiles: ['tests/baseline-access.test.js'], notes: 'Actual attendance is independent from team schedule coordination and payroll fields.' }),
    'hr.schedule.scope.business': actionContract('hr.schedule.scope.business', { sensitive: true,
        testFiles: ['tests/baseline-access.test.js'], notes: 'Independent record scope; schedule writes still require hr.schedule.manage.' }),
    'tasks.scope.business': actionContract('tasks.scope.business', { sensitive: true,
        testFiles: ['tests/baseline-access.test.js'], notes: 'Business membership and private task checks remain mandatory.' }),
    'tasks.scope.team': actionContract('tasks.scope.team', { sensitive: true,
        testFiles: ['tests/baseline-access.test.js'], notes: 'Server-owned staff structure nodes define team scope.' }),
    'bookings.details.view': actionContract('bookings.details.view', {
        sensitive: true, testFiles: ['tests/baseline-access.test.js'],
        notes: 'Working fields are separate from record visibility, contacts, revenue and mutation.'
    }),
    'bookings.contacts.view': actionContract('bookings.contacts.view', {
        sensitive: true, testFiles: ['tests/baseline-access.test.js'],
        notes: 'No customer contacts or unstructured payloads in coordination responses.'
    }),
    'hr.today.view': actionContract('hr.today.view', {
        backendScenario: 'GET /api/hr/today',
        testFiles: ['tests/integration/permission-capabilities.integration.test.js', 'tests/hr-capability-contract.test.js']
    }),
    'hr.schedule.view': actionContract('hr.schedule.view', {
        backendScenario: 'Team schedule and personal/dashboard shift widgets reject explicit schedule denials',
        testFiles: ['tests/integration/permission-capabilities.integration.test.js', 'tests/hr-capability-contract.test.js', 'tests/browser/baseline-access-actual-app-smoke.js']
    }),
    'hr.schedule.manage': actionContract('hr.schedule.manage', {
        backendScenario: 'POST /api/hr/shifts',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/integration/permission-capabilities.integration.test.js', 'tests/hr-capability-contract.test.js']
    }),
    'hr.staff.view': actionContract('hr.staff.view', {
        backendScenario: 'GET /api/hr/staff',
        testFiles: ['tests/hr-capability-contract.test.js']
    }),
    'hr.staff.manage': actionContract('hr.staff.manage', {
        backendScenario: 'HR staff mutation routes',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/account-center-contract.test.js', 'tests/hr-staff-medical-book.test.js']
    }),
    'hr.staff.create': actionContract('hr.staff.create', {
        frontendScenario: 'HR Team creation uses server-authorized full or delegated staff access',
        backendScenario: 'POST /api/staff with a creation-only grant and denied management',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/browser/hr-staff-creation-browser-smoke.js', 'tests/integration/permission-capabilities.integration.test.js']
    }),
    'hr.staff.profile.edit': actionContract('hr.staff.profile.edit', {
        frontendScenario: 'Park staff card edits only fields enabled by its server response',
        backendScenario: 'PUT /api/hr/staff/:id with a scoped grant, disallowed fields and foreign contexts',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/park-hr-staff-card-routes.test.js', 'tests/integration/permission-capabilities.integration.test.js']
    }),
    'hr.reports.view': actionContract('hr.reports.view', {
        backendScenario: 'GET /api/hr/report/*',
        sensitive: true,
        testFiles: ['tests/integration/permission-capabilities.integration.test.js', 'tests/hr-capability-contract.test.js']
    }),
    'hr.reports.export': actionContract('hr.reports.export', {
        backendScenario: 'GET /api/hr/report/export',
        sensitive: true,
        testFiles: ['tests/integration/permission-capabilities.integration.test.js', 'tests/hr-capability-contract.test.js']
    }),
    'hr.payroll.view': actionContract('hr.payroll.view', {
        backendScenario: 'HR/staff payroll read shaping',
        sensitive: true,
        testFiles: ['tests/hr-capability-contract.test.js', 'tests/payroll-permissions-contract.test.js']
    }),
    'hr.payroll.manage': actionContract('hr.payroll.manage', {
        backendScenario: 'HR payroll mutation routes',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/hr-capability-contract.test.js', 'tests/payroll-permissions-contract.test.js']
    }),
    'finance.manage': actionContract('finance.manage', {
        backendScenario: 'finance mutation router guard',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/finance-permission-contract.test.js']
    }),
    'payments.view': actionContract('payments.view', {
        backendScenario: 'cashier/checkin payment reads',
        sensitive: true,
        testFiles: ['tests/payment-workflow.test.js', 'tests/browser/cashier-payments-browser-smoke.js']
    }),
    'payments.create': actionContract('payments.create', {
        backendScenario: 'payment creation endpoints',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/payment-workflow.test.js']
    }),
    'payments.confirm_received': actionContract('payments.confirm_received', {
        backendScenario: 'payment receipt confirmation endpoints',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/payment-workflow.test.js']
    }),
    'fiscal.terminal.launch': actionContract('fiscal.terminal.launch', {
        backendScenario: 'shared test cashier terminal session launch',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/cashier-terminal-session-service.test.js']
    }),
    'fiscal.shift.open': actionContract('fiscal.shift.open', { backendScenario: 'fiscal shift open', mutation: true, sensitive: true, testFiles: ['tests/fiscal-cashier-operations.test.js'] }),
    'fiscal.shift.close': actionContract('fiscal.shift.close', { backendScenario: 'fiscal shift close', mutation: true, sensitive: true, testFiles: ['tests/fiscal-cashier-operations.test.js'] }),
    'fiscal.service_in': actionContract('fiscal.service_in', { backendScenario: 'fiscal service-in', mutation: true, sensitive: true, testFiles: ['tests/fiscal-cashier-operations.test.js'] }),
    'fiscal.service_out.request': actionContract('fiscal.service_out.request', { backendScenario: 'fiscal service-out request', mutation: true, sensitive: true, testFiles: ['tests/fiscal-cashier-operations.test.js'] }),
    'fiscal.service_out.approve': actionContract('fiscal.service_out.approve', { backendScenario: 'fiscal service-out approve', mutation: true, sensitive: true, testFiles: ['tests/fiscal-cashier-operations.test.js'] }),
    'fiscal.refund': actionContract('fiscal.refund', { backendScenario: 'fiscal refund', mutation: true, sensitive: true, testFiles: ['tests/fiscal-cashier-operations.test.js'] }),
    'fiscal.reconcile': actionContract('fiscal.reconcile', { backendScenario: 'fiscal reconciliation', mutation: true, sensitive: true, testFiles: ['tests/checkbox-webhook-reconciliation.test.js'] }),
    'fiscal.audit.view': actionContract('fiscal.audit.view', { backendScenario: 'fiscal audit reads', sensitive: true, testFiles: ['tests/fiscal-permissions-approvals.test.js'] }),
    'fiscal.incident.manage': actionContract('fiscal.incident.manage', {
        backendScenario: 'fiscal incident lifecycle',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/payment-readiness.test.js']
    }),
    'fiscal.test.cashier.use': actionContract('fiscal.test.cashier.use', {
        backendScenario: 'own active shared test cashier without fiscal.configure',
        mutation: true, sensitive: true,
        testFiles: ['tests/fiscal-permissions-approvals.test.js', 'tests/fiscal-sale-register-routes.test.js']
    }),
    'fiscal.configure': actionContract('fiscal.configure', {
        backendScenario: 'fiscal configuration approvals',
        mutation: true,
        sensitive: true,
        allowExpectation: 'primary_role_preset_only',
        testFiles: ['tests/fiscal-permissions-approvals.test.js']
    }),
    'fiscal.test.pin.manage': actionContract('fiscal.test.pin.manage', { backendScenario: 'delegated test cashier PIN enrollment without fiscal.configure', mutation: true, sensitive: true, testFiles: ['tests/fiscal-permissions-approvals.test.js', 'tests/fiscal-sale-register-routes.test.js', 'tests/fiscal-cashier-operations.test.js', 'tests/fiscal-action-pin-check.test.js', 'tests/catalog-sale.test.js'] }),
    'create_booking': actionContract('create_booking', {
        backendScenario: 'booking create routes',
        mutation: true,
        testFiles: ['tests/booking-create-durability.test.js', 'tests/route-smoke.test.js']
    }),
    'edit_booking': actionContract('edit_booking', {
        backendScenario: 'booking edit visibility/mutation routes',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/booking-visibility.test.js', 'tests/booking-status-actions.test.js', 'tests/chat-channel-provisioning.test.js']
    }),
    'delete_booking': actionContract('delete_booking', {
        backendScenario: 'booking delete/cancel routes',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/auth-account-lifecycle.test.js', 'tests/booking-status-actions.test.js']
    }),
    'manage_accounts': actionContract('manage_accounts', {
        backendScenario: 'account management routes',
        mutation: true,
        sensitive: true,
        allowExpectation: 'primary_role_preset_only',
        testFiles: ['tests/auth-account-lifecycle.test.js', 'tests/account-center-contract.test.js']
    }),
    'hr.staff.accounts.onboard': actionContract('hr.staff.accounts.onboard', {
        backendScenario: 'Park administrators create and link a worker account with Park membership',
        mutation: true,
        sensitive: true,
        allowExpectation: 'primary_role_preset_only',
        testFiles: ['tests/account-center-contract.test.js', 'tests/integration/staff-account-boundary.integration.test.js']
    }),
    'view_all': actionContract('view_all', {
        backendScenario: 'booking visibility service',
        sensitive: true,
        testFiles: ['tests/booking-visibility.test.js', 'tests/permission-bootstrap-lifecycle.test.js']
    }),
    'promos.manage': actionContract('promos.manage',{backendScenario:'POST/PUT /api/loyalty/discounts and cap changes',sensitive:true,mutation:true,testFiles:['tests/promotions.test.js']}),
    'promos.report': actionContract('promos.report',{backendScenario:'GET /api/loyalty/promos/:id/report',sensitive:true,testFiles:['tests/promotions.test.js']}),
    'promos.apply': actionContract('promos.apply',{backendScenario:'POST /api/loyalty/promos/quote and checkout',sensitive:true,mutation:true,testFiles:['tests/promotions.test.js']}),
    'view_revenue': actionContract('view_revenue', {
        backendScenario: 'revenue field shaping and financial route guards',
        sensitive: true,
        testFiles: ['tests/revenue-access-surface-contract.test.js', 'tests/revenue-access-group-a.test.js', 'tests/revenue-access-group-b.test.js']
    }),
    'manage_settings': actionContract('manage_settings', {
        backendScenario: 'system settings reads/mutations',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/manage-settings-system-surfaces.test.js']
    }),
    'export_data': actionContract('export_data', {
        backendScenario: 'export generate/download/status before preparation',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/revenue-access-surface-contract.test.js']
    }),
    'tasks.create': actionContract('tasks.create', {
        backendScenario: 'task create and AI task commit route guards',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/task-permissions-parity.test.js']
    }),
    'agents.use': actionContract('agents.use', {
        frontendScenario: '«Доручити агенту» on a message and in a task card, and the page of agents',
        backendScenario: 'POST /api/agent-work/v1/delegations; every action of an agent asks for the rights of its owner and of the person who gave the work',
        mutation: true, sensitive: true, allowStatus: 202,
        testFiles: ['tests/integration/agent-work.integration.test.js', 'tests/integration/agent-work-gateway.integration.test.js']
    }),
    'agents.manage_team': actionContract('agents.manage_team', {
        frontendScenario: 'Agents of other people and their unfinished work on the page of agents',
        backendScenario: 'PATCH /api/agent-work/v1/agents/:id and POST /agents/:id/status for an agent of another person',
        mutation: true, sensitive: true,
        testFiles: ['tests/integration/agent-work.integration.test.js', 'tests/integration/agent-work-gateway.integration.test.js'],
        notes: 'Does not open a task this person may not see.'
    }),
    'agents.approve_critical': actionContract('agents.approve_critical', {
        frontendScenario: 'The button «Погодити» of a critical action',
        backendScenario: 'POST /api/agent-work/v1/approvals/:id/decision for money, rights, deletion and messages to the outside',
        mutation: true, sensitive: true,
        testFiles: ['tests/integration/agent-work-gateway.integration.test.js'],
        notes: 'Checked again at the moment the action is done.'
    }),
    'agents.settings.manage': actionContract('agents.settings.manage', {
        frontendScenario: 'Settings and the safety journal on the page of agents',
        backendScenario: 'PUT /api/agent-work/v1/settings, GET /audit and GET /safety',
        mutation: true, sensitive: true,
        testFiles: ['tests/integration/agent-work.integration.test.js']
    }),
    'tasks.bulk': actionContract('tasks.bulk', {
        backendScenario: 'multi-id POST /api/tasks/bulk guard',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/task-bulk.test.js']
    }),
    'tasks.delete': actionContract('tasks.delete', {
        backendScenario: 'task delete and duplicate cleanup route guards',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/task-permissions-parity.test.js']
    }),
    'tasks.review': actionContract('tasks.review', {
        backendScenario: 'task review route guard and drawer action contract',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/task-permissions-parity.test.js']
    }),
    'hermes.staff.manage': actionContract('hermes.staff.manage', {
        backendScenario: 'Hermes staff create/onboarding',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/hermes-schedule-routes.test.js', 'tests/hermes-staff-account-onboarding.test.js']
    }),
    'hermes.attendance.manage': actionContract('hermes.attendance.manage', {
        backendScenario: 'Hermes attendance preview/apply',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/hermes-attendance-import.test.js']
    }),
    'hermes.schedule.manage': actionContract('hermes.schedule.manage', {
        backendScenario: 'Hermes schedule preview/apply',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/hermes-schedule-preview.test.js', 'tests/hermes-schedule-apply.test.js']
    }),
    'training.manage': actionContract('training.manage', {
        backendScenario: 'seeded Training checklist progress mutation',
        mutation: true,
        sensitive: true,
        testFiles: ['tests/training-course-progress.test.js']
    }),
    'approve_payroll_installment': actionContract('approve_payroll_installment', { backendScenario: 'payroll installment approval', mutation: true, sensitive: true, testFiles: ['tests/payroll-workflow-contract.test.js'] }),
    'confirm_payroll_payment': actionContract('confirm_payroll_payment', { backendScenario: 'payroll payment confirmation', mutation: true, sensitive: true, testFiles: ['tests/payroll-workflow-contract.test.js'] }),
    'reverse_payroll_payment': actionContract('reverse_payroll_payment', { backendScenario: 'payroll payment reversal', mutation: true, sensitive: true, testFiles: ['tests/payroll-workflow-contract.test.js'] }),
    'close_payroll_period': actionContract('close_payroll_period', { backendScenario: 'payroll period close', mutation: true, sensitive: true, testFiles: ['tests/payroll-workflow-contract.test.js'] }),
    'manage_payroll_rules': actionContract('manage_payroll_rules', { backendScenario: 'payroll rules management', mutation: true, sensitive: true, testFiles: ['tests/payroll-permissions-contract.test.js'] }),
    // Access audit 2026-12-11 (AC-12): domain export rights.
    'hr.payroll.export': actionContract('hr.payroll.export', { backendScenario: 'GET /api/payroll/export and /export-xlsx', sensitive: true, testFiles: ['tests/access-fix-registry.test.js', 'tests/payroll-hr-export-permissions.test.js'] }),
    'finance.export': actionContract('finance.export', { backendScenario: 'GET /api/finance/export, /export-xlsx and /act/:bookingId', sensitive: true, testFiles: ['tests/access-fix-registry.test.js', 'tests/finance-permission-contract.test.js'] }),
    // AC-22: banquet deposit accounting rights.
    'finance.deposits.review': actionContract('finance.deposits.review', { backendScenario: 'banquet deposit review-start and accounting verification', mutation: true, sensitive: true, testFiles: ['tests/banquet-deposit-revenue-access.test.js', 'tests/access-fix-registry.test.js'] }),
    'finance.deposits.confirm': actionContract('finance.deposits.confirm', { backendScenario: 'banquet deposit confirm and patch', mutation: true, sensitive: true, testFiles: ['tests/banquet-deposit-revenue-access.test.js', 'tests/access-fix-registry.test.js'] }),
    // Reserved keys; the owning stream replaces the contract when it lands the guard.
    'hr.schedule.export': actionContract('hr.schedule.export', { backendScenario: 'POST /api/staff/schedule/export-xlsx', sensitive: true, testFiles: ['tests/park-staff-schedule-scope.test.js', 'tests/park-staff-schedule-routes.test.js', 'tests/payroll-hr-export-permissions.test.js'] }),
    'hr.schedule.scope.profession': actionContract('hr.schedule.scope.profession', { backendScenario: 'PUT /api/staff/schedule profession scope', sensitive: true, testFiles: ['tests/park-staff-schedule-scope.test.js', 'tests/park-staff-schedule-routes.test.js'] }),
    'payroll.adjustments.approve': actionContract('payroll.adjustments.approve', { backendScenario: 'reserved registry key (role preset resolution only)', sensitive: true, mutation: true, testFiles: ['tests/access-fix-registry.test.js'], notes: 'Reserved for access-fix stream S2: role presets resolve, per-user grants are refused until the stream lands the server guard.' }),
    'payroll.depremium.approvers.manage': actionContract('payroll.depremium.approvers.manage', { backendScenario: 'PUT /api/hr/salary/depremium-settings with a changed approver list (owner or a current approver only)', sensitive: true, mutation: true, testFiles: ['tests/depremium.test.js', 'tests/integration/depremium.integration.test.js'] }),
    'hr.discipline.view': actionContract('hr.discipline.view', { backendScenario: 'reserved registry key (role preset resolution only)', sensitive: true, testFiles: ['tests/access-fix-registry.test.js'], notes: 'Reserved for access-fix stream S2: role presets resolve, per-user grants are refused until the stream lands the server guard.' }),
    'hr.staff.blacklist.view': actionContract('hr.staff.blacklist.view', { backendScenario: 'reserved registry key (role preset resolution only)', sensitive: true, testFiles: ['tests/access-fix-registry.test.js'], notes: 'Reserved for access-fix stream S2: role presets resolve, per-user grants are refused until the stream lands the server guard.' }),
    'audit.action_log.view': actionContract('audit.action_log.view', { backendScenario: 'reserved registry key (role preset resolution only)', sensitive: true, testFiles: ['tests/access-fix-registry.test.js'], notes: 'Reserved for access-fix stream S4: role presets resolve, per-user grants are refused until the stream lands the server guard.' }),
    'hr.schedule.supervise': actionContract('hr.schedule.supervise', { backendScenario: 'reserved registry key (role preset resolution only)', sensitive: true, testFiles: ['tests/access-fix-registry.test.js'], notes: 'Reserved for access-fix stream S4: role presets resolve, per-user grants are refused until the stream lands the server guard.' }),
    'chat.channels.manage': actionContract('chat.channels.manage', { backendScenario: 'POST /api/chat/channels, POST/DELETE /api/chat/channels/:id/members, PATCH/DELETE /api/chat/channels/:id, POST /api/chat/room-channels/init, /api/event-guest-chat/:channelId/*', sensitive: true, mutation: true, testFiles: ['tests/access-fix-registry.test.js', 'tests/chat-channel-manage-authz.test.js', 'tests/event-guest-chat.test.js'] }),
    'chat.announcements.post': actionContract('chat.announcements.post', { backendScenario: 'POST /api/chat/channels/:id/messages in announce channels', sensitive: true, mutation: true, testFiles: ['tests/access-fix-registry.test.js'] }),
    'chat.mentions.urgent': actionContract('chat.mentions.urgent', { backendScenario: 'POST /api/chat/channels/:id/messages with metadata.urgentMention', sensitive: true, mutation: true, testFiles: ['tests/access-fix-registry.test.js', 'tests/chat-urgent-mention.test.js'] }),
    'chat.messages.moderate': actionContract('chat.messages.moderate', { backendScenario: "DELETE /api/chat/messages/:id (others' messages), PATCH /api/chat/messages/:id/important", sensitive: true, mutation: true, testFiles: ['tests/access-fix-registry.test.js', 'tests/chat-channel-manage-authz.test.js', 'tests/chat-touch-mute.test.js'] }),
    ...Object.fromEntries(['place', 'program', 'menu', 'sum', 'contacts'].map(group => [`chat.event_card.${group}`,
        actionContract(`chat.event_card.${group}`, { backendScenario: 'GET /api/chat-cards, GET /api/chat-cards/channel/:channelId: the fields are absent without the right', sensitive: ['program', 'sum', 'contacts'].includes(group), testFiles: ['tests/chat-event-cards.test.js', 'tests/integration/chat-event-cards.integration.test.js'] })])),
    'chat.event_card.follow_all': actionContract('chat.event_card.follow_all', { backendScenario: 'GET /api/chat/channels/:id/messages: the card of an event without a chat is there off shift', testFiles: ['tests/integration/chat-event-cards.integration.test.js'] }),
    'chat.event_feedback.view': actionContract('chat.event_feedback.view', { backendScenario: 'GET /api/chat-cards/feedback: the list is empty without the right', sensitive: true, testFiles: ['tests/integration/chat-event-finish.integration.test.js'] }),
    'chat.summary.generate': actionContract('chat.summary.generate', { backendScenario: 'POST /api/summary/channel/:id, POST /api/summary/all, GET /api/summary/history, GET /api/summary/usage', sensitive: true, mutation: true, testFiles: ['tests/access-fix-registry.test.js', 'tests/chat-summary-access.test.js'] }),
    // access-fix:S6a
    ...s6aActionContracts([
        ['products.manage', 'product create/update/delete, AI drafts, menu images, tech cards', true],
        ['center.prices.manage', 'center price writes (also view_revenue)', true],
        ['certificates.manage', 'certificate status, edit, delete and image send', true],
        ['timeline.resources.manage', 'timeline "+" adds a new resource line', true],
        ['graduation.analytics.view', 'graduation analytics read', false],
        ['customers.manage', 'customer merge, bulk message and delete', true],
        ['customers.children.review', 'customer children data review', true],
        ['leads.manage', 'lead delete and link to customer', true],
        ['guardian.moderation.manage', 'Guardian rules, actions, analytics', true],
        ['guardian.emergency', 'Guardian emergency stop (platform owner, non-delegable)', true],
        ['kitchen.queue.reschedule', 'kitchen queue serving-time change', true],
        ['kitchen.queue.mark_ready', 'kitchen marks a serving as ready or takes it back', true],
        ...['personal_tasker', 'bookings_today', 'operations_overview', 'exceptions', 'team_online', 'team_overview',
            'staff_today', 'currency', 'finance_today', 'reports_today', 'director_pnl', 'content_pipeline', 'operations']
            .map(widget => [`dashboard.widget.${widget}`, `dashboard widget data and saved layout (${widget})`, false])
    ]),
    // access-fix:S6a end
    // access-fix:dashboard — begin
    'team.announcements.publish': actionContract('team.announcements.publish', {
        frontendScenario: '«Нове оголошення», the reading progress and «Нагадати» appear in the «CRM» conversation for publishers only',
        backendScenario: 'creator/hr publish and archive in one writable business; other roles get 403; readers see only their audience',
        mutation: true, allowStatus: 201,
        testFiles: ['tests/team-announcements.test.js', 'tests/integration/chat-personal-cards.integration.test.js']
    }),
    // access-fix:dashboard — end
    // access-fix:legacy-roles — begin
    ...legacyRoleActionContracts(),
    // access-fix:legacy-roles — end
    'warehouse.procurement.manage': actionContract('warehouse.procurement.manage', {
        frontendScenario: 'the tabs «Закупівлі» and «Підрядники» of «Склад» are there for holders only',
        backendScenario: '/api/contractors, /api/procurement: the administrator, the accountant and the art director 200, a manager 403',
        mutation: true, sensitive: true, testFiles: ['tests/procurement-access.test.js', 'tests/integration/park-procurement-access.integration.test.js']
    }),
    'warehouse.procurement.prices': actionContract('warehouse.procurement.prices', {
        frontendScenario: 'without it the forms of suppliers, needs and purchases have no sums',
        backendScenario: 'prices of suppliers and purchases are in the answer for holders only; the administrator still gets no other sum of the CRM',
        mutation: true, sensitive: true, testFiles: ['tests/procurement-access.test.js', 'tests/integration/suppliers.integration.test.js']
    }),
    'warehouse.procurement.approve': actionContract('warehouse.procurement.approve', {
        frontendScenario: 'the state of verification in a supplier card is changed by holders only',
        backendScenario: 'POST /api/contractors/:id/verification: creator and director 200, an administrator with procurement rights 403',
        mutation: true, sensitive: true, testFiles: ['tests/integration/suppliers.integration.test.js', 'tests/integration/procurement-orders.integration.test.js']
    }),
    'events.unscoped.view': actionContract('events.unscoped.view', {
        frontendScenario: 'no screen reads the event queue',
        backendScenario: 'events whose business is unknown are listed, counted and retried for the creator only',
        sensitive: true, testFiles: ['tests/integration/private-data-visibility.integration.test.js']
    }),
    'roadmap.view': actionContract('roadmap.view', {
        frontendScenario: '«Дорожня карта» appears in the profile menu for the platform owner only',
        backendScenario: 'GET /api/roadmap answers the creator; other roles get 403, a signed-out person 401',
        sensitive: true, testFiles: ['tests/product-roadmap.test.js']
    }),
    'roadmap.manage': actionContract('roadmap.manage', {
        frontendScenario: 'upload and restore buttons inside the roadmap follow canManage of the answer',
        backendScenario: 'PUT /api/roadmap and POST /api/roadmap/restore: creator only, other roles get 403',
        mutation: true, sensitive: true, testFiles: ['tests/product-roadmap.test.js']
    })
});

// Former requireRole/requireMinRole gates (AC-21/AC-37). Each key guards the routes
// listed in its registry entry; tests/access-legacy-roles.test.js checks the guard,
// the default role set and a 403 for a role outside it.
function legacyRoleActionContracts() {
    const { ACTION_PERMISSIONS } = require('./permissionRegistry');
    return Object.fromEntries(ACTION_PERMISSIONS.filter(entry => entry.accessFixStream === 'legacy-roles')
        .map(entry => [entry.key, actionContract(entry.key, {
            backendScenario: `former role gate: ${entry.apiConsumers.map(consumer => consumer.routeScope)
                .concat(entry.backendConsumers.filter(consumer => consumer.enforces).map(consumer => consumer.file)).join('; ')}`,
            mutation: true, sensitive: true, testFiles: ['tests/access-legacy-roles.test.js']
        })]));
}

function s6aActionContracts(entries) {
    return Object.fromEntries(entries.map(([key, backendScenario, mutation]) => [key, actionContract(key, {
        backendScenario, mutation, sensitive: true, testFiles: ['tests/access-guards-s6a.test.js']
    })]));
}

module.exports = {
    PAGE_PERMISSION_TEST_CONTRACTS,
    ACTION_PERMISSION_TEST_CONTRACTS
};
