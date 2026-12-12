'use strict';

// Shared staff schedule scope resolver (access audit 2026-12-11, AC-02..AC-09).
const assert = require('node:assert/strict');
const test = require('node:test');

const {
    resolveScheduleScopeRight, loadStaffScheduleScope, loadLockedStaffScheduleScope, loadLockedTeamScheduleScope,
    canWriteScheduleTargets, canWriteScheduleSegments, buildScheduleAccess, structureNodeWithDescendants
} = require('../services/staffScheduleScope');
const { combineParkScheduleResponsibilities } = require('../services/parkScheduleResponsibilities');

const STRUCTURE = { nodes: [
    { id: 'hall' }, { id: 'bar', parentId: 'hall' }, { id: 'bar_night', parentId: 'bar' }, { id: 'kitchen' }
] };

const STAFF = [
    { id: 1, role_type: 'admin', position: '', secondary_professions: [], company_structure_node_id: 'hall', is_active: true },
    { id: 2, role_type: 'waiter', position: '', secondary_professions: [], company_structure_node_id: 'bar', is_active: true },
    { id: 3, role_type: 'animator', position: '', secondary_professions: [], company_structure_node_id: 'kitchen', is_active: true },
    { id: 4, role_type: 'reception', position: 'Середня каса', secondary_professions: [], company_structure_node_id: 'bar_night', is_active: true },
    { id: 5, role_type: 'cook', position: '', secondary_professions: ['waiter'], company_structure_node_id: 'kitchen', is_active: true },
    { id: 6, role_type: 'art_director', position: '', secondary_professions: [], company_structure_node_id: 'kitchen', is_active: true }
];

function fakeDb(profileStaffIds) {
    const calls = [];
    const db = {
        calls,
        async query(sql, params = []) {
            const text = String(sql).replace(/\s+/g, ' ').trim();
            calls.push(text);
            if (text.includes('FROM employee_profiles ep JOIN staff s')) {
                return { rows: STAFF.filter(row => profileStaffIds.includes(row.id)) };
            }
            if (text.startsWith('SELECT staff_id FROM employee_profiles')) {
                return { rows: profileStaffIds.map(staff_id => ({ staff_id })) };
            }
            if (text.includes("key = 'hr_company_structure'")) return { rows: [{ value: STRUCTURE }] };
            if (text.startsWith('SELECT id, role_type, position, secondary_professions FROM staff')) {
                const [professions, reception] = params;
                return { rows: STAFF.filter(row => professions.includes(row.role_type)
                    || row.secondary_professions.some(key => professions.includes(key))
                    || (row.role_type === 'reception' && reception)) };
            }
            if (text.startsWith('SELECT id, company_structure_node_id FROM staff')) {
                return { rows: STAFF.filter(row => params[0].includes(row.company_structure_node_id)) };
            }
            if (text.startsWith('SELECT id, is_active, company_structure_node_id')) {
                return { rows: STAFF.filter(row => params[0].includes(row.id)) };
            }
            if (text.startsWith('SELECT id FROM staff WHERE id = ANY')) return { rows: [] };
            throw new Error('Unexpected query: ' + text);
        }
    };
    return db;
}

const managerWith = (allow = [], deny = []) => ({ id: 77, role: 'manager', action_allowlist: allow, action_denylist: deny });

test('scope is taken from registry rights in the order business, profession, team (AC-03)', () => {
    assert.equal(resolveScheduleScopeRight({ role: 'animator' }), 'read');
    assert.equal(resolveScheduleScopeRight({ role: 'director' }), 'business');
    assert.equal(resolveScheduleScopeRight({ role: 'admin' }), 'business');
    assert.equal(resolveScheduleScopeRight(managerWith()), 'team');
    assert.equal(resolveScheduleScopeRight(managerWith(['hr.schedule.scope.profession'])), 'profession');
    assert.equal(resolveScheduleScopeRight(managerWith(['hr.schedule.scope.profession', 'hr.schedule.scope.business'])), 'business');
    assert.equal(resolveScheduleScopeRight({ role: 'admin', action_denylist: ['hr.schedule.manage'] }), 'read');
});

test('business scope reads no HR data, whatever profession the profile has', async () => {
    const db = fakeDb([1]);
    assert.deepEqual(await loadStaffScheduleScope(db, { id: 77, role: 'admin' }), { scope: 'business', editableStaffIds: null });
    assert.deepEqual(db.calls, []);
});

test('several profiles give the union of their responsibilities (AC-02)', async () => {
    const union = combineParkScheduleResponsibilities(['admin', 'art_director', 'waiter', 'admin']);
    assert.deepEqual(union.owners, ['admin', 'art_director']);
    assert.ok(union.professions.includes('waiter') && union.professions.includes('animator'));
    assert.equal(union.receptionPosition, 'середня каса');
    assert.equal(combineParkScheduleResponsibilities(['waiter', 'cook']), null);

    const scope = await loadStaffScheduleScope(fakeDb([1, 6]), managerWith(['hr.schedule.scope.profession']));
    assert.equal(scope.scope, 'profession');
    assert.deepEqual(scope.editableStaffIds, [2, 3, 4, 5]);
    assert.deepEqual(scope.middleCashierStaffIds, [4]);
    assert.deepEqual(scope.scheduleResponsibilities, ['admin', 'art_director']);
});

test('a responsibility profession without the profession right does not narrow: the team scope applies (AC-04)', async () => {
    const scope = await loadStaffScheduleScope(fakeDb([1]), managerWith());
    assert.equal(scope.scope, 'team');
    assert.deepEqual(scope.editableStaffIds, [1, 2, 4], 'hall with bar and bar_night under it');
});

test('the profession right without a responsibility profession falls back to the team scope', async () => {
    const scope = await loadStaffScheduleScope(fakeDb([2]), managerWith(['hr.schedule.scope.profession']));
    assert.equal(scope.scope, 'team');
    assert.deepEqual(scope.editableStaffIds, [2, 4]);
});

test('team scope is the structure node with every sub-node; several profiles give the union (AC-06)', async () => {
    assert.deepEqual(structureNodeWithDescendants(STRUCTURE, ['bar']), ['bar', 'bar_night']);
    assert.deepEqual(structureNodeWithDescendants(STRUCTURE, ['bar', 'kitchen']), ['bar', 'bar_night', 'kitchen']);
    assert.deepEqual(structureNodeWithDescendants({ nodes: [{ id: 'a', parentId: 'b' }, { id: 'b', parentId: 'a' }] }, ['a']).sort(), ['a'],
        'a cycle cannot widen the scope');
    const scope = await loadStaffScheduleScope(fakeDb([2, 3]), managerWith());
    assert.deepEqual(scope.editableStaffIds, [2, 3, 4, 5, 6]);
    assert.deepEqual(await loadStaffScheduleScope(fakeDb([]), managerWith()), { scope: 'team', editableStaffIds: [] });
});

test('the locked resolver applies the same rules and keeps only the requested targets', async () => {
    assert.equal(loadLockedTeamScheduleScope, loadLockedStaffScheduleScope);
    const team = await loadLockedStaffScheduleScope(fakeDb([1]), managerWith(), [2, 3, 4]);
    assert.deepEqual(team, { scope: 'team', editableStaffIds: [2, 4] });
    assert.equal(canWriteScheduleTargets(team, [2, 4]), true);
    assert.equal(canWriteScheduleTargets(team, [2, 3]), false);
    const profession = await loadLockedStaffScheduleScope(fakeDb([6]), managerWith(['hr.schedule.scope.profession']), [3, 2]);
    assert.equal(profession.scope, 'profession');
    assert.deepEqual(profession.editableStaffIds, [3]);
    assert.equal((await loadLockedStaffScheduleScope(fakeDb([1]), { id: 77, role: 'admin' }, [3])).scope, 'business');
    assert.equal((await loadLockedStaffScheduleScope(fakeDb([1]), { id: 77, role: 'animator' }, [3])).scope, 'read');
});

test('attendance uses the same scope as the plan (AC-05)', async () => {
    const user = managerWith(['hr.schedule.scope.profession']);
    assert.deepEqual(await loadStaffScheduleScope(fakeDb([6]), user, { attendance: true }),
        await loadStaffScheduleScope(fakeDb([6]), user));
    assert.deepEqual(await loadLockedStaffScheduleScope(fakeDb([6]), user, [3, 2], { attendance: true }),
        await loadLockedStaffScheduleScope(fakeDb([6]), user, [3, 2]));
});

test('profession scope writes only segments of its professions; other scopes are not segment-limited', () => {
    const scope = { scope: 'profession', editableStaffIds: [2, 4], scheduleProfessions: ['waiter'], middleCashierStaffIds: [4] };
    assert.equal(canWriteScheduleSegments(scope, 2, [{ professionKey: 'waiter' }]), true);
    assert.equal(canWriteScheduleSegments(scope, 2, [{ professionKey: 'reception' }]), false);
    assert.equal(canWriteScheduleSegments(scope, 4, [{ professionKey: 'reception' }]), true);
    assert.equal(canWriteScheduleSegments(scope, 2, [{ professionKey: 'waiter', additionalProfessionKeys: ['animator'] }]), false);
    assert.equal(canWriteScheduleSegments({ scope: 'team', editableStaffIds: [2] }, 2, [{ professionKey: 'animator' }]), true);
    assert.equal(canWriteScheduleTargets({ scope: 'read', editableStaffIds: [2] }, [2]), false);
});

test('scheduleAccess always carries scope, editableStaffIds, canExport and canCopyAll (AC-07/AC-08)', () => {
    assert.deepEqual(buildScheduleAccess({ role: 'hr' }, { scope: 'business', editableStaffIds: null }),
        { scope: 'business', editableStaffIds: null, canExport: true, canCopyAll: true });
    assert.deepEqual(buildScheduleAccess({ role: 'director', action_denylist: ['hr.schedule.export'] }, { scope: 'business', editableStaffIds: null }),
        { scope: 'business', editableStaffIds: null, canExport: false, canCopyAll: true });
    assert.deepEqual(buildScheduleAccess(managerWith(), { scope: 'team', editableStaffIds: [2] }),
        { scope: 'team', editableStaffIds: [2], canExport: false, canCopyAll: false });
    assert.deepEqual(buildScheduleAccess(managerWith(['hr.schedule.export']), { scope: 'profession', editableStaffIds: [3], scheduleProfessions: ['animator'] }),
        { scope: 'profession', editableStaffIds: [3], canExport: true, canCopyAll: false, scheduleProfessions: ['animator'] });
    assert.deepEqual(buildScheduleAccess({ role: 'animator' }, null), { scope: 'read', editableStaffIds: [], canExport: false, canCopyAll: false });
});

test('Hermes attendance apply is limited to the actor schedule scope (AC-09)', async () => {
    const { assertHermesAttendanceScope } = require('../routes/hermes-schedule');
    const rows = [{ previewRowId: 'r1', writePlan: { staffId: 2 } }, { previewRowId: 'r2', writePlan: { staffId: 3 } }];
    const db = fakeDb([1]);
    const query = db.query;
    db.query = async (sql, params) => String(sql).includes('hermes_attendance_imports')
        ? { rows: [{ preview_rows: rows }] } : query(sql, params);
    await assertHermesAttendanceScope(db, managerWith(), { previewId: 'p', selectedRowIds: ['r1'] });
    await assert.rejects(assertHermesAttendanceScope(db, managerWith(), { previewId: 'p', selectedRowIds: ['r1', 'r2'] }),
        error => error.statusCode === 403 && error.code === 'schedule_team_scope_required');
    await assertHermesAttendanceScope(db, { id: 77, role: 'director' }, { previewId: 'p', selectedRowIds: ['r1', 'r2'] });
});

test('deadline owners without a schedule edit right get an HR warning (AC-04)', async () => {
    const { loadScheduleOwnerAccessWarnings, SCHEDULE_OWNER_ACCESS_WARNING } = require('../services/parkScheduleDeadlineTasks');
    const users = {
        1: { id: 1, username: 'u1', role: 'admin' },
        2: { id: 2, username: 'u2', role: 'art_director' },
        3: { id: 3, username: 'u3', role: 'animator' }
    };
    const db = { async query(sql, params) {
        const text = String(sql);
        if (text.includes('session_revoked_at')) return { rows: [{ is_active: true, session_revoked_at: null, session_revoked_at_ms: null }] };
        if (text.includes('FROM users WHERE id')) return { rows: [{ ...users[params[0]], is_active: true }] };
        return { rows: [] };
    } };
    const warnings = await loadScheduleOwnerAccessWarnings(db, [1, 2, 3]);
    assert.equal(warnings.get(1), undefined, 'business right');
    assert.equal(warnings.get(3), SCHEDULE_OWNER_ACCESS_WARNING, 'no hr.schedule.manage');
    assert.equal(warnings.get(2), undefined, 'art_director holds hr.schedule.scope.profession by default');
});
