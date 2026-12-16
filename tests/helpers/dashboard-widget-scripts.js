'use strict';

// Shared dashboard widget modules (js/dashboard-widgets/*), in the order dashboard.html loads them.
// Harness tests run them before js/dashboard-page.js; source checks read them with the page.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');

const DASHBOARD_WIDGET_SCRIPTS = Object.freeze([
    'js/dashboard-widgets/registry.js',
    'js/dashboard-widgets/data.js',
    'js/dashboard-widgets/tasks.js',
    'js/dashboard-widgets/people.js',
    'js/dashboard-widgets/bookings.js',
    'js/dashboard-widgets/signals.js',
    'js/dashboard-widgets/money.js',
    'js/dashboard-widgets/ambient.js',
    'js/dashboard-widgets/announcements.js',
    'js/dashboard-widgets/day.js',
    'js/dashboard-widgets/afisha.js'
]);

function readRepoFile(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function dashboardWidgetSourceText() {
    return DASHBOARD_WIDGET_SCRIPTS.map(readRepoFile).join('\n');
}

// Page module plus the widget modules, for source-level assertions that do not care which file holds a renderer.
function dashboardPageSourceWithWidgets() {
    return `${readRepoFile('js/dashboard-page.js')}\n${dashboardWidgetSourceText()}`;
}

// Runs the widget modules in a JSDOM/vm context (before the page module).
function runDashboardWidgetScripts(context) {
    for (const relPath of DASHBOARD_WIDGET_SCRIPTS) {
        vm.runInContext(readRepoFile(relPath), context, { filename: relPath });
    }
}

// Same for a JSDOM window with runScripts: 'outside-only' (window.eval).
function evalDashboardWidgetScripts(win) {
    for (const relPath of DASHBOARD_WIDGET_SCRIPTS) {
        win.eval(readRepoFile(relPath));
    }
}

module.exports = {
    DASHBOARD_WIDGET_SCRIPTS,
    dashboardWidgetSourceText,
    dashboardPageSourceWithWidgets,
    runDashboardWidgetScripts,
    evalDashboardWidgetScripts
};
