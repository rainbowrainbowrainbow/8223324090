'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '..');
const pageCode = require('./helpers/hr-page-source').hrPageRuntimeSource();
const template = new JSDOM(fs.readFileSync(path.join(root, 'hr.html'), 'utf8'));
const reportMarkup = template.window.document.getElementById('tab-reports').outerHTML;
const todayMarkup = template.window.document.getElementById('tab-today').outerHTML;
template.window.close();

function report(name) {
    return { success: true, data: [{ staff_name: name, role_type: 'animator', days_scheduled: 1,
        days_worked: 1, total_worked_hours: 8, task_kpi: { tasks_assigned: 0, tasks_done: 0 } }] };
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

function harness(loadMonthly, { context = 'event_genix:ready', active = true, includeToday = false } = {}) {
    const dom = new JSDOM(`<body>${reportMarkup}${includeToday ? todayMarkup : ''}</body>`, {
        url: 'https://fixture.local/hr?businessContext=event_genix#reports', runScripts: 'outside-only'
    });
    const win = dom.window;
    const nativeListen = win.document.addEventListener.bind(win.document);
    win.document.addEventListener = (type, listener, options) => {
        if (type !== 'DOMContentLoaded') nativeListen(type, listener, options);
    };
    win.console = { log() {}, warn() {}, error() {} };
    win.AppState = { currentUser: { id: 71, role: 'director', activeBusinessContext: 'event_genix' } };
    win.canAccess = () => true;
    win.canUseAction = () => true;
    win.showNotification = () => {};
    win.openModal = win.closeModal = () => {};
    win.ModalLayer = { ensureTopLayer() {} };
    win.getLegacyBusinessSurfaceContextKey = () => context;
    win.getLegacyBusinessSurfaceAvailability = () => ({ available: true });
    win.eval(`${pageCode}\nwindow.readReportState = () => ({ ...reportState });\nwindow.readTodayData = () => todayData;`);
    win.document.getElementById('tab-reports').classList.toggle('active', active);
    let monthlyCalls = 0;
    const routes = [];
    win.hrFetch = async route => {
        routes.push(route);
        return route.startsWith('/report/monthly')
            ? loadMonthly(++monthlyCalls) : { success: true, data: [], summary: {} };
    };
    return {
        dom, win,
        setContext(value) { context = value; },
        calls: () => monthlyCalls,
        routes: () => [...routes],
        body: () => win.document.getElementById('reportBody').textContent,
        state: () => win.readReportState(),
        profileChanged() { win.dispatchEvent(new win.Event('crmBusinessProfileChanged')); }
    };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('initial business profile readiness automatically replaces the pending monthly request', async () => {
    const pending = deferred();
    const h = harness(call => call === 1 ? pending.promise : report('Current Profile Person'), { context: 'profile:pending' });
    try {
        const firstLoad = h.win.loadReports();
        h.setContext('event_genix:ready');
        h.profileChanged();
        await flush();
        pending.resolve(report('Before Readiness Person'));
        await firstLoad;
        assert.equal(h.calls(), 2);
        assert.equal(h.state().loadState, 'ready');
        assert.match(h.body(), /Current Profile Person/);
        assert.doesNotMatch(h.body(), /Before Readiness Person/);
        assert.equal(h.win.document.querySelector('[data-report-retry]'), null);
    } finally { pending.resolve(report('Unused')); h.dom.window.close(); }
});

test('same-context profile events preserve a pending report and do not add a request', async () => {
    const pending = deferred();
    const h = harness(() => pending.promise);
    try {
        const load = h.win.loadReports();
        h.profileChanged();
        pending.resolve(report('Same Context Person'));
        await load;
        assert.equal(h.calls(), 1);
        assert.equal(h.state().loadState, 'ready');
        assert.match(h.body(), /Same Context Person/);
        h.profileChanged();
        await flush();
        assert.equal(h.calls(), 1);
        assert.equal(h.state().loadState, 'ready');
    } finally { pending.resolve(report('Unused')); h.dom.window.close(); }
});

test('real business changes clear old rows and export and reload once for the new business (R-14)', async () => {
    const current = deferred();
    const h = harness(call => call === 1 ? report('Previous Business Person') : current.promise);
    try {
        await h.win.loadReports();
        assert.equal(h.win.document.getElementById('reportExport').disabled, false);
        h.setContext('park:ready');
        h.win.dispatchEvent(new h.win.Event('crmBusinessContextChanged'));
        assert.equal(h.state().loadState, 'loading');
        assert.doesNotMatch(h.body(), /Previous Business Person/);
        assert.equal(h.win.document.getElementById('reportExport').disabled, true);
        // Scope and profile events of the same switch reuse that reload.
        h.win.dispatchEvent(new h.win.Event('crmBusinessScopeChanged'));
        h.profileChanged();
        assert.equal(h.state().loadState, 'loading');
        current.resolve(report('Current Business Person'));
        await flush();
        assert.equal(h.calls(), 2);
        assert.equal(h.state().loadState, 'ready');
        assert.match(h.body(), /Current Business Person/);
    } finally { current.resolve(report('Unused')); h.dom.window.close(); }
});

test('a stale rejected request cannot replace the successfully reloaded profile report', async () => {
    const previous = deferred();
    const h = harness(call => call === 1 ? previous.promise : report('Current Report Person'), { context: 'profile:pending' });
    try {
        const firstLoad = h.win.loadReports();
        h.setContext('event_genix:ready');
        h.profileChanged();
        await flush();
        previous.reject(new Error('Synthetic outdated network failure'));
        await firstLoad;
        assert.equal(h.state().loadState, 'ready');
        assert.match(h.body(), /Current Report Person/);
        assert.equal(h.win.document.querySelector('[data-report-retry]'), null);
    } finally { previous.resolve(report('Unused')); h.dom.window.close(); }
});

test('an inactive report is invalidated without fetching when the business profile changes', async () => {
    const h = harness(() => report('Inactive Report Person'), { active: false });
    try {
        await h.win.loadReports();
        h.setContext('park:ready');
        h.profileChanged();
        await flush();
        assert.equal(h.calls(), 1);
        assert.equal(h.state().loadState, 'error');
        assert.doesNotMatch(h.body(), /Inactive Report Person/);
        assert.equal(h.win.document.getElementById('reportExport').disabled, true);
    } finally { h.dom.window.close(); }
});

test('access and session events invalidate reports; an open tab reloads except after sign-out (R-14)', async () => {
    for (const eventName of ['permissions:lifecycle', 'roleSwitched', 'crm:auth-cleared']) {
        const pending = deferred();
        const h = harness(call => call === 1 ? report('Protected Person') : pending.promise);
        try {
            await h.win.loadReports();
            h.win.dispatchEvent(new h.win.Event(eventName));
            await flush();
            const reloads = eventName === 'crm:auth-cleared' ? 1 : 2;
            assert.equal(h.calls(), reloads, eventName);
            assert.equal(h.state().loadState, reloads === 2 ? 'loading' : 'error', eventName);
            assert.doesNotMatch(h.body(), /Protected Person/, eventName);
            assert.equal(h.win.document.getElementById('reportExport').disabled, true, eventName);
            pending.resolve(report('Rechecked Person'));
            await flush();
            if (reloads === 2) assert.match(h.body(), /Rechecked Person/, eventName);
        } finally { pending.resolve(report('Unused')); h.dom.window.close(); }
    }
});

test('a ready profile reloads reports after permission invalidation even with the same context key', async () => {
    const h = harness(call => report(call === 1 ? 'Previous Permission Person' : 'Revalidated Person'));
    try {
        await h.win.loadReports();
        h.win.dispatchEvent(new h.win.Event('permissions:lifecycle'));
        assert.equal(h.state().loadState, 'loading');
        h.profileChanged();
        await flush();
        assert.equal(h.calls(), 2);
        assert.equal(h.state().loadState, 'ready');
        assert.match(h.body(), /Revalidated Person/);
        assert.doesNotMatch(h.body(), /Previous Permission Person/);
    } finally { h.dom.window.close(); }
});

test('a profile event cannot reload an invalidated report without a current user or report rights', async () => {
    for (const reason of ['no-user', 'no-report-rights']) {
        const h = harness(() => report('Revoked Person'));
        try {
            await h.win.loadReports();
            if (reason === 'no-user') h.win.AppState.currentUser = null;
            else h.win.canAccess = () => false;
            h.win.dispatchEvent(new h.win.Event('permissions:lifecycle'));
            h.profileChanged();
            await flush();
            assert.equal(h.calls(), 1, reason);
            assert.equal(h.state().loadState, 'error', reason);
            assert.doesNotMatch(h.body(), /Revoked Person/, reason);
        } finally { h.dom.window.close(); }
    }
});

test('an old Today staff-link request cannot restore data or errors after a newer business load', async () => {
    const links = deferred();
    const h = harness(() => report('Unused'), { active: false, includeToday: true });
    const rendered = [];
    let todayCalls = 0;
    let linkCalls = 0;
    h.win.hrFetch = async () => ({ success: true, data: [{ staff_name: ++todayCalls === 1 ? 'Previous Today Person' : 'Current Today Person' }] });
    h.win._loadStaffLinks = () => ++linkCalls === 1 ? links.promise : Promise.resolve([]);
    h.win.renderToday = data => { rendered.push(data.data[0].staff_name); };
    try {
        const previous = h.win.loadToday();
        await flush();
        assert.equal(h.win.readTodayData(), null, 'main data is not published while its adjunct is pending');
        h.setContext('park:ready');
        await h.win.loadToday();
        links.reject(Object.assign(new Error('Synthetic stale staff-link failure'), { code: 'staff_links_context_changed' }));
        await previous;
        assert.deepEqual(rendered, ['Current Today Person']);
        assert.equal(h.win.readTodayData().data[0].staff_name, 'Current Today Person');
        assert.equal(h.win.document.getElementById('todayStaffLinksStatus'), null);
    } finally { links.resolve([]); h.dom.window.close(); }
});

test('a stale Today main response cannot publish data for an inactive tab after context changes', async () => {
    const main = deferred();
    const h = harness(() => report('Unused'), { active: false, includeToday: true });
    const rendered = [];
    h.win.document.getElementById('tab-today').classList.remove('active');
    h.win.hrFetch = () => main.promise;
    h.win.renderToday = data => { rendered.push(data); };
    try {
        const load = h.win.loadToday();
        h.setContext('park:ready');
        main.resolve({ success: true, data: [{ staff_name: 'Wrong Business Person' }] });
        await load;
        assert.equal(rendered.length, 0);
        assert.equal(h.win.readTodayData(), null);
    } finally { main.resolve({ success: true, data: [] }); h.dom.window.close(); }
});

test('Today refetches the current business after first profile readiness without publishing the old response', async () => {
    const main = deferred();
    const h = harness(() => report('Unused'), { context: 'profile:pending', active: false, includeToday: true });
    const rendered = [];
    let todayCalls = 0;
    let linkCalls = 0;
    h.win.document.getElementById('tab-today').classList.add('active');
    // Managers also prefetch yesterday's unclosed shifts (`/today?review_date=`); count only the main reads.
    h.win.hrFetch = path => String(path).startsWith('/today?') ? Promise.resolve({ success: true, data: [] })
        : ++todayCalls === 1 ? main.promise
        : Promise.resolve({ success: true, data: [{ staff_name: 'Ready Profile Person' }] });
    h.win._loadStaffLinks = async () => { linkCalls++; return []; };
    h.win.renderToday = data => { rendered.push(data.data[0].staff_name); };
    try {
        const load = h.win.loadToday();
        h.setContext('event_genix:ready');
        h.profileChanged();
        main.resolve({ success: true, data: [{ staff_name: 'Pending Profile Person' }] });
        await load;
        assert.equal(todayCalls, 2);
        assert.equal(linkCalls, 1);
        assert.deepEqual(rendered, ['Ready Profile Person']);
        assert.equal(h.win.readTodayData().data[0].staff_name, 'Ready Profile Person');
        await flush();
    } finally { main.resolve({ success: true, data: [] }); h.dom.window.close(); }
});

function withFirstProfileHydration(h, business = 'event_genix') {
    let profile = null;
    let header = business;
    h.win.CrmBusinessContext = { profile: () => profile };
    h.win.getCrmBusinessContext = () => header;
    return {
        hydrate(nextHeader = header) {
            header = nextHeader;
            profile = { activeBusinessId: 1 };
            h.setContext(`${nextHeader}:ready`);
            h.profileChanged();
        }
    };
}

test('R-04: first profile hydration with the same request keeps the pending monthly request', async () => {
    const pending = deferred();
    const h = harness(() => pending.promise, { context: 'profile:pending' });
    const profile = withFirstProfileHydration(h);
    try {
        const load = h.win.loadReports();
        profile.hydrate();
        await flush();
        pending.resolve(report('Single Request Person'));
        await load;
        assert.equal(h.calls(), 1);
        assert.equal(h.state().loadState, 'ready');
        assert.match(h.body(), /Single Request Person/);
        // Later profile changes keep the full invalidation path.
        h.setContext('park:ready');
        h.profileChanged();
        await flush();
        assert.equal(h.calls(), 2);
    } finally { pending.resolve(report('Unused')); h.dom.window.close(); }
});

test('R-04: first profile hydration that changes the business header still replaces the request', async () => {
    const pending = deferred();
    const h = harness(call => call === 1 ? pending.promise : report('Park Header Person'), { context: 'profile:pending' });
    const profile = withFirstProfileHydration(h);
    try {
        const load = h.win.loadReports();
        profile.hydrate('park');
        await flush();
        pending.resolve(report('Wrong Header Person'));
        await load;
        await flush();
        assert.equal(h.calls(), 2);
        assert.match(h.body(), /Park Header Person/);
        assert.doesNotMatch(h.body(), /Wrong Header Person/);
    } finally { pending.resolve(report('Unused')); h.dom.window.close(); }
});

test('R-10: a Park report hides the export it can never use, also while the next period loads', async () => {
    const h = harness(() => ({ ...report('Park Person'), reportAccess: { readOnly: true, exportAllowed: false } }));
    try {
        await h.win.loadReports();
        const button = h.win.document.getElementById('reportExport');
        assert.equal(button.disabled, true);
        assert.equal(button.hidden, true);
        assert.equal(h.win.document.getElementById('reportExportTable').hidden, true);
        const pending = h.win.loadReports();
        assert.equal(button.hidden, true, 'no flash of a disabled button during the reload');
        await pending;
        assert.equal(button.hidden, true);
    } finally { h.dom.window.close(); }
});

test('R-5: period chips ask the server for yesterday, a week and a custom range', async () => {
    const h = harness(() => report('Period Person'));
    try {
        await h.win.loadReports();
        const doc = h.win.document;
        assert.match(h.routes().at(-1), /^\/report\/monthly\?month=\d{4}-\d{2}$/);
        doc.querySelector('[data-report-period="yesterday"]').click();
        await flush();
        assert.match(h.routes().at(-1), /^\/report\/monthly\?from=(\d{4}-\d{2}-\d{2})&to=\1$/);
        assert.equal(doc.querySelector('[data-report-period="yesterday"]').getAttribute('aria-pressed'), 'true');
        assert.equal(doc.querySelector('.hr-report-month-field').hidden, true);
        assert.match(doc.getElementById('reportPeriodTitle').textContent, /^Учора, /);
        doc.querySelector('[data-report-period="week"]').click();
        await flush();
        const week = /from=(\d{4}-\d{2}-\d{2})&to=(\d{4}-\d{2}-\d{2})/.exec(h.routes().at(-1));
        assert.equal((Date.parse(week[2]) - Date.parse(week[1])) / 86400000, 6);
        const calls = h.calls();
        doc.querySelector('[data-report-period="custom"]').click();
        assert.equal(doc.getElementById('reportCustomRange').hidden, false);
        assert.equal(h.calls(), calls, 'opening the custom range does not load yet');
        doc.getElementById('reportFrom').value = '2026-01-01';
        doc.getElementById('reportTo').value = '2026-06-01';
        doc.getElementById('reportCustomApply').click();
        assert.match(doc.getElementById('reportCustomError').textContent, /93 днів/);
        assert.equal(h.calls(), calls);
        doc.getElementById('reportTo').value = '2026-01-31';
        doc.getElementById('reportCustomApply').click();
        await flush();
        assert.equal(h.routes().at(-1), '/report/monthly?from=2026-01-01&to=2026-01-31');
        assert.equal(doc.getElementById('reportCustomError').hidden, true);
        assert.match(doc.getElementById('reportPeriodTitle').textContent, /1–31 січня/);
    } finally { h.dom.window.close(); }
});

function redesignReport() {
    return {
        success: true,
        today: '2026-12-10',
        totals: {
            days_scheduled_to_date: 54, days_scheduled_ahead: 59, days_scheduled_due: 50, planned_worked_to_date: 37,
            not_arrived_count: 13, absent_marked_count: 0, late_schedule_count: 12, late_schedule_minutes: 240,
            late_profession_card_count: 27, unclosed_count: 97, excused_count: 3, days_sick: 2, days_vacation: 1,
            days_day_off: 0, days_unpaid: 0
        },
        data: [{
            staff_id: 51, staff_name: 'Synthetic Pasenko', role_type: 'animator',
            days_scheduled: 22, days_scheduled_to_date: 9, days_scheduled_ahead: 13, days_scheduled_due: 9,
            planned_worked_to_date: 5, not_arrived_count: 4, days_absent: 4, late_schedule_count: 2, late_count: 2,
            unclosed_count: 5, worked_hours_complete: false, total_worked_hours: 0, excused_count: 1, days_sick: 1,
            task_kpi: { tasks_assigned: 3, tasks_done: 1, tasks_overdue: 1 },
            attendance_details: {
                scheduled: [{ date: '2026-12-01', planned_start: '11:00', planned_end: '20:00' },
                    { date: '2026-12-20', planned_start: '11:00', planned_end: '20:00' }],
                unclosed: [{ date: '2026-12-01', clock_in: '12:58', clock_out: null, worked_minutes_known: false,
                    planned_start: '11:00', planned_end: '20:00', attendance_state: 'unclosed' }],
                absent: [{ date: '2026-12-02', planned_start: '11:00', planned_end: '20:00', attendance_state: 'absent' }],
                excused: [{ date: '2026-12-03', status: 'sick' }]
            }
        }, {
            staff_id: 52, staff_name: 'Synthetic Idle', role_type: 'cook', days_scheduled: 0,
            task_kpi: { tasks_assigned: 0, tasks_done: 0, tasks_overdue: 0 }
        }]
    };
}

test('schedule redesign R-1..R-4, R-12: KPIs come from server totals with the to-date denominator', async () => {
    const h = harness(() => redesignReport());
    try {
        await h.win.loadReports();
        const text = id => h.win.document.getElementById(id).textContent;
        assert.equal(text('reportHeroAttendance'), '54');
        assert.match(text('reportHeroAttendanceMeta'), /до сьогодні.*ще 59 попереду/);
        assert.equal(text('reportHeroWorked'), '37');
        assert.match(text('reportHeroWorkedMeta'), /37 з 50 за графіком \(74%\)/);
        assert.equal(text('reportHeroAbsent'), '13');
        assert.equal(text('reportHeroLate'), '12');
        assert.match(text('reportHeroLateMeta'), /ще 27 без графіка/);
        assert.equal(text('reportHeroReview'), '97');
        assert.equal(text('reportHeroExcused'), '3');
        assert.match(text('reportHeroExcusedMeta'), /хвороба 2 · відпустка 1/);
        assert.match(text('reportSummary'), /97 змін не закрито — години невідомі/);
        assert.equal(h.win.document.querySelector('.hr-report-scope-note'), null, 'the old «лише позначені вручну» note is gone');
    } finally { h.dom.window.close(); }
});

test('schedule redesign R-6, R-2, R-11: five columns, flags, unknown hours and readable details', async () => {
    const h = harness(() => redesignReport());
    try {
        await h.win.loadReports();
        const doc = h.win.document;
        assert.deepEqual([...doc.querySelectorAll('#reportHead th')].map(th => th.textContent.replace(/[↑↓]/g, '').trim()),
            ['Людина', 'Змін за графіком', 'Відпрацьовано', 'Що звірити', 'Години']);
        assert.match(h.body(), /Synthetic Pasenko/);
        assert.doesNotMatch(h.body(), /Synthetic Idle/, 'people without shifts are hidden');
        const row = doc.querySelector('[data-report-staff-id="51"]');
        assert.match(row.textContent, /до сьогодні · ще 13 попереду/);
        assert.match(row.querySelector('[data-label="Відпрацьовано"]').textContent, /5 з 9/);
        const flags = [...row.querySelectorAll('.hr-report-flag')].map(flag => flag.textContent.trim());
        assert.deepEqual(flags, ['невихід 4', 'запізн. 2', 'не закрито 5', 'поважні 1']);
        const hours = row.querySelector('[data-label="Години"]').textContent;
        assert.match(hours, /невідомо: не закрито 5/);
        assert.doesNotMatch(hours, /0 год/);
        doc.querySelector('[data-report-toggle-idle]').click();
        assert.match(h.body(), /Synthetic Idle/);
        doc.querySelector('[data-report-toggle-idle]').click();
        assert.doesNotMatch(h.body(), /Synthetic Idle/);
        doc.querySelector('[data-report-detail="unclosed"][data-staff-id="51"]').click();
        const details = doc.getElementById('reportDetailsBody').textContent;
        assert.match(details, /Вт, 1 грудня/);
        assert.match(details, /Прихід 12:58 · вихід не відмічено/);
        assert.doesNotMatch(details, /Факт|2026-12-01/);
        doc.getElementById('reportDetailsClose').click();
        doc.querySelector('[data-report-detail="scheduled_to_date"][data-staff-id="51"]').click();
        assert.equal(doc.querySelectorAll('#reportDetailsBody li').length, 1, 'future shifts are not in «до сьогодні»');
        doc.getElementById('reportDetailsClose').click();
        assert.equal(doc.getElementById('reportTasksSection').hidden, false);
        assert.equal(doc.getElementById('reportTasksSection').open, false);
        assert.match(doc.getElementById('reportTasksMeta').textContent, /3 призначено · 1 виконано/);
    } finally { h.dom.window.close(); }
});
