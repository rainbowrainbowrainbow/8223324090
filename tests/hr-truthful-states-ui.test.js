'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '..');
const code = file => fs.readFileSync(path.join(root, file), 'utf8');
const hrHtml = code('hr.html');
const hrPage = require('./helpers/hr-page-source').hrPageRuntimeSource();

test('monthly task drilldown exposes provenance, completion and server-reported overdue without deriving policy', () => {
    const { dom, win } = harness(elementOuterHtml('tab-reports'));
    try {
        const tasks = [
            { id: 801, title: 'Synthetic manual task', status: 'done', source_type: 'manual',
                deadline: '2026-09-10T12:00:00Z', completed_at: '2026-09-05T12:00:00Z' },
            { id: 802, title: 'Synthetic automatic task', status: 'todo', source_type: 'booking',
                deadline: '2099-09-10T12:00:00Z', completed_at: null },
            { id: 803, title: 'Synthetic KPI task', status: 'todo', source_type: 'kpi',
                deadline: '2026-09-10T12:00:00Z', completed_at: null },
            { id: 804, title: '<img src=x onerror=alert(1)>', status: 'todo', source_type: '<script>bad()</script>',
                deadline: null, completed_at: null }
        ];
        win.renderReports({ success: true, data: [{ staff_id: 81, staff_name: 'Synthetic Alpha',
            task_kpi: { tasks_assigned_details: tasks, tasks_overdue_details: [tasks[1]] } }] });
        win.openReportDetails('tasks_assigned', 81, null);
        const items = [...win.document.querySelectorAll('#reportDetailsBody li')];
        assert.equal(items.length, 4);
        assert.match(items[0].textContent, /Synthetic Alpha/);
        assert.match(items[0].textContent, /Статус: Виконано · Джерело: Вручну/);
        assert.match(items[0].textContent, /Виконано: Сб, 5 вересня/);
        assert.match(items[0].textContent, /Прострочення: Ні/);
        assert.match(items[1].textContent, /Статус: До виконання · Джерело: Бронювання/);
        assert.match(items[1].textContent, /Прострочення: Так/,
            'The server overdue list is authoritative even when the visible deadline is in the future');
        assert.match(items[2].textContent, /Джерело: Показники/);
        assert.match(items[2].textContent, /Прострочення: Ні/,
            'The browser must not create a new overdue rule from a past deadline');
        assert.match(items[3].textContent, /Джерело: Інше джерело/);
        assert.doesNotMatch(items[3].textContent, /<script>bad\(\)<\/script>/);
        assert.equal(win.document.querySelector('#reportDetailsBody img, #reportDetailsBody script'), null);
    } finally { dom.window.close(); }
});

test('monthly task cells hide percentages only when there are no assigned tasks', () => {
    const { dom, win } = harness(elementOuterHtml('tab-reports'));
    try {
        const cases = [
            { staff_name: 'Alpha', task_kpi: { tasks_assigned: 0, tasks_done: 0 }, task_completion_rate: 0 },
            { staff_name: 'Bravo', task_kpi: { tasks_assigned: 0, tasks_done: 0 }, task_completion_rate: null },
            { staff_name: 'Charlie', task_kpi: { tasks_assigned: 2, tasks_done: 0 }, task_completion_rate: 0 }
        ];
        win.renderReports({ success: true, data: cases.map((row, index) => ({ staff_id: index + 1, ...row })) });
        const cells = [...win.document.querySelectorAll('#reportTasksBody tr td:nth-child(2)')];
        assert.equal(win.document.getElementById('reportTasksSection').hidden, false);
        assert.equal(win.document.getElementById('reportTasksSection').open, false, 'R-7: tasks stay collapsed');
        assert.doesNotMatch(win.document.getElementById('reportHead').textContent, /Задачі/);
        assert.deepEqual(cells.map(cell => cell.textContent.trim()), ['0 / 0', '0 / 0', '0 / 2 (0%)']);
    } finally { dom.window.close(); }
});

function elementOuterHtml(id) {
    const dom = new JSDOM(hrHtml);
    const html = dom.window.document.getElementById(id).outerHTML;
    dom.window.close();
    return html;
}

function response(status, body) {
    return {
        status,
        ok: status >= 200 && status < 300,
        headers: { get() { return null; } },
        async json() { return body; },
        clone() { return response(status, body); }
    };
}

function harness(markup, options = {}) {
    const dom = new JSDOM(`<body>${markup}</body>`, {
        url: 'https://fixture.local/hr?businessContext=event_genix#reports',
        runScripts: 'outside-only'
    });
    const win = dom.window;
    win.document.addEventListener = ((native) => (type, listener, config) => {
        if (type !== 'DOMContentLoaded') native(type, listener, config);
    })(win.document.addEventListener.bind(win.document));
    win.console = { warn() {}, log() {}, error() {} };
    win.AppState = { currentUser: { role: 'director', activeBusinessContext: 'event_genix' } };
    win.canAccess = action => options.canAccess ? options.canAccess(action) : true;
    win.canUseAction = action => options.canUseAction ? options.canUseAction(action) : action === 'export_data';
    win.showNotification = message => { win.__lastNotification = message; };
    win.openModal = () => {};
    win.closeModal = () => {};
    win.ModalLayer = { ensureTopLayer() {} };
    win.fetch = options.fetch || (async () => response(500, { success: false, error: 'Unexpected fetch' }));
    win.eval(`${hrPage}
canManage = canUseHrCapability('hr.staff.manage');
window.__hrTruthfulState = () => ({ reportState, professionCatalogAccess, professionCatalogLoadState, hrProfessions });
window.__setWorkspaceOpen = value => { professionWorkspaceState.open = value; };
window.__setAccountOnboardingOptions = value => { accountOnboardingOptions = value; };
window.__isWorkspaceOpen = () => professionWorkspaceState.open;`);
    if (options.surfaceAvailable === true) win.getLegacyBusinessSurfaceAvailability = () => ({ available: true });
    return { dom, win };
}

test('salary denial clears stale amounts, keeps an explicit error during filtering and recovers on retry', async () => {
    let fail = true;
    const { dom, win } = harness(elementOuterHtml('tab-salary'), {
        fetch: async url => url.includes('/professions')
            ? response(200, { success: true, data: [] })
            : fail ? response(403, { success: false, code: 'staff_not_migrated', error: 'Synthetic payroll unavailable' })
                : response(200, { success: true, data: [], totals: {}, month: '2026-09' })
    });
    try {
        const d = win.document;
        d.getElementById('salaryTotals').textContent = 'Stale salary';
        d.getElementById('salaryList').textContent = 'Stale employee';
        await win.loadSalary();
        assert.match(d.querySelector('#salaryList [role="alert"]').textContent, /Synthetic payroll unavailable/);
        assert.equal(d.getElementById('salaryTotals').textContent, '');
        assert.equal(d.getElementById('salaryFilterInfo').textContent, 'Дані недоступні');
        assert.equal(d.getElementById('btnCommitSalary').disabled, true);
        win.renderPayrollVisibleRows('salary');
        assert.ok(d.querySelector('[data-salary-retry]'));
        fail = false;
        d.querySelector('[data-salary-retry]').click();
        for (let i = 0; i < 30 && d.getElementById('salaryFilterInfo').textContent === 'Завантаження…'; i++) await new Promise(resolve => setTimeout(resolve, 5));
        assert.equal(d.querySelector('#salaryList [role="alert"]'), null);
        assert.match(d.getElementById('salaryFilterInfo').textContent, /0/);
        assert.match(d.getElementById('salaryTotals').textContent, /Всього/);
    } finally { dom.window.close(); }
});

test('late salary response cannot restore payroll data after business context changes', async () => {
    let resolveSalary;
    const pending = new Promise(resolve => { resolveSalary = resolve; });
    const { dom, win } = harness(elementOuterHtml('tab-salary'), {
        fetch: async url => url.includes('/professions') ? response(200, { success: true, data: [] }) : pending
    });
    try {
        let context = 'park';
        win.getLegacyBusinessSurfaceContextKey = () => context;
        const request = win.loadSalary();
        context = 'another-business';
        win.dispatchEvent(new win.Event('crmBusinessContextChanged'));
        resolveSalary(response(200, { success: true, data: [], totals: { total_salary: 999 }, month: '2026-09' }));
        await request;
        assert.match(win.document.querySelector('#salaryList [role="alert"]').textContent, /Бізнес або доступ змінився/);
        assert.equal(win.document.getElementById('salaryTotals').textContent, '');
    } finally { dom.window.close(); }
});

test('network failure in salary load offers retry instead of empty payroll', async () => {
    const { dom, win } = harness(elementOuterHtml('tab-salary'), { fetch: async () => { throw new Error('Synthetic network failure'); } });
    try {
        await win.loadSalary();
        assert.match(win.document.querySelector('#salaryList [role="alert"]').textContent, /Synthetic network failure/);
        assert.ok(win.document.querySelector('[data-salary-retry]'));
    } finally { dom.window.close(); }
});

test('schedule-only partial Park catalog keeps unknown counts and cannot open staff workspace', async () => {
    const markup = [
        elementOuterHtml('tab-professions'),
        elementOuterHtml('professionWorkspaceOverlay')
    ].join('');
    const partialPayload = {
        success: true,
        data: [
            { id: 4, key: 'animator', title: 'Аніматор', department: 'Аніматори', is_active: true },
            { id: 5, key: 'cook', title: 'Кухар', department: 'Кухня', is_active: true }
        ],
        professionCatalogAccess: {
            readOnly: true,
            partial: true,
            businessContext: 'event_genix',
            reason: 'park_schedule_recovery_projection',
            unsupportedFields: ['people', 'staffCount', 'checklist', 'checklistCount', 'workspace']
        }
    };
    const { dom, win } = harness(markup, {
        canAccess: action => action !== 'hr.staff.view',
        fetch: async url => {
            assert.equal(url, '/api/hr/professions');
            return response(200, partialPayload);
        }
    });
    try {
        await win.loadProfessions();
        const text = win.document.getElementById('professionCatalogList').textContent;
        assert.match(win.document.getElementById('professionCatalogStats').textContent, /скорочений список для перегляду без працівників і чеклістів/);
        assert.match(text, /— людей/);
        assert.match(text, /Чекліст недоступний/);
        assert.doesNotMatch(text, /0 людей|Без чекліста/);
        assert.equal(win.document.getElementById('btnAddProfession').hidden, true);
        assert.equal(win.document.querySelectorAll('[data-profession-open-key]').length, 0);
        assert.equal(win.document.querySelectorAll('.hr-profession-master-row[aria-disabled="true"]').length, 2);
        const staffFilter = win.document.getElementById('professionCatalogStaff');
        staffFilter.value = 'with';
        staffFilter.dispatchEvent(new win.Event('change'));
        assert.equal(win.document.querySelectorAll('.hr-profession-master-row').length, 2);
        await win.openProfessionWorkspace({ key: 'animator' });
        assert.match(win.__lastNotification, /Картка професії недоступна/);
        assert.equal(win.document.getElementById('professionWorkspaceOverlay').classList.contains('hidden'), true);
    } finally {
        dom.window.close();
    }
});

test('HR reports failure uses unavailable state, clears stale rows and blocks current export', async () => {
    const markup = elementOuterHtml('tab-reports');
    const monthlySuccess = {
        success: true,
        data: [{
            staff_id: 41,
            staff_name: 'QA Staff',
            days_scheduled: 2,
            days_worked: 1,
            planned_worked_count: 1,
            unplanned_worked_count: 0,
            attendance_details: { scheduled: [{ date: '2026-09-20', planned_start: '09:00', planned_end: '17:00' },
                { date: '2026-09-21', planned_start: '09:00', planned_end: '17:00' }],
            planned_worked: [{ date: '2026-09-20', clock_in: '2026-09-20T06:07:00Z' }],
            late: [{ date: '2026-09-20', late_minutes: 7 }] },
            late_count: 1,
            days_early_leave: 0,
            days_absent: 0,
            total_overtime_hours: 0,
            avg_late_minutes: 7,
            total_worked_hours: 8,
            estimated_salary: 1000,
            task_kpi: { tasks_done: 1, tasks_assigned: 2, tasks_overdue: 0 },
            task_completion_rate: 50
        }]
    };
    let monthlyStatus = 200;
    const calls = [];
    const { dom, win } = harness(markup, {
        fetch: async url => {
            calls.push(url);
            if (String(url).includes('/api/hr/report/monthly')) {
                return monthlyStatus === 200
                    ? response(200, monthlySuccess)
                    : response(403, { success: false, error: 'HR unavailable in this business', code: 'staff_not_migrated' });
            }
            if (String(url).includes('/api/hr/role-assignments/report')) {
                return response(403, { success: false, error: 'Roles unavailable' });
            }
            return response(500, { success: false, error: 'Unexpected fetch' });
        }
    });
    try {
        await win.loadReports();
        assert.equal(win.document.getElementById('reportHeroAttendance').textContent, '2');
        assert.match(win.document.getElementById('reportHeroWorkedMeta').textContent, /1 з 2/);
        assert.match(win.document.getElementById('reportBody').textContent, /QA Staff/);
        win.document.querySelector('[data-report-detail="late"][data-staff-id="41"]').click();
        assert.equal(win.document.getElementById('reportDetailsDialog').hasAttribute('open'), true);
        assert.match(win.document.getElementById('reportDetailsBody').textContent, /Нд, 20 вересня/);
        assert.match(win.document.getElementById('reportDetailsSubtitle').textContent, /QA Staff · Вересень|QA Staff · \S+ \d{4}/);
        win.document.getElementById('reportDetailsClose').click();
        assert.equal(win.document.getElementById('reportDetailsDialog').hasAttribute('open'), false);
        win.document.getElementById('reportSearch').value = 'missing person';
        win.document.getElementById('reportSearch').dispatchEvent(new win.Event('input'));
        assert.doesNotMatch(win.document.getElementById('reportBody').textContent, /QA Staff/);
        win.document.getElementById('reportSearch').value = 'QA';
        win.document.getElementById('reportSearch').dispatchEvent(new win.Event('input'));
        assert.match(win.document.getElementById('reportBody').textContent, /QA Staff/);
        win.document.getElementById('reportSearch').value = '';
        win.document.getElementById('reportSearch').dispatchEvent(new win.Event('input'));
        win.renderReports({ data: [monthlySuccess.data[0], { staff_id: 42,
            staff_name: 'Zulu Staff', days_scheduled: 0, days_worked: 2,
            planned_worked_count: 0, unplanned_worked_count: 2,
            task_data_status: 'unavailable', task_kpi: null, plan_warning_count: 2, unscheduled_days: 2,
            attendance_details: { unplanned_worked: [{ date: '2026-09-22' }, { date: '2026-09-23' }],
                plan_warning: [{ date: '2026-09-22', plan_source: 'unscheduled' }, { date: '2026-09-23', plan_source: 'unscheduled' }] }
        }] });
        assert.equal(win.document.getElementById('reportHeroAttendance').textContent, '2');
        assert.equal(win.document.querySelector('[data-report-detail="tasks_done"][data-staff-id="42"]'), null);
        assert.match(win.document.querySelector('[data-report-detail="plan_warning"][data-staff-id="42"]').textContent, /без графіка 2/);
        assert.doesNotMatch(win.document.getElementById('reportBody').textContent, /0\/0|224%/);
        const sortButton = win.document.querySelector('[data-report-sort="staff_name"]');
        sortButton.focus();
        sortButton.click();
        assert.equal(win.document.activeElement.dataset.reportSort, 'staff_name');
        assert.equal(win.document.activeElement.closest('th').getAttribute('aria-sort'), 'descending');
        assert.match(win.document.querySelector('#reportBody tr:first-child').textContent, /Zulu Staff/);
        win.document.querySelector('[data-report-detail="plan_warning"][data-staff-id="42"]').click();
        assert.equal(win.document.querySelectorAll('#reportDetailsBody li').length, 2);
        win.document.getElementById('reportDetailsClose').click();
        win.renderReports({ data: [1, 2, 3].map(id => ({
            staff_id: id, staff_name: `Overtime ${id}`, days_scheduled: 1,
            planned_worked_count: 1, total_overtime_minutes: 16, total_overtime_hours: 0.3,
            attendance_details: { overtime: [{ date: `2026-09-0${id}`, overtime_minutes: 16 }] },
            task_kpi: { tasks_assigned: 0, tasks_done: 0, tasks_overdue: 0 }
        })) });
        assert.match(win.document.querySelector('[data-report-detail="overtime"][data-staff-id="1"]').textContent, /0\.27 год/);
        win.document.querySelector('[data-report-detail="overtime"][data-staff-id="1"]').click();
        assert.equal(win.document.querySelectorAll('#reportDetailsBody li').length, 1);
        win.document.getElementById('reportDetailsClose').click();
        assert.doesNotMatch(win.document.getElementById('reportBody').textContent, /1000/);
        assert.doesNotMatch(win.document.getElementById('reportHead').textContent, /Сума/);
        assert.equal(win.document.getElementById('reportExport').disabled, false);

        monthlyStatus = 403;
        await win.loadReports();
        assert.equal(win.document.getElementById('reportHeroAttendance').textContent, '—');
        assert.match(win.document.getElementById('reportHeroAttendanceMeta').textContent, /HR unavailable/);
        assert.doesNotMatch(win.document.getElementById('reportBody').textContent, /QA Staff/);
        assert.equal(win.document.getElementById('reportExport').disabled, true);
        assert.equal(win.__hrTruthfulState().reportState.loadState, 'restricted');
        assert.ok(win.document.querySelector('[data-report-retry]'));
        await win.exportCSV();
        assert.match(win.__lastNotification, /Немає доступу до цього звіту, тому експорт вимкнено/);
        assert.match(win.document.getElementById('reportExport').title, /Немає доступу до цього звіту/);
        assert.equal(calls.filter(url => String(url).includes('/api/hr/report/export')).length, 0);
    } finally {
        dom.window.close();
    }
});

test('Park monthly report disables export and retries 500/offline without showing zero metrics', async () => {
    let mode = 'success';
    let monthlyCalls = 0;
    const { dom, win } = harness(elementOuterHtml('tab-reports'), {
        fetch: async url => {
            if (!String(url).includes('/api/hr/report/monthly')) {
                return response(403, { success: false, error: 'Roles unavailable' });
            }
            monthlyCalls++;
            if (mode === 'offline') throw new Error('Synthetic offline');
            if (mode === 'server') return response(500, { success: false, error: 'Synthetic server error' });
            return response(200, { success: true, data: [{ staff_name: 'Park QA', role_type: 'animator', days_scheduled: 1,
                days_worked: 1, total_worked_hours: 8, task_kpi: { tasks_assigned: 0, tasks_done: 0 } }],
            reportAccess: { exportAllowed: false } });
        }
    });
    try {
        await win.loadReports();
        assert.match(win.document.getElementById('reportBody').textContent, /Park QA/);
        win.document.getElementById('reportSearch').value = win.professionTitle('animator');
        win.document.getElementById('reportSearch').dispatchEvent(new win.Event('input'));
        assert.match(win.document.getElementById('reportBody').textContent, /Park QA/);
        win.document.getElementById('reportSearch').value = 'cook';
        win.document.getElementById('reportSearch').dispatchEvent(new win.Event('input'));
        assert.doesNotMatch(win.document.getElementById('reportBody').textContent, /Park QA/);
        win.document.getElementById('reportSearch').value = '';
        win.document.getElementById('reportSearch').dispatchEvent(new win.Event('input'));
        assert.equal(win.document.getElementById('reportExport').disabled, true);
        mode = 'server';
        await win.loadReports();
        assert.equal(win.__hrTruthfulState().reportState.loadState, 'error');
        assert.equal(win.document.getElementById('reportHeroAttendance').textContent, '—');
        assert.doesNotMatch(win.document.getElementById('reportBody').textContent, /Park QA|0%/);
        mode = 'offline';
        win.document.querySelector('[data-report-retry]').click();
        for (let i = 0; i < 30 && win.__hrTruthfulState().reportState.loadState === 'loading'; i++) {
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        assert.equal(win.__hrTruthfulState().reportState.loadState, 'error');
        assert.ok(win.document.querySelector('[data-report-retry]'));
        mode = 'success';
        win.document.querySelector('[data-report-retry]').click();
        for (let i = 0; i < 30 && win.__hrTruthfulState().reportState.loadState !== 'ready'; i++) {
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        assert.equal(win.__hrTruthfulState().reportState.loadState, 'ready');
        assert.match(win.document.getElementById('reportBody').textContent, /Park QA/);
        assert.equal(monthlyCalls, 4);
    } finally { dom.window.close(); }
});

test('late Park report response cannot restore people after business context changes', async () => {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const { dom, win } = harness(elementOuterHtml('tab-reports'), {
        fetch: async url => String(url).includes('/api/hr/report/monthly') ? pending
            : response(403, { success: false, error: 'Roles unavailable' })
    });
    try {
        const load = win.loadReports();
        win.dispatchEvent(new win.Event('crmBusinessContextChanged'));
        finish(response(200, { success: true, data: [{ staff_name: 'Stale Park Person', days_scheduled: 1,
            days_worked: 1 }], reportAccess: { exportAllowed: false } }));
        await load;
        assert.equal(win.__hrTruthfulState().reportState.loadState, 'error');
        assert.doesNotMatch(win.document.getElementById('reportBody').textContent, /Stale Park Person/);
        assert.equal(win.document.getElementById('reportExport').disabled, true);
    } finally { dom.window.close(); }
});

test('unchanged business profile preserves a pending monthly report and its scoped export restriction', async () => {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    let monthlyCalls = 0;
    const { dom, win } = harness(elementOuterHtml('tab-reports'), {
        surfaceAvailable: true,
        fetch: async url => {
            if (!String(url).includes('/report/monthly')) return response(403, { success: false, error: 'Roles unavailable' });
            monthlyCalls++;
            return pending;
        }
    });
    try {
        const load = win.loadReports();
        win.dispatchEvent(new win.Event('crmBusinessProfileChanged'));
        win.dispatchEvent(new win.Event('crmBusinessProfileChanged'));
        assert.equal(win.__hrTruthfulState().reportState.loadState, 'loading');
        finish(response(200, { success: true, data: [{ staff_id: 41, staff_name: 'Current QA Person', days_scheduled: 1,
            days_worked: 1 }], reportAccess: { exportAllowed: false } }));
        await load;
        assert.equal(win.__hrTruthfulState().reportState.loadState, 'ready');
        assert.match(win.document.getElementById('reportBody').textContent, /Current QA Person/);
        assert.equal(win.document.getElementById('reportExport').disabled, true);
        assert.equal(monthlyCalls, 1);
    } finally { dom.window.close(); }
});

test('unchanged business profile preserves a ready monthly report, search and export availability', async () => {
    const { dom, win } = harness(elementOuterHtml('tab-reports'), {
        surfaceAvailable: true,
        fetch: async url => response(200, { success: true, data: String(url).includes('/report/monthly')
            ? [{ staff_id: 41, staff_name: 'Current QA Person', days_scheduled: 1, days_worked: 1 }] : [] })
    });
    try {
        await win.loadReports();
        const search = win.document.getElementById('reportSearch');
        search.value = 'Current QA';
        search.dispatchEvent(new win.Event('input'));
        win.dispatchEvent(new win.Event('crmBusinessProfileChanged'));
        assert.equal(win.__hrTruthfulState().reportState.loadState, 'ready');
        assert.equal(search.value, 'Current QA');
        assert.match(win.document.getElementById('reportBody').textContent, /Current QA Person/);
        assert.equal(win.document.getElementById('reportExport').disabled, false);
    } finally { dom.window.close(); }
});

for (const change of ['business', 'role', 'access', 'session']) {
    test(`changed ${change} in the profile context clears monthly and role data and rejects a pending response`, async () => {
        let context = { business: 'park', role: 'director', access: 'reports-allowed', session: 'generation-1' };
        let finish;
        let pending = false;
        const { dom, win } = harness(elementOuterHtml('tab-reports') + elementOuterHtml('tab-professions'), {
            surfaceAvailable: true,
        fetch: async url => {
                if (pending && String(url).includes('/report/monthly')) return new Promise(resolve => { finish = resolve; });
                return response(200, { success: true, summary: { staff_count: 1, role_count: 1 },
                    data: [{ staff_id: 41, staff_name: 'Previous QA Person', days_scheduled: 1, days_worked: 1,
                        profession_title: 'Previous QA Role' }] });
            }
        });
        // Test the inactive-tab branch; active-tab automatic reload is covered by hr-report-initialization.test.js.
        win.document.getElementById('tab-reports').classList.remove('active');
        // The production context provider includes business, authorization and session fingerprints.
        win.getLegacyBusinessSurfaceContextKey = () => JSON.stringify(context);
        try {
            await win.loadReports();
            await win.loadRoleAssignmentsReport();
            assert.match(win.document.getElementById('roleReportBody').textContent, /Previous QA Person/);
            context = { ...context, [change]: 'changed' };
            win.dispatchEvent(new win.Event('crmBusinessProfileChanged'));
            assert.equal(win.__hrTruthfulState().reportState.loadState, 'error');
            assert.doesNotMatch(win.document.getElementById('reportBody').textContent, /Previous QA Person/);
            assert.equal(win.document.getElementById('roleReportBody').textContent, '');
            assert.doesNotMatch(win.document.getElementById('roleReportSummary').textContent, /Previous QA Person|Previous QA Role/);
            assert.equal(win.document.getElementById('reportExport').disabled, true);
            pending = true;
            const load = win.loadReports();
            context = { ...context, [change]: 'changed-again' };
            win.dispatchEvent(new win.Event('crmBusinessProfileChanged'));
            finish(response(200, { success: true, data: [{ staff_name: 'Late QA Person' }] }));
            await load;
            assert.equal(win.__hrTruthfulState().reportState.loadState, 'error');
            assert.doesNotMatch(win.document.getElementById('reportBody').textContent, /Late QA Person/);
        } finally { dom.window.close(); }
    });
}

for (const event of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'roleSwitched', 'permissions:lifecycle', 'crm:auth-cleared']) {
    test(`${event} still invalidates monthly and role data even before the context fingerprint changes`, async () => {
        let finishRoles;
        const { dom, win } = harness(elementOuterHtml('tab-reports') + elementOuterHtml('tab-professions'), {
            surfaceAvailable: true,
        fetch: async url => String(url).includes('/report/monthly')
                ? response(200, { success: true, data: [{ staff_name: 'Previous QA Person' }] })
                : new Promise(resolve => { finishRoles = resolve; })
        });
        try {
            const roles = win.loadRoleAssignmentsReport();
            const load = Promise.all([win.loadReports(), roles]);
            for (let i = 0; i < 30 && !finishRoles; i++) await new Promise(resolve => setTimeout(resolve, 5));
            assert.ok(finishRoles, 'the role report request started on its own');
            win.document.getElementById('roleReportBody').textContent = 'Previously rendered QA Role';
            win.dispatchEvent(new win.Event(event));
            finishRoles(response(200, { success: true, data: [{ staff_name: 'Late QA Role' }] }));
            await load;
            assert.equal(win.__hrTruthfulState().reportState.loadState, 'error');
            assert.doesNotMatch(win.document.getElementById('reportBody').textContent, /Previous QA Person/);
            assert.equal(win.document.getElementById('roleReportBody').textContent, '');
            assert.equal(win.document.getElementById('reportExport').disabled, true);
        } finally { dom.window.close(); }
    });
}

test('a late previous month cannot replace a newer monthly report after an unchanged profile event', async () => {
    let finishOld;
    let monthlyCalls = 0;
    const { dom, win } = harness(elementOuterHtml('tab-reports'), {
        surfaceAvailable: true,
        fetch: async url => {
            if (!String(url).includes('/report/monthly')) return response(200, { success: true, data: [] });
            monthlyCalls++;
            return monthlyCalls === 1 ? new Promise(resolve => { finishOld = resolve; })
                : response(200, { success: true, data: [{ staff_name: 'New Month QA Person', days_scheduled: 1 }] });
        }
    });
    try {
        const first = win.loadReports();
        const month = win.document.getElementById('reportMonth');
        month.selectedIndex = 1;
        await win.loadReports();
        win.dispatchEvent(new win.Event('crmBusinessProfileChanged'));
        finishOld(response(200, { success: true, data: [{ staff_name: 'Old Month QA Person', days_scheduled: 1 }] }));
        await first;
        assert.equal(win.__hrTruthfulState().reportState.loadState, 'ready');
        assert.equal(win.__hrTruthfulState().reportState.month, month.value);
        assert.match(win.document.getElementById('reportBody').textContent, /New Month QA Person/);
        assert.doesNotMatch(win.document.getElementById('reportBody').textContent, /Old Month QA Person/);
    } finally { dom.window.close(); }
});

test('payroll profiles do not turn denied staff into zero people and retry restores the catalog', async () => {
    let staffDenied = true;
    const { dom, win } = harness(elementOuterHtml('tab-profiles'), {
        canUseAction: action => ['export_data', 'manage_payroll_rules'].includes(action),
        fetch: async url => {
            if (url.includes('/professions')) return response(200, { success: true, data: [] });
            if (url.includes('/payroll-profiles')) return response(200, { success: true, data: [{ id: 7, title: 'QA Profile', status: 'draft', professionKey: 'animator' }] });
            if (url.includes('/staff?')) return staffDenied
                ? response(403, { success: false, code: 'staff_not_migrated' })
                : response(200, { success: true, data: [{ id: 4, name: 'QA Staff' }] });
            return response(500, { success: false, error: 'Unexpected fetch' });
        }
    });
    try {
        await win.loadPayrollProfilesCatalog();
        const d = win.document;
        assert.equal(d.getElementById('payrollProfilesFilterInfo').textContent, '— профілів');
        assert.match(d.querySelector('#payrollProfilesList [role="alert"]').textContent, /список співробітників/);
        assert.doesNotMatch(d.getElementById('payrollProfilesList').textContent, /QA Profile/);
        assert.equal(d.getElementById('btnNewPayrollProfile').disabled, true);
        staffDenied = false;
        d.querySelector('[data-payroll-profiles-retry]').click();
        for (let i = 0; i < 30 && !d.getElementById('payrollProfilesList').textContent.includes('QA Profile'); i++) await new Promise(resolve => setTimeout(resolve, 5));
        assert.match(d.getElementById('payrollProfilesList').textContent, /QA Profile/);
        assert.equal(d.getElementById('btnNewPayrollProfile').disabled, false);
    } finally { dom.window.close(); }
});

for (const deniedPermission of ['manage_payroll_rules', 'hr.payroll.manage']) {
    test(`loaded payroll profiles keep write controls disabled without ${deniedPermission}`, async () => {
        let requests = 0;
        let modalCount = 0;
        const { dom, win } = harness(elementOuterHtml('tab-profiles'), {
            canAccess: capability => capability !== deniedPermission,
            canUseAction: action => action !== deniedPermission,
            fetch: async url => {
                requests += 1;
                return response(200, { success: true, data: url.includes('/payroll-profiles')
                    ? [{ id: 7, title: 'Read-only Profile', status: 'draft', professionKey: 'animator' }]
                    : [] });
            }
        });
        win.formModal = async () => { modalCount += 1; return null; };
        try {
            await win.loadPayrollProfilesCatalog();
            const d = win.document;
            assert.match(d.getElementById('payrollProfilesList').textContent, /Read-only Profile/);
            assert.equal(d.getElementById('btnNewPayrollProfile').disabled, true);
            assert.equal(d.getElementById('btnPayrollProfileBulk').disabled, true);
            const requestsAfterRead = requests;
            await win.createPayrollProfileFromCatalog();
            assert.equal(requests, requestsAfterRead);
            assert.equal(modalCount, 0);
        } finally { dom.window.close(); }
    });
}

test('late payroll profile response cannot restore another business catalog', async () => {
    let resolveStaff;
    const pending = new Promise(resolve => { resolveStaff = resolve; });
    const { dom, win } = harness(elementOuterHtml('tab-profiles'), {
        fetch: async url => url.includes('/professions') ? response(200, { success: true, data: [] })
            : url.includes('/payroll-profiles') ? response(200, { success: true, data: [{ id: 7, title: 'Old Business' }] })
                : pending
    });
    try {
        const request = win.loadPayrollProfilesCatalog();
        win.dispatchEvent(new win.Event('crmBusinessContextChanged'));
        resolveStaff(response(200, { success: true, data: [{ id: 4, name: 'Old Staff' }] }));
        await request;
        assert.match(win.document.getElementById('payrollProfilesList').textContent, /Бізнес або доступ змінився/);
        assert.doesNotMatch(win.document.getElementById('payrollProfilesList').textContent, /Old Business|Old Staff/);
    } finally { dom.window.close(); }
});

test('checklist dashboard keeps a context-change error instead of a late staff feed', async () => {
    let resolveDashboard;
    const pending = new Promise(resolve => { resolveDashboard = resolve; });
    const { dom, win } = harness(elementOuterHtml('tab-checklists'), {
        fetch: async url => url.includes('/professions') ? response(200, { success: true, data: [] }) : pending
    });
    try {
        const request = win.loadProfessionChecklists();
        for (let i = 0; i < 20 && win.document.getElementById('professionChecklistDashboardState').dataset.state !== 'loading'; i++) await new Promise(resolve => setTimeout(resolve, 5));
        win.AppState.currentUser.activeBusinessContext = 'dar';
        win.dispatchEvent(new win.Event('crmBusinessContextChanged'));
        resolveDashboard(response(200, { success: true, data: { assignments: [{ staffName: 'Old Staff' }] } }));
        await request;
        assert.match(win.document.getElementById('professionChecklistDashboardState').textContent, /Бізнес або доступ змінився/);
        assert.doesNotMatch(win.document.getElementById('professionChecklistList').textContent, /Old Staff/);
    } finally { dom.window.close(); }
});

test('checklist dashboard loads after business profile settles during catalog hydration', async () => {
    let resolveCatalog;
    const catalog = new Promise(resolve => { resolveCatalog = resolve; });
    let dashboardRequests = 0;
    let catalogRequests = 0;
    const { dom, win } = harness(elementOuterHtml('tab-checklists'), {
        fetch: async url => {
            if (url.includes('/professions')) return ++catalogRequests === 1 ? catalog
                : response(200, { success: true, data: [{ id: 1, key: 'current', title: 'Current profession' }] });
            dashboardRequests += 1;
            return response(200, { success: true, data: {
                assignments: [{ staffId: 4, staffName: 'QA Staff', professionKey: 'animator' }]
            } });
        }
    });
    try {
        let context = 'profile-pending';
        win.getLegacyBusinessSurfaceContextKey = () => context;
        const request = win.loadProfessionChecklists();
        context = 'park-profile-ready';
        resolveCatalog(response(200, { success: true, data: [] }));
        await request;
        assert.equal(dashboardRequests, 1);
        assert.equal(catalogRequests, 2, 'one bounded hydration retry');
        assert.match(win.document.getElementById('professionChecklistDashboardProfession').textContent, /Current profession/);
        assert.match(win.document.getElementById('professionChecklistList').textContent, /QA Staff/);
    } finally { dom.window.close(); }
});

test('late same-scope profile hydration reloads the open checklist dashboard with its selected profession', async () => {
    let context = 'profile-pending';
    let resolveFresh;
    const fresh = new Promise(resolve => { resolveFresh = resolve; });
    const requests = [];
    const { dom, win } = harness(elementOuterHtml('tab-checklists'), {
        fetch: async url => {
            if (url.includes('/professions')) return response(200, { success: true, data: [{ id: 1, key: 'host', title: 'Host' }] });
            requests.push(new URL(url, win.location.href).searchParams.get('professionKey'));
            return context === 'profile-ready' ? fresh
                : response(200, { success: true, data: { assignments: [{ staffId: 1, staffName: 'Previous Staff', professionKey: 'host' }] } });
        }
    });
    try {
        win.document.getElementById('tab-checklists').classList.add('active');
        win.getLegacyBusinessSurfaceContextKey = () => context;
        await win.loadProfessionChecklists();
        const filter = win.document.getElementById('professionChecklistDashboardProfession');
        filter.value = 'host';
        filter.dispatchEvent(new win.Event('change'));
        await new Promise(resolve => setImmediate(resolve));
        const list = win.document.getElementById('professionChecklistList');
        assert.match(list.textContent, /Previous Staff/);

        context = 'profile-ready';
        win.dispatchEvent(new win.Event('crmBusinessProfileChanged'));
        assert.doesNotMatch(list.textContent, /Previous Staff/);
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(requests, [null, 'host', 'host']);
        resolveFresh(response(200, { success: true, data: { assignments: [{ staffId: 2, staffName: 'Current Staff', professionKey: 'host' }] } }));
        await new Promise(resolve => setImmediate(resolve));
        assert.match(list.textContent, /Current Staff/);

        context = 'other-business-profile';
        win.AppState.currentUser.activeBusinessContext = 'dar';
        win.dispatchEvent(new win.Event('crmBusinessProfileChanged'));
        assert.doesNotMatch(list.textContent, /Current Staff/);
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(requests, [null, 'host', 'host']);
        assert.equal(win.document.getElementById('professionChecklistDashboardState').dataset.state, 'error');
    } finally {
        dom.window.close();
    }
});

test('checklist 403 clears rendered people and survives another render', async () => {
    let denied = false;
    const { dom, win } = harness(elementOuterHtml('tab-checklists'), {
        fetch: async url => url.includes('/professions') ? response(200, { success: true, data: [] })
            : denied ? response(403, { success: false, code: 'staff_not_migrated' })
                : response(200, { success: true, data: { assignments: [{ staffId: 4, staffName: 'QA Staff', professionKey: 'animator' }] } })
    });
    try {
        await win.loadProfessionChecklists();
        assert.match(win.document.getElementById('professionChecklistList').textContent, /QA Staff/);
        denied = true;
        await win.loadProfessionChecklists();
        win.renderProfessionChecklists();
        assert.equal(win.document.getElementById('professionChecklistDashboardState').getAttribute('role'), 'alert');
        assert.doesNotMatch(win.document.getElementById('professionChecklistList').textContent, /QA Staff/);
        assert.ok(win.document.getElementById('professionChecklistDashboardRetry'));
    } finally { dom.window.close(); }
});

test('onboarding start explains denied dependency and retries without submitting writes', async () => {
    let denied = true;
    let modalCount = 0;
    const { dom, win } = harness(elementOuterHtml('tab-onboarding'), {
        fetch: async url => {
            if (url === '/api/hr/onboarding') return response(200, { success: true, data: [] });
            if (url.includes('/staff?')) return response(200, { success: true, data: [{ id: 4, name: 'QA Staff' }] });
            if (url.includes('/onboarding/templates')) return response(200, { success: true, data: [{ id: 3, name: 'QA Template' }] });
            if (url.includes('/onboarding/responsible-candidates')) return denied
                ? response(403, { success: false, code: 'staff_not_migrated' })
                : response(200, { success: true, data: [{ id: 2, name: 'QA Manager' }] });
            throw new Error(`Unexpected request ${url}`);
        }
    });
    win.formModal = async () => { modalCount += 1; return null; };
    try {
        await win.loadOnboarding();
        await win.showStartOnboarding();
        assert.match(win.document.getElementById('onboardingStartState').textContent, /Немає доступу до відповідальних/);
        assert.equal(modalCount, 0);
        denied = false;
        await win.showStartOnboarding();
        assert.equal(modalCount, 1);
        assert.equal(win.document.getElementById('onboardingStartState').hidden, true);
    } finally { dom.window.close(); }
});

test('onboarding start does not report success after a synthetic POST 403', async () => {
    let posts = 0;
    const { dom, win } = harness(elementOuterHtml('tab-onboarding'), {
        fetch: async (url, request) => {
            if (request?.method === 'POST') {
                posts += 1;
                return response(403, { success: true, code: 'staff_not_migrated' });
            }
            if (url === '/api/hr/onboarding') return response(200, { success: true, data: [] });
            if (url.includes('/staff?')) return response(200, { success: true, data: [{ id: 4, name: 'QA Staff' }] });
            if (url.includes('/onboarding/templates')) return response(200, { success: true, data: [{ id: 3, name: 'QA Template' }] });
            return response(200, { success: true, data: [{ id: 2, name: 'QA Manager' }] });
        }
    });
    win.formModal = async () => ({ scope: 'general', staffId: '4', templateId: '3', responsibleUserId: '2' });
    try {
        await win.loadOnboarding();
        await win.showStartOnboarding();
        assert.equal(posts, 1);
        assert.match(win.document.getElementById('onboardingStartState').textContent, /Немає доступу до запуску/);
        assert.doesNotMatch(win.__lastNotification, /запущено/);
    } finally { dom.window.close(); }
});

for (const restriction of ['missing capability', 'read-only projection']) {
    test(`onboarding start sends no dependency or write requests with ${restriction}`, async () => {
        let requests = 0;
        let modalCount = 0;
        const { dom, win } = harness(elementOuterHtml('tab-onboarding'), {
            canAccess: capability => restriction !== 'missing capability' || capability !== 'hr.staff.manage',
            fetch: async url => {
                requests += 1;
                assert.equal(url, '/api/hr/onboarding');
                return response(200, { success: true, data: [],
                    onboardingAccess: { readOnly: restriction === 'read-only projection' } });
            }
        });
        win.formModal = async () => { modalCount += 1; return null; };
        try {
            await win.loadOnboarding();
            assert.equal(win.document.getElementById('btnStartOnboarding').hidden, true);
            await win.showStartOnboarding();
            assert.equal(requests, 1);
            assert.equal(modalCount, 0);
            assert.match(win.__lastNotification, /запуск онбордингу недоступний/);
        } finally { dom.window.close(); }
    });
}

test('onboarding list distinguishes forbidden, offline and successful empty results', async () => {
    let mode = 'forbidden';
    const { dom, win } = harness(elementOuterHtml('tab-onboarding'), {
        fetch: async () => {
            if (mode === 'offline') throw new Error('Synthetic offline');
            return mode === 'forbidden'
                ? response(403, { success: false, code: 'staff_not_migrated' })
                : response(200, { success: true, data: [] });
        }
    });
    try {
        await win.loadOnboarding();
        assert.match(win.document.getElementById('onboardingList').textContent, /недоступний/);
        assert.ok(win.document.querySelector('#onboardingList button'));
        mode = 'offline';
        await win.loadOnboarding();
        assert.match(win.document.getElementById('onboardingList').textContent, /Synthetic offline/);
        mode = 'empty';
        await win.loadOnboarding();
        assert.match(win.document.getElementById('onboardingList').textContent, /Доступних процесів онбордингу поки немає/);
        assert.equal(win.document.querySelector('#onboardingList [role="alert"]'), null);
    } finally { dom.window.close(); }
});

test('staff onboarding dialog shows a retryable dependency error', async () => {
    const { dom, win } = harness('<div id="staffOnboardingScopeBody"></div>', {
        fetch: async url => url.includes('/onboarding-processes')
            ? response(403, { success: false, code: 'staff_not_migrated' })
            : response(200, { success: true, data: [] })
    });
    try {
        await win.refreshStaffOnboardingDialog(4);
        const root = win.document.getElementById('staffOnboardingScopeBody');
        assert.match(root.querySelector('[role="alert"]').textContent, /недоступний/);
        assert.ok(root.querySelector('button'));
        assert.equal(root.getAttribute('aria-busy'), 'false');
    } finally { dom.window.close(); }
});

test('onboarding start discards a dependency response after business context changes', async () => {
    let resolveStaff;
    const pending = new Promise(resolve => { resolveStaff = resolve; });
    const { dom, win } = harness(elementOuterHtml('tab-onboarding'), {
        fetch: async url => url === '/api/hr/onboarding' ? response(200, { success: true, data: [] })
            : url.includes('/staff?') ? pending : response(200, { success: true, data: [{ id: 2, name: 'Fixture' }] })
    });
    let modalCount = 0;
    win.formModal = async () => { modalCount += 1; return null; };
    try {
        await win.loadOnboarding();
        const request = win.showStartOnboarding();
        win.dispatchEvent(new win.Event('crmBusinessContextChanged'));
        resolveStaff(response(200, { success: true, data: [{ id: 4, name: 'Old Staff' }] }));
        await request;
        assert.equal(modalCount, 0);
        assert.match(win.document.getElementById('onboardingStartState').textContent, /Бізнес або доступ змінився/);
    } finally { dom.window.close(); }
});

test('late onboarding list cannot show people from the previous business', async () => {
    let resolveList;
    const pending = new Promise(resolve => { resolveList = resolve; });
    const { dom, win } = harness(elementOuterHtml('tab-onboarding'), { fetch: async () => pending });
    try {
        const request = win.loadOnboarding();
        win.dispatchEvent(new win.Event('crmBusinessContextChanged'));
        resolveList(response(200, { success: true, data: [{ staff_id: 4, staff_name: 'Old Staff' }] }));
        await request;
        assert.match(win.document.getElementById('onboardingList').textContent, /Бізнес або доступ змінився/);
        assert.doesNotMatch(win.document.getElementById('onboardingList').textContent, /Old Staff/);
    } finally { dom.window.close(); }
});

test('short account issuance sends credentials and a staff reference only', () => {
    const { dom, win } = harness('<input id="accountOnboardingName" value="QA Cook"><input id="accountOnboardingUsername" value="qa_cook"><input id="accountOnboardingPassword" value="x"><select id="accountOnboardingStaffId"><option selected value="45">QA Cook</option></select>');
    win.getExactPasswordFieldValue = input => input.value;
    try {
        win.__setAccountOnboardingOptions({ membershipBusinesses: [{ key: 'event_genix' }] });
        const payload = JSON.parse(JSON.stringify(win.buildAccountOnboardingPayload()));
        assert.deepEqual(payload.staff, { mode: 'existing', id: 45 });
        assert.deepEqual(payload.access, { activateMembership: true });
        assert.equal(payload.deriveRoleFromStaff, true);
        assert.equal(payload.initialPassword, 'x');
        assert.equal(Object.hasOwn(payload, 'conditions'), false);
        assert.equal(Object.hasOwn(payload, 'professions'), false);
    } finally { dom.window.close(); }
});

for (const [from, to] of [['event_genix', 'dar'], ['dar', 'event_genix']]) {
    test('profession catalog rejects late ' + from + ' response after ' + to, async () => {
        let finish;
        const { dom, win } = harness(elementOuterHtml('tab-professions'), {
            fetch: () => new Promise(resolve => { finish = resolve; })
        });
        try {
            win.AppState.currentUser.activeBusinessContext = from;
            const pending = win.loadProfessions();
            win.AppState.currentUser.activeBusinessContext = to;
            win.dispatchEvent(new win.Event('crmBusinessContextChanged'));
            finish(response(200, { success: true, data: [{ id: 4, key: 'old', title: 'Old profession' }] }));
            await pending;
            assert.equal(win.__hrTruthfulState().hrProfessions.length, 0);
            assert.equal(win.__hrTruthfulState().professionCatalogLoadState, 'error');
            assert.doesNotMatch(win.document.getElementById('professionCatalogList').textContent, /Old profession/);
        } finally { dom.window.close(); }
    });
}

test('staff-only checklist filters use the allowed dashboard rather than a denied schedule catalog', async () => {
    const { dom, win } = harness(elementOuterHtml('tab-checklists'), {
        fetch: async url => url.includes('/professions') ? response(403, { success: false })
            : response(200, { success: true, data: { summary: {}, assignments: [],
                filterOptions: { professions: [{ id: 1, key: 'host', title: 'Host', department: 'Show' }],
                    staff: [{ id: 4, name: 'Synthetic Person' }] } } })
    });
    try {
        await win.loadProfessionChecklists();
        assert.match(win.document.getElementById('professionChecklistDashboardProfession').textContent, /Host/);
        assert.match(win.document.getElementById('professionChecklistDashboardStaff').textContent, /Synthetic Person/);
        assert.equal(win.document.getElementById('professionChecklistDashboardState').dataset.state, '');
    } finally { dom.window.close(); }
});

test('simultaneous Team and staff-card catalog readers share the same current-context GET', async () => {
    let finish;
    let requests = 0;
    const { dom, win } = harness(elementOuterHtml('tab-professions'), {
        fetch: () => { requests++; return new Promise(resolve => { finish = resolve; }); }
    });
    try {
        const first = win.loadProfessions();
        const second = win.loadProfessions();
        assert.equal(requests, 1);
        finish(response(200, { success: true, data: [{ id: 1, key: 'host', title: 'Current Host' }] }));
        await Promise.all([first, second]);
        assert.equal(win.__hrTruthfulState().professionCatalogLoadState, 'ready');
        assert.equal(win.__hrTruthfulState().hrProfessions.length, 1);
    } finally { dom.window.close(); }
});

test('settled checklist context is not invalidated by a later notification of the same context', async () => {
    let context = 'initial';
    const { dom, win } = harness(elementOuterHtml('tab-checklists'), {
        fetch: async url => url.includes('/professions')
            ? response(200, { success: true, data: [{ id: 1, key: 'current', title: 'Current profession' }] })
            : response(200, { success: true, data: { assignments: [{ staffId: 4, staffName: 'Current Staff', professionKey: 'current' }] } })
    });
    try {
        win.getLegacyBusinessSurfaceContextKey = () => context;
        await win.loadProfessionChecklists();
        context = 'settled';
        await win.loadProfessionChecklists();
        assert.match(win.document.getElementById('professionChecklistList').textContent, /Current Staff/);
        win.dispatchEvent(new win.Event('crmBusinessProfileChanged'));
        assert.match(win.document.getElementById('professionChecklistList').textContent, /Current Staff/);
        assert.doesNotMatch(win.document.getElementById('professionChecklistDashboardState').textContent, /Бізнес або доступ змінився/);
    } finally { dom.window.close(); }
});

test('a real context change still closes a workspace even if the new catalog loaded before its event', async () => {
    let context = 'initial';
    const { dom, win } = harness(elementOuterHtml('tab-checklists'), {
        fetch: async url => url.includes('/professions')
            ? response(200, { success: true, data: [{ id: 1, key: 'current', title: 'Current profession' }] })
            : response(200, { success: true, data: { assignments: [{ staffId: 4, staffName: 'Current Staff', professionKey: 'current' }] } })
    });
    try {
        win.getLegacyBusinessSurfaceContextKey = () => context;
        await win.loadProfessionChecklists();
        win.__setWorkspaceOpen(true);
        context = 'settled';
        await win.loadProfessionChecklists();
        win.dispatchEvent(new win.Event('crmBusinessProfileChanged'));
        assert.equal(win.__isWorkspaceOpen(), false, 'old-context workspace must not survive');
    } finally { dom.window.close(); }
});

test('checklist pagination never combines feeds from different business contexts', async () => {
    let context = 'old';
    const { dom, win } = harness(elementOuterHtml('tab-checklists'), {
        fetch: async url => url.includes('/professions')
            ? response(200, { success:true, data:[] })
            : response(200, { success:true, data: { assignments: [{ staffId:context === 'old' ? 1 : 2,
                staffName:context === 'old' ? 'Old Staff' : 'New Staff', professionKey:'current' }], archived: [], orphaned: [] } })
    });
    try {
        win.getLegacyBusinessSurfaceContextKey = () => context;
        await win.loadProfessionChecklists();
        assert.match(win.document.getElementById('professionChecklistList').textContent, /Old Staff/);
        context = 'new';
        await win.loadProfessionChecklists({ feed:'archived', offset:200 });
        const content = win.document.getElementById('professionChecklistList').textContent;
        assert.match(content, /New Staff/);
        assert.doesNotMatch(content, /Old Staff/);
    } finally { dom.window.close(); }
});
