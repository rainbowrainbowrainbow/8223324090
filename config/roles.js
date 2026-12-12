/**
 * config/roles.js — dashboard widget defaults and the task permission view.
 *
 * Authorization lives in config/permissionRegistry.js. getPermissions() is a
 * read-only projection of the registry task actions (tasks.scope.*,
 * tasks.create, tasks.delete); there is no per-role task table here.
 * The dashboard widget maps below stay until the dashboard guards move to
 * registry rights (access-fix stream S6a).
 */
// v24.3.0: Default dashboard widgets per role (all 24 roles)
const DEFAULT_WIDGETS = {
    // Executive — full overview
    creator:        ['personal_tasker', 'quick_stats', 'my_focus', 'funnel', 'director_pnl', 'staff_today', 'event_risk_summary', 'team_tasks', 'task_health', 'exceptions', 'team_online', 'nearest_event', 'bookings_today', 'leads_new', 'catalogs', 'weather', 'currency', 'announcements'],
    director:       ['director_pnl', 'my_focus', 'funnel', 'quick_stats', 'staff_today', 'event_risk_summary', 'team_tasks', 'exceptions', 'team_online', 'nearest_event', 'bookings_today', 'leads_new', 'weather', 'currency', 'announcements'],
    vice_director:  ['operations', 'my_focus', 'funnel', 'quick_stats', 'staff_today', 'event_risk_summary', 'team_tasks', 'exceptions', 'team_online', 'nearest_event', 'bookings_today', 'weather', 'announcements'],
    // Management
    senior_manager: ['quick_stats', 'my_focus', 'funnel', 'staff_today', 'event_risk_summary', 'team_tasks', 'exceptions', 'nearest_event', 'bookings_today', 'team_online', 'leads_new', 'weather', 'announcements'],
    manager:        ['staff_today', 'event_risk_summary', 'exceptions', 'my_focus', 'funnel', 'tasks', 'nearest_event', 'bookings_today', 'my_schedule', 'leads_new', 'weather', 'announcements'],
    // Specialists
    accountant:     ['finance_today', 'tasks', 'quick_stats', 'currency', 'weather'],
    art_director:   ['content_pipeline', 'tasks', 'my_schedule', 'nearest_event', 'bookings_today', 'weather', 'announcements'],
    marketer:       ['funnel', 'leads_new', 'tasks', 'quick_stats', 'weather', 'announcements'],
    it_specialist:  ['tasks', 'alerts', 'team_online', 'weather'],
    hr:             ['hr_overview', 'staff_today', 'tasks', 'team_online', 'my_schedule', 'announcements', 'weather'],
    // Operations
    admin:          ['event_risk_summary', 'exceptions', 'tasks', 'nearest_event', 'bookings_today', 'my_schedule', 'weather', 'announcements'],
    security:       ['my_schedule', 'tasks', 'alerts', 'weather'],
    // Programs
    senior_instructor: ['my_schedule', 'tasks', 'nearest_event', 'bookings_today', 'weather', 'announcements'],
    instructor:     ['my_schedule', 'tasks', 'nearest_event', 'bookings_today', 'weather'],
    // Kitchen
    head_chef:      ['tasks', 'my_schedule', 'nearest_event', 'bookings_today', 'weather'],
    cook:           ['my_schedule', 'tasks', 'weather'],
    head_pastry:    ['tasks', 'my_schedule', 'nearest_event', 'bookings_today', 'weather'],
    pastry_chef:    ['my_schedule', 'tasks', 'weather'],
    // Field
    animator:       ['my_schedule', 'tasks', 'nearest_event', 'bookings_today', 'weather'],
    reception:      ['exceptions', 'nearest_event', 'bookings_today', 'tasks', 'my_schedule', 'weather'],
    barista:        ['my_schedule', 'tasks', 'weather'],
    wardrobe:       ['my_schedule', 'tasks', 'weather'],
    cleaning:       ['my_schedule', 'tasks', 'weather'],
    maintenance:    ['my_schedule', 'tasks', 'alerts', 'weather'],
    dishwasher:     ['my_schedule', 'tasks', 'weather'],
    waiter:         ['my_schedule', 'tasks', 'weather'],
    // Fallback
    _default:       ['my_focus', 'tasks', 'my_schedule', 'weather', 'announcements'],
};

// Frontend mirrors these thresholds in js/dashboard-page.js.
// Server routes use them as the authoritative guard for direct widget API calls.
const DASHBOARD_WIDGET_MIN_ROLES = {
    tasks: null,
    my_focus: null,
    personal_tasker: 'creator',
    nearest_event: null,
    bookings_today: 'admin',
    my_schedule: null,
    team_online: 'manager',
    quick_stats: 'admin',
    alerts: null,
    leads_new: 'manager',
    funnel: 'manager',
    finance_today: 'senior_manager',
    announcements: null,
    weather: null,
    currency: 'manager',
    reports_today: 'senior_manager',
    exceptions: 'admin',
    event_risk_summary: 'admin',
    catalogs: 'admin',
    account_stats: 'manager',
    staff_today: 'manager',
    week_bookings: 'admin',
    team_tasks: 'manager',
    hr_overview: 'hr',
    director_pnl: 'director',
    content_pipeline: 'art_director',
    task_health: 'manager',
    operations: 'vice_director',
};

function getPermissions(role) {
    const user = typeof role === 'string' ? { role } : role;
    const { resolveCapability } = require('../services/accountAccessPolicy');
    const allowed = key => resolveCapability(user, key, { type: 'action' }).allowed;
    const all = allowed('tasks.scope.business');
    return {
        taskVisibility: all ? 'all' : allowed('tasks.scope.team') ? 'department' : 'own',
        canCreateTasks: allowed('tasks.create'),
        canDeleteTasks: allowed('tasks.delete'),
        canAssignAnyone: all
    };
}

function getDefaultWidgets(role) {
    return DEFAULT_WIDGETS[role] || DEFAULT_WIDGETS._default;
}

function canAccessDashboardWidget(role, widgetType, roleLevel = {}) {
    if (!Object.prototype.hasOwnProperty.call(DASHBOARD_WIDGET_MIN_ROLES, widgetType)) {
        return null;
    }

    if (getDefaultWidgets(role).includes(widgetType)) {
        return true;
    }

    const minRole = DASHBOARD_WIDGET_MIN_ROLES[widgetType];
    if (!minRole) return true;

    const userLevel = roleLevel[role];
    const minLevel = roleLevel[minRole];
    return Number.isInteger(userLevel) && Number.isInteger(minLevel) && userLevel >= minLevel;
}

module.exports = {
    DEFAULT_WIDGETS,
    DASHBOARD_WIDGET_MIN_ROLES,
    getPermissions,
    getDefaultWidgets,
    canAccessDashboardWidget
};
