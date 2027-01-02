const GENERIC_API_ROUTE_MOUNTS = [
    {
        mount: '/api',
        routeFile: 'routes/shop.js',
        owner: 'shop',
        reason: 'Legacy gamification aliases: /api/inventory, /api/profile/:id, and /api/profile/equip live in routes/shop.js.'
    },
    {
        mount: '/api',
        routeFile: 'routes/settings.js',
        owner: 'settings',
        reason: 'Settings router intentionally mounts after feature routers because it owns generic /api/version, /api/health, and settings endpoints.'
    }
];

const NESTED_API_ROUTE_MOUNTS = [
    {
        mount: '/api/dashboard/pages',
        routeFile: 'routes/dashboard-pages.js',
        parentRouteFile: 'routes/dashboard.js',
        owner: 'dashboard',
        reason: 'The pages of «Пазл» inherit sign-in and the dashboard module; each account reads and saves only its own set in the open business.'
    },
    {
        mount: '/api/customers/birthday-calls',
        routeFile: 'routes/birthday-calls.js',
        parentRouteFile: 'routes/customers.js',
        owner: 'customers',
        reason: 'The birthday call queue inherits sign-in and the customers page capability; the switch also needs settings.advanced.manage.'
    },
    {
        mount: '/api/afisha/announcements',
        routeFile: 'routes/afisha-announcements.js',
        parentRouteFile: 'routes/afisha.js',
        owner: 'afisha',
        reason: 'Group announcements inherit authenticated Afisha access and check the selected business and settings capability.'
    },
    {
        mount: '/api/finance/costing/management',
        routeFile: 'routes/finance-costing-management.js',
        parentRouteFile: 'routes/finance-costing.js',
        owner: 'finance-costing-management',
        reason: 'Performance and economic reconciliation inherit the costing and finance access guards.'
    },
    {
        mount: '/api/finance/costing/actual',
        routeFile: 'routes/finance-costing-actual.js',
        parentRouteFile: 'routes/finance-costing.js',
        owner: 'finance-costing-actual',
        reason: 'Append-only plan/actual evidence inherits the costing and finance access guards.'
    },
    {
        mount: '/api/finance/costing',
        routeFile: 'routes/finance-costing.js',
        parentRouteFile: 'routes/finance.js',
        owner: 'finance-costing',
        reason: 'Versioned service costing inherits the existing finance role and action guards.'
    },
    {
        mount: '/api/procurement/needs',
        routeFile: 'routes/procurement-needs.js',
        parentRouteFile: 'routes/procurement.js',
        owner: 'procurement-needs',
        reason: 'Needs and the comparison of offers inherit the company, the purchase capability and the hiding of sums from purchases.'
    },
    {
        mount: '/api/procurement/orders',
        routeFile: 'routes/procurement-orders.js',
        parentRouteFile: 'routes/procurement.js',
        owner: 'procurement-orders',
        reason: 'The approval and the order of a purchase inherit the purchase guards; a decision also needs warehouse.procurement.approve.'
    },
    {
        mount: '/api/hermes',
        routeFile: 'routes/hermes-schedule.js',
        parentRouteFile: 'routes/hermes.js',
        owner: 'hermes-schedule',
        reason: 'Hermes staff and schedule reads are mounted inside routes/hermes.js after Hermes API-key authentication.'
    }
];

const SERVER_LEVEL_API_ROUTES = [
    {
        method: 'GET',
        path: '/api-docs.json',
        owner: 'swagger',
        reason: 'Swagger JSON is served directly from server.js.'
    },
    {
        method: 'GET',
        path: '/api/shifts/daily-digest',
        owner: 'scheduler',
        reason: 'Operational digest trigger remains an inline server route until scheduler routes are split.'
    }
];

const SERVER_LEVEL_API_MOUNTS = [
    {
        method: 'USE',
        path: '/api-docs',
        owner: 'swagger',
        reason: 'Swagger UI middleware is mounted directly in server.js.'
    }
];

module.exports = {
    GENERIC_API_ROUTE_MOUNTS,
    NESTED_API_ROUTE_MOUNTS,
    SERVER_LEVEL_API_ROUTES,
    SERVER_LEVEL_API_MOUNTS
};
