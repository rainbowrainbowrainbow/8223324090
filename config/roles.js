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
// day_timeline (D-38) and afisha_today (D-39): admin, animator, marketer, leaders and managers (П-6, П-7).
const DEFAULT_WIDGETS = {
    // Executive — full overview
    creator:        ['personal_tasker', 'quick_stats', 'my_focus', 'funnel', 'director_pnl', 'staff_today', 'event_risk_summary', 'team_tasks', 'repairs_open', 'task_health', 'exceptions', 'team_online', 'nearest_event', 'day_timeline', 'afisha_today', 'bookings_today', 'leads_new', 'catalogs', 'weather', 'currency', 'announcements'],
    director:       ['director_pnl', 'my_focus', 'funnel', 'quick_stats', 'staff_today', 'event_risk_summary', 'team_tasks', 'repairs_open', 'exceptions', 'team_online', 'nearest_event', 'day_timeline', 'afisha_today', 'bookings_today', 'leads_new', 'weather', 'currency', 'announcements'],
    vice_director:  ['operations', 'my_focus', 'funnel', 'quick_stats', 'staff_today', 'event_risk_summary', 'team_tasks', 'repairs_open', 'exceptions', 'team_online', 'nearest_event', 'day_timeline', 'afisha_today', 'bookings_today', 'weather', 'announcements'],
    // Management
    senior_manager: ['quick_stats', 'my_focus', 'funnel', 'staff_today', 'event_risk_summary', 'team_tasks', 'repairs_open', 'exceptions', 'nearest_event', 'day_timeline', 'afisha_today', 'bookings_today', 'team_online', 'leads_new', 'weather', 'announcements'],
    manager:        ['staff_today', 'event_risk_summary', 'exceptions', 'my_focus', 'funnel', 'tasks', 'nearest_event', 'day_timeline', 'bookings_today', 'my_schedule', 'leads_new', 'weather', 'announcements'],
    // Specialists
    accountant:     ['finance_today', 'tasks', 'quick_stats', 'currency', 'weather'],
    art_director:   ['content_pipeline', 'tasks', 'my_schedule', 'nearest_event', 'day_timeline', 'bookings_today', 'weather', 'announcements'],
    marketer:       ['funnel', 'leads_new', 'afisha_today', 'tasks', 'quick_stats', 'weather', 'announcements'],
    it_specialist:  ['tasks', 'alerts', 'team_online', 'weather'],
    hr:             ['hr_overview', 'staff_today', 'tasks', 'team_online', 'my_schedule', 'announcements', 'weather'],
    // Operations
    admin:          ['event_risk_summary', 'exceptions', 'tasks', 'nearest_event', 'day_timeline', 'afisha_today', 'bookings_today', 'my_schedule', 'weather', 'announcements'],
    security:       ['my_schedule', 'tasks', 'alerts', 'weather'],
    // Programs
    senior_instructor: ['day_timeline', 'my_schedule', 'tasks', 'nearest_event', 'bookings_today', 'weather', 'announcements'],
    instructor:     ['day_timeline', 'my_schedule', 'tasks', 'nearest_event', 'bookings_today', 'weather'],
    // Kitchen
    head_chef:      ['tasks', 'my_schedule', 'nearest_event', 'bookings_today', 'weather'],
    cook:           ['my_schedule', 'tasks', 'weather'],
    head_pastry:    ['tasks', 'my_schedule', 'nearest_event', 'bookings_today', 'weather'],
    pastry_chef:    ['my_schedule', 'tasks', 'weather'],
    // Field
    animator:       ['day_timeline', 'my_schedule', 'tasks', 'nearest_event', 'afisha_today', 'bookings_today', 'weather'],
    reception:      ['exceptions', 'nearest_event', 'day_timeline', 'afisha_today', 'bookings_today', 'tasks', 'my_schedule', 'weather'],
    barista:        ['my_schedule', 'tasks', 'weather'],
    wardrobe:       ['my_schedule', 'tasks', 'weather'],
    cleaning:       ['my_schedule', 'tasks', 'weather'],
    maintenance:    ['my_schedule', 'tasks', 'alerts', 'weather'],
    dishwasher:     ['my_schedule', 'tasks', 'weather'],
    waiter:         ['my_schedule', 'tasks', 'weather'],
    // Fallback
    _default:       ['my_focus', 'tasks', 'my_schedule', 'weather', 'announcements'],
};

// «Мої віджети»: the side panel opened from the edge tab on every page (js/crm-day-panel.js).
// Its starting set per role; each person changes it with «Змінити» (dashboard_configs.layout.panelWidgets).
// At most four types, every one open to the role (tests/crm-day-panel-config.test.js).
const LEADER_PANEL_WIDGETS = ['my_focus', 'quick_stats', 'funnel', 'exceptions'];
const FRONT_DESK_PANEL_WIDGETS = ['my_focus', 'exceptions', 'nearest_event', 'bookings_today'];
const PROGRAM_PANEL_WIDGETS = ['my_focus', 'my_schedule', 'nearest_event', 'day_timeline'];
const KITCHEN_LEAD_PANEL_WIDGETS = ['my_focus', 'my_schedule', 'nearest_event', 'bookings_today'];
const DUTY_PANEL_WIDGETS = ['my_focus', 'my_schedule', 'alerts', 'announcements'];
const FIELD_PANEL_WIDGETS = ['my_focus', 'my_schedule', 'nearest_event', 'announcements'];
const DEFAULT_PANEL_WIDGETS = {
    creator:        LEADER_PANEL_WIDGETS,
    director:       LEADER_PANEL_WIDGETS,
    vice_director:  LEADER_PANEL_WIDGETS,
    senior_manager: ['my_focus', 'funnel', 'quick_stats', 'exceptions'],
    manager:        ['my_focus', 'funnel', 'bookings_today', 'quick_stats'],
    marketer:       ['my_focus', 'funnel', 'leads_new', 'afisha_today'],
    accountant:     ['my_focus', 'finance_today', 'quick_stats', 'currency'],
    art_director:   ['my_focus', 'day_timeline', 'nearest_event', 'my_schedule'],
    hr:             ['my_focus', 'hr_overview', 'staff_today', 'announcements'],
    it_specialist:  ['my_focus', 'alerts', 'team_online', 'my_schedule'],
    admin:          FRONT_DESK_PANEL_WIDGETS,
    reception:      FRONT_DESK_PANEL_WIDGETS,
    animator:       PROGRAM_PANEL_WIDGETS,
    senior_instructor: PROGRAM_PANEL_WIDGETS,
    instructor:     PROGRAM_PANEL_WIDGETS,
    head_chef:      KITCHEN_LEAD_PANEL_WIDGETS,
    head_pastry:    KITCHEN_LEAD_PANEL_WIDGETS,
    security:       DUTY_PANEL_WIDGETS,
    maintenance:    DUTY_PANEL_WIDGETS,
    cook:           FIELD_PANEL_WIDGETS,
    pastry_chef:    FIELD_PANEL_WIDGETS,
    barista:        FIELD_PANEL_WIDGETS,
    wardrobe:       FIELD_PANEL_WIDGETS,
    cleaning:       FIELD_PANEL_WIDGETS,
    dishwasher:     FIELD_PANEL_WIDGETS,
    waiter:         FIELD_PANEL_WIDGETS,
    // Fallback: widgets open to every dashboard user.
    _default:       FIELD_PANEL_WIDGETS
};

// Dashboard widget access lives in services/dashboardWidgetAccess.js (registry actions, AC-24).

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

module.exports = {
    DEFAULT_WIDGETS,
    DEFAULT_PANEL_WIDGETS,
    getPermissions,
    getDefaultWidgets
};
