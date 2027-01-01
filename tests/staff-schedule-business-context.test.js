'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { projectParkStaffSchedulePayload } = require('../services/parkStaffScheduleProjection');

const root = path.resolve(__dirname, '..');
const apiCode = fs.readFileSync(path.join(root, 'js/api.js'), 'utf8');
const staffCode = fs.readFileSync(path.join(root, 'js/staff-page.js'), 'utf8');
const dateRange = ['2026-09-13', '2026-09-21'];

function response(status, body) {
    return {
        status,
        ok: status >= 200 && status < 300,
        headers: { get() { return null; } },
        async json() { return body; },
        clone() { return response(status, body); }
    };
}

function loadSchedule(fetchImpl, businessContext = 'event_genix', role = 'director') {
    const user = {
        id: 9701,
        role,
        activeBusinessContext: businessContext,
        businessContextPolicy: {
            allowed: ['event_genix', 'park_restaurant'],
            defaultContext: 'event_genix'
        }
    };
    const storage = new Map([
        ['pzp_token', 'test-access-token'],
        ['pzp_access_token', 'test-access-token'],
        ['pzp_current_user', JSON.stringify(user)]
    ]);
    const elements = new Map();
    for (const id of ['copyWeekBtn', 'exportExcelBtn', 'printBtn']) {
        elements.set(id, { style: {}, hidden: false, disabled: false, setAttribute() {} });
    }
    const context = {
        console: { warn() {}, error() {}, log() {} },
        URL,
        URLSearchParams,
        Date,
        AbortController,
        setTimeout,
        clearTimeout,
        CONFIG: { STORAGE: { CURRENT_USER: 'pzp_current_user', SESSION: 'pzp_session' } },
        AppState: { currentUser: user },
        localStorage: {
            getItem: key => storage.get(key) || null,
            setItem: (key, value) => storage.set(key, String(value)),
            removeItem: key => storage.delete(key)
        },
        window: {
            location: { origin: 'http://localhost', pathname: '/staff', search: `?businessContext=${businessContext}`, href: `http://localhost/staff?businessContext=${businessContext}` },
            history: { replaceState() {} }
        },
        document: {
            documentElement: { classList: { contains() { return false; } } },
            addEventListener() {},
            getElementById: id => elements.get(id) || null,
            querySelector() { return null; }
        },
        fetch: fetchImpl,
        showNotification() {}
    };
    context.window.self = context.window;
    context.window.top = context.window;
    vm.createContext(context);
    vm.runInContext(apiCode, context, { filename: 'js/api.js' });
    vm.runInContext(staffCode.replace('window.StaffSchedulePage = {', `
window.scheduleReads = {
    state: StaffState,
    fetchHrProfessions,
    fetchStaff,
    fetchSchedule,
    fetchScheduleAttendance,
    renderScheduleGroupDayCounts,
    fetchScheduleHistory,
    saveScheduleEntry,
    replaceScheduleEntry,
    clearScheduleReplacement,
    bulkSaveSchedule,
    copyWeekSchedule,
    syncScheduleRangeActionAvailability,
    validateSchedulePlan,
    schedulePaidRolePreview,
    schedulePaidRoleOptions,
    usePlan(entry) {
        const segments = scheduleEntrySegmentsForUi(entry, entry.profession_key);
        readSchedulePlanSegments = () => segments;
        return segments;
    }
};
window.StaffSchedulePage = {`), context, { filename: 'js/staff-page.js' });
    return { api: context.window.scheduleReads, elements, context, storage };
}

test('all schedule mutations use the authenticated client and selected business context', async () => {
    const calls = [];
    const { api } = loadSchedule(async (url, options) => {
        calls.push({ url, options });
        return response(200, { success: true, data: {}, count: 1 });
    });
    await api.saveScheduleEntry(9701, dateRange[0], '10:00', '18:00', 'working', 'note');
    await api.replaceScheduleEntry(12, 9702, 'replacement');
    await api.clearScheduleReplacement(12);
    await api.bulkSaveSchedule([{ staffId: 9701, date: dateRange[0], status: 'dayoff' }]);
    await api.copyWeekSchedule('2026-09-14', '2026-09-21', { staffIds: [9701] });
    assert.equal(calls.length, 5);
    for (const call of calls) {
        assert.equal(call.options.headers['X-Business-Context'], 'event_genix', call.url);
        assert.equal(call.options.headers.Authorization, 'Bearer test-access-token', call.url);
    }
});

const reads = [
    ['fetchHrProfessions', [], '/api/hr/professions'],
    ['fetchStaff', [], '/api/staff?active=true'],
    ['fetchSchedule', dateRange, '/api/staff/schedule?'],
    ['fetchScheduleAttendance', dateRange, '/api/staff/attendance?'],
    ['fetchScheduleHistory', [9701, dateRange[0]], '/api/staff/schedule/history/9701/']
];

for (const businessContext of ['event_genix', 'park_restaurant']) {
    test(`all schedule read dependencies send the selected ${businessContext} context`, async () => {
        const calls = [];
        const { api } = loadSchedule(async (url, options) => {
            calls.push({ url, options });
            return response(200, { success: true, data: [], departments: {} });
        }, businessContext);
        for (const [name, args, prefix] of reads) {
            const result = await api[name](...args);
            assert.equal(result.success, true, name);
            const call = calls.at(-1);
            assert.ok(call.url.startsWith(prefix), name);
            assert.equal(call.options.headers['X-Business-Context'], businessContext, name);
            assert.equal(call.options.headers.Authorization, 'Bearer test-access-token', name);
        }
        assert.equal(calls.length, reads.length);
    });
}

test('range and history reads preserve cancellation through the shared client', async () => {
    const controller = new AbortController();
    controller.abort();
    const { api } = loadSchedule(async (_url, options) => {
        assert.equal(options.signal, controller.signal);
        options.signal.throwIfAborted();
    });
    for (const [name, args] of reads.slice(2)) {
        const result = await api[name](...args, { signal: controller.signal });
        assert.equal(result.success, false, name);
        assert.equal(result.aborted, true, name);
    }
});

test('denied schedule reads retain the server error without retrying another business', async () => {
    const calls = [];
    const { api } = loadSchedule(async (url, options) => {
        calls.push({ url, options });
        return response(403, { success: false, code: 'staff_not_migrated', error: 'Staff unavailable for this business' });
    }, 'park_restaurant');
    for (const [name, args] of reads.filter(([name]) => ['fetchSchedule', 'fetchScheduleHistory'].includes(name))) {
        const result = await api[name](...args);
        assert.equal(result.success, false, name);
        assert.equal(result.error, 'Staff unavailable for this business', name);
    }
    assert.equal(calls.length, 2);
    assert.ok(calls.every(call => call.options.headers['X-Business-Context'] === 'park_restaurant'));
});

test('denied attendance remains unavailable and never supplies stale attendance', async () => {
    const { api } = loadSchedule(async () => response(403, { success: false, error: 'Denied' }));
    api.state.attendance = { '9701_2026-09-13': { staff_id: 9701 } };
    const result = await api.fetchScheduleAttendance(...dateRange);
    assert.equal(result.success, true);
    assert.equal(result.unavailable, true);
    assert.deepEqual(Object.keys(result.attendance), []);
    assert.equal(result.attendanceSummary, null);
});

test('department counts distinguish unavailable attendance, no arrival yet and a recorded arrival', async () => {
    const today = dateRange[0];
    const source = 'hr_time_records+staff_checkins';
    const staff = [{ id: 1 }, { id: '1' }, { id: 2 }];
    const row = { staff_id: 1, date: today };
    let reply;
    const { api } = loadSchedule(async () => reply);
    api.state.schedule = { ['1_' + today]: { status: 'working' }, ['2_' + today]: { status: 'dayoff' } };
    const header = (day = today) => api.renderScheduleGroupDayCounts('cafe', staff, [new Date(day + 'T12:00:00')], day);
    async function read(body, status = 200) {
        reply = response(status, body);
        const result = await api.fetchScheduleAttendance(...dateRange);
        assert.equal(result.success, true);
        api.state.attendance = result.attendance;
        api.state.attendanceUnavailable = result.unavailable;
        return header();
    }

    const planned = await read({ success: true, source, data: [] });
    assert.match(planned, />0\/1</);
    assert.doesNotMatch(planned, /запізн|відсутн/i);
    for (const field of ['clock_in', 'checkin_at']) {
        assert.match(await read({ success: true, source, data: [{ ...row, [field]: today + 'T07:00:00Z' }] }), />1\/1</);
    }
    for (const html of [
        await read({ success: false }, 403),
        await read({ success: true, source: 'missing_attendance_tables', data: [] }),
        await read({ success: true, data: [] }),
        await read({ success: true, data: null }),
        await read({ success: true, source, data: [{}] })
    ]) {
        assert.match(html, />\?\/1</);
        assert.match(html, /aria-label="[^"]*невідомо/);
        assert.doesNotMatch(html, /is-empty|is-full|is-partial/);
    }
    const future = api.renderScheduleGroupDayCounts('cafe', staff, [new Date(today + 'T12:00:00')], '2026-09-12');
    assert.match(future, />1</);
    assert.match(header(dateRange[1]), /aria-hidden="true"/);
    assert.match(await read({ success: true, source, data: [] }), />0\/1</);
});

for (const name of ['fetchStaff', 'fetchSchedule']) {
    test(`${name} applies server read-only access without granting denied capabilities or disabling print`, async () => {
        const { api, elements } = loadSchedule(async () => response(200, {
            success: true,
            data: [],
            departments: {},
            scheduleAccess: { readOnly: true, businessContext: 'event_genix' }
        }));
        Object.assign(api.state, {
            canViewSchedule: true,
            canViewStaff: false,
            canManageSchedule: true,
            canManageStaff: true,
            canCreateStaff: true,
            canExportSchedule: true,
            rangeStart: new Date(`${dateRange[0]}T00:00:00`),
            rangeEnd: new Date(`${dateRange[1]}T00:00:00`),
            scheduleLoadedRange: { from: dateRange[0], to: dateRange[1] },
            rangeLoadState: 'ready'
        });
        const result = await api[name](...dateRange);
        api.syncScheduleRangeActionAvailability();
        assert.equal(result.success, true);
        assert.equal(api.state.canManageSchedule, false);
        assert.equal(api.state.canManageStaff, false);
        assert.equal(api.state.canExportSchedule, false);
        assert.equal(api.state.recoveryReadOnly, true);
        assert.equal(api.state.canViewSchedule, true);
        assert.equal(api.state.canViewStaff, false);
        for (const [id, element] of elements) {
            if (id === 'printBtn') {
                assert.equal(element.hidden, false);
                assert.equal(element.disabled, false);
            } else {
                assert.equal(element.disabled, true, id);
            }
        }
    });
}

test('compatibility responses do not grant or remove existing capabilities', async () => {
    const { api } = loadSchedule(async () => response(200, { success: true, data: [], departments: {} }));
    Object.assign(api.state, { canManageSchedule: true, canManageStaff: false, canExportSchedule: false });
    await api.fetchStaff();
    await api.fetchSchedule(...dateRange);
    assert.equal(api.state.canManageSchedule, true);
    assert.equal(api.state.canManageStaff, false);
    assert.equal(api.state.canExportSchedule, false);
});

test('writable Park metadata clears stale recovery mode without granting client capabilities', async () => {
    const { api } = loadSchedule(async () => response(200, {
        success: true,
        data: [],
        departments: {},
        scheduleAccess: { readOnly: false, editable: true, businessContext: 'event_genix', owner: 'park' }
    }));
    Object.assign(api.state, { recoveryReadOnly: true, canManageSchedule: false, canManageStaff: false, canExportSchedule: false });
    await api.fetchStaff();
    assert.equal(api.state.recoveryReadOnly, false);
    assert.equal(api.state.canManageSchedule, false);
    assert.equal(api.state.canManageStaff, false);
    assert.equal(api.state.canExportSchedule, false);
});

test('hidden configured rate permits schedule editing without exposing the rate amount', async () => {
    const projected = projectParkStaffSchedulePayload('staff', '/schedule', {
        success: true,
        data: [{ staff_id: 9701, date: dateRange[0], status: 'working', profession_key: 'animator',
            primaryProfessionKey: 'animator', planUpdatedAt: 'version-1', segments: [{
                professionKey: 'animator', shiftStart: '10:00', shiftEnd: '18:00', breakMinutes: 0,
                additionalProfessionKeys: ['reception'], additionalRoles: [{ professionKey: 'reception',
                    compensationMode: 'paid_hourly', payMultiplier: 1, intervalStart: '11:00', intervalEnd: '13:00' }]
            }] }]
    });
    const { api, elements } = loadSchedule(async url => {
        if (url === '/api/hr/professions') return response(200, { success: true, data: [{ key: 'reception', people: [{
            id: 9701, isActive: true, assignmentStatus: 'active', admissionStatus: 'approved',
            hasExplicitHourlyRate: true
        }] }] });
        return response(200, { ...projected, scheduleAccess: { readOnly: false, editable: true, businessContext: 'event_genix' } });
    }, 'event_genix', 'manager');
    api.state.staff = [{ id: 9701, role_type: 'animator', secondary_professions: ['reception'] }];
    api.state.editingCell = { staffId: 9701, date: dateRange[0] };
    elements.set('schStatus', { value: 'working' });
    elements.set('schPrimaryProfession', { value: 'animator' });
    const segments = api.usePlan(projected.data[0]);
    await api.fetchHrProfessions();
    await api.fetchSchedule(...dateRange);
    const validation = api.validateSchedulePlan('schedule');
    assert.equal(validation.valid, true, validation.errors.join('; '));
    assert.equal(validation.errorCodes.includes('HR_SHIFT_PAID_ROLE_RATE_REQUIRED'), false);
    assert.equal(api.schedulePaidRolePreview('schedule', segments[0].additionalRoles[0], segments[0]),
        'Ставка налаштована · План: 120 хв після перерви 0 хв · 100% ставки. Нарахування — за фактичними оплачуваними хвилинами табеля.');
    assert.equal(JSON.stringify(api.state.professions).includes('explicitRate'), false);
});

test('projected recovery plan preserves physical validation without inventing missing payroll rates', async () => {
    const projected = projectParkStaffSchedulePayload('staff', '/schedule', {
        success: true,
        data: [{
            staff_id: 9701,
            date: dateRange[0],
            profession_key: 'animator',
            shift_start: '10:00',
            shift_end: '18:00',
            status: 'working',
            segments: [{
                professionKey: 'animator',
                shiftStart: '10:00',
                shiftEnd: '18:00',
                breakMinutes: 0,
                additionalProfessionKeys: ['reception'],
                additionalRoles: [{ professionKey: 'reception', compensationMode: 'paid_hourly', payMultiplier: 1 }]
            }]
        }]
    });
    const { api, elements } = loadSchedule(async () => response(200, {
        ...projected,
        scheduleAccess: { readOnly: true, businessContext: 'event_genix' }
    }));
    api.state.staff = [{ id: 9701, role_type: 'animator', secondary_professions: ['reception'] }];
    api.state.editingCell = { staffId: 9701, date: dateRange[0] };
    elements.set('schStatus', { value: 'working' });
    elements.set('schPrimaryProfession', { value: 'animator' });
    const segments = api.usePlan(projected.data[0]);
    // Mirror the disabled editor fields populated from the physical segment.
    Object.assign(segments[0].additionalRoles[0], {
        payMultiplier: 1, intervalStart: segments[0].shiftStart, intervalEnd: segments[0].shiftEnd
    });
    assert.ok(api.validateSchedulePlan('schedule').errorCodes.includes('HR_SHIFT_PAID_ROLE_CATALOG_UNAVAILABLE'),
        'compatibility editing waits for the unloaded profession catalog');
    await api.fetchSchedule(...dateRange);
    const validation = api.validateSchedulePlan('schedule');
    assert.equal(validation.valid, true, validation.errors.join('; '));
    assert.equal(validation.metrics.physicalMinutes, 480);
    assert.equal(validation.errorCodes.includes('HR_SHIFT_PAID_ROLE_RATE_REQUIRED'), false);
    assert.equal(api.schedulePaidRolePreview('schedule', segments[0].additionalRoles[0], segments[0]),
        'Дані оплати недоступні в режимі перегляду');
    assert.doesNotMatch(api.schedulePaidRoleOptions('schedule', [{ value: 'reception', label: 'Рецепція' }], segments[0]),
        /немає явної ставки/);
    segments[0].shiftEnd = segments[0].shiftStart;
    const invalidPhysicalPlan = api.validateSchedulePlan('schedule');
    assert.equal(invalidPhysicalPlan.valid, false);
    assert.match(invalidPhysicalPlan.errors.join('; '), /Початок і завершення не можуть збігатися/);
    assert.equal(api.state.canManageSchedule, false);
});
