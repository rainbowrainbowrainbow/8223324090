'use strict';

/**
 * Canonical inventory of the access contract.
 *
 * services/accountAccessPolicy.js derives runtime page/action role presets,
 * aliases, validation, and effective capability decisions from this registry.
 */

const ROLE_HIERARCHY = Object.freeze([
    'waiter',
    'dishwasher',
    'maintenance',
    'cleaning',
    'wardrobe',
    'barista',
    'security',
    'reception',
    'animator',
    'pastry_chef',
    'head_pastry',
    'cook',
    'head_chef',
    'instructor',
    'senior_instructor',
    'admin',
    'hr',
    'it_specialist',
    'marketer',
    'art_director',
    'accountant',
    'manager',
    'senior_manager',
    'vice_director',
    'director',
    'creator'
]);

const ALL_STAFF = ROLE_HIERARCHY;
const EVENT_OPERATIONS_ACCESS = Object.freeze(['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'admin', 'animator']);
const BOOKING_OPERATORS = Object.freeze(['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'admin', 'reception']);
const TIMELINE_READ_ACCESS = Object.freeze([...BOOKING_OPERATORS, 'animator', 'senior_instructor', 'instructor', 'accountant', 'art_director', 'marketer', 'security']);
const MANAGEMENT_UP = Object.freeze(['creator', 'director', 'vice_director', 'senior_manager']);
const MANAGER_UP = Object.freeze([...MANAGEMENT_UP, 'manager']);
const ADMIN_UP = Object.freeze([...MANAGER_UP, 'accountant', 'art_director', 'marketer', 'it_specialist', 'hr', 'admin']);
const LEADS_ACCESS = Object.freeze([...MANAGER_UP, 'marketer']);
const ART_ACCESS = Object.freeze([...MANAGER_UP, 'art_director', 'marketer']);
const HERMES_STUDIO_ACCESS = Object.freeze([...MANAGER_UP, 'art_director', 'marketer', 'admin']);
const PROGRAMS_ACCESS = Object.freeze([...MANAGER_UP, 'admin', 'senior_instructor', 'instructor', 'art_director']);
const HR_PAGE_ACCESS = Object.freeze([...MANAGER_UP, 'hr', 'admin', 'security']);
const HR_READ_ACCESS = Object.freeze([...HR_PAGE_ACCESS, 'accountant']);
const TRAINING_ACCESS = ALL_STAFF;
const GUARDIAN_OPS_ACCESS = Object.freeze(['creator', 'director', 'admin', 'security']);
const FINANCE_ANALYTICS_ACCESS = Object.freeze(['creator', 'director', 'accountant']);
const PAYMENT_CASHIER_ACCESS = Object.freeze(['creator', 'director', 'accountant', 'manager', 'senior_manager', 'admin', 'art_director', 'reception']);
const FISCAL_PHASE1_OPERATOR_ACCESS = Object.freeze(['creator', 'director', 'accountant', 'manager', 'senior_manager', 'admin', 'art_director']);
const CASHIER_PRO_OPERATOR_ACCESS = Object.freeze(['creator', 'director', 'accountant', 'manager', 'senior_manager', 'admin']);
const CASHIER_PRO_APPROVER_ACCESS = Object.freeze(['creator', 'director', 'accountant', 'manager', 'senior_manager']);
const FISCAL_AUDIT_ACCESS = Object.freeze(['creator', 'director', 'accountant', 'manager', 'senior_manager', 'art_director']);
// ACCESS-2026-12-31-procurement-roles: who buys for the park. Managers have nothing to do with purchases.
const PROCUREMENT_ACCESS = Object.freeze(['creator', 'director', 'vice_director', 'accountant', 'art_director', 'admin']);
const PAYROLL_VIEW_ROLES = Object.freeze(['creator', 'director', 'vice_director', 'hr', 'accountant']);
const PAYROLL_REVERSE_CLOSE_ROLES = Object.freeze(['creator', 'director', 'accountant']);
const PAYROLL_RULE_ROLES = Object.freeze(['creator', 'director', 'hr', 'accountant']);

const PAGE_STATUS = Object.freeze({
    ACTIVE: 'active',
    BROKEN_ALIAS: 'broken_alias',
    MODAL_SURFACE: 'modal_surface',
    NORMALIZED_PATH: 'normalized_path',
    REDUNDANT: 'redundant',
    SPECIAL_CONTEXT: 'special_context'
});

const ACTION_STATUS = Object.freeze({
    ACTIVE: 'active',
    DEAD: 'dead',
    FRONTEND_ONLY: 'frontend_only',
    PARTIAL: 'partial',
    // Named by the access-fix plan and resolvable from role presets, but its
    // server guard lands in the owning stream. Not grantable per user yet.
    RESERVED: 'reserved'
});

// UI-facing names for stable page group keys. Keeping this next to
// PAGE_PERMISSIONS avoids a second page-group dictionary in account screens.
const PAGE_PERMISSION_GROUP_LABELS = Object.freeze({
    today: 'Сьогодні та операції',
    sales: 'Продажі та фінанси',
    team: 'Команда та HR',
    product: 'Продукт',
    system: 'Система',
    personal: 'Особисте'
});

function source(file, symbol, options = {}) {
    return Object.freeze({
        file,
        symbol: symbol || null,
        enforces: options.enforces === true,
        notes: options.notes || null
    });
}

function api(file, routeScope, action, notes = null) {
    return Object.freeze({
        file,
        routeScope,
        marker: action ? `requireAction('${action}')` : null,
        enforcement: action ? 'action' : 'independent',
        notes
    });
}

const GENERIC_PAGE_FRONTEND = Object.freeze([
    source('js/auth.js', 'function canAccessPage', { enforces: true })
]);
const GENERIC_PAGE_BACKEND = Object.freeze([
    source('services/accountAccessPolicy.js', 'const PAGE_ACCESS ='),
    source('routes/auth.js', "router.get('/permissions'"),
    source('routes/users.js', "router.get('/roles'")
]);
const GENERIC_ACTION_FRONTEND = Object.freeze([
    source('js/auth.js', 'function resolveCapability')
]);
const GENERIC_ACTION_BACKEND = Object.freeze([
    source('services/accountAccessPolicy.js', 'function resolveCapability'),
    source('middleware/auth.js', 'function requireAction')
]);

// Additional operational screens included in the accountant role preset.
// AC-17 B (owner decision 2026-12-12): restores the expanded accountant access
// released in 19d5cdc54 and removed by 30d3f9ed6. Keys that no longer exist are
// ignored by accountantPageRoles().
const ACCOUNTANT_OPERATIONAL_PAGES = new Set([
    '/', '/maysternya-doli', '/center', '/art', '/content', '/designer', '/designs',
    '/hermes-studio', '/graduation', '/warehouse', '/training', '/demo', '/programs',
    '/hr', '/checkin', '/omni', '/copilot', '/sound', '/certificates',
    '/sales-funnel', '/report-agent'
]);

function accountantPageRoles(definition) {
    const roles = new Set(definition.defaultRoles || []);
    if (!definition.deprecated && ACCOUNTANT_OPERATIONAL_PAGES.has(definition.key)) roles.add('accountant');
    return [...roles];
}

function page(definition) {
    return Object.freeze({
        type: 'page',
        aliases: [],
        aliasOf: null,
        sidebarLinks: [],
        frontendConsumers: GENERIC_PAGE_FRONTEND,
        backendConsumers: GENERIC_PAGE_BACKEND,
        apiConsumers: [],
        apiAccessCoupling: 'independent',
        status: PAGE_STATUS.ACTIVE,
        deprecated: false,
        configurable: true,
        explicitAllow: true,
        replacementKey: null,
        notes: null,
        ...definition,
        defaultRoles: Object.freeze(accountantPageRoles(definition)),
        aliases: Object.freeze([...(definition.aliases || [])]),
        sidebarLinks: Object.freeze([...(definition.sidebarLinks || [])]),
        frontendConsumers: Object.freeze([
            ...GENERIC_PAGE_FRONTEND,
            ...(definition.frontendConsumers || [])
        ]),
        backendConsumers: Object.freeze([
            ...GENERIC_PAGE_BACKEND,
            ...(definition.backendConsumers || [])
        ]),
        apiConsumers: Object.freeze([...(definition.apiConsumers || [])])
    });
}

function dashboardWidgetActions(entries) {
    return entries.map(([widget, label, defaultRoles]) => action({
        key: `dashboard.widget.${widget}`, accessFixStream: 'S6a', label, group: 'today', defaultRoles, risk: 'medium',
        backendConsumers: [source('services/dashboardWidgetAccess.js', 'DASHBOARD_WIDGET_CAPABILITIES', { enforces: true })],
        apiConsumers: [api('routes/dashboard.js', '/api/dashboard widgets and config', null, 'Enforced by services/dashboardWidgetAccess.js.')]
    }));
}

function legacyRoleActions(entries) {
    return entries.map(([key, label, group, defaultRoles, risk, routes = [], sources = []]) => action({
        key, accessFixStream: 'legacy-roles', label, group, defaultRoles, risk,
        backendConsumers: sources.map(([file, marker]) => source(file, marker, { enforces: true })),
        apiConsumers: routes.map(([file, scope]) => api(file, scope, key)),
        notes: 'AC-21/AC-37: replaces a requireRole/requireMinRole gate; default roles equal the roles that gate admitted.'
    }));
}

function reserved(stream) {
    return {
        status: ACTION_STATUS.RESERVED,
        accessFixStream: stream,
        configurable: false,
        explicitAllow: false
    };
}

function actionKeyList(value) {
    return Object.freeze([...new Set((value || []).map(key => String(key || '').trim()).filter(Boolean))]);
}

function action(definition) {
    return Object.freeze({
        type: 'action',
        aliases: [],
        legacyKeys: [],
        legacyDenyKeys: [],
        // Relations between actions (access audit AC-27/AC-31):
        // impliedBy  - holding any listed action grants this one too
        //              (resolution honors it; an explicit deny still wins);
        // dependsOn  - this action is useful only together with the listed ones
        //              (metadata for editors and reviews, not enforced);
        // narrowedBy - scope rights or data that can narrow the effective result
        //              on the server (metadata for explain views, not enforced).
        impliedBy: [],
        dependsOn: [],
        narrowedBy: [],
        // Access-fix stream (S1, S2, ...) that owns this entry's block; kept after
        // the guard lands so baseline counts stay stable across stream merges.
        accessFixStream: null,
        frontendConsumers: GENERIC_ACTION_FRONTEND,
        backendConsumers: GENERIC_ACTION_BACKEND,
        apiConsumers: [],
        status: ACTION_STATUS.ACTIVE,
        deprecated: false,
        configurable: true,
        explicitAllow: true,
        replacementKey: null,
        notes: null,
        delegable: true,
        ...definition,
        defaultRoles: Object.freeze([...(definition.defaultRoles || [])]),
        aliases: Object.freeze([...(definition.aliases || [])]),
        legacyKeys: Object.freeze([...(definition.legacyKeys || [])]),
        legacyDenyKeys: Object.freeze([...(definition.legacyDenyKeys || [])]),
        impliedBy: actionKeyList(definition.impliedBy),
        dependsOn: actionKeyList(definition.dependsOn),
        narrowedBy: actionKeyList(definition.narrowedBy),
        frontendConsumers: Object.freeze([
            ...GENERIC_ACTION_FRONTEND,
            ...(definition.frontendConsumers || [])
        ]),
        backendConsumers: Object.freeze([
            ...GENERIC_ACTION_BACKEND,
            ...(definition.backendConsumers || [])
        ]),
        apiConsumers: Object.freeze([...(definition.apiConsumers || [])])
    });
}

const PAGE_PERMISSIONS = Object.freeze([
    page({
        key: '/dashboard', label: 'Дашборд', group: 'today', canonicalPath: '/dashboard',
        defaultRoles: ROLE_HIERARCHY, risk: 'low', status: PAGE_STATUS.REDUNDANT, configurable: false,
        sidebarLinks: ['/dashboard'], frontendConsumers: [source('dashboard.html', 'js/auth.js')],
        apiConsumers: [api('routes/dashboard.js', '/api/dashboard', null)],
        notes: 'Manual page toggle is redundant because every authenticated role is in the default role set.'
    }),
    page({
        key: '/kitchen-queue', label: 'Черга видачі', group: 'today', canonicalPath: '/kitchen-queue',
        defaultRoles: ['creator', 'manager', 'cook', 'head_chef'], explicitAllow: false, risk: 'high',
        sidebarLinks: ['/kitchen-queue'], frontendConsumers: [source('kitchen-queue.html', 'js/auth.js')],
        apiConsumers: [api('routes/kitchen-queue.js', '/api/kitchen-queue', null)]
    }),
    page({
        key: '/', label: 'Таймлайн', group: 'today', canonicalPath: '/',
        defaultRoles: TIMELINE_READ_ACCESS, explicitAllow: false, risk: 'high', sidebarLinks: ['/', '/?educationSchedule=today'],
        frontendConsumers: [source('index.html', 'js/auth.js')],
        apiConsumers: [
            api('routes/bookings.js', '/api/bookings', null),
            api('routes/lines.js', '/api/lines', null),
            api('routes/timeline-resources.js', '/api/timeline-resources', null)
        ],
        notes: 'NAV_ITEMS contains Timeline in two sidebar groups; API authorization is independent of page access.'
    }),
    page({
        key: '/maysternya-doli', label: 'Таймлайн МД', group: 'today', canonicalPath: '/maysternya-doli',
        defaultRoles: ['creator', 'director', 'manager', 'admin'], explicitAllow: false, risk: 'critical', status: PAGE_STATUS.SPECIAL_CONTEXT,
        sidebarLinks: ['/maysternya-doli'], frontendConsumers: [source('index.html', 'js/auth.js')],
        backendConsumers: [source('server.js', "app.get('/maysternya-doli'")],
        apiConsumers: [api('routes/bookings.js', '/api/bookings?business_context=maysternya_doli', null)],
        notes: 'Access is granted only after the server resolves an active maysternya_doli membership role; pageAllowlist remains ignored for this business-context shell.'
    }),
    page({
        key: '/tasks', label: 'Задачі', group: 'today', canonicalPath: '/tasks',
        defaultRoles: ALL_STAFF, risk: 'medium', sidebarLinks: ['/tasks'],
        frontendConsumers: [source('tasks.html', 'js/auth.js')],
        apiConsumers: [api('routes/tasks.js', '/api/tasks', null), api('routes/task-templates.js', '/api/task-templates', null)]
    }),
    page({
        key: '/chat', label: 'Чат', group: 'today', canonicalPath: '/chat', aliases: ['/kleshnya'],
        defaultRoles: ALL_STAFF, risk: 'medium', sidebarLinks: ['/chat'],
        frontendConsumers: [source('chat.html', 'js/auth.js')],
        apiConsumers: [api('routes/chat.js', '/api/chat', null)]
    }),
    page({
        key: '/agents', label: 'Агенти', group: 'today', canonicalPath: '/agents',
        defaultRoles: ALL_STAFF, risk: 'medium', sidebarLinks: ['/agents'],
        frontendConsumers: [source('agents.html', 'js/auth.js')],
        backendConsumers: [source('services/agentWork/settings.js', "canOpen(person, '/agents')", { enforces: true })],
        apiConsumers: [api('routes/agent-work.js', '/api/agent-work/v1', null)],
        notes: 'Empty and hidden until the creator or director turns AI agents on in this business (ai_agent_settings). ACCESS-2026-12-30-ai-agents.'
    }),
    page({
        key: '/chat-settings', label: 'Налаштування чату', group: 'system', canonicalPath: '/chat-settings',
        defaultRoles: ['creator', 'director'], risk: 'critical',
        frontendConsumers: [source('chat-settings.html', 'js/auth.js')],
        apiConsumers: [api('routes/settings.js', '/api/settings', null), api('routes/guardian.js', '/api/guardian', null)]
    }),
    page({
        key: '/center', label: 'Центр керування', group: 'system', canonicalPath: '/center',
        defaultRoles: MANAGER_UP, risk: 'high', sidebarLinks: ['/center', '/center?tab=tickets'],
        frontendConsumers: [source('center.html', 'js/auth.js')],
        apiConsumers: [api('routes/center.js', '/api/center', null)]
    }),
    page({
        key: '/promos', label: 'Промокоди', group: 'sales', canonicalPath: '/promos',
        defaultRoles: [...MANAGEMENT_UP, 'accountant'], risk: 'high', sidebarLinks: ['/promos'],
        frontendConsumers: [source('center.html', 'js/auth.js')],
        apiConsumers: [api('routes/loyalty.js', '/api/loyalty/promos', null)]
    }),
    page({
        key: '/art', label: 'Арт', group: 'product', canonicalPath: '/art', aliases: ['/art-director', '/art-director.html'],
        defaultRoles: ART_ACCESS, risk: 'medium', sidebarLinks: ['/art'],
        frontendConsumers: [source('art-director.html', 'js/auth.js')],
        apiConsumers: [api('routes/art-director.js', '/api/art-director', null)]
    }),
    page({
        key: '/content', label: 'Контент', group: 'product', canonicalPath: '/content',
        defaultRoles: ART_ACCESS, risk: 'medium', sidebarLinks: ['/content'],
        frontendConsumers: [source('content.html', 'js/auth.js')],
        apiConsumers: [api('routes/content.js', '/api/content', null)]
    }),
    page({
        key: '/designer', label: 'Стайлгайд', group: 'product', canonicalPath: '/designer',
        defaultRoles: ART_ACCESS, risk: 'medium', sidebarLinks: [],
        frontendConsumers: [source('designer.html', 'js/auth.js')],
        apiConsumers: [api('routes/designs.js', '/api/designs', null)]
    }),
    page({
        key: '/designs', label: 'Дизайн-борд', group: 'product', canonicalPath: '/designs', aliases: ['/embed/designs'],
        defaultRoles: ART_ACCESS, risk: 'medium', sidebarLinks: ['/designs'],
        frontendConsumers: [source('designs.html', 'js/auth.js')],
        apiConsumers: [api('routes/designs.js', '/api/designs', null)]
    }),
    page({
        key: '/hermes-studio', label: 'Hermes Studio', group: 'product', canonicalPath: '/hermes-studio',
        defaultRoles: HERMES_STUDIO_ACCESS, risk: 'high', sidebarLinks: ['/hermes-studio'],
        frontendConsumers: [source('hermes-studio.html', 'js/auth.js')],
        apiConsumers: [api('routes/hermes-studio.js', '/api/hermes-studio', null)],
        notes: 'This page permission does not grant access to the API-key-authenticated Hermes integration.'
    }),
    page({
        key: '/graduation', label: 'Випускний', group: 'product', canonicalPath: '/graduation', aliases: ['/embed/graduation'],
        defaultRoles: [...MANAGER_UP, 'admin', 'art_director', 'marketer'], risk: 'medium', sidebarLinks: ['/graduation'],
        frontendConsumers: [source('graduation.html', 'js/auth.js')],
        apiConsumers: [api('routes/graduation.js', '/api/graduation', null)]
    }),
    page({
        key: '/customers', label: 'Клієнти', group: 'sales', canonicalPath: '/customers',
        defaultRoles: [...ADMIN_UP, 'reception'], risk: 'high', sidebarLinks: ['/customers'],
        frontendConsumers: [source('customers.html', 'js/auth.js')],
        apiConsumers: [api('routes/customers.js', '/api/customers', null), api('routes/loyalty.js', '/api/loyalty', null)]
    }),
    page({
        key: '/staff', label: 'Графік персоналу', group: 'team', canonicalPath: '/staff',
        defaultRoles: ROLE_HIERARCHY, risk: 'high', sidebarLinks: ['/staff'],
        frontendConsumers: [source('staff.html', 'js/auth.js')],
        apiConsumers: [api('routes/staff.js', '/api/staff', null)]
    }),
    page({
        key: '/warehouse', label: 'Склад', group: 'system', canonicalPath: '/warehouse',
        defaultRoles: [...MANAGER_UP, 'art_director', 'admin'], risk: 'high', sidebarLinks: ['/warehouse'],
        frontendConsumers: [source('warehouse.html', 'js/auth.js')],
        apiConsumers: [api('routes/warehouse.js', '/api/warehouse', null), api('routes/procurement.js', '/api/procurement', null)]
    }),
    page({
        key: '/training', label: 'Навчання', group: 'team', canonicalPath: '/training',
        defaultRoles: TRAINING_ACCESS, risk: 'medium', sidebarLinks: ['/training'],
        frontendConsumers: [source('training.html', 'js/auth.js')],
        apiConsumers: [api('routes/training.js', '/api/training', null)]
    }),
    page({
        key: '/timeline-settings', label: 'Налаштування таймлайну', group: 'system', canonicalPath: '/timeline-settings',
        defaultRoles: ['creator', 'director'], risk: 'critical', sidebarLinks: ['/timeline-settings'],
        frontendConsumers: [source('timeline-settings.html', 'js/auth.js')],
        apiConsumers: [api('routes/settings.js', '/api/settings', null), api('routes/timeline-resources.js', '/api/timeline-resources', null)]
    }),
    page({
        key: '/booking-summary.html', label: 'Підсумок бронювання', group: 'system', canonicalPath: '/booking-summary.html',
        aliases: ['/booking-summary'], defaultRoles: ALL_STAFF, risk: 'high',
        frontendConsumers: [source('booking-summary.html', 'js/auth.js')],
        backendConsumers: [source('server.js', "app.get('/booking-summary.html'")],
        apiConsumers: [api('routes/bookings.js', '/api/bookings', null)],
        notes: 'The canonical permission key matches the served /booking-summary.html route; /booking-summary remains a compatibility alias.'
    }),
    page({
        key: '/demo', label: 'Demo', group: 'system', canonicalPath: '/demo',
        defaultRoles: MANAGER_UP, risk: 'medium', sidebarLinks: ['/demo'],
        frontendConsumers: [source('demo.html', 'js/auth.js')],
        apiConsumers: [api('routes/demo.js', '/api/demo', null)]
    }),
    page({
        key: '/programs', label: 'Продукти', group: 'product', canonicalPath: '/programs', aliases: ['/embed/programs'],
        defaultRoles: PROGRAMS_ACCESS, risk: 'high',
        sidebarLinks: ['/programs', '/programs#animation', '/programs#kitchen-cakes', '/programs#kitchen-menu', '/programs#catalogs'],
        frontendConsumers: [source('programs.html', 'js/auth.js')],
        apiConsumers: [api('routes/products.js', '/api/products', null), api('routes/packages.js', '/api/packages', null), api('routes/catalogs.js', '/api/catalogs', null)]
    }),
    page({
        key: '/hr', label: 'HR', group: 'team', canonicalPath: '/hr',
        defaultRoles: HR_PAGE_ACCESS, risk: 'critical',
        sidebarLinks: ['/hr', '/hr#team', '/hr#structure', '/hr#payroll', '/hr#other'],
        frontendConsumers: [source('hr.html', 'js/auth.js'), source('js/hr-page.js', 'function activateHrTab')],
        backendConsumers: [source('routes/hr.js', 'function requireHrCapabilityContract')],
        apiConsumers: [api('routes/hr.js', '/api/hr', null), api('routes/users.js', '/api/users', null), api('routes/payroll.js', '/api/payroll', null)],
        notes: 'The /hr page opens the shell; granular HR capabilities govern every tab and API operation.'
    }),
    page({
        key: '/checkin', label: 'Check-in', group: 'team', canonicalPath: '/checkin',
        defaultRoles: HR_PAGE_ACCESS, risk: 'high', sidebarLinks: ['/checkin'],
        frontendConsumers: [source('checkin.html', 'js/auth.js')],
        apiConsumers: [api('routes/hr.js', '/api/hr', null)]
    }),
    page({
        key: '/finance', label: 'Фінанси та аналітика', group: 'sales', canonicalPath: '/finance', aliases: ['/analytics'],
        defaultRoles: FINANCE_ANALYTICS_ACCESS, explicitAllow: false, risk: 'critical', sidebarLinks: ['/finance'],
        frontendConsumers: [source('finance.html', 'js/auth.js')],
        apiConsumers: [api('routes/finance.js', '/api/finance', null), api('routes/analytics.js', '/api/analytics', null), api('routes/payroll.js', '/api/payroll', null)]
    }),
    page({
        key: '/cashier-payments', label: '\u041a\u0430\u0441\u0430 \u043f\u0430\u0440\u043a\u0443', group: 'sales', canonicalPath: '/cashier-payments',
        defaultRoles: PAYMENT_CASHIER_ACCESS, risk: 'critical', sidebarLinks: ['/cashier-payments'],
        frontendConsumers: [
            source('cashier-payments.html', 'js/auth.js'),
            source('js/cashier-payments-page.js', "canAccess('payments.view')", { enforces: true }),
            source('js/cashier-payments-page.js', "canAccess('payments.create')", { enforces: true }),
            source('js/cashier-payments-page.js', "canAccess('payments.confirm_received')", { enforces: true }),
            source('js/cashier-payments-page.js', "canAccess('fiscal.terminal.launch')", { enforces: true })
        ],
        backendConsumers: [source('server.js', "app.get('/cashier-payments'")],
        apiConsumers: [
            api('routes/payments.js', '/api/payments/orders/:orderId', 'payments.view'),
            api('routes/payments.js', '/api/payments/pilot-register-state', 'payments.view'),
            api('routes/payments.js', '/api/payments/readiness/probe', 'payments.view'),
            api('routes/payments.js', '/api/payments/unresolved-orders', 'payments.view'),
            api('routes/payments.js', '/api/payments/checkbox-sales-report', 'payments.view'),
            api('routes/payments.js', '/api/payments/admission-ticket/orders', 'payments.create'),
            api('routes/payments.js', '/api/payments/orders/:orderId/cancel', null, 'Guarded by requireActionOrTerminal: legacy users need payments.create; terminal sessions authorize cancellation as the active cashier.'),
            api('routes/payments.js', '/api/payments/orders/:orderId/confirm', null, 'Guarded by requireActionOrTerminal: legacy users need payments.confirm_received; terminal sessions authorize the active cashier server-side.')
        ],
        notes: 'Checkbox park pilot cashier UI is scoped to CRM profile event_genix and register alias middle; fiscal profile/register are resolved server-side.'
    }),
    page({
        key: '/accounting-deposits', label: 'Перевірка завдатків', group: 'sales', canonicalPath: '/accounting-deposits',
        defaultRoles: FINANCE_ANALYTICS_ACCESS, risk: 'critical', sidebarLinks: ['/accounting-deposits'],
        frontendConsumers: [source('accounting-deposits.html', 'js/auth.js')],
        apiConsumers: [api('routes/finance.js', '/api/finance', null), api('routes/banquet-deposits.js', '/api/banquet-deposits', null)]
    }),
    page({
        key: '/status', label: 'Статус', group: 'system', canonicalPath: '/status',
        defaultRoles: MANAGER_UP, risk: 'medium', frontendConsumers: [source('status.html', 'js/auth.js')],
        apiConsumers: [api('routes/status.js', '/api/status', null), api('routes/page-statuses.js', '/api/page-statuses', null)]
    }),
    page({
        key: '/guardian-ops', label: 'Guardian Ops', group: 'system', canonicalPath: '/guardian-ops',
        defaultRoles: GUARDIAN_OPS_ACCESS, risk: 'critical', sidebarLinks: ['/guardian-ops'],
        frontendConsumers: [source('guardian-ops.html', 'js/auth.js')],
        apiConsumers: [api('routes/guardian.js', '/api/guardian', null)]
    }),
    page({
        key: '/omni', label: 'Комунікації', group: 'sales', canonicalPath: '/omni',
        defaultRoles: MANAGER_UP, risk: 'high', sidebarLinks: ['/omni', '/omni?telView=all', '/omni#accounts'],
        frontendConsumers: [source('omni.html', 'js/auth.js')],
        apiConsumers: [api('routes/omnichannel.js', '/api/omni', null, 'CRM UI access is role/JWT based; public provider webhooks use the independent machine-auth contract in config/authBoundary.js.')]
    }),
    page({
        key: '/sound', label: 'Звук', group: 'product', canonicalPath: '/sound',
        // The admin role uses the sound library and pins from sound cards (owner decision, stage 3).
        defaultRoles: [...MANAGER_UP, 'art_director', 'admin'], risk: 'medium',
        sidebarLinks: ['/sound#projects', '/sound#library', '/sound#announcements'],
        frontendConsumers: [source('sound.html', 'js/auth.js')],
        apiConsumers: [api('routes/sound-library.js', '/api/sound-library', null), api('routes/music.js', '/api/music', null)]
    }),
    page({
        key: '/afisha', label: 'Афіша', group: 'product', canonicalPath: '/afisha',
        defaultRoles: ALL_STAFF, risk: 'medium', sidebarLinks: ['/afisha'],
        frontendConsumers: [source('afisha.html', 'js/auth.js')],
        apiConsumers: [api('routes/afisha.js', '/api/afisha', null)]
    }),
    page({
        key: '/certificates', label: 'Сертифікати', group: 'product', canonicalPath: '/certificates',
        defaultRoles: EVENT_OPERATIONS_ACCESS, explicitAllow: false, risk: 'high', sidebarLinks: ['/certificates'],
        frontendConsumers: [source('certificates.html', 'js/auth.js')],
        apiConsumers: [api('routes/certificates.js', '/api/certificates', null)]
    }),
    page({
        key: '/certificates/new', label: 'Видати сертифікат або абонемент', group: 'product', canonicalPath: '/certificates/new',
        defaultRoles: EVENT_OPERATIONS_ACCESS, explicitAllow: false, risk: 'high', sidebarLinks: ['/certificates/new'],
        frontendConsumers: [source('certificates.html', 'js/auth.js')],
        apiConsumers: [api('routes/certificates.js', '/api/certificates', null)]
    }),
    page({
        key: '/certificates/batch', label: 'Пакет сертифікатів', group: 'product', canonicalPath: '/certificates/batch',
        defaultRoles: EVENT_OPERATIONS_ACCESS, explicitAllow: false, risk: 'high', sidebarLinks: ['/certificates/batch'],
        frontendConsumers: [source('certificates.html', 'js/auth.js')],
        apiConsumers: [api('routes/certificates.js', '/api/certificates', null)]
    }),
    page({
        key: '/certificates/check', label: 'Перевірка сертифіката', group: 'product', canonicalPath: '/certificates/check',
        defaultRoles: EVENT_OPERATIONS_ACCESS, risk: 'high',
        explicitAllow: false,
        frontendConsumers: [source('certificates.html', 'js/auth.js')],
        apiConsumers: [api('routes/certificates.js', '/api/certificates/code/:code', null)]
    }),
    page({
        key: '/sales-funnel', label: 'Ліди', group: 'sales', canonicalPath: '/sales-funnel', aliases: ['/leads'],
        defaultRoles: LEADS_ACCESS, risk: 'high', sidebarLinks: ['/sales-funnel'],
        frontendConsumers: [source('leads.html', 'js/auth.js')],
        apiConsumers: [api('routes/leads.js', '/api/leads', null), api('routes/sales.js', '/api/sales', null)]
    }),
    page({
        key: '/report-agent', label: 'Звіт-агент', group: 'sales', canonicalPath: '/report-agent',
        defaultRoles: ['creator', 'director', 'vice_director'], risk: 'high',
        frontendConsumers: [source('report-agent.html', 'js/auth.js')],
        apiConsumers: [api('routes/report-bot.js', '/api/report-bot', null, 'Public report-bot routes require their own webhook secret or bot API key; user permissions are not machine credentials.'), api('routes/agents.js', '/api/agents', null)]
    }),
    page({
        key: '/reports', label: 'Звіти', group: 'sales', canonicalPath: '/reports',
        defaultRoles: ['creator', 'director', 'vice_director', 'senior_manager', 'accountant'], risk: 'critical',
        sidebarLinks: ['/reports'], frontendConsumers: [source('reports.html', 'js/auth.js')],
        apiConsumers: [api('routes/reports.js', '/api/reports', null)]
    }),
    page({
        key: '/game', label: 'Гра', group: 'personal', canonicalPath: '/game',
        defaultRoles: ROLE_HIERARCHY, risk: 'low', status: PAGE_STATUS.REDUNDANT, configurable: false,
        sidebarLinks: ['/game'], frontendConsumers: [source('game.html', 'js/auth.js')],
        apiConsumers: [api('routes/minigame.js', '/api/minigame', null), api('routes/gamification.js', '/api/gamification', null)]
    }),
    page({
        key: '/profile', label: 'Профіль', group: 'personal', canonicalPath: '/profile',
        defaultRoles: ROLE_HIERARCHY, risk: 'medium', status: PAGE_STATUS.REDUNDANT, configurable: false,
        frontendConsumers: [source('profile.html', 'js/auth.js')],
        apiConsumers: [api('routes/personal-accounts.js', '/api/personal-accounts', null, 'Bot API key and verified account-owner checks remain independent from page access.'), api('routes/achievements.js', '/api/achievements', null)]
    }),
    page({
        key: '/job-instructions', label: 'Посадові інструкції', group: 'personal', canonicalPath: '/job-instructions',
        defaultRoles: ROLE_HIERARCHY, risk: 'low', status: PAGE_STATUS.REDUNDANT, configurable: false,
        frontendConsumers: [source('job-instructions.html', 'js/auth.js')],
        apiConsumers: [api('routes/job-instructions.js', '/api/job-instructions/mine', null, 'Own staff card only; versions and signatures need hr.staff.manage in the Park business.')]
    }),
    page({
        key: '/quiz', label: 'Квіз', group: 'personal', canonicalPath: '/quiz',
        defaultRoles: ROLE_HIERARCHY, risk: 'low', status: PAGE_STATUS.REDUNDANT, configurable: false,
        frontendConsumers: [source('quiz.html', 'js/auth.js')],
        apiConsumers: [api('routes/quiz.js', '/api/quiz', null)]
    }),
    page({
        key: '/room', label: 'Кімната', group: 'personal', canonicalPath: '/room',
        defaultRoles: ROLE_HIERARCHY, risk: 'low', status: PAGE_STATUS.REDUNDANT, configurable: false,
        frontendConsumers: [source('room.html', 'js/auth.js')],
        apiConsumers: [api('routes/room.js', '/api/room', null)]
    }),
    page({
        key: '/shop', label: 'Магазин', group: 'personal', canonicalPath: '/shop',
        defaultRoles: ROLE_HIERARCHY, risk: 'low', status: PAGE_STATUS.REDUNDANT, configurable: false,
        frontendConsumers: [source('shop.html', 'js/auth.js')],
        apiConsumers: [api('routes/shop.js', '/api/shop', null)]
    })
]);

const ACTION_PERMISSIONS = Object.freeze([
    action({
        key: 'timeline.game_zones.view', label: 'Перегляд таймлайна ігрових зон', group: 'bookings',
        defaultRoles: ['instructor', 'senior_instructor'], risk: 'high',
        backendConsumers: [source('services/bookingVisibility.js', 'canReadGameZoneBooking', { enforces: true })],
        apiConsumers: [api('routes/bookings.js', 'GET /api/bookings', null, 'Active classified game-zone resources only.')]
    }),
    action({
        key: 'hr.attendance.view', label: 'Перегляд фактичної відвідуваності', group: 'hr',
        defaultRoles: [...MANAGER_UP, 'hr', 'admin', 'accountant'], risk: 'high',
        apiConsumers: [api('routes/staff.js', 'GET /api/staff/attendance', 'hr.attendance.view')]
    }),
    action({
        key: 'hr.schedule.scope.business', label: 'Керування графіком усього бізнесу', group: 'hr',
        defaultRoles: [...MANAGEMENT_UP, 'hr', 'admin'], risk: 'critical',
        backendConsumers: [source('services/staffScheduleScope.js', 'loadStaffScheduleScope', { enforces: true })],
        apiConsumers: [api('routes/staff.js', '/api/staff schedule mutations', null, 'Does not grant schedule writes without hr.schedule.manage.')]
    }),
    action({
        key: 'decisions.manage', label: 'Перегляд і обробка службових рішень', group: 'tasks',
        defaultRoles: ['creator', 'director', 'vice_director'], risk: 'high', configurable: false, explicitAllow: false,
        frontendConsumers: [source('js/decision-screen.js', "'decisions.manage'", { enforces: true })],
        backendConsumers: [source('routes/decisions.js', "requireAction('decisions.manage')", { enforces: true })],
        apiConsumers: [
            api('routes/decisions.js', '/api/decisions/pending', 'decisions.manage'),
            api('routes/decisions.js', '/api/decisions/history', 'decisions.manage'),
            api('routes/decisions.js', '/api/decisions/:id/:action', 'decisions.manage')
        ]
    }),
    action({
        key: 'tasks.scope.business', label: 'Задачі всього бізнесу', group: 'tasks',
        // AC-17 B: the accountant keeps the business-wide task scope (taskVisibility 'all' before 30d3f9ed6).
        defaultRoles: [...MANAGEMENT_UP, 'accountant'], risk: 'critical',
        backendConsumers: [source('services/taskPolicy.js', 'buildTaskVisibilityScope', { enforces: true })],
        apiConsumers: [api('routes/tasks.js', '/api/tasks', null, 'Still requires active business scope and task privacy checks.')]
    }),
    action({
        key: 'tasks.scope.team', label: 'Задачі свого підрозділу', group: 'tasks',
        defaultRoles: ['manager', 'hr', 'art_director', 'senior_instructor', 'head_chef', 'head_pastry'], risk: 'high',
        backendConsumers: [source('services/taskPolicy.js', 'buildTaskVisibilityScope', { enforces: true })],
        apiConsumers: [api('routes/tasks.js', '/api/tasks', null, 'Scope uses the server-owned staff structure node; missing links fail closed to own tasks.')]
    }),
    action({
        key: 'bookings.details.view', label: 'Перегляд робочих деталей подій', group: 'bookings',
        defaultRoles: TIMELINE_READ_ACCESS, risk: 'high',
        backendConsumers: [source('services/bookingFieldAccess.js', 'shapeBookingFields', { enforces: true })],
        apiConsumers: [api('routes/bookings.js', 'GET /api/bookings', null, 'Response field policy; record visibility is checked separately.')]
    }),
    action({
        key: 'bookings.contacts.view', label: 'Перегляд контактів клієнта події', group: 'bookings',
        defaultRoles: BOOKING_OPERATORS, risk: 'critical',
        backendConsumers: [source('services/bookingFieldAccess.js', 'shapeBookingFields', { enforces: true }), source('services/bookingChatNotes.js', "'bookings.contacts.view'", { enforces: true }), source('services/bookingVisits.js', "'bookings.contacts.view'", { enforces: true })],
        apiConsumers: [api('routes/bookings.js', 'GET /api/bookings', null, 'Response field policy; does not grant booking visibility or mutations.'),
            api('routes/booking-chat-notes.js', 'GET /api/booking-chat-notes, /photos/:id', null, 'Without the right only the own notes are in the answer.'),
            api('routes/bookings.js', 'GET /api/bookings/:id/banquet-summary.pdf', 'bookings.contacts.view'),
            api('routes/visits.js', 'GET /api/visits/day, /booking/:id, /zones', 'bookings.contacts.view', 'Agency mode only. The fee is added only with view_revenue.')]
    }),
    action({
        key: 'hr.today.view', label: 'Перегляд HR: Сьогодні', group: 'hr', defaultRoles: HR_READ_ACCESS, risk: 'high',
        backendConsumers: [source('routes/hr.js', 'function requireHrCapabilityContract', { enforces: true }), source('routes/hermes-schedule.js', "canUseAction(req.user, 'hr.today.view')", { enforces: true })],
        frontendConsumers: [source('js/hr-page.js', "'hr.today.view'", { enforces: true })], apiConsumers: [api('routes/hr.js', '/api/hr/today', null, 'Enforced by requireHrCapabilityContract.'), api('routes/hermes-schedule.js', '/api/hermes/attendance', null, 'GET: machine auth and hr.today.view capability.')]
    }),
    action({
        key: 'hr.schedule.view', label: 'Перегляд HR-графіка', group: 'hr', defaultRoles: ROLE_HIERARCHY, risk: 'high',
        backendConsumers: [source('routes/hr.js', 'function requireHrCapabilityContract', { enforces: true })],
        frontendConsumers: [source('js/hr-page.js', "'hr.schedule.view'", { enforces: true }), source('js/hr-pulse-switcher.js', "'hr.schedule.view'", { enforces: true }), source('js/staff-page.js', "canUseStaffCapability('hr.schedule.view')", { enforces: true })],
        apiConsumers: [
            api('routes/hr.js', '/api/hr/shifts', null, 'Enforced by requireHrCapabilityContract and requireStaffScheduleRead.'),
            api('routes/staff.js', '/api/staff/schedule reads, shift-preferences reads, and schedule/export-xlsx', null, 'Enforced by requireStaffScheduleRead.'),
            api('routes/dashboard.js', '/api/dashboard/widgets/my_schedule and staff_today', null, 'Enforced by canReadStaffSchedule.')
        ]
    }),
    action({
        key: 'hr.schedule.manage', label: 'Керування HR-графіком', group: 'hr', defaultRoles: [...MANAGER_UP, 'hr', 'admin', 'art_director', 'senior_instructor', 'head_chef', 'head_pastry'], legacyKeys: ['manage_staff'], risk: 'critical',
        narrowedBy: ['hr.schedule.scope.business', 'hr.schedule.scope.profession', 'data:company_structure_node', 'data:business_membership'],
        backendConsumers: [source('routes/hr.js', 'function requireHrCapabilityContract', { enforces: true })],
        frontendConsumers: [source('js/hr-page.js', "'hr.schedule.manage'", { enforces: true }), source('js/staff-page.js', "canUseStaffCapability('hr.schedule.manage')", { enforces: true })], apiConsumers: [api('routes/hr.js', '/api/hr schedule mutations', null, 'Enforced by requireHrCapabilityContract.'), api('routes/staff.js', '/api/staff schedule mutations', 'hr.schedule.manage'), api('routes/schedule-wishes.js', 'GET /api/schedule-wishes', 'hr.schedule.manage', 'Only the wishes of people whose schedule this account may write.'), api('routes/schedule-unlock.js', 'POST /api/schedule-unlock/requests', 'hr.schedule.manage', 'Asks to reopen past days; the 24h grant still passes the schedule scope guard on every write.')]
    }),
    action({
        key: 'hr.staff.view', label: 'Перегляд HR-даних персоналу', group: 'hr', defaultRoles: HR_READ_ACCESS, risk: 'high',
        backendConsumers: [source('routes/hr.js', 'function requireHrCapabilityContract', { enforces: true })],
        frontendConsumers: [source('js/hr-page.js', "'hr.staff.view'", { enforces: true }), source('js/staff-page.js', "canUseStaffCapability('hr.staff.view')", { enforces: true })], apiConsumers: [api('routes/hr.js', '/api/hr/staff and structure reads', null, 'Enforced by requireHrCapabilityContract.')]
    }),
    action({
        key: 'hr.staff.manage', label: 'Керування HR-даними персоналу', group: 'hr', defaultRoles: [...MANAGER_UP, 'hr', 'admin'], legacyKeys: ['manage_staff'], risk: 'critical',
        backendConsumers: [source('routes/hr.js', 'function requireHrCapabilityContract', { enforces: true })],
        frontendConsumers: [source('js/hr-page.js', "'hr.staff.manage'", { enforces: true }), source('js/staff-page.js', "canUseStaffCapability('hr.staff.manage')", { enforces: true })], apiConsumers: [api('routes/hr.js', '/api/hr staff mutations', null, 'Enforced by requireHrCapabilityContract.'), api('routes/staff.js', '/api/staff profile mutations', 'hr.staff.manage'), api('routes/job-instructions.js', '/api/job-instructions/manage', null, 'Checked by canManageJobInstructions together with the Park membership.')]
    }),
    action({
        key: 'hr.staff.create', label: 'Додавання співробітників', group: 'hr', risk: 'high',
        impliedBy: ['hr.staff.manage'],
        frontendConsumers: [source('js/hr-page.js', 'data.staffCardAccess?.canCreate === true', { enforces: true })],
        backendConsumers: [source('routes/staff.js', 'function requireStaffCreation', { enforces: true })],
        apiConsumers: [api('routes/staff.js', 'POST /api/staff', null, 'Enforced by requireStaffCreation.')]
    }),
    action({
        key: 'hr.staff.profile.edit', label: 'Редагування основних даних картки співробітника', group: 'hr', risk: 'high',
        impliedBy: ['hr.staff.manage'], narrowedBy: ['data:business_membership'],
        frontendConsumers: [source('js/hr-page.js', "canUseHrCapability('hr.staff.profile.edit')", { enforces: true })],
        backendConsumers: [source('services/parkHrStaffCardRead.js', 'function parkHrStaffCardEditCapability', { enforces: true })],
        apiConsumers: [api('routes/hr.js', 'PUT /api/hr/staff/:id', null, 'Park membership and an allowlist of profile fields are required.')]
    }),
    action({
        key: 'hr.staff.accounts.onboard', label: 'Оформляти CRM-акаунти працівників ПАРК', group: 'hr',
        defaultRoles: ['admin'], risk: 'critical', delegable: false,
        frontendConsumers: [source('js/hr-page.js', "canUseHrCapability('hr.staff.accounts.onboard'", { enforces: true })],
        backendConsumers: [source('services/accountOnboarding.js', 'function canOnboardParkWorker', { enforces: true })],
        apiConsumers: [api('routes/users.js', 'POST /api/users/onboarding', null, 'Enforced by requireParkAccountOnboarding and the Park worker role allowlist.')]
    }),
    action({
        key: 'hr.reports.view', label: 'Перегляд HR-звітів', group: 'hr', defaultRoles: HR_READ_ACCESS, risk: 'critical',
        backendConsumers: [source('routes/hr.js', 'function requireHrCapabilityContract', { enforces: true })],
        frontendConsumers: [source('js/hr-page.js', "'hr.reports.view'", { enforces: true }), source('js/hr-pulse-switcher.js', "'hr.reports.view'", { enforces: true })], apiConsumers: [api('routes/hr.js', '/api/hr/report', null, 'Enforced by requireHrCapabilityContract.')]
    }),
    action({
        key: 'hr.reports.export', label: 'Експорт HR-звітів', group: 'hr', defaultRoles: HR_PAGE_ACCESS, risk: 'critical',
        backendConsumers: [source('routes/hr.js', 'function requireHrCapabilityContract', { enforces: true })],
        frontendConsumers: [source('js/hr-page.js', "'hr.reports.export'", { enforces: true })], apiConsumers: [api('routes/hr.js', '/api/hr/report/export and attendance PDF exports', 'hr.reports.export', 'AC-12: domain right only, no export_data.')]
    }),
    action({
        key: 'hr.payroll.view', label: 'Перегляд зарплатних даних HR', group: 'payroll', defaultRoles: PAYROLL_VIEW_ROLES, risk: 'critical',
        // AC-11: deprecated alias. Stored allow/deny and route checks on the old
        // name resolve to this key, so a deny of either name denies both.
        aliases: ['view_payroll'],
        backendConsumers: [source('routes/hr.js', 'function requireHrCapabilityContract', { enforces: true })],
        frontendConsumers: [source('js/hr-page.js', "'hr.payroll.view'", { enforces: true })], apiConsumers: [api('routes/hr.js', '/api/hr payroll reads', null, 'Enforced by requireHrCapabilityContract.'), api('routes/staff.js', '/api/staff/payroll', 'hr.payroll.view'), api('routes/payroll.js', '/api/payroll read endpoints', 'hr.payroll.view')]
    }),
    action({
        key: 'hr.payroll.manage', label: 'Керування зарплатними даними HR', group: 'payroll', defaultRoles: PAYROLL_VIEW_ROLES, risk: 'critical',
        dependsOn: ['hr.payroll.view'],
        // AC-11: deprecated alias, see hr.payroll.view.
        aliases: ['manage_payroll_accrual'],
        backendConsumers: [source('routes/hr.js', 'function requireHrCapabilityContract', { enforces: true })],
        frontendConsumers: [source('js/hr-page.js', "'hr.payroll.manage'", { enforces: true })], apiConsumers: [api('routes/hr.js', '/api/hr payroll mutations', null, 'Enforced by requireHrCapabilityContract.'), api('routes/payroll.js', '/api/payroll accrual endpoints', 'hr.payroll.manage'), api('routes/staff-substitutions.js', '/api/staff-substitutions completion and corrections', null, 'Guarded by the deprecated alias manage_payroll_accrual.')]
    }),    action({
        key: 'finance.manage', label: 'Керування фінансовими транзакціями', group: 'finance', defaultRoles: FINANCE_ANALYTICS_ACCESS, risk: 'critical',
        backendConsumers: [source('routes/finance.js', "const requireFinanceManagement = requireAction('finance.manage');", { enforces: true })],
        explicitAllow: false,
        frontendConsumers: [source('js/finance-page.js', "financeCanManageTransactions()", { enforces: true })],
        apiConsumers: [api('routes/finance.js', '/api/finance mutating endpoints', 'finance.manage', 'Applies to every POST, PUT, PATCH and DELETE request before payroll and account-specific guards.')]
    }),
    action({
        key: 'payments.view', label: 'View payment orders', group: 'payments', defaultRoles: PAYMENT_CASHIER_ACCESS, risk: 'critical',
        backendConsumers: [
            source('routes/payments.js', "requireAction('payments.view')", { enforces: true }),
            source('services/payments/fiscalAccess.js', "PAYMENT_FISCAL_CAPABILITIES", { enforces: true })
        ],
        frontendConsumers: [source('js/cashier-payments-page.js', "canAccess('payments.view')", { enforces: true })],
        apiConsumers: [
            api('routes/payments.js', '/api/payments/orders/:orderId', 'payments.view'),
            api('routes/payments.js', '/api/payments/pilot-register-state', 'payments.view'),
            api('routes/payments.js', '/api/payments/readiness/probe', 'payments.view', 'Read-only provider readiness probe; blocks payment confirmation when unavailable.'),
            api('routes/payments.js', '/api/payments/unresolved-orders', 'payments.view', 'Server-backed unresolved fiscal queue; UI must fail closed when unavailable.'),
            api('routes/payments.js', '/api/payments/checkbox-sales-report', 'payments.view', 'Internal read-only sales report; not an official Z-report.'),
            api('services/payments/fiscalAccess.js', 'Payment/fiscal read authorization service', null, 'Checked by authorizeFiscalActionContext before payment/fiscal reads are exposed.')
        ]
    }),
    action({
        key: 'payments.create', label: 'Create payment orders', group: 'payments', defaultRoles: PAYMENT_CASHIER_ACCESS, risk: 'critical',
        backendConsumers: [
            source('routes/payments.js', "requireAction('payments.create')", { enforces: true }),
            source('services/payments/fiscalAccess.js', "PAYMENT_FISCAL_CAPABILITIES", { enforces: true })
        ],
        apiConsumers: [
            api('routes/payments.js', '/api/payments/admission-ticket/orders', 'payments.create'),
            api('routes/payments.js', '/api/payments/orders/:orderId/cancel', null, 'Guarded by requireActionOrTerminal: legacy users need payments.create; terminal sessions authorize cancellation as the active cashier.'),
            api('services/payments/fiscalAccess.js', 'Payment order creation authorization service', null, 'Checked by authorizeFiscalActionContext before payment order creation.')
        ]
    }),
    action({
        key: 'payments.confirm_received', label: 'Confirm manual payment received', group: 'payments', defaultRoles: PAYMENT_CASHIER_ACCESS, risk: 'critical',
        backendConsumers: [
            source('routes/payments.js', "requireActionOrTerminal('payments.confirm_received')", { enforces: true }),
            source('services/payments/fiscalAccess.js', "PAYMENT_FISCAL_CAPABILITIES", { enforces: true })
        ],
        apiConsumers: [
            api('routes/payments.js', '/api/payments/orders/:orderId/confirm', null, 'Guarded by requireActionOrTerminal: legacy users need payments.confirm_received; terminal sessions authorize the active cashier server-side.'),
            api('services/payments/fiscalAccess.js', 'Manual cash/card-terminal confirmation authorization service', null, 'Checked by authorizeFiscalActionContext before confirming money received.')
        ]
    }),
    action({
        key: 'fiscal.terminal.launch', label: 'Open shared cashier terminal', group: 'payments', defaultRoles: [], risk: 'critical',
        backendConsumers: [
            source('routes/payments.js', "router.post('/terminal/sessions'", { enforces: true }),
            source('services/payments/cashierTerminalSessionService.js', "canUseAction(user, 'fiscal.terminal.launch')", { enforces: true }),
            source('services/payments/fiscalAccess.js', "PAYMENT_FISCAL_CAPABILITIES", { enforces: true })
        ],
        apiConsumers: [
            api('routes/payments.js', '/api/payments/terminal/sessions', null, 'Custom guard: opens a scoped shared test terminal session for the selected business context and cashier register.'),
            api('routes/payments.js', '/api/payments/terminal/sessions/:sessionId', null, 'Custom guard: reads only the opener own terminal session state for reload recovery.'),
            api('routes/payments.js', '/api/payments/terminal/sessions/:sessionId/cashiers', null, 'Custom guard: lists active cashier bindings available inside the opened terminal session.'),
            api('routes/payments.js', '/api/payments/terminal/sessions/:sessionId/cashier-login', null, 'Custom guard: verifies the selected cashier own PIN and stores the active cashier on the server session.'),
            api('routes/payments.js', '/api/payments/terminal/sessions/:sessionId/lock', null, 'Custom guard: clears the active cashier and increments session version without closing the Checkbox shift.'),
            api('routes/payments.js', '/api/payments/terminal/sessions/:sessionId/end', null, 'Custom guard: ends only the terminal session without closing the Checkbox shift.'),
            api('routes/payments.js', '/api/payments/catalog/orders', null, 'May use X-Cashier-Terminal-Session and X-Cashier-Terminal-Version; payment creation is authorized as the active cashier, not the opener.'),
            api('routes/payments.js', '/api/payments/orders/:orderId/cancel', null, 'May use X-Cashier-Terminal-Session and X-Cashier-Terminal-Version; unpaid draft cancellation is authorized as the active cashier.'),
            api('routes/payments.js', '/api/payments/orders/:orderId/confirm', null, 'May use X-Cashier-Terminal-Session and X-Cashier-Terminal-Version; payment confirmation is authorized as the active cashier, not the opener.')
        ],
        notes: 'Delegable terminal launcher only. It opens a shared test terminal shell and does not grant fiscal.configure, cashier impersonation, service-out, refunds, or access to other CRM pages.'
    }),
    action({
        key: 'fiscal.shift.open', label: 'Open fiscal shift', group: 'payments', defaultRoles: FISCAL_PHASE1_OPERATOR_ACCESS, risk: 'critical',
        backendConsumers: [
            source('services/payments/cashierOperationsService.js', 'ensureOpenShiftForSale', { enforces: true }),
            source('services/payments/fiscalAccess.js', "PAYMENT_FISCAL_CAPABILITIES", { enforces: true })
        ],
        apiConsumers: [
            api('services/payments/cashierOperationsService.js', 'Auto-open before first sale under register DB lock', null, 'Checked by authorizeFiscalActionContext before creating an open shift; no direct public open endpoint in MVP.')
        ]
    }),
    action({
        key: 'fiscal.shift.close', label: 'Close fiscal shift', group: 'payments', defaultRoles: FISCAL_PHASE1_OPERATOR_ACCESS, risk: 'critical',
        backendConsumers: [
            source('routes/payments.js', "requireAction('fiscal.shift.close')", { enforces: true }),
            source('services/payments/cashierOperationsService.js', 'closeShift', { enforces: true }),
            source('services/payments/fiscalAccess.js', "PAYMENT_FISCAL_CAPABILITIES", { enforces: true })
        ],
        apiConsumers: [
            api('routes/payments.js', '/api/payments/shifts/:shiftId/close', 'fiscal.shift.close'),
            api('routes/payments.js', '/api/payments/shifts/:shiftId/phase1-close', 'fiscal.shift.close', 'Narrow Phase-1 async close; Cashier PRO disabled by default.'),
            api('routes/payments.js', '/api/payments/shifts/:shiftId/auto-close', 'fiscal.shift.close', 'Feature-flag disabled by default; still guarded by shift close capability.')
        ]
    }),
    action({
        key: 'fiscal.service_in', label: 'Fiscal service cash in', group: 'payments', defaultRoles: CASHIER_PRO_OPERATOR_ACCESS, risk: 'critical',
        backendConsumers: [
            source('routes/payments.js', "requireAction('fiscal.service_in')", { enforces: true }),
            source('services/payments/cashierOperationsService.js', 'createServiceIn', { enforces: true }),
            source('services/payments/fiscalAccess.js', "PAYMENT_FISCAL_CAPABILITIES", { enforces: true })
        ],
        apiConsumers: [api('routes/payments.js', '/api/payments/service-in', 'fiscal.service_in')]
    }),
    action({
        key: 'fiscal.service_out.request', label: 'Request fiscal service cash out', group: 'payments', defaultRoles: CASHIER_PRO_OPERATOR_ACCESS, risk: 'critical',
        backendConsumers: [
            source('routes/payments.js', "requireAction('fiscal.service_out.request')", { enforces: true }),
            source('services/payments/cashierOperationsService.js', 'createServiceOutRequest', { enforces: true }),
            source('services/payments/fiscalAccess.js', "PAYMENT_FISCAL_CAPABILITIES", { enforces: true })
        ],
        apiConsumers: [api('routes/payments.js', '/api/payments/service-out', 'fiscal.service_out.request')]
    }),
    action({
        key: 'fiscal.service_out.approve', label: 'Approve fiscal service cash out', group: 'payments', defaultRoles: CASHIER_PRO_APPROVER_ACCESS, risk: 'critical',
        backendConsumers: [
            source('routes/payments.js', "requireAction('fiscal.service_out.approve')", { enforces: true }),
            source('services/payments/cashierOperationsService.js', 'approveServiceOut', { enforces: true }),
            source('services/payments/fiscalAccess.js', "PAYMENT_FISCAL_CAPABILITIES", { enforces: true })
        ],
        apiConsumers: [api('routes/payments.js', '/api/payments/service-out/:operationId/approve', 'fiscal.service_out.approve', 'Requires server-side action PIN; initiator cannot approve own service-out.')]
    }),
    action({
        key: 'fiscal.refund', label: 'Approve fiscal refund', group: 'payments', defaultRoles: CASHIER_PRO_APPROVER_ACCESS, risk: 'critical',
        backendConsumers: [
            source('routes/payments.js', "requireAction('fiscal.refund')", { enforces: true }),
            source('services/payments/cashierOperationsService.js', 'createFullRefund', { enforces: true }),
            source('services/payments/fiscalAccess.js', "PAYMENT_FISCAL_CAPABILITIES", { enforces: true })
        ],
        apiConsumers: [api('routes/payments.js', '/api/payments/orders/:orderId/refund', 'fiscal.refund', 'Requires server-side approval object bound to the operation/profile/register.')]
    }),
    action({
        key: 'fiscal.reconcile', label: 'Reconcile fiscal cash', group: 'payments', defaultRoles: CASHIER_PRO_APPROVER_ACCESS, risk: 'critical',
        backendConsumers: [
            source('routes/payments.js', "requireAction('fiscal.reconcile')", { enforces: true }),
            source('services/payments/cashierOperationsService.js', 'createReconciliationRevision', { enforces: true }),
            source('services/payments/fiscalAccess.js', "PAYMENT_FISCAL_CAPABILITIES", { enforces: true })
        ],
        apiConsumers: [api('routes/payments.js', '/api/payments/shifts/:shiftId/reconcile', 'fiscal.reconcile', 'Non-zero difference requires server-side approval.')]
    }),
    action({
        key: 'fiscal.audit.view', label: 'View fiscal audit trail', group: 'payments', defaultRoles: FISCAL_AUDIT_ACCESS, risk: 'critical',
        backendConsumers: [
            source('routes/payments.js', "requireAction('fiscal.audit.view')", { enforces: true }),
            source('services/payments/cashierOperationsService.js', 'getOperationalReport', { enforces: true }),
            source('services/payments/fiscalAccess.js', "PAYMENT_FISCAL_CAPABILITIES", { enforces: true })
        ],
        apiConsumers: [
            api('routes/payments.js', '/api/payments/shifts/:shiftId/report', 'fiscal.audit.view', 'Internal operational report; not an official Z-report.'),
            api('routes/payments.js', '/api/payments/operational-health', 'fiscal.audit.view', 'Read-only operational health for queue/readiness incidents.'),
            api('routes/payments.js', '/api/payments/incidents', 'fiscal.audit.view', 'Scoped read-only fiscal operational incidents.')
        ]
    }),
    action({
        key: 'fiscal.incident.manage', label: 'Manage fiscal operational incidents', group: 'payments', defaultRoles: ['creator', 'director'], risk: 'critical',
        backendConsumers: [
            source('routes/payments.js', "requireAction('fiscal.incident.manage')", { enforces: true }),
            source('services/payments/paymentReadinessService.js', 'updateOperationalIncidentStatus', { enforces: true }),
            source('services/payments/fiscalAccess.js', "PAYMENT_FISCAL_CAPABILITIES", { enforces: true })
        ],
        apiConsumers: [
            api('routes/payments.js', '/api/payments/incidents/:incidentId/acknowledge', 'fiscal.incident.manage', 'Requires exact fiscal binding, integration-owner match, mandatory reason, and append-only audit.'),
            api('routes/payments.js', '/api/payments/incidents/:incidentId/resolve', 'fiscal.incident.manage', 'Requires exact fiscal binding, integration-owner match, mandatory reason, and append-only audit.')
        ]
    }),
    action({
        key: 'fiscal.configure', label: 'Configure fiscal profiles and registers', group: 'payments', defaultRoles: ['creator', 'director'], risk: 'critical',
        delegable: false,
        backendConsumers: [
            source('routes/payments.js', "requireAction('fiscal.configure')", { enforces: true }),
            source('services/payments/fiscalAccess.js', "PAYMENT_FISCAL_CAPABILITIES", { enforces: true })
        ],
        apiConsumers: [
            api('routes/payments.js', '/api/payments/fiscal-bindings/:bindingId/action-pin', 'fiscal.configure', 'Authenticated per-user Cashier PRO PIN enrollment; runtime service also requires a distinct actor and locks the exact target binding row.'),
            api('services/payments/fiscalAccess.js', 'Fiscal configuration authorization service', null, 'Non-delegable: explicit allowlist is ignored by the access policy.')
        ]
    }),
    action({
        key: 'fiscal.test.cashier.use', label: 'Use own test cashier', group: 'payments', defaultRoles: [], risk: 'critical',
        backendConsumers: [source('services/payments/fiscalSaleRouteService.js', "canUseActionFn(user, 'fiscal.test.cashier.use')", { enforces: true })],
        apiConsumers: [api('routes/payments.js', '/api/payments/catalog/routes', null, 'Server-verified shared test routes only; own active binding, business scope and normal action capabilities remain required.')],
        notes: 'Delegable test cashier access. Does not grant configuration, PIN management, business membership, or production capabilities.'
    }),
    action({
        key: 'fiscal.test.pin.manage', label: 'Manage test cashier PIN', group: 'payments', defaultRoles: [], risk: 'critical',
        backendConsumers: [source('routes/payments.js', "requireFiscalActionPinAccess", { enforces: true }), source('services/payments/cashierOperationsService.js', "canUseAction(user, 'fiscal.test.pin.manage')", { enforces: true }), source('services/payments/cashierBindingAdminService.js', "canUseAction(user, 'fiscal.test.pin.manage')", { enforces: true })],
        frontendConsumers: [source('js/cashier-payments-page.js', "hasAction('fiscal.test.pin.manage')", { enforces: true })],
        apiConsumers: [
            api('routes/payments.js', '/api/payments/fiscal-bindings/cashiers', null, 'Custom guard: fiscal.configure or fiscal.test.pin.manage lists safe test cashier binding metadata for PIN enrollment only.'),
            api('routes/payments.js', '/api/payments/fiscal-bindings/:bindingId/action-pin', null, 'Custom guard: fiscal.configure or fiscal.test.pin.manage enrolls a PIN for another active cashier on an exact server-verified test route.'),
            api('routes/payments.js', '/api/payments/fiscal-bindings/:bindingId/action-pin/check', null, 'Self-only test PIN verification; does not create approvals or fiscal operations.')
        ],
        notes: 'Delegable narrow access for test cashier PIN lifecycle. It does not grant fiscal.configure, test sales, shifts, service-out, refunds, or production binding updates.'
    }),
    action({
        key: 'create_booking', label: 'Створювати бронювання', group: 'bookings',
        defaultRoles: BOOKING_OPERATORS, risk: 'high',
        frontendConsumers: [source('js/auth.js', "canAccess('create_booking')", { enforces: true })],
        apiConsumers: [api('routes/bookings.js', '/api/bookings create endpoints', 'create_booking')]
    }),
    action({
        key: 'edit_booking', label: 'Редагувати бронювання', group: 'bookings',
        defaultRoles: BOOKING_OPERATORS, risk: 'high',
        frontendConsumers: [
            source('js/booking.js', "canAccess('edit_booking')", { enforces: true }),
            source('js/timeline.js', "canAccess('edit_booking')", { enforces: true }),
            source('js/leads-page.js', "canAccess('edit_booking')", { enforces: true })
        ],
        backendConsumers: [
            source('services/bookingVisibility.js', "canUseAction(user, 'edit_booking')", { enforces: true }),
            source('services/eventChatChoice.js', "resolveCapability(user, 'edit_booking'", { enforces: true, notes: 'Creates the event chat of a visible booking.' })
        ],
        apiConsumers: [
            api('routes/bookings.js', '/api/bookings edit endpoints', 'edit_booking'),
            api('routes/banquets.js', '/api/banquets booking endpoints', 'edit_booking')
        ],
    }),
    action({
        key: 'cancel_booking', label: 'Скасовувати бронювання', group: 'bookings',
        defaultRoles: [], risk: 'high', status: ACTION_STATUS.DEAD, deprecated: true, configurable: false, explicitAllow: false,
        notes: 'Compatibility tombstone. This legacy key is intentionally fail-closed and is not equivalent to delete_booking.'
    }),
    action({
        key: 'delete_booking', label: 'Видаляти бронювання', group: 'bookings',
        defaultRoles: BOOKING_OPERATORS.filter(role => role !== 'reception'), risk: 'critical',
        frontendConsumers: [source('js/booking.js', "canAccess('delete_booking')", { enforces: true })],
        backendConsumers: [source('services/bookingChatNotes.js', "'delete_booking'", { enforces: true })],
        apiConsumers: [api('routes/bookings.js', '/api/bookings delete and series-cancel endpoints', 'delete_booking'),
            api('routes/booking-chat-notes.js', 'DELETE /api/booking-chat-notes/:id (notes added by others)', null, 'Enforced by removeNote.')],
    }),
    action({
        key: 'manage_accounts', label: 'Керувати акаунтами', group: 'accounts',
        defaultRoles: ['creator', 'director'], risk: 'critical', delegable: false, legacyDenyKeys: ['manage_users'],
        frontendConsumers: [source('js/hr-page.js', "canAccess('manage_accounts')", { enforces: true })],
        apiConsumers: [
            api('routes/users.js', '/api/users account lifecycle', 'manage_accounts'),
            api('routes/auth.js', '/api/auth impersonate and users-list', 'manage_accounts'),
            api('routes/staff.js', '/api/staff account links', 'manage_accounts'),
            api('routes/employees.js', '/api/employees account links', 'manage_accounts')
        ]
    }),
    action({
        key: 'view_all', label: 'Бачити всі записи', group: 'record_scope',
        defaultRoles: [...BOOKING_OPERATORS, 'accountant', 'art_director', 'marketer'], risk: 'critical',
        backendConsumers: [source('services/bookingVisibility.js', "canUseAction(user, 'view_all')", { enforces: true })]
    }),
    action({
        key: 'view_own', label: 'Бачити свої записи', group: 'record_scope',
        defaultRoles: [], risk: 'high', status: ACTION_STATUS.DEAD, deprecated: true, configurable: false, explicitAllow: false,
        notes: 'Compatibility tombstone. Stored legacy values are ignored and cannot grant access.'
    }),
    action({
        key: 'manage_users', label: 'Керувати користувачами', group: 'accounts',
        defaultRoles: [], risk: 'critical', delegable: false, status: ACTION_STATUS.DEAD, deprecated: true, configurable: false, explicitAllow: false,
        notes: 'Compatibility tombstone. A stored deny remains a deny-alias for manage_accounts; a stored allow never grants it.'
    }),
    action({
        key: 'view_revenue', label: 'Бачити виручку', group: 'finance',
        defaultRoles: [...MANAGER_UP, 'accountant'], risk: 'critical',
        frontendConsumers: [
            source('js/auth.js', "canAccess('view_revenue')", { enforces: true }),
            source('js/app.js', "canAccess('view_revenue')", { enforces: true }),
            source('js/booking.js', "canAccess('view_revenue')", { enforces: true }),
            source('js/profile-page.js', "canAccess('view_revenue')", { enforces: true }),
            source('js/booking-summary-page.js', "canAccess('view_revenue')", { enforces: true }),
            source('js/center-page.js', "canAccess('view_revenue')", { enforces: true }),
            source('js/customers-page.js', "canAccess('view_revenue')", { enforces: true }),
            source('js/dashboard-page.js', "canUseDashboardAction('view_revenue')", { enforces: true }),
            source('js/finance-page.js', "financeCanUsePayrollAction('view_revenue')", { enforces: true }),
            source('js/graduation.js', "canUseGraduationCapability('view_revenue')", { enforces: true }),
            source('js/leads-page.js', "canAccess('view_revenue')", { enforces: true }),
            source('center.html', "canAccess('view_revenue')", { enforces: true }),
            source('js/reports-page.js', "canAccess('view_revenue')", { enforces: true }),
            source('js/warehouse-page.js', "canAccess('view_revenue')", { enforces: true })
        ],
        backendConsumers: [
            source('routes/auth.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/banquets.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/banquet-deposits.js', "requireAction('view_revenue')", { enforces: true }),
            source('routes/board.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/bookings.js', "canUseAction(user, 'view_revenue')", { enforces: true }),
            source('routes/center.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/customers.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/dashboard.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/event-queue.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/graduation.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/hermes.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/history.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/leads.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/loyalty.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/print.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/sales.js', "requireAction('view_revenue')", { enforces: true }),
            source('routes/search.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/tasks.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/subscription.js', "canUseAction(req.user, 'view_revenue')", { enforces: true }),
            source('routes/warehouse.js', "canUseAction(req.user, 'view_revenue')", { enforces: true })
        ],
        apiConsumers: [
            api('routes/banquets.js', '/api/banquets mixed group reads and deposit projections', 'view_revenue'),
            api('routes/banquet-deposits.js', '/api/banquet-deposits read and mutation endpoints', 'view_revenue'),
            api('routes/analytics.js', '/api/analytics revenue endpoints', 'view_revenue'),
            api('routes/backup.js', '/api/backup full artifact exports', 'view_revenue'),
            api('routes/bookings.js', '/api/bookings/:id/banquet-summary.pdf', 'view_revenue'),
            api('routes/center.js', '/api/center financial reads and settings-backed prices', 'view_revenue'),
            api('routes/customers.js', '/api/customers financial analytics and exports', 'view_revenue'),
            api('routes/finance.js', '/api/finance', 'view_revenue'),
            api('routes/graduation.js', '/api/graduation financial mutations and exports', 'view_revenue'),
            api('routes/print.js', '/api/print/jobs revenue-bearing payloads', 'view_revenue'),
            api('routes/sales.js', '/api/sales/booking-upsells', 'view_revenue'),
            api('routes/reports.js', '/api/reports financial reports', 'view_revenue'),
            api('routes/settings.js', '/api/settings/stats/:dateFrom/:dateTo', 'view_revenue'),
            api('routes/stats.js', '/api/stats revenue endpoints', 'view_revenue'),
            api('routes/visits.js', 'PUT /api/visits/zones: travel zones with fees, agency mode only', 'view_revenue'),
            api('routes/visits.js', 'GET /api/visits/booking/:id/overpaid: what a party has paid over its sum, agency mode only', 'view_revenue'),
            api('routes/subscription.js', '/api/subscription/status amount and amount mutation', null, 'Mixed response is shaped with canUseAction before serialization; amount writes use a dedicated pre-service guard.')
        ],
        notes: 'Server guards block financial-only endpoints; mixed booking and dashboard payloads redact financial fields.'
    }),
    action({
        key: 'manage_settings', label: 'Керувати налаштуваннями', group: 'system',
        defaultRoles: ['creator', 'director'], risk: 'critical', delegable: false,
        frontendConsumers: [
            source('js/auth.js', "canAccess('manage_settings')", { enforces: true }),
            source('js/chat-settings-page.js', "resolveCapability(user, 'manage_settings'", { enforces: true }),
            source('js/push-check.js', "resolveCapability(user, 'manage_settings'", { enforces: true }),
            source('js/center-page.js', "canAccess('manage_settings')", { enforces: true }),
            source('js/location-round.js', "canAccess('manage_settings')"),
            source('js/tasks-page.js', "canUseAction('manage_settings')"),
            source('js/demo-page.js', "canAccess('manage_settings')", { enforces: true }),
            source('js/graduation.js', "canUseGraduationCapability('manage_settings')", { enforces: true }),
            source('js/reports-page.js', "canAccess('manage_settings')", { enforces: true }),
            source('js/settings.js', "resolveCapability(window.AppState?.currentUser || null, 'manage_settings'", { enforces: true }),
            source('js/timeline-settings-page.js', "resolveCapability(window.AppState?.currentUser || null, 'manage_settings'", { enforces: true }),
            source('js/timeline-visibility.js', "resolveCapability(window.AppState?.currentUser || null, 'manage_settings'", { enforces: true }),
            source('js/programs-page.js', "canAccess('manage_settings')", { enforces: true })
        ],
        backendConsumers: [
            source('routes/demo.js', "canUseAction(req.user, 'manage_settings')", { enforces: true }),
            source('routes/chat.js', "requireAction('manage_settings')", { enforces: true }),
            source('routes/packages.js', "requireAction('manage_settings')", { enforces: true }),
            source('routes/subscription.js', "requireAction('manage_settings')", { enforces: true }),
            source('routes/settings.js', "requireSettingsManagement = requireAction('manage_settings')", { enforces: true }),
            source('routes/catalogs.js', "requireAction('manage_settings')", { enforces: true }),
            source('routes/omnichannel.js', "manageLeadAssistantSettings = requireAction('manage_settings')", { enforces: true }),
            source('routes/products.js', "requireAction('manage_settings')", { enforces: true }),
            source('routes/location-rounds.js', "requireAction('manage_settings')", { enforces: true }),
            source('routes/loyalty.js', "requireAction('manage_settings')", { enforces: true })
        ],
        apiConsumers: [
            api('routes/loyalty.js', 'PUT /api/loyalty/promos/exact: kopecks in new percentage discounts', 'manage_settings'),
            api('routes/location-rounds.js', '/api/location-rounds rules, QR codes, presence settings and round marks; in the test only for location_round_settings.test_user_id', 'manage_settings'),
            api('routes/backup.js', '/api/backup recovery metadata and restore', 'manage_settings'),
            api('routes/chat-event-cards.js', 'GET /api/chat-cards/rules, PATCH /api/chat-cards/rules/:code', 'manage_settings'),
            api('routes/chat-daily.js', 'GET /api/chat-daily/channel/:channelId/rules, PATCH /api/chat-daily/channel/:channelId/rules/:code', 'manage_settings'),
            api('routes/chat.js', '/api/chat/push/status delivery state and device counts', 'manage_settings'),
            api('routes/center.js', '/api/center settings-backed prices and goals', 'manage_settings'),
            api('routes/demo.js', '/api/demo/toggle', 'manage_settings'),
            api('routes/event-queue.js', '/api/events publishing, queue reads and retry, rules configuration and logs', 'manage_settings'),
            api('routes/graduation.js', '/api/graduation system settings', 'manage_settings'),
            api('routes/page-statuses.js', '/api/page-statuses mutations', 'manage_settings'),
            api('routes/print.js', '/api/print/templates mutations', 'manage_settings'),
            api('routes/reports.js', '/api/reports/workflow-settings', 'manage_settings'),
            api('routes/settings.js', '/api/settings management mutations and sensitive reads', 'manage_settings'),
            api('routes/status.js', '/api/status internal administration', 'manage_settings'),
            api('routes/support.js', '/api/support SLA and retention policies', 'manage_settings'),
            api('routes/packages.js', '/api/packages mutations and feature flag administration', 'manage_settings'),
            api('routes/visits.js', 'PUT /api/visits/zones: travel zones, agency mode only', 'manage_settings'),
            api('routes/subscription.js', '/api/subscription PATCH and internal notes', 'manage_settings'),
            api('routes/catalogs.js', '/api/catalogs/settings/:catalogId mutation', 'manage_settings'),
            api('routes/omnichannel.js', '/api/omni/lead-assistant/settings mutation', 'manage_settings'),
            api('routes/products.js', '/api/products/program-icon-settings read and mutation', 'manage_settings')
        ],
        notes: 'System-setting mutations and sensitive settings reads require this capability; public and user-specific settings remain available.'
    }),
    action({
        key: 'export_data', label: 'Експорт даних', group: 'data',
        defaultRoles: MANAGER_UP, risk: 'critical',
        frontendConsumers: [
            source('js/app.js', "canAccess('export_data')", { enforces: true }),
            source('js/booking-summary-page.js', "canAccess('export_data')", { enforces: true }),
            source('js/customers-page.js', "canAccess('export_data')", { enforces: true }),
            source('js/graduation.js', "canUseGraduationCapability('export_data')", { enforces: true }),
            source('js/reports-page.js', "canAccess('export_data')", { enforces: true }),
            source('js/warehouse-page.js', "canAccess('export_data')", { enforces: true })
        ],
        apiConsumers: [
            api('routes/analytics.js', '/api/analytics/product-sales/export', 'export_data'),
            api('routes/backup.js', '/api/backup full artifact exports', 'export_data'),
            api('routes/bookings.js', '/api/bookings/:id/banquet-summary.pdf', 'export_data'),
            api('routes/customers.js', '/api/customers export endpoints', 'export_data'),
            api('routes/graduation.js', '/api/graduation generated exports', 'export_data'),
            api('routes/procurement.js', '/api/procurement/export-xlsx', 'export_data'),
            api('routes/reports.js', '/api/reports/table/export-*', 'export_data')
        ],
        notes: 'Generic data exports are authorized before their file/query preparation. Access audit AC-12: payroll, finance/act and HR report exports use their domain rights (hr.payroll.export, finance.export, hr.reports.export) instead of this capability.'
    }),
    action({
        key: 'tasks.create', label: 'Створювати задачі', group: 'tasks',
        defaultRoles: [...ADMIN_UP, 'senior_instructor', 'instructor', 'head_chef', 'head_pastry'], risk: 'high',
        backendConsumers: [
            source('routes/tasks.js', "requireTaskRouteCapability('create')", { enforces: true }),
            source('services/taskPolicy.js', "create: 'tasks.create'", { enforces: true })
        ],
        frontendConsumers: [source('js/tasks-page.js', "taskCapabilityAllowed('create'", { enforces: true })],
        apiConsumers: [
            api('routes/tasks.js', 'POST /api/tasks, /api/tasks/operation-pack, task AI commit, and dependency quick-create', null, 'Enforced by requireTaskRouteCapability(create), owned by tasks.create.')
        ],
        notes: 'Canonical owner for the existing task create surface. Default roles intentionally mirror the former requireRole(admin,user) expansion.'
    }),
    action({
        key: 'tasks.bulk', label: 'Масові дії із задачами', group: 'tasks',
        // Owner decision TASK-BULK-01: exactly these roles; object checks still limit which tasks each may change.
        defaultRoles: ['creator', 'admin', 'manager'], explicitAllow: false, risk: 'high',
        backendConsumers: [source('services/taskPolicy.js', "'tasks.bulk'", { enforces: true })],
        frontendConsumers: [source('js/tasks-page.js', 'canBulkManageTasks', { enforces: true })],
        apiConsumers: [
            api('routes/tasks.js', 'POST /api/tasks/bulk with more than one id', null, 'Enforced by taskPolicy.canBulkManageTasks; a single-id request needs no capability.')
        ]
    }),
    action({
        key: 'tasks.delete', label: 'Видаляти задачі', group: 'tasks',
        defaultRoles: MANAGEMENT_UP, risk: 'critical',
        backendConsumers: [
            source('routes/tasks.js', "requireTaskRouteCapability('delete')", { enforces: true }),
            source('services/taskPolicy.js', "delete: 'tasks.delete'", { enforces: true })
        ],
        frontendConsumers: [source('js/tasks-page.js', "taskCapabilityDecision('delete'", { enforces: true })],
        apiConsumers: [
            api('routes/tasks.js', 'DELETE /api/tasks/:id and POST /api/tasks/dedup-cleanup', null, 'Enforced by requireTaskRouteCapability(delete), owned by tasks.delete.'),
            api('routes/task-templates.js', 'PUT and DELETE /api/task-templates/:id for templates of another author', null, 'canManageTemplate lets the author through; everyone else needs tasks.delete.')
        ],
        notes: 'Canonical owner for destructive task actions. Default roles intentionally mirror the former requireRole(admin) expansion.'
    }),
    action({
        key: 'tasks.review', label: 'Оцінювати задачі', group: 'tasks',
        defaultRoles: ADMIN_UP, risk: 'high',
        backendConsumers: [
            source('routes/tasks.js', "requireTaskRouteCapability('review')", { enforces: true }),
            source('services/taskPolicy.js', "review: 'tasks.review'", { enforces: true })
        ],
        frontendConsumers: [
            source('js/profile-my-day.js', 'review: actions.review && detailActions?.review', { enforces: true }),
            source('services/taskDetailContract.js', "taskRouteCapabilityDecision(user, 'review')", { enforces: true })
        ],
        apiConsumers: [
            api('routes/tasks.js', 'POST /api/tasks/:id/review', null, 'Enforced by requireTaskRouteCapability(review), owned by tasks.review.')
        ],
        notes: 'Canonical owner for task review controls. Default roles intentionally mirror the former review route role expansion.'
    }),
    action({
        key: 'manage_staff', label: 'Керувати персоналом', group: 'hr',
        defaultRoles: [], risk: 'critical', status: ACTION_STATUS.DEAD, deprecated: true, configurable: false, explicitAllow: false,
        notes: 'Compatibility-only legacy key. Stored allow/deny values are interpreted by the granular capabilities that replaced its former consumers.'
    }),
    action({
        key: 'hermes.staff.manage', label: 'Hermes: керування персоналом', group: 'hermes', defaultRoles: [...MANAGER_UP, 'hr', 'admin'], legacyKeys: ['manage_staff'], risk: 'critical',
        backendConsumers: [
            source('routes/hermes-schedule.js', "canUseAction(req.user, 'hermes.staff.manage')", { enforces: true }),
            source('services/hermesStaffAccountOnboarding.js', "canUseAction(actor, 'hermes.staff.manage')", { enforces: true })
        ],
        apiConsumers: [api('routes/hermes-schedule.js', 'POST /api/hermes/staff', null, 'Enforced by canUseAction granular capability'), api('routes/hermes.js', 'Hermes staff/account onboarding', null, 'Enforced by canUseAction granular capability')]
    }),
    action({
        key: 'hermes.attendance.manage', label: 'Hermes: імпорт відвідуваності', group: 'hermes', defaultRoles: [...MANAGER_UP, 'hr', 'admin'], legacyKeys: ['manage_staff'], risk: 'critical',
        backendConsumers: [source('routes/hermes-schedule.js', "canUseAction(req.user, 'hermes.attendance.manage')", { enforces: true })],
        apiConsumers: [api('routes/hermes-schedule.js', '/api/hermes/attendance preview and apply', null, 'Enforced by canUseAction granular capability')]
    }),
    action({
        key: 'hermes.schedule.manage', label: 'Hermes: керування графіком', group: 'hermes', defaultRoles: [...MANAGER_UP, 'hr', 'admin'], legacyKeys: ['manage_staff'], risk: 'critical',
        backendConsumers: [source('routes/hermes-schedule.js', "canUseAction(req.user, 'hermes.schedule.manage')", { enforces: true })],
        apiConsumers: [api('routes/hermes-schedule.js', '/api/hermes/staff-schedule preview and apply', null, 'Enforced by canUseAction granular capability')]
    }),
    action({
        key: 'training.manage', label: 'Навчання: керування професійними чеклістами', group: 'training', defaultRoles: [...MANAGER_UP, 'hr', 'admin'], legacyKeys: ['manage_staff'], risk: 'critical',
        backendConsumers: [source('routes/training.js', "canUseAction(req.user, 'training.manage')", { enforces: true })],
        frontendConsumers: [source('js/training-page.js', "canUseAction('training.manage')", { enforces: true })],
        apiConsumers: [api('routes/training.js', 'seeded profession checklist progress', null, 'Enforced by canUseAction granular capability')]
    }),
    action({
        key: 'approve_payroll_installment', label: 'Погоджувати виплату', group: 'payroll',
        // AC-14 C (owner decision 2026-12-12): vice_director and hr approve installments again.
        defaultRoles: PAYROLL_VIEW_ROLES, risk: 'critical',
        frontendConsumers: [source('js/hr-page.js', "hrCanUsePayrollAction('approve_payroll_installment')", { enforces: true }), source('js/finance-page.js', "financeCanUsePayrollAction('approve_payroll_installment')", { enforces: true })],
        apiConsumers: [api('routes/hr.js', '/api/hr payroll approval', 'approve_payroll_installment'), api('routes/payroll.js', '/api/payroll installments approval', 'approve_payroll_installment')]
    }),
    action({
        key: 'confirm_payroll_payment', label: 'Підтверджувати виплату', group: 'payroll',
        // AC-14 C (owner decision 2026-12-12): vice_director and hr confirm payments again.
        defaultRoles: PAYROLL_VIEW_ROLES, risk: 'critical',
        frontendConsumers: [source('js/hr-page.js', "hrCanUsePayrollAction('confirm_payroll_payment')", { enforces: true }), source('js/finance-page.js', "financeCanUsePayrollAction('confirm_payroll_payment')", { enforces: true })],
        apiConsumers: [api('routes/payroll.js', '/api/payroll payment confirmation', 'confirm_payroll_payment')]
    }),
    action({
        key: 'reverse_payroll_payment', label: 'Сторнувати виплату', group: 'payroll',
        defaultRoles: PAYROLL_REVERSE_CLOSE_ROLES, risk: 'critical',
        frontendConsumers: [source('js/hr-page.js', "hrCanUsePayrollAction('reverse_payroll_payment')", { enforces: true }), source('js/finance-page.js', "financeCanUsePayrollAction('reverse_payroll_payment')", { enforces: true })],
        apiConsumers: [api('routes/hr.js', '/api/hr payroll reversal', 'reverse_payroll_payment'), api('routes/payroll.js', '/api/payroll payment reversal', 'reverse_payroll_payment')]
    }),
    action({
        key: 'close_payroll_period', label: 'Закривати зарплатний період', group: 'payroll',
        defaultRoles: PAYROLL_REVERSE_CLOSE_ROLES, risk: 'critical',
        frontendConsumers: [source('js/hr-page.js', "hrCanUsePayrollAction('close_payroll_period')", { enforces: true })],
        apiConsumers: [api('routes/hr.js', '/api/hr payroll period close', 'close_payroll_period'), api('routes/payroll.js', '/api/payroll period close', 'close_payroll_period')]
    }),
    action({
        key: 'manage_payroll_rules', label: 'Керувати правилами зарплати', group: 'payroll',
        defaultRoles: PAYROLL_RULE_ROLES, risk: 'critical',
        frontendConsumers: [source('js/finance-page.js', "financeCanUsePayrollAction('manage_payroll_rules')", { enforces: true })],
        apiConsumers: [api('routes/hr.js', '/api/hr payroll rules', 'manage_payroll_rules'), api('routes/payroll.js', '/api/payroll schemes', 'manage_payroll_rules')]
    }),

    // Access audit 2026-12-11 (docs/audits/access-2026-12-11/STREAMS.md).
    // S3 (registry stream) owns everything outside the access-fix blocks below.
    action({
        key: 'hr.payroll.export', label: 'Експорт зарплатних даних', group: 'payroll',
        defaultRoles: PAYROLL_VIEW_ROLES, legacyKeys: ['export_data'], risk: 'critical',
        dependsOn: ['hr.payroll.view'],
        frontendConsumers: [
            source('js/finance-page.js', "financeCanUsePayrollAction('hr.payroll.export')", { enforces: true }),
            source('js/reports-page.js', "canAccess('hr.payroll.export')", { enforces: true })
        ],
        backendConsumers: [
            source('routes/payroll.js', "requireAction('hr.payroll.export')", { enforces: true }),
            source('services/parkHrPayrollAccess.js', "'hr.payroll.export'", { enforces: true })
        ],
        apiConsumers: [api('routes/payroll.js', '/api/payroll/export and /export-xlsx', 'hr.payroll.export')],
        notes: 'AC-12. Replaces the global export_data gate for payroll exports. A stored export_data allow or deny still applies.'
    }),
    action({
        key: 'finance.export', label: 'Експорт фінансів і актів', group: 'finance',
        defaultRoles: FINANCE_ANALYTICS_ACCESS, legacyKeys: ['export_data'], risk: 'critical',
        frontendConsumers: [source('js/finance-page.js', "financeCanUsePayrollAction('finance.export')", { enforces: true })],
        backendConsumers: [source('routes/finance.js', "requireAction('finance.export')", { enforces: true })],
        apiConsumers: [api('routes/finance.js', '/api/finance/export, /export-xlsx, and /act/:bookingId', 'finance.export')],
        notes: 'AC-12. Replaces the global export_data gate for finance and act exports. A stored export_data allow or deny still applies.'
    }),
    action({
        key: 'finance.deposits.review', label: 'Бухгалтерська перевірка депозитів банкетів', group: 'finance',
        defaultRoles: ['creator', 'director', 'accountant'], risk: 'critical',
        dependsOn: ['view_revenue'],
        backendConsumers: [source('routes/banquet-deposits.js', "requireAction('finance.deposits.review')", { enforces: true })],
        apiConsumers: [api('routes/banquet-deposits.js', 'POST /api/banquet-deposits/:id/review-start and PATCH /:id/accounting', 'finance.deposits.review')],
        notes: 'AC-22. Default roles mirror the former ACCOUNTING_REVIEW_ROLES list; view_revenue is still required.'
    }),
    action({
        key: 'finance.deposits.confirm', label: 'Підтвердження і зміна депозитів банкетів', group: 'finance',
        defaultRoles: ['creator', 'director', 'accountant'], risk: 'critical',
        dependsOn: ['view_revenue'],
        backendConsumers: [source('routes/banquet-deposits.js', "requireAction('finance.deposits.confirm')", { enforces: true })],
        apiConsumers: [api('routes/banquet-deposits.js', 'POST /api/banquet-deposits/:id/confirm and PATCH /:id', 'finance.deposits.confirm')],
        notes: 'AC-22. Default roles mirror the former CONFIRM_ROLES list plus creator (requireRole always admitted creator); view_revenue is still required.'
    }),

    // Stream-owned blocks. A stream edits only its own block: it adds extra
    // actions there and turns its reserved keys into enforced ones (status
    // active, configurable, explicitAllow, real consumers) when its guard lands.
    // A reserved key resolves normally from role presets, but cannot be
    // granted per user and has no server consumer yet.
    // access-fix:S1 — begin
    action({
        key: 'hr.schedule.export', label: 'Експорт графіка персоналу', group: 'hr',
        defaultRoles: [...MANAGEMENT_UP, 'hr', 'admin'], legacyKeys: ['export_data'], risk: 'high',
        dependsOn: ['hr.schedule.view'], accessFixStream: 'S1',
        frontendConsumers: [source('js/staff-page.js', "canUseStaffCapability('hr.schedule.export')", { enforces: true })],
        backendConsumers: [
            source('routes/staff.js', "requireAction('hr.schedule.export')", { enforces: true }),
            source('services/staffScheduleScope.js', "'hr.schedule.export'", { enforces: true }),
            source('services/parkStaffScheduleAccess.js', "'hr.schedule.export'", { enforces: true })
        ],
        apiConsumers: [api('routes/staff.js', '/api/staff/schedule/export-xlsx', 'hr.schedule.export')],
        notes: 'AC-08. Replaces business scope + export_data for the schedule workbook; exports only the schedule the user can see. A stored export_data allow or deny still applies. Default roles mirror hr.schedule.scope.business.'
    }),
    action({
        key: 'hr.schedule.scope.profession', label: 'Керування графіком своєї професії', group: 'hr',
        defaultRoles: ['art_director', 'senior_instructor', 'head_chef'], risk: 'high',
        dependsOn: ['hr.schedule.manage'], accessFixStream: 'S1',
        backendConsumers: [source('services/staffScheduleScope.js', "'hr.schedule.scope.profession'", { enforces: true })],
        apiConsumers: [api('routes/staff.js', '/api/staff schedule mutations', null, 'Does not grant schedule writes without hr.schedule.manage. Professions come from the Park responsibility map of the account profiles.')],
        notes: 'AC-03/AC-04. Scope right: HR data only says who belongs to the profession; the right comes from the registry.'
    }),
    // access-fix:S1 — end
    // access-fix:S2 — begin
    action({
        key: 'payroll.adjustments.approve', label: 'Затвердження зарплатних коригувань', group: 'payroll',
        defaultRoles: ['creator', 'director', 'vice_director'], risk: 'critical',
        ...reserved('S2'),
        notes: 'AC-13. Approve or reject salary adjustments. Default roles mirror the former requireRole list in routes/hr.js.'
    }),
    action({
        key: 'payroll.depremium.approvers.manage', label: 'Вибір, хто погоджує депреміювання й кому йдуть повідомлення', group: 'payroll',
        defaultRoles: ['creator'], risk: 'critical', delegable: false,
        backendConsumers: [source('routes/hr.js', "canUseAction(req.user, 'payroll.depremium.approvers.manage')", { enforces: true })],
        notes: 'Owner only. A current approver may also change the list (services/depremium.js); editing payroll rules is not enough.'
    }),
    action({
        key: 'hr.discipline.view', label: 'Перегляд дисциплінарного журналу', group: 'hr',
        defaultRoles: ['creator', 'director', 'vice_director', 'hr'], risk: 'high',
        ...reserved('S2'),
        notes: 'AC-13. Default roles mirror the former requireRole list in routes/hr.js.'
    }),
    action({
        key: 'hr.staff.blacklist.view', label: 'Перегляд чорного списку персоналу', group: 'hr',
        defaultRoles: ['creator', 'director', 'vice_director', 'hr', 'security'], risk: 'high',
        dependsOn: ['hr.staff.view'],
        ...reserved('S2'),
        notes: 'AC-25. Server-side filtering of the blacklist bucket. Default roles mirror the sidebar bucket visibility.'
    }),
    // access-fix:S2 — end
    // access-fix:S4 — begin
    action({
        key: 'audit.action_log.view', label: 'Перегляд журналу дій інших людей', group: 'system',
        defaultRoles: ['creator', 'director', 'admin'], risk: 'high',
        accessFixStream: 'S4',
        backendConsumers: [source('routes/auth.js', "canUseAction(req.user, 'audit.action_log.view')", { enforces: true })],
        apiConsumers: [api('routes/auth.js', '/api/auth/action-log', null,
            'Own log stays open to every account; ?user= for another person needs this right.')],
        notes: 'AC-38. Replaces the former admin-only role check.'
    }),
    action({
        key: 'hr.schedule.supervise', label: 'Нагляд за заповненням графіка', group: 'hr',
        defaultRoles: [], risk: 'high',
        accessFixStream: 'S4',
        backendConsumers: [
            source('routes/tasks.js', "canUseAction(req.user, 'hr.schedule.supervise')", { enforces: true }),
            source('db/migrations/468_park_schedule_supervise_right.sql', 'park_schedule_task_supervisors', { enforces: true,
                notes: 'SQL reads the membership action_allowlist; valid because the right has no default roles.' }),
            source('routes/schedule-unlock.js', "requireAction('hr.schedule.supervise')", { enforces: true }),
            source('services/scheduleUnlockRequests.js', 'loadScheduleUnlockApproverCandidates', { enforces: true,
                notes: 'Same membership allowlist lookup as migration 468; picks who is asked to reopen past schedule days.' })
        ],
        apiConsumers: [api('routes/tasks.js', '/api/tasks/:id', null,
            'Park schedule deadline tasks are visible to supervisors and list them as scheduleSupervisors.'),
        api('routes/schedule-unlock.js', '/api/schedule-unlock/requests/:id/decision', 'hr.schedule.supervise',
            'Decides a «Відкрити період» request; only an approver who got the task may decide (Г21).')],
        notes: 'AC-18. Granted per user (Park membership) instead of named people in migration 454. Keep defaultRoles empty unless the SQL lookup learns role presets.'
    }),
    // access-fix:S4 — end
    // access-fix:S5 — begin
    action({
        key: 'chat.channels.manage', label: 'Керування учасниками будь-якого каналу чату', group: 'chat',
        defaultRoles: ['creator', 'director', 'admin'], risk: 'high',
        accessFixStream: 'S5',
        backendConsumers: [
            source('routes/chat.js', 'function canManageAllChatChannels', { enforces: true }),
            source('routes/event-guest-chat.js', "router.use(requireAction('chat.channels.manage'))", { enforces: true })
        ],
        frontendConsumers: [
            source('js/chat-page.js', '_currentChannel.canManage === true', { enforces: true }),
            source('js/chat-guests.js', "canAccess('chat.channels.manage')", { enforces: true })
        ],
        apiConsumers: [
            api('routes/chat.js', 'POST /api/chat/channels', null, 'Enforced by canManageAllChatChannels: only management creates an ordinary channel.'),
            api('routes/chat.js', 'POST/DELETE /api/chat/channels/:id/members, PATCH/DELETE /api/chat/channels/:id', null, 'Enforced by canManageChatChannel; the channel creator also manages own channel, self-leave and the guardian invite stay open to members.'),
            api('routes/chat.js', 'POST /api/chat/room-channels/init', null, 'Enforced by canManageAllChatChannels.'),
            api('routes/event-guest-chat.js', '/api/event-guest-chat/:channelId/*', 'chat.channels.manage', 'ACCESS-2026-12-26-chat-guests. Invites, confirms and revokes event guests and reads the guest chat; also needs access to that event chat. Creating the channel is not enough.')
        ],
        notes: 'AC-19. The channel owner (chat_channels.created_by) may manage their own channel without this right. Creating an ordinary channel also needs this right.'
    }),
    action({
        key: 'chat.messages.moderate', label: 'Модерація чужих повідомлень у чаті', group: 'chat',
        defaultRoles: ['creator', 'director', 'admin'], risk: 'high',
        accessFixStream: 'S5',
        backendConsumers: [source('routes/chat.js', 'function canModerateChatMessages', { enforces: true })],
        frontendConsumers: [source('js/chat-page.js', "canAccess('chat.messages.moderate')", { enforces: true })],
        apiConsumers: [api('routes/chat.js', "DELETE /api/chat/messages/:id and /photos/:name (others' messages), PATCH /api/chat/messages/:id/important, announce-channel posts", null, 'Enforced by canModerateChatMessages.')],
        notes: 'AC-20. Announce-channel posting is the separate chat.announcements.post right.'
    }),
    action({
        key: 'chat.announcements.post', label: 'Писати в канали оголошень чату', group: 'chat',
        defaultRoles: ['creator', 'director', 'admin', 'senior_manager'], risk: 'high',
        accessFixStream: 'S5',
        backendConsumers: [source('services/chatAnnounceAccess.js', 'function canPostChatAnnouncements', { enforces: true })],
        apiConsumers: [api('routes/chat.js', 'POST /api/chat/channels/:id/messages, /upload, /album-photos, /albums, /schedule, /ephemeral and /poll, POST /api/chat/messages/:id/forward and /thread in announce channels', null, 'Enforced by canPostChatAnnouncements, again when a scheduled message is delivered; holders of chat.messages.moderate may also post.')],
        notes: 'AC-20/AC-37. Replaces the senior_manager role literal; defaults keep who could post before (moderation holders plus senior_manager).'
    }),
    action({
        key: 'chat.mentions.urgent', label: 'Термінові згадки в чаті', group: 'chat',
        defaultRoles: ['creator', 'director', 'admin', 'senior_manager'], risk: 'high',
        accessFixStream: 'S5',
        backendConsumers: [source('services/chatUrgentMentionAccess.js', 'function keepUrgentMention', { enforces: true })],
        frontendConsumers: [source('js/chat-page.js', "canAccess('chat.mentions.urgent')", { enforces: true })],
        apiConsumers: [api('routes/chat.js', 'POST /api/chat/channels/:id/messages', null, 'Enforced by keepUrgentMention: without the right the message is stored as an ordinary one.')],
        notes: 'ACCESS-2026-12-26-urgent-mentions. An urgent mention repeats the push and then writes to Telegram; an ordinary one is a single push.'
    }),
    action({
        key: 'chat.summary.generate', label: 'Резюме чату', group: 'chat',
        defaultRoles: ['creator', 'director'], risk: 'high',
        accessFixStream: 'S5',
        backendConsumers: [source('routes/summary.js', "requireAction('chat.summary.generate')", { enforces: true })],
        frontendConsumers: [source('js/chat-page.js', "canAccess('chat.summary.generate')", { enforces: true })],
        apiConsumers: [api('routes/summary.js', '/api/summary', 'chat.summary.generate')],
        notes: 'Covers only chats the user is a member of. Every new summary is a paid AI request, so the trial default is creator and director.'
    }),
    ...[
        ['place', 'дата, час і кімната', [...MANAGER_UP, 'admin', 'art_director', 'accountant', 'reception', 'animator', 'waiter', 'cook', 'head_chef', 'cleaning'], 'medium'],
        ['program', 'програма, аніматор, дитина й кількість дітей', [...MANAGER_UP, 'admin', 'art_director', 'accountant', 'reception', 'animator', 'waiter'], 'high'],
        ['menu', 'меню', [...MANAGER_UP, 'admin', 'art_director', 'accountant', 'waiter', 'cook', 'head_chef'], 'medium'],
        ['sum', 'сума', [...MANAGER_UP, 'admin', 'art_director', 'accountant', 'waiter'], 'high'],
        ['contacts', 'клієнт і телефон', [...MANAGER_UP, 'admin', 'art_director'], 'high']
    ].map(([group, fields, defaultRoles, risk]) => action({
        key: `chat.event_card.${group}`, label: `Картка свята в чаті: ${fields}`, group: 'chat',
        defaultRoles, risk, accessFixStream: 'S5',
        backendConsumers: [source('services/chatCards/access.js', `${group}: 'chat.event_card.${group}'`, { enforces: true })],
        apiConsumers: [api('routes/chat-event-cards.js', 'GET /api/chat-cards, /channel/:channelId', null, 'Fields without the right are absent from the response.')],
        notes: 'ACCESS-2026-12-28-chat-event-card. Which events: canOpenEventCard (assigned, on shift that day, or may read the booking).'
    })),
    action({
        key: 'chat.event_card.follow_all', label: 'Картка свята в чаті: зміни всіх свят без чату, також поза зміною', group: 'chat',
        defaultRoles: ['creator'], risk: 'medium', accessFixStream: 'S5',
        backendConsumers: [source('services/chatCards/access.js', "'chat.event_card.follow_all'", { enforces: true })],
        apiConsumers: [api('routes/chat-event-cards.js', 'GET /api/chat-cards', null, 'The card is in the general chat of this person; its fields follow the other rights.')],
        notes: 'ACCESS-2026-12-28-chat-event-card. Adds a message, never a field and never «Бачив».'
    }),
    action({
        key: 'chat.event_feedback.view', label: 'Відповіді команди після свята', group: 'chat',
        defaultRoles: [...MANAGER_UP, 'admin', 'art_director'], risk: 'high', accessFixStream: 'S5',
        backendConsumers: [source('services/chatCards/eventFeedback.js', "'chat.event_feedback.view'", { enforces: true })],
        apiConsumers: [api('routes/chat-event-cards.js', 'GET /api/chat-cards/feedback', null, 'The list is empty without the right.')],
        notes: 'ACCESS-2026-12-29-event-feedback. Only bookings this person may see. Everybody reads their own answer on their card.'
    }),
    // access-fix:S5 — end
    // access-fix:S6a — begin
    // Server guards (AC-21, AC-22 API side, AC-24). Defaults keep today's effective
    // access unless the S6a stream report lists the change.
    action({
        key: 'products.manage', accessFixStream: 'S6a', label: 'Керувати продуктами і техкартами', group: 'product',
        defaultRoles: [...MANAGER_UP, 'admin', 'art_director'], risk: 'high',
        apiConsumers: [api('routes/products.js', '/api/products mutations, AI drafts, menu images, tech cards', 'products.manage')]
    }),
    action({
        key: 'promos.manage', label: 'Створювати й змінювати промокоди', group: 'finance',
        defaultRoles: MANAGEMENT_UP, risk: 'high', dependsOn: ['view_revenue','promos.report'],
        backendConsumers: [source('routes/loyalty.js', "requireAction('promos.manage')", { enforces: true })],
        apiConsumers: [api('routes/loyalty.js', '/api/loyalty/discounts mutations', 'promos.manage')]
    }),
    action({
        key: 'promos.report', label: 'Бачити промокоди, звіт та журнал', group: 'finance',
        defaultRoles: [...MANAGEMENT_UP, 'accountant'], risk: 'high', dependsOn: ['view_revenue'],
        backendConsumers: [source('routes/loyalty.js', "requireAction('promos.report')", { enforces: true })],
        apiConsumers: [api('routes/loyalty.js', '/api/loyalty/promos report', 'promos.report')]
    }),
    action({
        key: 'promos.apply', label: 'Застосовувати промокоди в замовленні', group: 'finance',
        defaultRoles: [...MANAGER_UP, 'admin', 'reception', 'art_director'], risk: 'high',
        backendConsumers: [source('routes/loyalty.js', "requireAction('promos.apply')", { enforces: true })],
        apiConsumers: [api('routes/loyalty.js', '/api/loyalty/promos/quote', 'promos.apply')]
    }),
    action({
        key: 'center.prices.manage', accessFixStream: 'S6a', label: 'Редагувати ціни центру', group: 'product',
        defaultRoles: MANAGER_UP, risk: 'high', dependsOn: ['view_revenue'],
        apiConsumers: [api('routes/center.js', '/api/center/prices writes', 'center.prices.manage')]
    }),
    action({
        key: 'certificates.manage', accessFixStream: 'S6a', label: 'Змінювати статус, редагувати і видаляти сертифікати', group: 'product',
        // Animators issue certificates but do not manage their lifecycle.
        defaultRoles: [...MANAGER_UP, 'admin'], risk: 'high',
        apiConsumers: [api('routes/certificates.js', '/api/certificates/:id status, edit, delete, send image', 'certificates.manage')]
    }),
    action({
        key: 'timeline.resources.manage', accessFixStream: 'S6a', label: 'Додавати ресурси (лінії) на таймлайн', group: 'bookings',
        defaultRoles: BOOKING_OPERATORS, risk: 'high',
        backendConsumers: [source('routes/timeline-resources.js', "canUseAction(req.user, 'timeline.resources.manage')", { enforces: true })],
        apiConsumers: [api('routes/timeline-resources.js', 'POST /api/timeline-resources/resources', null, 'Also requires timeline context access and create_booking.')]
    }),
    action({
        key: 'graduation.analytics.view', accessFixStream: 'S6a', label: 'Аналітика випускних', group: 'product',
        defaultRoles: ['creator', 'director'], risk: 'high',
        apiConsumers: [api('routes/graduation.js', 'GET /api/graduation/analytics', 'graduation.analytics.view')]
    }),
    action({
        key: 'customers.manage', accessFixStream: 'S6a', label: 'Обʼєднувати, розсилати, архівувати й відновлювати клієнтів', group: 'sales',
        defaultRoles: MANAGER_UP, risk: 'high',
        apiConsumers: [api('routes/customers.js', '/api/customers merge, bulk message, archive (DELETE) and restore', 'customers.manage')]
    }),
    action({
        key: 'customers.children.review', accessFixStream: 'S6a', label: 'Перевірка даних дітей клієнтів', group: 'sales',
        defaultRoles: [...MANAGER_UP, 'admin'], risk: 'high',
        apiConsumers: [api('routes/customers.js', '/api/customers/children-review', 'customers.children.review')]
    }),
    action({
        key: 'leads.manage', accessFixStream: 'S6a', label: 'Архівувати й відновлювати ліди, звʼязувати їх з клієнтом', group: 'sales',
        defaultRoles: MANAGER_UP, risk: 'high',
        apiConsumers: [api('routes/leads.js', '/api/leads archive (DELETE), restore and link-customer', 'leads.manage')]
    }),
    action({
        key: 'guardian.moderation.manage', accessFixStream: 'S6a', label: 'Модерація Guardian: правила, дії, аналітика', group: 'system',
        defaultRoles: ['creator', 'director', 'admin'], risk: 'critical',
        backendConsumers: [source('routes/guardian.js', "canUseAction(req.user, 'guardian.moderation.manage')", { enforces: true })]
    }),
    action({
        key: 'guardian.emergency', accessFixStream: 'S6a', label: 'Аварійна зупинка Guardian', group: 'system',
        defaultRoles: ['creator'], risk: 'critical', delegable: false,
        backendConsumers: [source('routes/guardian.js', "canUseAction(req.user, 'guardian.emergency')", { enforces: true })],
        notes: 'AC-37. Platform-owner kill switch; replaces the creator role literal. Non-delegable, so only the creator preset holds it.'
    }),
    action({
        key: 'kitchen.queue.reschedule', accessFixStream: 'S6a', label: 'Змінювати час видачі в черзі кухні', group: 'today',
        defaultRoles: ['manager'], risk: 'medium',
        backendConsumers: [source('services/kitchenQueue.js', "'kitchen.queue.reschedule'", { enforces: true })]
    }),
    action({
        key: 'kitchen.queue.mark_ready', accessFixStream: 'S6a', label: 'Позначати, що кухня готова', group: 'today',
        defaultRoles: ['creator', 'manager', 'cook', 'head_chef'], risk: 'medium',
        backendConsumers: [source('services/chatCards/kitchenReady.js', "'kitchen.queue.mark_ready'", { enforces: true })],
        apiConsumers: [
            api('routes/kitchen-queue.js', 'PUT /api/kitchen-queue/ready', null, 'Enforced by setServingReady.'),
            api('routes/chat-event-cards.js', 'PUT /api/chat-cards/:cardId/ready, /channel/:channelId/ready', null, 'Enforced by setServingReady.')
        ],
        notes: 'ACCESS-2026-12-28-chat-event-card. Defaults equal the page /kitchen-queue.'
    }),
    ...dashboardWidgetActions([
        ['personal_tasker', 'Віджет дашборду: особистий таскер', ['creator']],
        ['bookings_today', 'Віджет дашборду: бронювання сьогодні', ['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'accountant', 'art_director', 'marketer', 'it_specialist', 'hr', 'admin', 'senior_instructor', 'instructor', 'head_chef', 'head_pastry', 'animator', 'reception']],
        ['operations_overview', 'Віджети дашборду: огляд операцій (статистика, ризики, каталоги, тиждень)', ADMIN_UP],
        ['exceptions', 'Віджет дашборду: винятки', [...ADMIN_UP, 'reception']],
        ['team_online', 'Віджет дашборду: команда онлайн', [...MANAGER_UP, 'hr', 'it_specialist']],
        ['team_overview', 'Віджети дашборду: задачі команди, здоровʼя задач, акаунти', MANAGER_UP],
        ['staff_today', 'Віджет дашборду: персонал сьогодні', [...MANAGER_UP, 'hr']],
        ['currency', 'Віджет дашборду: курси валют', [...MANAGER_UP, 'accountant']],
        ['finance_today', 'Віджет дашборду: фінанси сьогодні', [...MANAGEMENT_UP, 'accountant']],
        ['reports_today', 'Віджет дашборду: звіти сьогодні', MANAGEMENT_UP],
        ['director_pnl', 'Віджет дашборду: P&L директора', ['creator', 'director']],
        ['content_pipeline', 'Віджет дашборду: контент-конвеєр', [...MANAGER_UP, 'art_director', 'accountant']],
        ['operations', 'Віджет дашборду: операції віце-директора', ['creator', 'director', 'vice_director']]
    ]),
    // access-fix:S6a — end
    // access-fix:S7 — begin
    // access-fix:S7 — end
    // access-fix:dashboard — begin (dashboard audit 2026-12-11, П-5 = C; stream «announcements»)
    action({
        key: 'team.announcements.publish', label: 'Публікувати оголошення для команди', group: 'team',
        defaultRoles: ['creator', 'hr'], risk: 'medium', accessFixStream: 'dashboard',
        frontendConsumers: [source('js/team-announcements.js', "'team.announcements.publish'")],
        backendConsumers: [
            source('routes/team-announcements.js', "requireAction('team.announcements.publish')", { enforces: true }),
            source('services/chatCards/personal.js', 'announcements.PUBLISH_ACTION')
        ],
        apiConsumers: [
            api('routes/team-announcements.js', 'POST /api/team-announcements and POST /:id/archive, /:id/send, /:id/remind', 'team.announcements.publish'),
            api('routes/team-announcements.js', 'GET /api/team-announcements', null, 'Read: live posts for the reader roles in the active business; ?manage=1 needs this action.')
        ],
        notes: 'П-5 = C: owner and HR publish by default (Q-D decided by the coordinator for the owner: creator + hr only). Read needs no action: audience roles + active business. ?manage=1 also names who has not pressed «Ознайомився» (ACCESS-2026-12-29-crm-personal-chat).'
    }),
    // access-fix:dashboard — end
    // access-fix:agents — begin (docs/access-decisions/ACCESS-2026-12-30-ai-agents.md)
    action({
        key: 'agents.use', accessFixStream: 'agents', label: 'AI-агенти: мати своїх і доручати їм роботу', group: 'tasks',
        defaultRoles: ALL_STAFF, risk: 'medium',
        frontendConsumers: [source('js/agent-delegate.js', "'agents.use'")],
        backendConsumers: [source('services/agentWork/settings.js', "'agents.use'", { enforces: true })],
        apiConsumers: [api('routes/agent-work.js', '/api/agent-work/v1', 'agents.use', 'Only while AI agents are on in this business.')],
        notes: 'An agent never does more than its owner, the person who gave the work and its own list of actions all allow.'
    }),
    action({
        key: 'agents.manage_team', accessFixStream: 'agents', label: 'AI-агенти: бачити агентів команди, спиняти й передавати', group: 'team',
        defaultRoles: ['creator', 'director'], risk: 'high',
        frontendConsumers: [source('js/agents-page.js', "'agents.manage_team'")],
        backendConsumers: [source('services/agentWork/agents.js', "'agents.manage_team'", { enforces: true })],
        apiConsumers: [api('routes/agent-work.js', 'PATCH /api/agent-work/v1/agents/:id and POST /agents/:id/status for agents of other people', null)],
        notes: 'Also receives the unfinished work of an agent whose owner has left. Does not open tasks this person may not see.'
    }),
    action({
        key: 'agents.approve_critical', accessFixStream: 'agents', label: 'AI-агенти: погоджувати критичні дії', group: 'system',
        defaultRoles: ['creator', 'director'], risk: 'critical', configurable: false, explicitAllow: false,
        backendConsumers: [source('services/agentWork/approvals.js', "'agents.approve_critical'", { enforces: true })],
        apiConsumers: [api('routes/agent-work.js', 'POST /api/agent-work/v1/approvals/:id/decision', null)],
        notes: 'Money, refunds, permissions, deletion and messages to the outside. Checked again when the action is done.'
    }),
    action({
        key: 'agents.settings.manage', accessFixStream: 'agents', label: 'AI-агенти: вмикати розділ і читати журнал безпеки', group: 'system',
        defaultRoles: ['creator', 'director'], risk: 'critical', configurable: false, explicitAllow: false,
        frontendConsumers: [source('js/agents-page.js', "'agents.settings.manage'")],
        backendConsumers: [source('services/agentWork/settings.js', "'agents.settings.manage'", { enforces: true })],
        apiConsumers: [api('routes/agent-work.js', 'PUT /api/agent-work/v1/settings, GET /audit and GET /safety', 'agents.settings.manage')]
    }),
    // access-fix:agents — end
    // access-fix:legacy-roles — begin (AC-21/AC-37 follow-up, 2026-12-16)
    // Former requireRole()/requireMinRole() gates. Each default role set is the
    // exact set the old gate admitted, including the LEGACY_ROLE_MAP expansion
    // ('admin' -> every admin-level role, 'manager' -> manager and above,
    // 'user' -> admin-level roles plus instructors) and the creator bypass.
    ...legacyRoleActions([
        ['notes.use', 'Нотатки і протоколи зустрічей', 'tasks', ALL_STAFF, 'medium', [['routes/notes.js', '/api/notes']]],
        ['gamification.play', 'Гра, квести, квіз, кімната, магазин, гаманець і досягнення', 'today', ALL_STAFF, 'medium',
            [['routes/achievements.js', '/api/achievements read and check'], ['routes/minigame.js', '/api/minigame play'],
                ['routes/quests.js', '/api/quests'], ['routes/quiz.js', '/api/quiz play'], ['routes/room.js', '/api/room'],
                ['routes/shop.js', '/api/shop'], ['routes/streaks.js', '/api/streaks'], ['routes/wallet.js', '/api/wallet']]],
        ['chat.access', 'Командний чат (API)', 'chat', ALL_STAFF, 'medium', [['routes/chat.js', '/api/chat']]],
        ['gamification.manage', 'Керувати гейміфікацією: нагороди, штрафи, квіз-питання, перерахунки', 'team', ADMIN_UP, 'high',
            [['routes/gamification.js', '/api/gamification awards, penalties, redemptions, recalculation'],
                ['routes/achievements.js', 'POST /api/achievements/award'], ['routes/minigame.js', 'POST /api/minigame/reset'],
                ['routes/quiz.js', '/api/quiz/questions']]],
        ['catalogs.manage', 'Керувати каталогами: позиції, сторінки, обкладинки, AI-зображення, публікація', 'product', ADMIN_UP, 'high',
            [['routes/catalogs.js', '/api/catalogs']]],
        ['demo.manage', 'Керувати демо-режимом: сценарії, сесії, перемикач', 'system', ADMIN_UP, 'high',
            [['routes/demo.js', '/api/demo scenarios, sessions, toggle']]],
        ['sound.access', 'Звук і музика: доступ до API', 'product', [...MANAGER_UP, 'art_director', 'admin'], 'medium',
            [['routes/music.js', '/api/music (accountant reads via the /sound page)']]],
        ['sound.manage', 'Звук і музика: генерувати TTS і музику, видаляти записи', 'product', ADMIN_UP, 'high',
            [['routes/music.js', '/api/music generate and delete']]],
        ['tasks.ai_tools.use', 'AI-чернетки задач, декомпозиція і звіт дублікатів', 'tasks', [...ADMIN_UP, 'senior_instructor', 'instructor'], 'medium',
            [['routes/tasks.js', '/api/tasks ai-draft, decomposition, dedup-report']]],
        ['tasks.subtasks.manage', 'Підзадачі (застарілий API)', 'tasks', [...ADMIN_UP, 'senior_instructor', 'instructor'], 'medium',
            [['routes/tasks.js', '/api/tasks/:id/subtasks']]],
        ['backup.manage', 'Резервні копії: створення, завантаження, відновлення', 'system', ['creator', 'director'], 'critical',
            [['routes/backup.js', '/api/backup']], [['server.js', "requireAction('backup.manage')"]]],
        ['settings.advanced.manage', 'Розширені налаштування: чат і AI, правила задач, автоматизації, статуси сторінок, стан системи', 'system',
            ['creator', 'director'], 'critical',
            [['routes/settings.js', '/api/settings advanced surfaces'], ['routes/page-statuses.js', 'PATCH /api/page-statuses/*']]],
        ['hr.qa.multi_segment.run', 'QA-прогони мультисегментних змін', 'hr', ['creator', 'director'], 'high',
            [['routes/hr.js', '/api/hr/qa/multi-segment']]],
        ['business_cards.manage', 'Створювати і редагувати візитки', 'product', ['creator', 'director', 'vice_director', 'art_director'], 'medium',
            [['routes/business-cards.js', 'POST/PUT /api/business-cards']]],
        ['business_cards.delete', 'Видаляти візитки', 'product', ['creator', 'director'], 'high',
            [['routes/business-cards.js', 'DELETE /api/business-cards/:id']]],
        ['business_cards.social_rules.manage', 'Правила соцмереж для візиток', 'product', ['creator', 'director', 'art_director'], 'medium',
            [['routes/business-cards.js', 'PUT /api/business-cards/social-rules/:platform']]],
        ['content.posts.review', 'Схвалювати і відхиляти пости', 'product', ['creator', 'director', 'vice_director', 'art_director'], 'medium',
            [['routes/content.js', 'PUT /api/content/posts/:id/approve|reject']]],
        ['content.templates.manage', 'Шаблони контенту', 'product', ['creator', 'director', 'art_director'], 'medium',
            [['routes/content.js', 'POST /api/content/templates']]],
        ['content.accounts.manage', 'Підключення акаунтів соцмереж', 'product', ['creator', 'director'], 'high',
            [['routes/content.js', 'PUT /api/content/accounts/:platform']]],
        ['marketing.ai.generate', 'AI-маркетолог: генерувати план і пости', 'product', ['creator', 'director', 'vice_director', 'art_director', 'marketer'], 'medium',
            [['routes/marketing-agent.js', '/api/marketing-agent generate-plan, generate-post, regenerate']]],
        ['marketing.publish', 'AI-маркетолог: публікувати пост', 'product', ['creator', 'director', 'vice_director', 'art_director'], 'high',
            [['routes/marketing-agent.js', 'POST /api/marketing-agent/publish/:id']]],
        ['marketing.publish_scheduled', 'AI-маркетолог: публікувати всі заплановані пости', 'product', ['creator', 'director'], 'high',
            [['routes/marketing-agent.js', 'POST /api/marketing-agent/publish-scheduled']]],
        ['scripts.manage', 'Створювати, редагувати і видаляти скрипти продажів', 'sales', MANAGEMENT_UP, 'medium',
            [['routes/scripts.js', 'POST/PUT/DELETE /api/scripts']]],
        ['analytics.view', 'Аналітика (API)', 'sales', MANAGER_UP, 'high',
            [['routes/analytics.js', '/api/analytics (accountant reads via the /analytics page)']]],
        ['reports.view', 'Звіти і статистика (API)', 'sales', MANAGER_UP, 'high',
            [['routes/stats.js', '/api/stats (accountant reads via the /reports page)']]],
        ['tasks.work_queue.view', 'Черга роботи команди', 'tasks', MANAGER_UP, 'medium',
            [['routes/work-queue.js', '/api/work-queue (accountant reads via the /tasks page)']]],
        ['omnichannel.connections.manage', 'Підключення каналів омніканалу', 'sales', MANAGER_UP, 'high',
            [['routes/omnichannel.js', '/api/omni accounts and setup']]],
        ['omnichannel.lead_assistant.use', 'Помічник лідів в омніканалі', 'sales', [...MANAGER_UP, 'marketer'], 'medium',
            [['routes/omnichannel.js', '/api/omni/conversations/:id/lead-assistant']]],
        ['omnichannel.replies.supervise', 'Передавати черги відповідей омніканалу', 'sales', MANAGER_UP, 'medium',
            [], [['services/staffSubstitutionReply.js', "'omnichannel.replies.supervise'"]]],
        ['leads.substitution.manage', 'Передавати ліди на заміну', 'sales', [...MANAGER_UP, 'marketer'], 'medium',
            [], [['services/staffSubstitutionSources.js', "'leads.substitution.manage'"]]],
        ['support.retention.run', 'Запускати очищення даних підтримки', 'system', MANAGER_UP, 'high',
            [['routes/support.js', 'POST /api/support/retention/run (also manage_settings)']]],
        ['workers.manage', 'Створювати, редагувати і видаляти працівників (застарілий API)', 'hr', MANAGER_UP, 'high',
            [['routes/workers.js', 'POST/PUT/DELETE /api/workers']]],
        ['finance.access', 'Фінанси (API)', 'finance', ['creator', 'director', 'accountant'], 'critical',
            [['routes/finance.js', '/api/finance']]],
        ['finance.accounts.manage', 'Рахунки фінансів: створювати, змінювати, видаляти', 'finance', [...ADMIN_UP, 'senior_manager'], 'critical',
            [['routes/finance.js', '/api/finance/accounts writes (inside finance.access)']]],
        ['leads.product_requests.view', 'Запити на продукти з лідів', 'sales', ['creator'], 'medium',
            [['routes/leads.js', 'GET /api/leads/product-requests']]],
        ['products.menu_image.reconcile', 'Звіряти операцію зображення меню', 'product', ['creator'], 'high',
            [['routes/products.js', 'POST /api/products/:id/menu-image/operation/reconcile']]]
    ]),
    // access-fix:legacy-roles — end
    action({
        key: 'warehouse.procurement.manage', label: 'Закупівлі й постачальники', group: 'product',
        defaultRoles: PROCUREMENT_ACCESS, risk: 'high', accessFixStream: 'suppliers',
        frontendConsumers: [
            source('js/warehouse-page.js', "canAccess('warehouse.procurement.manage')", { enforces: true }),
            source('js/settings.js', "canAccess('warehouse.procurement.manage')", { enforces: true }),
            source('js/chat-page.js', "canAccess('warehouse.procurement.manage')", { enforces: true })
        ],
        backendConsumers: [
            source('services/staffSubstitutionSources.js', "'warehouse.procurement.manage'", { enforces: true }),
            source('routes/warehouse.js', "canUseAction(user, 'warehouse.procurement.manage')", { enforces: true })
        ],
        apiConsumers: [
            api('routes/contractors.js', '/api/contractors', 'warehouse.procurement.manage'),
            api('routes/procurement.js', '/api/procurement', 'warehouse.procurement.manage')
        ],
        notes: 'ACCESS-2026-12-31-procurement-roles: the administrator, the accountant and the art director buy, managers do not. The page «Склад» stays with managers without the two tabs.'
    }),
    action({
        key: 'warehouse.procurement.prices', label: 'Бачити й записувати ціни в закупівлях і постачальниках', group: 'product',
        defaultRoles: PROCUREMENT_ACCESS, risk: 'high', accessFixStream: 'suppliers',
        dependsOn: ['warehouse.procurement.manage'],
        frontendConsumers: [
            source('js/warehouse-page.js', "canAccess('warehouse.procurement.prices')", { enforces: true }),
            source('js/supplier-form.js', "canAccess('warehouse.procurement.prices')", { enforces: true })
        ],
        backendConsumers: [source('services/suppliers/policy.js', "'warehouse.procurement.prices'", { enforces: true })],
        apiConsumers: [
            api('routes/contractors.js', '/api/contractors prices and their history', 'warehouse.procurement.prices'),
            api('routes/procurement.js', '/api/procurement prices, receipts and the export', 'warehouse.procurement.prices'),
            api('routes/procurement-needs.js', '/api/procurement/needs budget, comparison and draft', 'warehouse.procurement.prices'),
            api('routes/procurement-orders.js', '/api/procurement/orders request, decision and order', 'warehouse.procurement.prices')
        ],
        notes: 'ACCESS-2026-12-31-procurement-roles: purchase prices do not depend on view_revenue any more. It opens no sum anywhere else, also not the price in the list of stock.'
    }),
    action({
        key: 'warehouse.procurement.approve', label: 'Погоджувати закупівлі й перевіряти постачальників', group: 'product',
        defaultRoles: ['creator', 'director'], risk: 'high', accessFixStream: 'suppliers',
        dependsOn: ['warehouse.procurement.manage', 'warehouse.procurement.prices'],
        frontendConsumers: [source('js/suppliers-page.js', 'can.canVerify')],
        backendConsumers: [source('services/suppliers/policy.js', "'warehouse.procurement.approve'", { enforces: true })],
        apiConsumers: [
            api('routes/contractors.js', 'POST /api/contractors/:id/verification', 'warehouse.procurement.approve'),
            api('routes/procurement-orders.js', 'POST /api/procurement/orders/:id/decision', 'warehouse.procurement.approve')
        ],
        notes: 'ACCESS-2026-12-30-procurement-approval, confirmed by the owner on 2026-12-31. Every purchase created after this right appeared needs an approval; an AI agent never holds it.'
    }),
    // Internal product roadmap. To show it to someone else, add the role to defaultRoles of roadmap.view.
    action({
        key: 'events.unscoped.view', label: 'Бачити службові події без компанії', group: 'system',
        defaultRoles: ['creator'], risk: 'high', delegable: false, configurable: false, explicitAllow: false, dependsOn: ['manage_settings'],
        backendConsumers: [source('routes/event-queue.js', "canUseAction(req.user, 'events.unscoped.view')", { enforces: true })],
        apiConsumers: [api('routes/event-queue.js', 'GET /api/events, /overview, /dead-letter, /rules/log, POST /:id/retry', null, 'Adds the events whose business is unknown to the events of the selected business.')],
        notes: 'ACCESS-2026-12-29-data-visibility. Certificates and support tickets have no business of their own, so their events are only for the platform owner.'
    }),
    action({
        key: 'roadmap.view', label: 'Бачити дорожню карту CRM', group: 'system',
        defaultRoles: ['creator'], risk: 'high', delegable: false, configurable: false, explicitAllow: false,
        frontendConsumers: [source('js/components/sidebar.js', "'roadmap.view'", { enforces: true })],
        backendConsumers: [source('routes/roadmap.js', "requireAction('roadmap.view')", { enforces: true })],
        apiConsumers: [api('routes/roadmap.js', 'GET /api/roadmap', 'roadmap.view')],
        notes: 'Internal plans of the platform owner. Non-delegable, so only the creator preset holds it.'
    }),
    action({
        key: 'roadmap.manage', label: 'Оновлювати дорожню карту CRM', group: 'system',
        defaultRoles: ['creator'], risk: 'high', delegable: false, configurable: false, explicitAllow: false, dependsOn: ['roadmap.view'],
        backendConsumers: [source('routes/roadmap.js', "requireAction('roadmap.manage')", { enforces: true })],
        apiConsumers: [api('routes/roadmap.js', 'PUT /api/roadmap, POST /api/roadmap/restore', 'roadmap.manage')],
        notes: 'Separate from roadmap.view, so a wider audience would still only read.'
    })
]);

function hrTab(definition) {
    return Object.freeze({
        pageKey: '/hr',
        aliases: [],
        additionalActions: [],
        frontendActions: [],
        backendActions: [],
        sidebarLinks: [],
        apiConsumers: [],
        risk: 'high',
        ...definition,
        aliases: Object.freeze([...(definition.aliases || [])]),
        additionalActions: Object.freeze([...(definition.additionalActions || [])]),
        frontendActions: Object.freeze([...(definition.frontendActions || [])]),
        backendActions: Object.freeze([...(definition.backendActions || [])]),
        sidebarLinks: Object.freeze([...(definition.sidebarLinks || [])]),
        apiConsumers: Object.freeze([...(definition.apiConsumers || [])])
    });
}

const HR_TABS = Object.freeze([
    hrTab({ id: 'today', additionalActions: ['hr.today.view'], frontendActions: ['hr.today.view'], backendActions: ['hr.today.view'], label: 'Сьогодні', group: 'pulse', aliases: ['ai-team'], sidebarLinks: ['/hr', '/hr#today'], frontendConsumer: source('js/hr-page.js', 'loadToday'), apiConsumers: [api('routes/hr.js', '/api/hr/today and attendance status', null)] }),
    hrTab({ id: 'schedule', additionalActions: ['hr.schedule.view'], frontendActions: ['hr.schedule.view'], backendActions: ['hr.schedule.view'], label: 'Графік', group: 'pulse', aliases: ['leaves'], sidebarLinks: ['/hr#schedule', '/staff'], frontendConsumer: source('js/hr-page.js', 'loadHrScheduleModule'), apiConsumers: [api('routes/hr.js', '/api/hr/shifts', null), api('routes/staff.js', '/api/staff/schedule', null)] }),
    hrTab({ id: 'reports', additionalActions: ['hr.reports.view', 'hr.reports.export'], frontendActions: ['hr.reports.view'], backendActions: ['hr.reports.view'], label: 'Звіти', group: 'pulse', sidebarLinks: ['/hr#reports'], risk: 'critical', frontendConsumer: source('js/hr-page.js', 'loadReports'), apiConsumers: [api('routes/hr.js', '/api/hr/report', null)] }),
    hrTab({ id: 'team', additionalActions: ['hr.staff.view'], frontendActions: ['hr.staff.view'], backendActions: ['hr.staff.view'], label: 'Команда', group: 'people', aliases: ['workers', 'interns', 'reserve', 'blacklist', 'dismissed', 'fired', 'terminated'], sidebarLinks: ['/hr#team'], risk: 'critical', frontendConsumer: source('js/hr-page.js', 'loadTeam'), apiConsumers: [api('routes/hr.js', '/api/hr/staff', null)] }),
    hrTab({ id: 'structure', additionalActions: ['hr.staff.view'], frontendActions: ['hr.staff.view'], backendActions: ['hr.staff.view'], label: 'Структура', group: 'structure', sidebarLinks: ['/hr#structure'], frontendConsumer: source('js/hr-page.js', 'loadCompanyStructure'), apiConsumers: [api('routes/hr.js', '/api/hr/company-structure', null)] }),
    hrTab({ id: 'professions', additionalActions: ['hr.staff.view'], frontendActions: ['hr.staff.view'], backendActions: ['hr.staff.view'], label: 'Професії', group: 'structure', frontendConsumer: source('js/hr-page.js', 'loadProfessions'), apiConsumers: [api('routes/hr.js', '/api/hr/professions', null)] }),
    hrTab({ id: 'checklists', additionalActions: ['hr.staff.view'], frontendActions: ['hr.staff.view'], backendActions: ['hr.staff.view'], label: 'Чеклісти', group: 'structure', frontendConsumer: source('js/hr-page.js', 'loadProfessionChecklists'), apiConsumers: [api('routes/hr.js', '/api/hr/checklists/dashboard', null)] }),
    hrTab({ id: 'accounts', label: 'Акаунти', group: 'structure', additionalActions: ['manage_accounts'], frontendActions: ['manage_accounts'], backendActions: ['manage_accounts'], risk: 'critical', frontendConsumer: source('js/hr-page.js', 'loadAccountCenter'), apiConsumers: [api('routes/users.js', '/api/users', 'manage_accounts')] }),
    hrTab({ id: 'salary', label: 'Зарплата', group: 'payroll', aliases: ['payroll'], additionalActions: ['hr.payroll.view'], frontendActions: ['hr.payroll.view'], backendActions: ['hr.payroll.view'], sidebarLinks: ['/hr#payroll'], risk: 'critical', frontendConsumer: source('js/hr-page.js', 'loadSalary'), apiConsumers: [api('routes/hr.js', '/api/hr/payroll', 'hr.payroll.view'), api('routes/payroll.js', '/api/payroll', 'hr.payroll.view')] }),
    hrTab({ id: 'profiles', label: 'Профілі зарплати', group: 'payroll', additionalActions: ['hr.payroll.view', 'manage_payroll_rules'], frontendActions: ['hr.payroll.view'], backendActions: ['hr.payroll.view', 'manage_payroll_rules'], status: 'active', risk: 'critical', frontendConsumer: source('js/hr-page.js', 'loadPayrollProfilesCatalog'), apiConsumers: [api('routes/hr.js', '/api/hr/payroll profiles', 'manage_payroll_rules')] }),
    hrTab({ id: 'zrs', label: 'ЗРС', group: 'payroll', additionalActions: ['hr.payroll.view'], frontendActions: ['hr.payroll.view'], backendActions: ['hr.payroll.view'], risk: 'critical', frontendConsumer: source('js/hr-page.js', 'loadZrs'), apiConsumers: [api('routes/hr.js', '/api/hr/zrs', 'hr.payroll.view')] }),
    hrTab({ id: 'kpi', label: 'KPI', group: 'payroll', aliases: ['rating', 'ratings'], additionalActions: ['hr.payroll.view'], frontendActions: ['hr.payroll.view'], backendActions: ['hr.payroll.view'], status: 'active', risk: 'critical', frontendConsumer: source('js/hr-page.js', 'loadKpi'), apiConsumers: [api('routes/hr.js', '/api/hr/kpi', null, 'Endpoint is covered only by the broad HR router guard.')] }),
    hrTab({ id: 'vacancies', additionalActions: ['hr.staff.view'], frontendActions: ['hr.staff.view'], backendActions: ['hr.staff.view'], label: 'Вакансії', group: 'other', aliases: ['other'], sidebarLinks: ['/hr#other'], frontendConsumer: source('js/hr-page.js', 'loadVacancies'), apiConsumers: [api('routes/hr.js', '/api/hr/vacancies', null)] })
]);

const HR_EXTERNAL_REDIRECTS = Object.freeze([
    Object.freeze({ alias: 'costumes', target: '/warehouse#costumes', source: source('js/hr-page.js', "requested === 'costumes'") }),
    Object.freeze({ alias: 'onboarding', target: '/training#onboarding', source: source('js/hr-page.js', "requested === 'onboarding'") })
]);

const PAGE_PERMISSION_BY_KEY = Object.freeze(Object.fromEntries(PAGE_PERMISSIONS.map(entry => [entry.key, entry])));
const ACTION_PERMISSION_BY_KEY = Object.freeze(Object.fromEntries(ACTION_PERMISSIONS.map(entry => [entry.key, entry])));
const HR_TAB_BY_ID = Object.freeze(Object.fromEntries(HR_TABS.map(entry => [entry.id, entry])));

const PAGE_ALIAS_TO_CANONICAL = Object.freeze(PAGE_PERMISSIONS.reduce((result, entry) => {
    entry.aliases.forEach(alias => { result[alias] = entry.canonicalPath; });
    if (entry.aliasOf) result[entry.key] = entry.canonicalPath;
    return result;
}, {}));

function canonicalizePageKey(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const withoutHash = raw.startsWith('#') ? raw : raw.split('#')[0];
    const withoutQuery = withoutHash.split('?')[0];
    const normalized = withoutQuery.replace(/\.html$/, '').replace(/\/$/, '') || '/';
    return PAGE_ALIAS_TO_CANONICAL[withoutQuery]
        || PAGE_ALIAS_TO_CANONICAL[normalized]
        || normalized;
}

/**
 * Safe projection for account-management clients.
 * Registry entries also contain implementation consumers and source paths;
 * those stay server-only.
 */
function getPublicPagePermissionMetadata() {
    return PAGE_PERMISSIONS.filter(entry => entry.deprecated !== true && entry.configurable !== false).map(entry => ({
        key: entry.key,
        label: entry.label,
        group: entry.group,
        groupLabel: PAGE_PERMISSION_GROUP_LABELS[entry.group] || entry.group,
        canonicalPath: entry.canonicalPath,
        aliases: [...entry.aliases],
        roles: [...entry.defaultRoles],
        risk: entry.risk,
        status: entry.status,
        deprecated: entry.deprecated === true,
        configurable: entry.configurable !== false,
        explicitAllow: entry.explicitAllow !== false
    }));
}

module.exports = {
    ROLE_HIERARCHY,
    PAGE_STATUS,
    ACTION_STATUS,
    PAGE_PERMISSION_GROUP_LABELS,
    PAGE_PERMISSIONS,
    ACTION_PERMISSIONS,
    HR_TABS,
    HR_EXTERNAL_REDIRECTS,
    PAGE_PERMISSION_BY_KEY,
    ACTION_PERMISSION_BY_KEY,
    HR_TAB_BY_ID,
    PAGE_ALIAS_TO_CANONICAL,
    canonicalizePageKey,
    getPublicPagePermissionMetadata
};
