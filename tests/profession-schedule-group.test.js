'use strict';

// The schedule group of a profession is chosen in its card (owner 2027-01-01); it moves people in the schedule only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const groups = require('../services/staffDisplayGroups');
const { normalizeProfessionCatalogRow } = require('../services/professions');
const access = require('../services/parkStaffScheduleAccess');
const scope = require('../services/businessContext');
const permissions = require('../services/accountAccessPolicy');

const root = path.resolve(__dirname, '..');
const code = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const contextOf = (professions, nodes = []) => groups.loadStaffDisplayGroupContext({ async query(sql) {
    return { rows: /FROM settings/.test(sql) ? [{ value: { nodes } }] : professions };
} });
const groupsOf = (staff, displayGroupContext) => groups.decorateStaffWithDisplayGroup(staff, { displayGroupContext }).display_groups;

test('the list offers every group and subgroup once and every option can be saved', () => {
    const options = groups.listProfessionScheduleGroupOptions();
    assert.equal(new Set(options.map(option => option.value)).size, options.length);
    assert.equal(new Set(options.map(option => option.label)).size, options.length);
    assert.ok(options.some(option => option.value === 'cafe/kitchen' && option.label.endsWith('→ Кухня')));
    assert.ok(!options.some(option => option.value.startsWith('ungrouped')));
    for (const { value } of options) assert.deepEqual(groups.normalizeProfessionScheduleGroupInput({ scheduleGroup: value }), { value });
});

test('an omitted field keeps the choice, an empty one clears it, an unknown one is refused', () => {
    const normalize = groups.normalizeProfessionScheduleGroupInput;
    assert.deepEqual(normalize({ title: 'X' }, 'cafe'), { value: 'cafe' });
    assert.deepEqual(normalize({ scheduleGroup: null }, 'cafe'), { value: null });
    assert.deepEqual(normalize({ schedule_group: '' }, 'cafe'), { value: null });
    for (const scheduleGroup of ['ungrouped', 'nope', 'cafe/nope', 5, {}]) assert.ok(normalize({ scheduleGroup }).error);
});

test('the saved choice beats the built-in rule and the structure node', async () => {
    const nodes = [{ id: 'hall', title: 'Hall', displayGroup: 'reception' }];
    const security = { role_type: 'security', department: 'security' };
    assert.deepEqual(groupsOf(security, await contextOf([])), ['tech']);
    const saved = await contextOf([{ key: 'security', schedule_group: 'cleaning', structure_node_id: 'hall', is_active: true }], nodes);
    assert.deepEqual(groupsOf(security, saved), ['cleaning']);
    // Archiving the profession or a value that no longer exists must not move anyone unexpectedly.
    assert.deepEqual(groupsOf(security, await contextOf([{ key: 'security', schedule_group: 'cleaning', is_active: false }])), ['cleaning']);
    assert.deepEqual(groupsOf(security, await contextOf([{ key: 'security', schedule_group: 'gone', is_active: true }])), ['tech']);
});

test('a person with two professions stands in both chosen groups', async () => {
    const context = await contextOf([
        { key: 'qa_one', schedule_group: 'cafe/kitchen', is_active: true },
        { key: 'qa_two', schedule_group: 'animators', is_active: true }
    ]);
    const staff = { role_type: 'qa_one', secondary_professions: ['qa_two'], department: 'admin' };
    assert.deepEqual([...groupsOf(staff, context)].sort(), ['animators', 'cafe']);
});

test('the card knows both where the profession stands and where it would stand automatically', async () => {
    const profession = { key: 'security', department: 'security' };
    const placements = groups.professionSchedulePlacements(profession,
        await contextOf([{ key: 'security', schedule_group: 'cafe/kitchen', is_active: true }]));
    assert.equal(placements.schedulePlacement.subgroupLabel, 'Кухня');
    assert.equal(placements.automaticSchedulePlacement.subgroupLabel, 'Охорона');
    assert.equal(normalizeProfessionCatalogRow({ key: 'cook', title: 'Кухар', schedule_group: 'cafe' }).scheduleGroup, 'cafe');
});

test('the page contract carries saved rules and stays the built-in one without them', async () => {
    const plain = groups.listStaffScheduleCategoryContract();
    assert.deepEqual(groups.listStaffScheduleCategoryContract(await contextOf([])), plain);
    const contract = groups.listStaffScheduleCategoryContract(await contextOf([{ key: 'qa_one', schedule_group: 'cafe/kitchen' }]));
    assert.deepEqual([contract.professionRules.qa_one.displayGroup, contract.professionRules.qa_one.subgroupKey], ['cafe', 'kitchen']);
    assert.equal(plain.professionRules.qa_one, undefined);
});

test('copying a week takes the people on screen once a group was chosen by hand', async () => {
    const page = code('js/staff-page.js').replace(/\r\n/g, '\n');
    const body = page.match(/function scheduleCopyWeekModeForDepartment\([\s\S]*?\n\}/)[0];
    const mode = contract => new Function('StaffState', 'SCHEDULE_COPY_RAW_DEPARTMENT_SAFE', `${body}; return scheduleCopyWeekModeForDepartment;`)(
        { scheduleCategoryContract: contract }, new Set(['animators', 'trampoline', 'cafe', 'cleaning']));
    const saved = groups.listStaffScheduleCategoryContract(await contextOf([{ key: 'animator', schedule_group: 'cafe' }]));
    assert.equal(mode(saved)('cafe'), 'explicit_staff_ids');
    assert.equal(mode(saved)('all'), 'all');
    assert.equal(mode(groups.listStaffScheduleCategoryContract())('cafe'), 'raw_department');
    assert.match(page, /hasSavedGroups: source\.hasSavedGroups === true/);
});

test('the migration only adds one nullable column', () => {
    const sql = code('db/migrations/545_profession_schedule_group.sql');
    for (const header of ['MIGRATION_KIND', 'SAFETY', 'ROLLBACK']) assert.match(sql, new RegExp(`^-- ${header}:`, 'm'));
    assert.equal(sql.replace(/--.*$/gm, '').replace(/\s+/g, ' ').trim(),
        'ALTER TABLE hr_professions ADD COLUMN IF NOT EXISTS schedule_group text;');
});

// ---------- Park ----------
function parkMiddleware({ member = true, allowed = true, rows = [{ id: 1, scheduleGroup: 'cafe' }], db } = {}) {
    const swap = [[access, 'hasCurrentParkScheduleMembership', () => member],
        [scope, 'resolveBusinessScope', () => ({ canWrite: true })],
        [permissions, 'resolveCapability', (_user, key) => ({ allowed: key === 'hr.staff.manage' && allowed })]];
    const saved = swap.map(([module, name]) => module[name]);
    const id = require.resolve('../services/parkProfessionDepartments');
    const cached = require.cache[id];
    swap.forEach(([module, name, value]) => { module[name] = value; });
    delete require.cache[id];
    const calls = [];
    const pool = db || { async query(sql, params) { calls.push({ sql, params }); return { rows }; } };
    const middleware = require(id).parkProfessionDepartments(pool);
    swap.forEach(([module, name], index) => { module[name] = saved[index]; });
    if (cached) require.cache[id] = cached; else delete require.cache[id];
    return { middleware, calls };
}
async function call(middleware, req, data) {
    const result = { status: 200 };
    const res = { locals: {}, status(value) { result.status = value; return this; }, json(body) { result.body = body; return this; } };
    await middleware({ user: { id: 7, username: 'qa', activeBusinessMembership: { organizationId: 2, businessId: 3 } }, ip: '127.0.0.1', ...req },
        res, () => { result.pending = res.json({ success: true, data }); });
    await result.pending;
    return result;
}
const patch = body => ({ method: 'PATCH', path: '/professions/1/schedule-group', body });

test('Park saves the group with the same guard as the department and records it in the log', async () => {
    const { middleware, calls } = parkMiddleware();
    const saved = await call(middleware, patch({ scheduleGroup: 'cafe' }));
    assert.deepEqual([saved.status, saved.body.data], [200, { id: 1, scheduleGroup: 'cafe' }]);
    assert.deepEqual(calls[0].params, [3, 2, 7, 1, 'cafe', 'qa', '127.0.0.1']);
    assert.match(calls[0].sql, /bm\.is_active AND om\.is_active[\s\S]*UPDATE hr_professions p SET schedule_group[\s\S]*INSERT INTO hr_audit_log/);
    for (const body of [{}, { scheduleGroup: 'nope' }, { scheduleGroup: 'cafe', title: 'Other' }, { schedule_group: 'cafe' }]) {
        assert.equal((await call(middleware, patch(body))).status, 400);
    }
    assert.equal(calls.length, 1, 'a refused value never reaches the database');
    for (const actor of [{ member: false }, { allowed: false }]) {
        const denied = parkMiddleware(actor);
        assert.equal((await call(denied.middleware, patch({ scheduleGroup: 'cafe' }))).status, 403);
        assert.equal(denied.calls.length, 0);
    }
    assert.equal((await call(parkMiddleware({ rows: [] }).middleware, patch({ scheduleGroup: null }))).status, 409);
});

test('the reduced Park card shows the saved group only to an editor', async () => {
    const db = { async query(sql) {
        if (/park_profession_departments/.test(sql)) return { rows: [] };
        if (/FROM settings/.test(sql)) return { rows: [] };
        if (/WHERE id = \$1/.test(sql)) return { rows: [{ schedule_group: 'cafe/kitchen' }] };
        return { rows: [{ key: 'security', schedule_group: 'cafe/kitchen', is_active: true }] };
    } };
    const read = { method: 'GET', path: '/professions/workspace/security' };
    const data = { profession: { id: 1, key: 'security', title: 'Охорона', department: 'security', is_active: true } };
    const editor = await call(parkMiddleware({ db }).middleware, read, data);
    assert.equal(editor.body.data.profession.scheduleGroup, 'cafe/kitchen');
    assert.equal(editor.body.data.profession.automaticSchedulePlacement.subgroupLabel, 'Охорона');
    const reader = await call(parkMiddleware({ db, allowed: false }).middleware, read, data);
    assert.equal(reader.body.data.profession.scheduleGroup, undefined);
    assert.equal(reader.body.data.parkDepartmentEditable, false);
});
