'use strict';

// Owner decision ACCESS-2027-01-01-separate-copy-sections: a buyer's separate copy opens the sections
// that stay closed for members of a registered company (services/legacyBusinessSurface.js), except salary.
// Every open route is listed here with the rights it needs. A route that is not listed stays closed.
const { resolveCapability } = require('./accountAccessPolicy');
const { resolveBusinessScope } = require('./businessContext');
const { hasCurrentParkScheduleMembership, parkStaffScheduleRoutePath } = require('./parkStaffScheduleAccess');
const { isSeparateCopy } = require('./separateCopy');

const ID = '[1-9]\\d{0,9}';
const KEY = '[^/]+';
const route = (method, path, ...rights) => ({
    method, rights,
    pattern: new RegExp(`^${path.replace(/:id/g, ID).replace(/:key/g, KEY)}$`)
});

// The full profession card shows pay conditions too. Everybody else keeps the shortened read-only view.
const FULL_PROFESSIONS = ['hr.staff.manage', 'hr.payroll.view'];

const SECTIONS = Object.freeze({
    hr: [
        route('GET', '/professions', ...FULL_PROFESSIONS),
        route('GET', '/professions/workspace/:key', ...FULL_PROFESSIONS),
        route('GET', '/professions/:key/checklist', ...FULL_PROFESSIONS),
        route('POST', '/professions', 'hr.staff.manage'),
        route('PUT', '/professions/:id', ...FULL_PROFESSIONS),
        route('POST', '/professions/:key/checklist/items', ...FULL_PROFESSIONS),
        route('PUT', '/professions/:key/checklist/reorder', ...FULL_PROFESSIONS),
        route('PUT', '/professions/:key/checklist/items/:key', ...FULL_PROFESSIONS),
        route('PUT', '/professions/:key/checklist/items/:key/archive', ...FULL_PROFESSIONS),
        route('GET', '/professions/:key/shift-templates', 'hr.staff.view'),
        // A shift template also says how the shift is paid, so it needs the right to set pay rules.
        route('POST', '/professions/:key/shift-templates', ...FULL_PROFESSIONS, 'manage_payroll_rules'),
        route('PUT', '/professions/:key/shift-templates/:id', ...FULL_PROFESSIONS, 'manage_payroll_rules'),
        route('POST', '/attendance/close-by-plan', 'hr.schedule.manage'),
        route('POST', '/records/:id/cancel-absence', 'hr.schedule.manage'),
        route('POST', '/records/:id/confirm-after-shift', 'hr.schedule.manage'),
        route('GET', '/kpi', 'hr.payroll.view'),
        route('GET', '/report/export', 'hr.reports.export')
    ],
    staff: [
        route('GET', '/schedule/check/\\d{4}-\\d{2}-\\d{2}', 'hr.schedule.view'),
        // The check-in terminal. Its handlers have no right of their own, so the page is the right.
        route('GET', '/face-descriptors', 'page:/checkin'),
        route('POST', '/checkin', 'page:/checkin'),
        route('POST', '/checkout', 'page:/checkin'),
        route('POST', '/:id/face-descriptor', 'page:/checkin', 'hr.staff.manage')
    ]
});

const has = (user, right) => (right.startsWith('page:')
    ? resolveCapability(user, right.slice(5), { type: 'page' }).allowed
    : resolveCapability(user, right, { type: 'action' }).allowed);

function onlyCompanyOfSeparateCopy(user) {
    return isSeparateCopy() && user?.businessMembershipAccess?.onlyCompany === true;
}

/**
 * `router` is the router of the staff surface that serves the request: 'hr' or 'staff'.
 * Answers 'open', 'no_right' for an open section this person has no right to, or null for a closed one.
 */
function separateCopySectionAccess(req, router) {
    if (!onlyCompanyOfSeparateCopy(req?.user) || !hasCurrentParkScheduleMembership(req)) return null;
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const path = parkStaffScheduleRoutePath(req);
    const found = SECTIONS[router]?.find(item => item.method === method && item.pattern.test(path));
    if (!found) return null;
    const allowed = (method === 'GET' || resolveBusinessScope(req).canWrite === true)
        && found.rights.every(right => has(req.user, right));
    return allowed ? 'open' : 'no_right';
}

/** The profession screens have shortened Park versions. This tells them to step aside for the full ones. */
function opensFullProfessions(req) {
    return /^\/professions(?:\/|$)/.test(req?.path || '') && separateCopySectionAccess(req, 'hr') === 'open';
}

module.exports = { SECTIONS, onlyCompanyOfSeparateCopy, separateCopySectionAccess, opensFullProfessions };
