'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');

const RANGE = 'from=2026-09-13&to=2026-09-21';
const STAFF_ID = 9701;
const SHIFT_ID = 9801;
const PRIVATE = 'SYNTHETIC_PRIVATE_FIELD';
const READ_PATHS = [
    '/api/staff?active=true',
    `/api/staff/schedule?${RANGE}`,
    `/api/staff/schedule/hours?${RANGE}`,
    `/api/staff/attendance?${RANGE}`,
    '/api/staff/departments',
    '/api/staff/display-groups',
    `/api/staff/schedule/history/${STAFF_ID}/2026-09-14`,
    '/api/hr/professions'
];

const shift = {
    id: SHIFT_ID, staff_id: STAFF_ID, shift_date: '2026-09-14', profession_key: 'animator',
    planned_start: '10:00', planned_end: '18:00', break_minutes: 30, shift_type: 'regular'
};
const segment = {
    id: 9901, professionKey: 'animator', shiftStart: '10:00', shiftEnd: '18:00', breakMinutes: 30,
    additionalProfessionKeys: ['host'],
    additionalRoles: [{ professionKey: 'host', compensationMode: 'paid_hourly', payMultiplier: 0.5, policyVersion: 'fixture-v1' }]
};

function createPoolFixture() {
    const calls = [];
    const sideEffects = [];
    const scenario = { failCheckins: false, attendanceValidation: false, hrCheckoutTime: null };
    const pool = {
        async connect() {
            if (scenario.attendanceValidation) return { async query() { throw new Error('Unexpected attendance validation SQL'); }, release() {} };
            sideEffects.push('connect'); throw new Error('Unexpected write connection');
        },
        async query(sql, params = []) {
            const normalized = String(sql).replace(/\s+/g, ' ').trim();
            calls.push({ sql: normalized, params });
            assert.match(normalized, /^(SELECT|WITH)\b/i, 'schedule recovery may only read');
            let rows;
            if (normalized.startsWith('SELECT profession_id, department FROM park_profession_departments')) {
                rows = [];
            } else if (normalized.startsWith('SELECT EXISTS ( SELECT 1 FROM hr_time_records WHERE business_context IS DISTINCT FROM $1')) {
                rows = [{ ownership_conflict: false }];
            } else if (normalized.includes('FROM staff_substitutions agreement')) {
                assert.deepEqual(params, ['2026-09-13', '2026-09-21', 'event_genix']);
                rows = [{ id:'42', date:'2026-09-14', staff_id:STAFF_ID, role:'replacement', partial:true, hourlyRate:PRIVATE }];
            } else if (normalized.includes('FROM staff_schedule ss')) {
                assert.deepEqual(params, ['2026-09-13', '2026-09-21']);
                const row = {
                    id: 9601, staff_id: STAFF_ID, date: '2026-09-14', status: 'working',
                    name: 'Synthetic Park Worker', department: 'animators', position: 'Animator',
                    role_type: 'animator', profession_key: 'animator', secondary_professions: ['host'],
                    is_active: true, color: '#22aaaa', shift_start: '10:00', shift_end: '18:00',
                    hr_shift_id: SHIFT_ID, hr_profession_key: 'animator', hr_break_minutes: 30
                };
                if (normalized.startsWith('SELECT ss.*')) row.hr_segments = scenario.freelance
                    ? [{ ...segment, workMode: 'freelance', additionalRoles: [], additionalProfessionKeys: [],
                        rate: PRIVATE, estimatedAmount: PRIVATE }]
                    : [segment];
                rows = [row];
            } else if (normalized.startsWith('SELECT s.id, s.role_type, s.company_structure_node_id FROM employee_profiles ep JOIN staff s')) {
                assert.deepEqual(params, [9101]);
                rows = (scenario.viewerProfessions || (scenario.viewerProfession ? [scenario.viewerProfession] : []))
                    .map((role_type, index) => ({ id: 9100 - index, role_type, company_structure_node_id: scenario.viewerNode || null }));
            } else if (normalized.startsWith('SELECT id, company_structure_node_id FROM staff WHERE is_active IS TRUE AND company_structure_node_id = ANY')) {
                rows = (scenario.teamRows || []).filter(row => params[0].includes(row.company_structure_node_id));
            } else if (normalized.startsWith('SELECT id, role_type, position, secondary_professions FROM staff')) {
                assert.ok(params[0].includes('waiter') || params[0].includes('animator'));
                rows = [{ id: STAFF_ID + 1, role_type: 'waiter', position: 'Waiter', secondary_professions: [] },
                    { id: STAFF_ID, role_type: 'animator', position: 'Animator', secondary_professions: [] }]
                    .filter(row => params[0].includes(row.role_type));
            } else if (normalized.startsWith('SELECT DISTINCT s.id, s.department, s.role_type,')) {
                assert.deepEqual(params, [9101]);
                rows = scenario.selfRows || [];
            } else if (normalized.startsWith('SELECT staff.id,')) {
                rows = [{
                    id: STAFF_ID, name: 'Synthetic Park Worker', display_name: 'Synthetic Park Worker',
                    department: 'animators', position: 'Animator', role_type: 'animator',
                    secondary_professions: ['host'], professions: ['animator', 'host'],
                    is_active: true, is_freelance: false, hr_pool_status: 'core', color: '#22aaaa',
                    has_account: true, account_user_id: 9501, account_username: PRIVATE,
                    has_face_descriptor: true, card_source: 'hr_staff_card_light'
                }];
            } else if (normalized.startsWith('SELECT to_jsonb(hs) AS shift_row,')) {
                rows = [{
                    shift_row: shift, segment_id: segment.id, profession_key: 'animator',
                    planned_start: '10:00', planned_end: '18:00', break_minutes: 30,
                    additional_profession_keys: ['host'], additional_roles: segment.additionalRoles, sort_order: 0
                }];
            } else if (normalized.startsWith('SELECT * FROM hr_shifts')) {
                rows = [shift];
            } else if (normalized.includes('FROM hr_time_records tr FULL OUTER JOIN staff_checkins')) {
                rows = [{
                    staff_id: STAFF_ID, date: '2026-09-14', time_record_id: 9401,
                    clock_in: '2026-09-14T07:00:00.000Z', clock_out: '2026-09-14T15:00:00.000Z',
                    planned_start: '10:00', planned_end: '18:00', total_worked_minutes: 450,
                    late_minutes: 0, early_leave_minutes: 0, overtime_minutes: 0,
                    time_status: 'present', attendance_source: 'hr_time_records',
                    corrected_by: PRIVATE, correction_reason: PRIVATE, notes: PRIVATE,
                    compensation_snapshot: { privateField: PRIVATE, hourlyRate: 99999 }
                }];
            } else if (normalized.includes('FROM staff_checkins sc JOIN staff s')) {
                if (scenario.failCheckins) throw new Error('Synthetic journal failure');
                assert.doesNotMatch(normalized, /sc\.\*|descriptor|payroll|hourly_rate/i);
                rows = [{ date: '2026-09-27', check_in_time: '2026-09-27T06:12:00.000Z', check_out_time: null,
                    status: scenario.hrCheckoutTime ? 'checked_out' : 'checked_in',
                    hr_check_out_time: scenario.hrCheckoutTime, staff_name: 'Synthetic Park Worker', staff_id: STAFF_ID,
                    method: PRIVATE, descriptor: PRIVATE, hourly_rate: 99999 }];
            } else if (normalized.includes('FROM hr_audit_log')) {
                assert.deepEqual(params, [STAFF_ID, '2026-09-14', 50]);
                rows = [{
                    id: 9301, action: 'staff_schedule_update', staff_id: STAFF_ID,
                    performed_by: 'Synthetic Operator', created_at: '2026-09-14T06:00:00.000Z', ip_address: PRIVATE,
                    details: { date: '2026-09-14', before: { shift_start: '09:00', hourly_rate: PRIVATE },
                        after: { shift_start: '10:00', hourly_rate: PRIVATE }, salary: PRIVATE }
                }];
            } else if (normalized.includes("FROM settings WHERE key = 'hr_company_structure'")) {
                rows = [{ value: { nodes: scenario.structureNodes || [] } }];
            } else if (normalized.startsWith('SELECT key, structure_node_id FROM hr_professions')) {
                rows = [];
            } else if (normalized.includes('FROM hr_professions ORDER BY')) {
                rows = [{ id: 9201, key: 'animator', title: 'Animator', department: 'animators',
                    color: '#22aaaa', is_active: true, checklist: [] }];
            } else if (normalized.startsWith('WITH profession_assignments')) {
                rows = [{ profession_key: 'animator', staff_id: STAFF_ID, staff_name: 'Synthetic Park Worker',
                    department: 'animators', is_active: true, is_primary: true,
                    explicit_hourly_rate: 98765, fallback_hourly_rate: 99999, rate_unit: 'hour' }];
            } else if (/FROM (staff_shift_preferences|hr_staff_profession_checklist_progress|hr_profession_checklist_items|training_courses)\b/.test(normalized)) {
                rows = [];
            } else {
                throw new Error(`Unexpected Park schedule fixture query: ${normalized}`);
            }
            return { rows: structuredClone(rows), rowCount: rows.length };
        }
    };
    return { pool, calls, sideEffects, scenario };
}

async function withActualRouters(run) {
    const savedCache = new Map(Object.entries(require.cache));
    const fixture = createPoolFixture();
    const state = { actor: {} };
    let server;
    function installMock(modulePath, exports) {
        const id = require.resolve(modulePath);
        require.cache[id] = { id, filename: id, loaded: true, exports };
    }
    try {
        for (const modulePath of ['../middleware/auth', '../routes/staff', '../routes/hr']) {
            delete require.cache[require.resolve(modulePath)];
        }
        installMock('../db', { pool: fixture.pool });
        installMock('../utils/logger', { createLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) });
        // These modules are outside the read path. Loading or calling providers,
        // account writes, payroll writes or upload handlers is not part of this fixture.
        const unusedServices = [
            'telegram', 'websocket', 'accountSecurity', 'payroll', 'payrollSettlement',
            'staffLifecycle', 'accountLinking', 'accountOnboarding', 'staffScheduleWorkbook',
            'costumeInventory', 'taskExecution', 'taskPerformancePolicy', 'hrOnboarding',
            'professionChecklists', 'hrVacancyPlatformFormatter', 'hrPayrollPeriod',
            'hrPayrollSchemes', 'hrPayrollProfiles', 'liveMultiSegmentQa', 'hrStaffDocuments',
            'hrStaffMedicalBook', 'hrStaffResources', 'hrAttendanceDocuments',
            'hrAttendanceDocumentsPdf'
        ];
        for (const name of unusedServices) {
            installMock(`../services/${name}`, new Proxy({}, {
                get(_target, key) {
                    return () => {
                        fixture.sideEffects.push(`${name}.${String(key)}`);
                        throw new Error(`Unexpected service call: ${name}.${String(key)}`);
                    };
                }
            }));
        }
        installMock('../services/booking', { getKyivDateStr: () => '2026-09-27' });
        const { applyMembershipAccess, buildMembershipAccess } = require('../services/businessMembership');
        const actualAuth = require('../middleware/auth');
        const authenticateFixture = (req, res, next) => {
            if (state.actor.unauthenticated) return res.status(401).json({ success: false, code: 'auth_required' });
            const context = req.headers['x-business-context'] || 'event_genix';
            const principal = { id: 9101, username: 'synthetic_schedule_reader', role: state.actor.role || 'director',
                business_contexts: ['event_genix', 'dar', 'crm', 'maysternya_doli'], default_business_context: 'event_genix' };
            const registry = ['event_genix', 'dar', 'crm', 'maysternya_doli'].map((key, index) => ({
                business_id: index + 1,
                organization_id: state.actor.otherOrganization && key === 'event_genix' ? 2 : 1,
                context_key: key,
                access_mode: state.actor.compatibility && key === 'event_genix' ? 'compatibility' : 'membership',
                business_status: state.actor.inactive && key === 'event_genix' ? 'inactive' : 'active',
                organization_status: state.actor.inactiveOrganization && key === 'event_genix' ? 'inactive' : 'active'
            }));
            const memberships = registry.filter(row => !(state.actor.revoked && row.context_key === 'event_genix')
                && !(state.actor.compatibility && row.context_key === 'event_genix'))
                .map(row => ({ ...row, organization_id: state.actor.otherOrganization && row.context_key === 'event_genix'
                    ? 1 : row.organization_id, role: principal.role, organization_role: 'member',
                    business_modules: [], is_default: row.context_key === 'event_genix',
                    action_allowlist: state.actor.allow || [], action_denylist: state.actor.deny || [] }));
            req.user = applyMembershipAccess(principal, buildMembershipAccess(principal, memberships, context, registry));
            if (state.actor.staleActiveBusinessId && req.user.activeBusinessMembership) {
                req.user.activeBusinessMembership = { ...req.user.activeBusinessMembership, businessId: 999 };
            }
            return next();
        };
        installMock('../middleware/auth', { ...actualAuth, authenticateToken: authenticateFixture });
        const app = express();
        app.use(express.json());
        app.use('/api/staff', require('../routes/staff'));
        app.use('/api/hr', authenticateFixture, require('../routes/hr'));
        server = await new Promise(resolve => {
            const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
        });
        const origin = `http://127.0.0.1:${server.address().port}`;
        async function request(path, options = {}) {
            const response = await fetch(origin + path, {
                method: options.method || 'GET',
                headers: { 'X-Business-Context': options.context || 'event_genix', 'Content-Type': 'application/json' },
                ...(options.body ? { body: JSON.stringify(options.body) } : {})
            });
            const text = await response.text();
            return { status: response.status, body: text ? JSON.parse(text) : null, text };
        }
        await run({ ...fixture, state, request });
        assert.deepEqual(fixture.sideEffects, [], 'no provider, write or upload service was called');
    } finally {
        if (server) {
            server.closeAllConnections();
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
        for (const id of Object.keys(require.cache)) if (!savedCache.has(id)) delete require.cache[id];
        for (const [id, cached] of savedCache) require.cache[id] = cached;
    }
}

test('Park schedule ownership through the actual Express staff and HR routers', async t => {
    await withActualRouters(async ({ state, scenario, request, calls }) => {
        await t.test('manual HR attendance reaches canonical validation only with both grants in Park', async () => {
            const routes = [['POST','/api/hr/clock-in'],['POST','/api/hr/clock-out'],['POST','/api/hr/mark-absent'],['PUT','/api/hr/records/12/correct']];
            scenario.attendanceValidation = true;
            try {
                for (const [method, path] of routes) {
                    state.actor = { role: 'animator', allow: ['hr.today.view','hr.schedule.manage'] };
                    assert.equal((await request(path, { method, body: {} })).status, 400, path);
                    for (const deny of ['hr.schedule.manage']) {
                        state.actor = { role: 'admin', deny: [deny] };
                        assert.equal((await request(path, { method, body: {} })).status, 403, deny + path);
                    }
                    state.actor = { role: 'admin' };
                    for (const context of ['dar','crm','maysternya_doli']) {
                        assert.equal((await request(path, { method, context, body: {} })).status, 403, context + path);
                    }
                }
            } finally { scenario.attendanceValidation = false; }
        });
        await t.test('Park administrators and senior managers with the business-wide grant keep full schedule scope', async () => {
            for (const [role, profession] of [['admin', 'admin'], ['senior_manager', 'senior_manager']]) {
                state.actor = { role };
                scenario.viewerProfession = profession;
                try {
                    const roster = await request(READ_PATHS[0]);
                    assert.equal(roster.status, 200, role);
                    assert.equal(roster.body.scheduleAccess.scope, 'business', role);
                    assert.equal(roster.body.scheduleAccess.editableStaffIds, null, role);
                } finally {
                    delete scenario.viewerProfession;
                }
            }
        });
        await t.test('the profession scope comes from hr.schedule.scope.profession and the HR shift writer uses the same scope (AC-05)', async () => {
            state.actor = { role: 'admin', deny: ['hr.schedule.scope.business'], allow: ['hr.schedule.scope.profession'] };
            scenario.viewerProfession = 'admin';
            try {
                const roster = await request(READ_PATHS[0]);
                assert.equal(roster.status, 200);
                assert.equal(roster.body.scheduleAccess.scope, 'profession');
                assert.deepEqual(roster.body.scheduleAccess.editableStaffIds, [STAFF_ID + 1]);
                assert.equal(roster.body.scheduleAccess.canCopyAll, false);
                const outside = await request('/api/staff/schedule', { method: 'PUT', body: { staffId: STAFF_ID } });
                assert.equal(outside.status, 403);
                assert.equal(outside.body.code, 'schedule_team_scope_required');
                const legacy = await request('/api/hr/shifts', { method: 'POST', body: { staffId: STAFF_ID } });
                assert.equal(legacy.status, 403);
                assert.equal(legacy.body.code, 'HR_SCHEDULE_SCOPE_DENIED');
                const inside = await request('/api/hr/shifts', { method: 'POST', body: { staffId: STAFF_ID + 1 } });
                assert.notEqual(inside.body?.code, 'HR_SCHEDULE_SCOPE_DENIED');
                const copyWeek = await request('/api/hr/shifts/copy-week', { method: 'POST', body: {} });
                assert.equal(copyWeek.status, 403);
                assert.equal(copyWeek.body.code, 'HR_SCHEDULE_SCOPE_DENIED');
            } finally {
                delete scenario.viewerProfession;
            }
        });
        await t.test('several profiles with the profession right give the union of their responsibilities (AC-02)', async () => {
            state.actor = { role: 'admin', deny: ['hr.schedule.scope.business'], allow: ['hr.schedule.scope.profession'] };
            scenario.viewerProfessions = ['admin', 'art_director', 'waiter'];
            try {
                const roster = await request(READ_PATHS[0]);
                assert.equal(roster.status, 200);
                assert.equal(roster.body.scheduleAccess.scope, 'profession');
                assert.deepEqual(roster.body.scheduleAccess.editableStaffIds, [STAFF_ID + 1, STAFF_ID]);
                assert.ok(roster.body.scheduleAccess.scheduleProfessions.includes('animator'));
                assert.ok(roster.body.scheduleAccess.scheduleProfessions.includes('waiter'));
            } finally {
                delete scenario.viewerProfessions;
            }
        });
        await t.test('a Park responsibility profession without the profession right does not narrow: the team scope applies (AC-03/AC-04)', async () => {
            state.actor = { role: 'admin', deny: ['hr.schedule.scope.business'] };
            scenario.viewerProfession = 'admin';
            scenario.viewerNode = 'hall';
            scenario.structureNodes = [{ id: 'hall' }, { id: 'bar', parentId: 'hall' }, { id: 'kitchen' }];
            scenario.teamRows = [{ id: STAFF_ID, company_structure_node_id: 'bar' }, { id: STAFF_ID + 3, company_structure_node_id: 'kitchen' }];
            try {
                const roster = await request(READ_PATHS[0]);
                assert.equal(roster.status, 200);
                assert.equal(roster.body.scheduleAccess.scope, 'team');
                assert.deepEqual(roster.body.scheduleAccess.editableStaffIds, [STAFF_ID], 'structure node and its sub-nodes');
                assert.equal(roster.body.scheduleAccess.canCopyAll, false);
                assert.equal(roster.body.scheduleAccess.canExport, true, 'export is its own right');
                const outside = await request('/api/staff/schedule', { method: 'PUT', body: { staffId: STAFF_ID + 3 } });
                assert.equal(outside.status, 403);
                assert.equal(outside.body.code, 'schedule_team_scope_required');
            } finally {
                for (const key of ['viewerProfession', 'viewerNode', 'structureNodes', 'teamRows']) delete scenario[key];
            }
        });
        await t.test('schedule reads always return scheduleAccess and export follows hr.schedule.export (AC-07/AC-08)', async () => {
            state.actor = { role: 'hr' };
            const schedule = await request(READ_PATHS[1]);
            assert.equal(schedule.status, 200);
            assert.deepEqual(
                { scope: schedule.body.scheduleAccess.scope, canExport: schedule.body.scheduleAccess.canExport,
                    canCopyAll: schedule.body.scheduleAccess.canCopyAll, editableStaffIds: schedule.body.scheduleAccess.editableStaffIds },
                { scope: 'business', canExport: true, canCopyAll: true, editableStaffIds: null });
            state.actor = { role: 'director', deny: ['hr.schedule.export'] };
            const denied = await request('/api/staff/schedule/export-xlsx', { method: 'POST', body: {} });
            assert.equal(denied.status, 403);
            assert.equal(denied.body.code, 'schedule_export_forbidden');
            assert.equal((await request(READ_PATHS[0])).body.scheduleAccess.canExport, false);
            state.actor = { role: 'animator' };
            const reader = await request(READ_PATHS[0]);
            assert.equal(reader.body.scheduleAccess?.scope ?? 'read', 'read');
        });
        await t.test('schedule roster identifies only the viewer and returns a department for an absent row', async () => {
            state.actor = { deny: ['hr.payroll.view'] };
            const path = READ_PATHS[0] + '&includeSelf=true';
            try {
                scenario.selfRows = [{ id: STAFF_ID + 1, department: 'animators', role_type: 'animator', name: PRIVATE }];
                const response = await request(path);
                assert.equal(response.status, 200);
                assert.deepEqual(response.body.self, { staffId: STAFF_ID + 1, department: 'animators' });
                assert.ok(!response.body.data.some(row => row.id === STAFF_ID + 1));
                assert.equal((await request(READ_PATHS[0])).body.self, undefined);

                scenario.selfRows.push({ id: STAFF_ID + 2, department: 'reception', role_type: 'reception' });
                assert.equal((await request(path)).body.self, null);

                scenario.selfRows = [];
                assert.equal((await request(path)).body.self, null);
            } finally {
                delete scenario.selfRows;
            }
        });
        await t.test('all schedule GET dependencies load using real handlers and preserve operational values', async () => {
            state.actor = { deny: ['hr.payroll.view'] };
            const responses = new Map();
            for (const path of READ_PATHS) {
                const result = await request(path);
                assert.equal(result.status, 200, `${path}: ${result.text}`);
                assert.equal(result.body.success, true, path);
                responses.set(path, result.body);
            }
            const roster = responses.get(READ_PATHS[0]);
            assert.equal(roster.data[0].id, STAFF_ID);
            assert.equal(roster.data[0].display_group, 'animators');
            const { dayLock, ...rosterAccess } = roster.scheduleAccess;
            assert.equal(dayLock.enabled, true, 'past days stay closed by default');
            assert.match(dayLock.today, /^\d{4}-\d{2}-\d{2}$/);
            assert.deepEqual(dayLock.grants, []);
            assert.deepEqual(rosterAccess, {
                scope: 'business',
                editableStaffIds: null,
                canExport: true,
                canCopyAll: true,
                readOnly: false,
                editable: true,
                canCreateStaff: true,
                businessContext: 'event_genix',
                owner: 'park',
                source: 'park_staff_schedule_ownership'
            });
            const schedule = responses.get(READ_PATHS[1]);
            assert.equal(schedule.data[0].date, '2026-09-14');
            assert.equal(schedule.data[0].shift_start, '10:00');
            assert.equal(schedule.data[0].shift_end, '18:00');
            assert.equal(schedule.data[0].plannedMinutes, 450);
            assert.equal(schedule.data[0].segments[0].professionKey, 'animator');
            assert.deepEqual(schedule.shiftSubstitutions, [
                { id:'42', date:'2026-09-14', staff_id:STAFF_ID, role:'replacement', partial:true }
            ]);
            const { dayLock: scheduleDayLock, ...scheduleAccess } = schedule.scheduleAccess;
            assert.deepEqual(scheduleDayLock, dayLock, 'roster and schedule share one lock state');
            assert.deepEqual(scheduleAccess, {
                scope: 'business',
                editableStaffIds: null,
                canExport: true,
                canCopyAll: true,
                readOnly: false,
                editable: true,
                canCreateStaff: true,
                businessContext: 'event_genix',
                owner: 'park',
                source: 'park_staff_schedule_ownership'
            });
            assert.equal(responses.get(READ_PATHS[2]).data[STAFF_ID].totalHours, 7.5);
            assert.equal(responses.get(READ_PATHS[3]).data[0].staff_id, STAFF_ID);
            assert.equal(responses.get(READ_PATHS[6]).data[0].action, 'staff_schedule_update');
            assert.ok(responses.get(READ_PATHS[7]).data.some(item => item.key === 'animator'));
            for (const [path, body] of responses) {
                const text = JSON.stringify(body);
                assert.equal(text.includes(PRIVATE), false, `${path} excludes private fields`);
                assert.doesNotMatch(text, /"(?:hourlyRate|hourly_rate|explicitRate|fallbackRate|compensation_snapshot|account_username|ip_address)"/, path);
            }
        });

        await t.test('Park schedule serves the freelance mode while financial fields stay private', async () => {
            state.actor = { deny: ['hr.payroll.view'] };
            scenario.freelance = true;
            try {
                const response = await request(READ_PATHS[1]);
                assert.equal(response.status, 200);
                const [block] = response.body.data[0].segments;
                assert.equal(block.id, segment.id);
                assert.equal(block.workMode, 'freelance');
                assert.equal(Object.hasOwn(block, 'rate'), false);
                assert.equal(Object.hasOwn(block, 'estimatedAmount'), false);
            } finally {
                scenario.freelance = false;
            }
        });

        await t.test('other businesses, revoked and inactive Park memberships never reach domain queries', async () => {
            for (const actor of [{}, { revoked: true }, { inactive: true }]) {
                state.actor = actor;
                const contexts = Object.keys(actor).length ? ['event_genix'] : ['dar', 'crm', 'maysternya_doli'];
                for (const context of contexts) {
                    for (const path of READ_PATHS) {
                        const count = calls.length;
                        const result = await request(path, { context });
                        assert.equal(result.status, 403, `${context} ${path}`);
                        assert.equal(calls.length, count, `${context} ${path} must not query`);
                    }
                }
            }
        });

        await t.test('aggregate and conflicting business selectors cannot widen Park reads', async () => {
            state.actor = {};
            for (const suffix of ['businessScope=all', 'businessScope=multi&businessContexts=event_genix,dar', 'business_context=dar']) {
                const count = calls.length;
                const result = await request(`/api/staff/schedule?${RANGE}&${suffix}`);
                assert.equal(result.status, 403, suffix);
                assert.equal(calls.length, count, suffix);
            }
        });

        await t.test('explicit schedule capability deny keeps all Park recovery reads closed', async () => {
            state.actor = { deny: ['hr.schedule.view'] };
            for (const path of READ_PATHS) {
                const count = calls.length;
                const result = await request(path);
                assert.equal(result.status, 403, path);
                assert.equal(calls.length, count, path);
            }
        });

        await t.test('existing attendance role and HR profession capability checks remain effective', async () => {
            state.actor = { role: 'security', allow: ['hr.schedule.view'], deny: ['hr.staff.view'] };
            assert.equal((await request(`/api/staff/schedule?${RANGE}`)).status, 200);
            for (const path of [`/api/staff/attendance?${RANGE}`, '/api/hr/professions']) {
                const count = calls.length;
                const result = await request(path);
                assert.equal(result.status, 403, path);
                assert.equal(calls.length, count, path);
                if (path === '/api/hr/professions') assert.equal(result.body.code, 'HR_CAPABILITY_REQUIRED');
            }
        });

        await t.test('schedule-only principal cannot use payroll or unrelated HR routes', async () => {
            state.actor = { deny: ['hr.payroll.view', 'hr.staff.manage', 'hr.staff.view'] };
            const roster = await request(READ_PATHS[0]);
            assert.equal(roster.status, 200);
            assert.equal(roster.body.scheduleAccess.canCreateStaff, undefined);
            const denied = [
                ['POST', '/api/staff'], ['DELETE', '/api/staff/9701'],
                ['GET', '/api/staff/face-descriptors'], ['GET', '/api/staff/payroll'],
                ['GET', '/api/staff/schedule/check/2026-09-14'],
                ['GET', '/api/hr/salary'], ['GET', '/api/hr/shifts'],
                ['POST', '/api/hr/professions'], ['POST', '/api/hr/shifts'],
                ['HEAD', `/api/staff/schedule?${RANGE}`]
            ];
            for (const [method, path] of denied) {
                const count = calls.length;
                const result = await request(path, { method });
                assert.equal(result.status, 403, `${method} ${path}`);
                assert.equal(calls.length, count, `${method} ${path}`);
            }
        });

        await t.test('unauthenticated reads and malformed period keep the existing errors', async () => {
            state.actor = { unauthenticated: true };
            let count = calls.length;
            assert.equal((await request('/api/staff')).status, 401);
            assert.equal(calls.length, count);
            state.actor = {};
            for (const path of ['/api/staff/schedule', '/api/staff/schedule/hours', '/api/staff/attendance?from=invalid']) {
                count = calls.length;
                const result = await request(path);
                assert.equal(result.status, 400, path);
                assert.equal(result.body.success, false, path);
                assert.equal(result.body.scheduleAccess, undefined, 'errors must not become successful read-only payloads');
                assert.equal(calls.length, count, path);
            }
        });
    });
});

test('Park Check-in journal is an exact, non-biometric GET on the real Express staff router', async t => {
    await withActualRouters(async ({ state, scenario, request, calls }) => {
        await t.test('Park today viewer receives only date, time, status and safe display name', async () => {
            state.actor = { deny: ['hr.schedule.view', 'hr.staff.view', 'hr.payroll.view'] };
            const result = await request('/api/staff/checkins');
            assert.equal(result.status, 200, result.text);
            assert.deepEqual(result.body, { success: true, date: '2026-09-27', data: [{
                date: '2026-09-27', check_in_time: '2026-09-27T06:12:00.000Z', check_out_time: null,
                status: 'checked_in', staff_name: 'Synthetic Park Worker'
            }] });
            assert.equal(result.text.includes(PRIVATE), false);
            assert.doesNotMatch(result.text, /staff_id|descriptor|hourly_rate|method|payroll/i);
            assert.equal(calls.at(-1).params[0], '2026-09-27');
            assert.equal((await request('/api/staff/face-descriptors')).status, 403);
        });

        await t.test('manual HR departure is projected with its original instant and journal fields', async () => {
            state.actor = {};
            scenario.hrCheckoutTime = new Date('2026-09-27T14:42:00.000Z');
            try {
                const result = await request('/api/staff/checkins');
                assert.equal(result.status, 200, result.text);
                assert.equal(result.body.data[0].check_out_time, '2026-09-27T14:42:00.000Z');
                assert.equal(result.body.data[0].status, 'checked_out');
                assert.equal(Object.hasOwn(result.body.data[0], 'hr_check_out_time'), false);
            } finally {
                scenario.hrCheckoutTime = null;
            }
        });

        await t.test('missing capability, foreign context, mismatched organization and revoked membership deny before SQL', async () => {
            for (const [actor, context] of [
                [{ deny: ['hr.today.view'] }, 'event_genix'],
                [{ role: 'security', allow: ['hr.schedule.view'], deny: ['hr.today.view'] }, 'event_genix'],
                [{}, 'dar'], [{}, 'crm'], [{ otherOrganization: true }, 'event_genix'],
                [{ revoked: true }, 'event_genix'], [{ compatibility: true }, 'event_genix'],
                [{ staleActiveBusinessId: true }, 'event_genix'],
                [{ inactive: true }, 'event_genix'], [{ inactiveOrganization: true }, 'event_genix']
            ]) {
                state.actor = actor;
                const count = calls.length;
                const result = await request('/api/staff/checkins', { context });
                assert.equal(result.status, 403, `${JSON.stringify(actor)} ${context}: ${result.text}`);
                assert.equal(calls.length, count);
            }
        });

        await t.test('aggregate selectors, invalid date, server errors and non-GET paths stay closed', async () => {
            state.actor = {};
            for (const suffix of ['businessScope=all', 'businessScope=multi&businessContexts=event_genix,dar',
                'business_context=dar']) {
                const count = calls.length;
                assert.equal((await request(`/api/staff/checkins?${suffix}`)).status, 403, suffix);
                assert.equal(calls.length, count);
            }
            for (const date of ['2026-02-30', 'not-a-date']) {
                const count = calls.length;
                assert.equal((await request(`/api/staff/checkins?date=${date}`)).status, 400);
                assert.equal(calls.length, count);
            }
            scenario.failCheckins = true;
            const failure = await request('/api/staff/checkins?date=2026-09-27');
            assert.equal(failure.status, 500);
            assert.equal(failure.body.success, false);
            scenario.failCheckins = false;
            for (const [method, path] of [
                ['HEAD', '/api/staff/checkins'], ['POST', '/api/staff/checkins'],
                ['POST', '/api/staff/checkin'], ['POST', '/api/staff/checkout'],
                ['GET', '/api/staff/face-descriptors'], ['POST', '/api/staff/9701/face-descriptor']
            ]) {
                const count = calls.length;
                assert.equal((await request(path, { method })).status, 403, `${method} ${path}`);
                assert.equal(calls.length, count);
            }
        });
    });
});
