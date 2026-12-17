const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const page = fs.readFileSync(path.join(root, 'js', 'staff-page.js'), 'utf8');
const shell = fs.readFileSync(path.join(root, 'js', 'staff-schedule-shell.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'css', 'pages-hr-staff.css'), 'utf8');

const markerSource = page.slice(page.indexOf('const SCHEDULE_MARKERS = '), page.indexOf('function openFillWeekModal('));

function segment(start, end, extra = {}) {
    return { id: extra.id ?? null, professionKey: 'admin', workMode: 'regular', shiftStart: start, shiftEnd: end,
        breakMinutes: 0, note: '', additionalRoles: [], additionalProfessionKeys: [], ...extra };
}

function loadMarker(options = {}) {
    const schedule = { ...(options.schedule || {}) };
    const requests = [];
    const notifications = [];
    const staff = [{ id: 1, name: 'Шарлай Сергій', role_type: 'admin' }, { id: 2, name: 'Ільєнко Марія', role_type: 'admin' }];
    let version = 10;
    const context = {
        StaffState: {
            schedule,
            canManageSchedule: true,
            recoveryReadOnly: false,
            showLoadView: false,
            showLinkView: false,
            shiftPreferences: options.shiftPreferences || {}
        },
        staffScheduleAccessBlocked: false,
        document: { querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, addEventListener() {}, ...(options.document || {}) },
        scheduleStaffById: id => staff.find(item => item.id === Number(id)) || null,
        scheduleStaffDisplayName: item => item.name,
        staffProfessionKeys: item => (options.professions || {})[item.id] || [item.role_type],
        canManageStaffScheduleRecord: id => !(options.readOnlyStaff || []).includes(Number(id)),
        isScheduleableStaffForUi: () => true,
        todayStr: () => '2026-12-14',
        scheduleDayLockedForClient: date => date < '2026-12-14',
        scheduleAttendanceRecord: (staffId, date) => (options.attendance || {})[`${staffId}_${date}`] || null,
        isReplacementEntry: entry => Boolean(entry?.original_staff_id),
        normalizeScheduleStatus: status => (status === 'day_off' ? 'dayoff' : status),
        schedulePlanIsWorkingStatus: status => ['working', 'remote'].includes(status),
        normalizeProfessionKey: key => String(key || '').trim(),
        scheduleEntrySegmentsForUi: entry => (entry?.segments || []).map(item => ({ ...item })),
        normalizeScheduleSegmentForUi: item => segment(item.shiftStart, item.shiftEnd, { professionKey: item.professionKey }),
        schedulePlanMetrics: segments => ({ envelopeStart: segments[0].shiftStart, envelopeEnd: segments[segments.length - 1].shiftEnd }),
        scheduleProfessionKeyForDepartment: () => 'admin',
        scheduleShiftPreferenceForProfessionDate: (preferences, professionKey, date) =>
            preferences.find(row => row.professionKey === professionKey) || { startTime: '11:00', endTime: '20:00' },
        fetchScheduleShiftPreferences: async () => ({ success: true, data: options.preferences || [] }),
        normalizeSchedulePlanTimeInput: input => input?.value || '',
        scheduleRangeDataReady: () => true,
        scheduleCommittedRangeKey: () => '2026-12-14:2026-12-20',
        scheduleEntryPlanUpdatedAt: entry => entry?.planUpdatedAt || null,
        scheduleDayLabel: date => date,
        scheduleSegmentTimeLabel: item => `${item.shiftStart}–${item.shiftEnd}`,
        scheduleableStaffErrorMessage: (result, fallback) => result.error || fallback,
        scheduleCellFromEvent: () => null,
        showNotification: (message, type) => notifications.push({ message, type }),
        bulkSaveSchedule: async entries => {
            requests.push(JSON.parse(JSON.stringify(entries)));
            if (options.failSave) return { success: false, error: 'Сервер відмовив' };
            if (entries[0]?.clear) {
                if (options.clearRefusal) return { success: false, code: 'SCHEDULE_CLEAR_ATTENDANCE', error: options.clearRefusal };
                delete schedule[`${entries[0].staffId}_${entries[0].date}`];
                return { success: true, count: 1 };
            }
            for (const entry of entries) {
                version += 1;
                schedule[`${entry.staffId}_${entry.date}`] = {
                    staff_id: entry.staffId, date: entry.date, status: entry.status, note: entry.note,
                    segments: entry.segments.map(item => ({ ...item })),
                    // Only a working day has an hr_shifts plan version; a day off has just the schedule row.
                    planUpdatedAt: ['working', 'remote'].includes(entry.status) ? `v${version}` : null
                };
            }
            return { success: true, count: entries.length };
        },
        fetchSchedule: async (from, to) => ({ success: true, schedule: { ...schedule } }),
        replaceScheduleStateEntry: (previous, fresh) => {
            if (fresh) schedule[`${fresh.staff_id}_${fresh.date}`] = fresh;
        },
        replaceScheduleRawStateEntry: () => {},
        renderSchedule: () => {}
    };
    const api = vm.runInNewContext(`${markerSource}\n({ ScheduleMarkerState, scheduleMarkerProtection, applyScheduleMarkerToCell, undoScheduleMarker, scheduleMarkerRestoreEntry })`, context);
    const cell = (staffId, date) => ({
        dataset: { staff: String(staffId), date, scheduleProfession: 'admin' },
        classList: { add() {}, remove() {}, contains: () => false },
        setAttribute() {},
        removeAttribute() {}
    });
    return { api, requests, schedule, cell, notifications };
}

test('marker bar markup: markers, overwrite toggle, undo and an accessible status line', () => {
    assert.match(shell, /id="scheduleMarkerSlot"/);
    assert.match(shell, /id="scheduleMarkerBar"[^>]*role="group"[^>]*aria-labelledby="scheduleMarkerLabel"[^>]*hidden/);
    for (const value of ['', 'dayoff', 'typical', 'custom', 'vacation', 'sick']) {
        assert.match(shell, new RegExp(`name="scheduleMarker" value="${value}"`));
    }
    assert.match(shell, /data-marker-overwrite/);
    assert.match(shell, /data-marker-status role="status" aria-live="polite"/);
    assert.match(shell, /data-marker-undo hidden>Скасувати</);
    assert.match(shell, /data-marker-start/);
    assert.match(shell, /placeholder="гг:хх"[^>]*data-marker-end/);
    assert.match(css, /\.schedule-wrapper\.is-marker-mode #scheduleBody \.sch-cell\[data-marker-protected\]/);
    assert.match(css, /outline: 1\.5px dashed/);
    assert.match(css, /\.schedule-marker-tool span \{[^}]*min-block-size: 44px/);
});

test('marker mode saves through the existing bulk endpoint and intercepts cell taps and keys', () => {
    assert.match(markerSource, /result = await bulkSaveSchedule\(\[target\.entry\]\)/);
    assert.match(markerSource, /wrapper\.addEventListener\('click', intercept, true\)/);
    assert.match(markerSource, /wrapper\.addEventListener\('keydown', intercept, true\)/);
    assert.match(markerSource, /event\.key !== 'Enter' && event\.key !== ' '/);
    assert.match(markerSource, /event\.key !== 'Escape' \|\| !ScheduleMarkerState\.marker/);
    assert.match(page, /syncScheduleRangeActionAvailability\(\);\r?\n\s*syncScheduleMarkerMode\(\);\r?\n\}/);
    assert.doesNotMatch(markerSource, /\/api\/staff\/schedule['`]/, 'markers do not add a new write path');
});

test('protected cells refuse: past day, attendance fact, freelance, paid role, several blocks, replacement, no rights', () => {
    const { api } = loadMarker({
        attendance: { '1_2026-12-15': { clock_in: '2026-12-15T08:52:00Z' } },
        readOnlyStaff: [2]
    });
    const protect = (staffId, date, entry = null) => api.scheduleMarkerProtection(staffId, date, entry);
    assert.equal(protect(1, '2026-12-14'), '');
    assert.equal(protect(1, '2026-12-13'), '🔒 минулий день закрито');
    assert.equal(protect(1, '2026-12-15'), 'вже є відмітка приходу');
    assert.equal(protect(2, '2026-12-16'), 'немає права змінювати цей рядок');
    assert.equal(protect(1, '2026-12-16', { status: 'working', segments: [segment('10:00', '14:00', { workMode: 'freelance' })] }), 'фріланс-зміна');
    assert.equal(protect(1, '2026-12-16', { status: 'working', segments: [segment('10:00', '14:00', {
        additionalRoles: [{ professionKey: 'host', compensationMode: 'paid_hourly' }] })] }), 'оплачуване суміщення');
    assert.match(protect(1, '2026-12-16', { status: 'working', segments: [segment('10:00', '14:00'), segment('16:00', '20:00')] }), /кілька блоків/);
    assert.equal(protect(1, '2026-12-16', { status: 'working', original_staff_id: 5, segments: [segment('10:00', '14:00')] }), 'на день є підміна');
});

test('a protected cell is not sent to the server', async () => {
    const { api, requests, cell } = loadMarker({ attendance: { '1_2026-12-15': { checkin_at: '2026-12-15T08:52:00Z' } } });
    api.ScheduleMarkerState.marker = 'dayoff';
    await api.applyScheduleMarkerToCell(cell(1, '2026-12-15'));
    await api.applyScheduleMarkerToCell(cell(1, '2026-12-01'));
    assert.equal(requests.length, 0);
    assert.match(api.ScheduleMarkerState.message, /минулий день/);
});

test('«Вихідний» on an empty cell saves at once; undo sends the guarded clear with the cell version', async () => {
    const { api, requests, cell, notifications, schedule } = loadMarker();
    api.ScheduleMarkerState.marker = 'dayoff';
    await api.applyScheduleMarkerToCell(cell(1, '2026-12-16'));
    assert.equal(requests.length, 1);
    assert.deepEqual(notifications, [], 'no «cannot undo» warning any more');
    assert.deepEqual(requests[0], [{ staffId: 1, date: '2026-12-16', status: 'dayoff', note: null, shiftStart: null,
        shiftEnd: null, professionKey: null, primaryProfessionKey: null, segments: [] }]);
    assert.equal(api.ScheduleMarkerState.changed, 1);
    assert.equal(api.ScheduleMarkerState.undo.length, 1);
    await api.undoScheduleMarker();
    assert.deepEqual(requests[1], [{ staffId: 1, date: '2026-12-16', clear: true, expectedStatus: 'dayoff', expectedNote: null }]);
    assert.equal(schedule['1_2026-12-16'], undefined);
    assert.match(api.ScheduleMarkerState.message, /повернуто/);
    assert.equal(api.ScheduleMarkerState.changed, 0);
});

test('a refused clear says why and is not retried', async () => {
    const { api, requests, cell } = loadMarker({ clearRefusal: 'На цей день уже є відмітка часу або поважна причина — клітинку не очищено.' });
    api.ScheduleMarkerState.marker = 'sick';
    await api.applyScheduleMarkerToCell(cell(1, '2026-12-16'));
    await api.undoScheduleMarker();
    assert.equal(requests.length, 2);
    assert.equal(requests[1][0].clear, true);
    assert.match(api.ScheduleMarkerState.message, /відмітка часу/);
    assert.equal(api.ScheduleMarkerState.undo.length, 0);
    assert.equal(api.ScheduleMarkerState.changed, 1, 'the cell stays changed');
});

test('an occupied shift needs «Перезаписувати зміни»; undo restores the previous plan exactly', async () => {
    const working = { staff_id: 1, date: '2026-12-17', status: 'working', note: 'Каса', primary_profession_key: 'admin',
        segments: [segment('10:00', '19:00', { id: 77, breakMinutes: 30 })], planUpdatedAt: 'v1' };
    const { api, requests, cell } = loadMarker({ schedule: { '1_2026-12-17': working } });
    api.ScheduleMarkerState.marker = 'vacation';
    await api.applyScheduleMarkerToCell(cell(1, '2026-12-17'));
    assert.equal(requests.length, 0);
    assert.match(api.ScheduleMarkerState.message, /Перезаписувати зміни/);

    const overwrite = { checked: true };
    const ctx = loadMarker({ schedule: { '1_2026-12-17': working },
        document: { querySelector: selector => (selector.includes('data-marker-overwrite') ? overwrite : null) } });
    ctx.api.ScheduleMarkerState.marker = 'vacation';
    await ctx.api.applyScheduleMarkerToCell(ctx.cell(1, '2026-12-17'));
    assert.equal(ctx.requests.length, 1);
    assert.equal(ctx.requests[0][0].status, 'vacation');
    assert.equal(ctx.notifications.length, 0, 'a cell with a previous plan needs no empty-cell warning');
    await ctx.api.undoScheduleMarker();
    assert.equal(ctx.requests.length, 2);
    const restored = ctx.requests[1][0];
    assert.equal(restored.status, 'working');
    assert.equal(restored.note, 'Каса');
    assert.equal(restored.primaryProfessionKey, 'admin');
    assert.equal(restored.segments.length, 1);
    assert.equal(restored.segments[0].shiftStart, '10:00');
    assert.equal(restored.segments[0].breakMinutes, 30);
    assert.equal('id' in restored.segments[0], false, 'old segment ids are not resent after the plan was replaced');
});

test('undo is skipped when someone changed the cell after the marker', async () => {
    const { api, requests, schedule, cell } = loadMarker({ schedule: { '1_2026-12-18': { staff_id: 1, date: '2026-12-18', status: 'sick', segments: [], planUpdatedAt: 'v1' } } });
    api.ScheduleMarkerState.marker = 'dayoff';
    await api.applyScheduleMarkerToCell(cell(1, '2026-12-18'));
    assert.equal(requests.length, 1);
    schedule['1_2026-12-18'] = { ...schedule['1_2026-12-18'], planUpdatedAt: 'someone-else' };
    await api.undoScheduleMarker();
    assert.equal(requests.length, 1);
    assert.match(api.ScheduleMarkerState.message, /вже змінили/);
});

test('«Типова зміна» uses the person typical shift; a failed save keeps nothing in the undo stack', async () => {
    const { api, requests, cell } = loadMarker({ preferences: [{ professionKey: 'admin', startTime: '09:00', endTime: '20:00' }] });
    api.ScheduleMarkerState.marker = 'typical';
    await api.applyScheduleMarkerToCell(cell(1, '2026-12-19'));
    assert.equal(requests[0][0].status, 'working');
    assert.equal(requests[0][0].segments[0].shiftStart, '09:00');
    assert.equal(requests[0][0].segments[0].shiftEnd, '20:00');
    assert.equal(requests[0][0].primaryProfessionKey, 'admin');

    const failing = loadMarker({ failSave: true });
    failing.api.ScheduleMarkerState.marker = 'dayoff';
    await failing.api.applyScheduleMarkerToCell(failing.cell(1, '2026-12-19'));
    assert.equal(failing.requests.length, 1);
    assert.equal(failing.api.ScheduleMarkerState.undo.length, 0);
    assert.match(failing.api.ScheduleMarkerState.message, /Сервер відмовив/);
});
