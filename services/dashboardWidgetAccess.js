'use strict';

/**
 * Dashboard widget access (access audit AC-24, stream S6a).
 *
 * Every gated widget maps to one registry capability, so explicit allow/deny,
 * extra roles and business membership apply the same way as everywhere else.
 * Widgets mapped to null are personal or public information and stay open to
 * every dashboard user (their data queries keep their own scoping).
 */

const { resolveCapability } = require('./accountAccessPolicy');

const DASHBOARD_WIDGET_CAPABILITIES = Object.freeze({
    tasks: null,
    my_focus: null,
    nearest_event: null,
    my_schedule: null,
    alerts: null,
    weather: null,
    personal_tasker: 'dashboard.widget.personal_tasker',
    bookings_today: 'dashboard.widget.bookings_today',
    quick_stats: 'dashboard.widget.operations_overview',
    event_risk_summary: 'dashboard.widget.operations_overview',
    catalogs: 'dashboard.widget.operations_overview',
    week_bookings: 'dashboard.widget.operations_overview',
    exceptions: 'dashboard.widget.exceptions',
    team_online: 'dashboard.widget.team_online',
    team_tasks: 'dashboard.widget.team_overview',
    task_health: 'dashboard.widget.team_overview',
    account_stats: 'dashboard.widget.team_overview',
    staff_today: 'dashboard.widget.staff_today',
    currency: 'dashboard.widget.currency',
    finance_today: 'dashboard.widget.finance_today',
    reports_today: 'dashboard.widget.reports_today',
    director_pnl: 'dashboard.widget.director_pnl',
    content_pipeline: 'dashboard.widget.content_pipeline',
    operations: 'dashboard.widget.operations',
    // Same right as the leads page and its API.
    leads_new: '/sales-funnel',
    funnel: '/sales-funnel',
    // AC-24: sick leave, vacations, birthdays and leave requests are HR personal data.
    hr_overview: 'hr.staff.view',
    // Same right as GET /api/hr/today, the only source of this card.
    attendance_today: 'hr.today.view',
    // D-38 / D-39: same rights as the pages and APIs they read (timeline page, afisha page).
    day_timeline: '/',
    afisha_today: '/afisha'
});

function asUser(userOrRole) {
    return typeof userOrRole === 'string' ? { role: userOrRole } : (userOrRole || null);
}

/**
 * @returns {boolean|null} null for an unknown widget type, otherwise whether the user may use it.
 */
function canAccessDashboardWidget(userOrRole, widgetType) {
    if (!Object.prototype.hasOwnProperty.call(DASHBOARD_WIDGET_CAPABILITIES, widgetType)) return null;
    const user = asUser(userOrRole);
    if (!user) return false;
    const capability = DASHBOARD_WIDGET_CAPABILITIES[widgetType];
    if (!capability) return true;
    return resolveCapability(user, capability, { type: capability.startsWith('/') ? 'page' : 'action' }).allowed;
}

function accessibleDashboardWidgets(userOrRole) {
    return Object.keys(DASHBOARD_WIDGET_CAPABILITIES).filter(type => canAccessDashboardWidget(userOrRole, type) === true);
}

module.exports = {
    DASHBOARD_WIDGET_CAPABILITIES,
    canAccessDashboardWidget,
    accessibleDashboardWidgets
};
