'use strict';

/** The widgets one person may use, with their titles: the same list for the old dashboard and for «Пазл». */
const { DEFAULT_WIDGETS, getDefaultWidgets } = require('../config/roles');
const { buildDashboardWidgetCatalog } = require('./dashboardSignals');
const { canAccessDashboardWidget } = require('./dashboardWidgetAccess');

function dashboardWidgetCatalog(user) {
    return buildDashboardWidgetCatalog({
        role: user?.role,
        defaultWidgetsByRole: DEFAULT_WIDGETS,
        getDefaultWidgets,
        canAccess: type => canAccessDashboardWidget(user, type)
    });
}

module.exports = { dashboardWidgetCatalog };
