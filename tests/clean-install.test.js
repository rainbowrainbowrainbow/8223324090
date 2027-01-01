'use strict';

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { KEEP, ADJUST, CLEAR } = require('../config/cleanInstallTables');
const { readOptions } = require('../scripts/prepare-clean-install');
const { buildMembershipAccess, applyMembershipAccess, loadMembershipAccess } = require('../services/businessMembership');
const { requireLegacyBusinessSurface } = require('../services/legacyBusinessSurface');
const { projectParkStaffSchedulePayload } = require('../services/parkStaffScheduleProjection');
const { setSeparateCopy } = require('../services/separateCopy');

const OWNER = {
    BOOTSTRAP_CREATOR_USERNAME: 'owner',
    BOOTSTRAP_CREATOR_PASSWORD: 'long-enough-password',
    BOOTSTRAP_CREATOR_NAME: 'Test Owner'
};
const ARGS = ['--database=new_copy', '--company=Test Company'];

describe('clean install options', () => {
    it('accepts a named database, a company and a complete owner', () => {
        const options = readOptions(ARGS, OWNER);
        assert.equal(options.database, 'new_copy');
        assert.equal(options.company, 'Test Company');
        assert.equal(options.owner.username, 'owner');
    });

    it('refuses incomplete or unsafe input', () => {
        const refused = [
            [[ARGS[1]], OWNER, /--database/],
            [[ARGS[0]], OWNER, /--company/],
            [[ARGS[0], `--company=${'x'.repeat(81)}`], OWNER, /--company/],
            [ARGS, {}, /BOOTSTRAP_CREATOR/],
            [ARGS, { ...OWNER, BOOTSTRAP_CREATOR_PASSWORD: 'short' }, /BOOTSTRAP_CREATOR_PASSWORD/],
            [ARGS, { ...OWNER, BOOTSTRAP_CREATOR_USERNAME: 'guardian' }, /system name/],
            [ARGS, { ...OWNER, FRONTLINE_PILOT_MODE: 'postgres' }, /pilot/]
        ];
        for (const [argv, env, message] of refused) assert.throws(() => readOptions(argv, env), message);
    });

    it('gives every table exactly one policy', () => {
        const all = [...KEEP, ...Object.keys(ADJUST), ...CLEAR];
        assert.deepEqual(all.filter((name, index) => all.indexOf(name) !== index), []);
    });
});

const ROLES = ['creator', 'director', 'vice_director', 'manager', 'hr', 'admin', 'accountant', 'security', 'art_director',
    'reception', 'animator', 'head_chef'];

function copyRequest(role, method, path, { onlyCompany = true, context = 'event_genix' } = {}) {
    const account = { id: 7, role, default_business_context: context };
    const rows = [{ business_id: 1, organization_id: 1, context_key: context, access_mode: 'membership',
        business_status: 'active', organization_status: 'active', role, business_modules: [], is_default: true }];
    const access = { ...buildMembershipAccess(account, rows, context, rows), ...(onlyCompany ? { onlyCompany } : {}) };
    return { user: applyMembershipAccess(account, access), method, path, headers: { 'x-business-context': context }, query: {}, body: {} };
}

function pass(router, req) {
    const guard = requireLegacyBusinessSurface('staff', router === 'hr'
        ? { parkScheduleRouter: 'hr', parkHrStaffCardRead: true, parkHrMonthlyReportRead: true, parkHrOnboardingRead: true, parkHrCompanyStructureRead: true }
        : { parkScheduleRouter: 'staff', parkCheckinJournalRead: true });
    let answer = null;
    const res = { status() { return this; }, json(body) { answer = body.code; return this; } };
    guard(req, res, () => { answer = 'open'; });
    return answer;
}

// Who gets what and why: docs/access-decisions/ACCESS-2027-01-01-separate-copy-sections.md
describe('sections of a separate copy', () => {
    afterEach(() => setSeparateCopy(false));

    const HR_EDITORS = ['creator', 'director', 'vice_director', 'hr'];
    const STAFF_MANAGERS = ['creator', 'director', 'vice_director', 'manager', 'hr', 'admin'];
    const SCHEDULE_MANAGERS = [...STAFF_MANAGERS, 'art_director', 'head_chef'];
    const TERMINAL = ['creator', 'director', 'vice_director', 'manager', 'hr', 'admin', 'accountant', 'security'];
    const OPEN = [
        ['hr', 'POST', '/professions', STAFF_MANAGERS],
        ['hr', 'PUT', '/professions/5', HR_EDITORS],
        ['hr', 'GET', '/professions/workspace/animator', HR_EDITORS],
        ['hr', 'PUT', '/professions/animator/checklist/items/chk_1', HR_EDITORS],
        ['hr', 'GET', '/professions/animator/shift-templates', TERMINAL],
        ['hr', 'POST', '/professions/animator/shift-templates', ['creator', 'director', 'hr']],
        ['hr', 'POST', '/attendance/close-by-plan', SCHEDULE_MANAGERS],
        ['hr', 'POST', '/records/5/cancel-absence', SCHEDULE_MANAGERS],
        ['hr', 'POST', '/records/5/confirm-after-shift', SCHEDULE_MANAGERS],
        ['hr', 'GET', '/kpi', ['creator', 'director', 'vice_director', 'hr', 'accountant']],
        ['hr', 'GET', '/report/export', TERMINAL.filter(role => role !== 'accountant')],
        ['staff', 'GET', '/schedule/check/2027-01-01', ROLES],
        ['staff', 'GET', '/face-descriptors', TERMINAL],
        ['staff', 'POST', '/checkin', TERMINAL],
        ['staff', 'POST', '/checkout', TERMINAL],
        ['staff', 'POST', '/5/face-descriptor', STAFF_MANAGERS]
    ];

    it('opens each listed route only to the roles that have its rights', () => {
        setSeparateCopy(true);
        for (const [router, method, path, roles] of OPEN) {
            assert.deepEqual(ROLES.filter(role => pass(router, copyRequest(role, method, path)) === 'open'),
                ROLES.filter(role => roles.includes(role)), `${method} ${router}${path}`);
        }
    });

    it('keeps everything closed in an ordinary database and after a second company appears', () => {
        for (const [separate, onlyCompany] of [[false, true], [false, false], [true, false]]) {
            setSeparateCopy(separate);
            for (const [router, method, path] of OPEN) {
                assert.equal(pass(router, copyRequest('creator', method, path, { onlyCompany })), 'staff_not_migrated', `${method} ${path}`);
            }
        }
        setSeparateCopy(true);
        assert.notEqual(pass('hr', copyRequest('creator', 'GET', '/kpi', { context: 'dar' })), 'open');
    });

    it('keeps salary, test tools and routes without a screen closed for the owner', () => {
        setSeparateCopy(true);
        for (const [router, method, path] of [
            ['hr', 'POST', '/salary/commit'], ['hr', 'POST', '/salary/reverse'], ['hr', 'POST', '/salary/period-lock'],
            ['hr', 'POST', '/salary/adjustment'], ['hr', 'GET', '/salary/adjustments'], ['hr', 'POST', '/salary/installments/calculate'],
            ['hr', 'POST', '/payroll-profiles/bulk/apply'], ['hr', 'GET', '/depremium-summary'], ['staff', 'GET', '/payroll'],
            ['hr', 'POST', '/qa/multi-segment/attendance'], ['hr', 'GET', '/leave-requests'], ['hr', 'GET', '/pool'],
            ['staff', 'POST', '/5/unlink'], ['staff', 'PUT', '/5'], ['staff', 'DELETE', '/5'], ['staff', 'POST', '/schedule/ocr-apply']
        ]) assert.equal(pass(router, copyRequest('creator', method, path)), 'staff_not_migrated', `${method} ${path}`);
    });

    it('asks the database for the number of companies only in a separate copy, and on every request', async () => {
        let companies = 1;
        let counted = 0;
        const db = { query: async sql => {
            if (!/COUNT\(\*\) FROM organizations/.test(sql)) return { rows: [] };
            counted++;
            return { rows: [{ organizations: companies, businesses: companies }] };
        } };
        const load = () => loadMembershipAccess(db, { id: 7, role: 'creator' });
        assert.equal((await load()).onlyCompany, undefined);
        assert.equal(counted, 0);
        setSeparateCopy(true);
        assert.equal((await load()).onlyCompany, true);
        companies = 2;
        assert.equal((await load()).onlyCompany, false);
    });

    it('gives «Today» what closing by plan and undoing an absence need, only in a separate copy', () => {
        const today = () => projectParkStaffSchedulePayload('hr', '/today', { success: true, data: [], summary: {},
            capabilities: { markAbsentCancel: true, breakDelete: true },
            unclosed: { rows: [{ record_id: 9, record_version: 'v1', proposed_clock_out: { time: '20:00' }, phone: 'x' }] } });
        assert.deepEqual(today().unclosed.rows, [{ record_id: 9 }]);
        assert.equal(today().capabilities, undefined);
        setSeparateCopy(true);
        assert.deepEqual(today().unclosed.rows, [{ record_id: 9, record_version: 'v1', proposed_clock_out: { time: '20:00' } }]);
        assert.deepEqual(today().capabilities, { markAbsentCancel: true });
    });
});
