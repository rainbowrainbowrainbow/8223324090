'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', 'js', file), 'utf8').replace(/\r\n/g, '\n');
const pageSource = read('staff-page.js');
const shellSource = read('staff-schedule-shell.js');

function extractFunction(name) {
    const start = pageSource.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `${name} exists`);
    return pageSource.slice(start, pageSource.indexOf('\n}\n', start) + 2);
}

function densityHidden({ dayCount, layout, phone = true }) {
    const controls = { hidden: null, querySelectorAll: () => [] };
    const elements = {
        scheduleMonthDensity: controls,
        scheduleDisplayMode: layout === null ? null : { dataset: { selected: layout } }
    };
    new Function('document', 'dayCount', 'phone', `
        const isScheduleScreenPhone = () => phone;
        ${extractFunction('isScheduleDayListMode')}
        ${extractFunction('syncScheduleMonthDensityControls')}
        syncScheduleMonthDensityControls(dayCount);`)(
        { getElementById: id => elements[id] || null }, dayCount, phone
    );
    return controls.hidden;
}

test('month density is offered only for a month in the table', () => {
    assert.equal(densityHidden({ dayCount: 31, layout: 'week' }), false);
    assert.equal(densityHidden({ dayCount: 31, layout: undefined }), false);
    assert.equal(densityHidden({ dayCount: 31, layout: null }), false);
    assert.equal(densityHidden({ dayCount: 31, layout: 'day' }), true);
    assert.equal(densityHidden({ dayCount: 31, layout: 'day', phone: false }), false, 'a wide screen has only the table');
    assert.equal(densityHidden({ dayCount: 9, layout: 'week' }), true);
});

test('«До сьогодні» moves the day list to today together with the period', () => {
    const run = new Function('document', 'calls', `
        const todayStr = () => '2026-12-23';
        const getScheduleFocusStart = () => 'focus';
        const goToWeek = start => calls.push(start);
        ${extractFunction('goToday')}
        ${extractFunction('scheduleDayListSelectedDate')}
        goToday();
        return scheduleDayListSelectedDate;`);
    const list = { dataset: { selectedDate: '2026-12-26' } };
    const calls = [];
    const selectedDate = run({ getElementById: id => (id === 'scheduleDayList' ? list : null) }, calls);
    assert.deepEqual(calls, ['focus']);
    assert.equal(selectedDate(list, ['2026-12-22', '2026-12-23', '2026-12-26']), '2026-12-23');

    const withoutList = [];
    run({ getElementById: () => null }, withoutList);
    assert.deepEqual(withoutList, ['focus']);
});

test('change history never shows raw technical keys', () => {
    const { action, actor } = new Function(`
        ${extractFunction('scheduleAuditActionLabel')}
        ${extractFunction('scheduleAuditActorLabel')}
        return { action: scheduleAuditActionLabel, actor: scheduleAuditActorLabel };`)();
    assert.equal(action('staff_schedule_hermes_apply'), 'Імпортовано з фото графіка');
    assert.equal(action('staff_schedule_copy_week'), 'Копія тижня');
    assert.equal(action('staff_schedule_added_later'), 'Зміна графіка');
    assert.equal(action(undefined), 'Зміна графіка');
    assert.equal(actor('Наталія'), 'Наталія');
    for (const automatic of ['', null, 'system', 'hermes_bot']) assert.equal(actor(automatic), 'Автоматично');
    assert.doesNotMatch(extractFunction('renderScheduleHistoryList'), /details\.source|row\.action \|\|/);
});

test('every audit action written by the schedule server has its own label', () => {
    const labels = extractFunction('scheduleAuditActionLabel');
    const actions = new Set();
    for (const file of ['routes/staff.js', 'services/staffScheduleMutations.js', 'services/hermesScheduleImport.js',
        'services/scheduleSegmentTransfer.js']) {
        const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
        for (const [, name] of source.matchAll(/'(staff_schedule_[a-z_]+)'/g)) actions.add(name);
    }
    actions.delete('staff_schedule_overlay'); // a source of the account audit, not a schedule action
    assert.ok(actions.size >= 10, 'schedule audit actions are found');
    for (const name of actions) assert.ok(labels.includes(`${name}:`), `${name} has a Ukrainian label`);
});

test('the schedule shell has no English accessible names', () => {
    for (const [, label] of shellSource.matchAll(/aria-label="([^"$]+)"/g)) {
        assert.match(label, /[А-Яа-яІіЇїЄєҐґ]/, `aria-label "${label}" is in Ukrainian`);
    }
});

function alignedToStart({ menuLeft, anchorLeft, bar = { left: 256, right: 1342 }, width = 280 }) {
    const classes = new Set(['is-start-aligned']);
    const menu = {
        classList: { remove: name => classes.delete(name), toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) },
        closest: () => ({ getBoundingClientRect: () => bar }),
        parentElement: { getBoundingClientRect: () => ({ left: anchorLeft }) },
        getBoundingClientRect: () => ({ left: menuLeft, width })
    };
    new Function('menu', `${extractFunction('alignScheduleMoreMenu')} alignScheduleMoreMenu(menu);`)(menu);
    return classes.has('is-start-aligned');
}

test('«Ще» opens away from the sidebar when the toolbar wraps', () => {
    assert.equal(alignedToStart({ menuLeft: 189, anchorLeft: 404 }), true);
    assert.equal(alignedToStart({ menuLeft: 1223, anchorLeft: 1437, bar: { left: 256, right: 1512 } }), false);
    // No room on the right either: keep the default side.
    assert.equal(alignedToStart({ menuLeft: 10, anchorLeft: 250, bar: { left: 24, right: 360 } }), false);
});

test('toolbar dropdowns move aside from the «Мій день» edge tab only when they overlap', () => {
    const shift = (tab, { previous = '', position = 'absolute' } = {}) => {
        const panel = {
            style: { translate: previous },
            getBoundingClientRect: () => ({ left: 1062, right: 1342, top: 180, bottom: 640 })
        };
        new Function('panel', 'document', 'getComputedStyle', `
            ${extractFunction('keepScheduleDropdownOffDayTab')}
            keepScheduleDropdownOffDayTab(panel);`)(
            panel, { querySelector: () => tab && { getBoundingClientRect: () => tab } }, () => ({ position })
        );
        return panel.style.translate;
    };
    const tab = { left: 1322, width: 44, top: 328, bottom: 440 };
    assert.equal(shift(tab), '-28px');
    assert.equal(shift(tab, { position: 'fixed' }), '');
    // The previous shift is dropped once the tab is out of the way, hidden or absent.
    assert.equal(shift({ ...tab, top: 700, bottom: 812 }, { previous: '-28px' }), '');
    assert.equal(shift({ left: 0, width: 0, top: 0, bottom: 0 }, { previous: '-28px' }), '');
    assert.equal(shift(null, { previous: '-28px' }), '');
    assert.match(extractFunction('setScheduleToolbarPopover'), /'schedule-popover-open'\)\);\n\s+keepScheduleDropdownOffDayTab\(panel\);/);
});

test('phone-only «Ще» items stay hidden while the toolbar shows the same buttons', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'staff-schedule-toolbar.css'), 'utf8').replace(/\r\n/g, '\n');
    // Must be as specific as the rule that gives every item display: flex.
    assert.match(css, /body\[data-page-group="hr"\] \.schedule-more-menu :is\(\[role="menuitem"\], a\[href\]\):is\(\.schedule-more-phone, \.schedule-more-compact\) \{\n {4}display: none;/);
    assert.match(css, /body\.staff-schedule-compact\[data-page-group="hr"\] \.schedule-more-menu [^\n]*\.schedule-more-compact\):not\(\[hidden\]\) \{ display: flex; \}/);
});

test('the phone «Ще» menu fits a low screen and scrolls inside', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'staff-schedule-toolbar.css'), 'utf8').replace(/\r\n/g, '\n');
    const [, rule] = css.match(/\nbody\.staff-schedule-compact \.schedule-more-menu \{\n([^}]*)\}/) || [];
    assert.ok(rule, 'the compact shell limits the menu');
    assert.match(rule, /max-height: calc\(100dvh - 67px/);
    assert.match(rule, /overflow-y: auto;/);
});

test('report quality and row actions are labelled in Ukrainian', () => {
    const reports = read('reports-page.js');
    for (const name of ['PAYROLL_RECONCILIATION_LABELS', 'PAYROLL_ISSUE_LABELS', 'REPORT_QUALITY_STATUS_LABELS', 'REPORT_QUALITY_ISSUE_LABELS']) {
        const start = reports.indexOf(`const ${name} = {`);
        const block = reports.slice(start, reports.indexOf('};', start));
        for (const [, label] of block.matchAll(/: '([^']+)'/g)) assert.doesNotMatch(label, /[A-Za-z]/, label);
    }
    assert.doesNotMatch(reports, /compact \? '(?:Task|Review|OK|Back|Edit|Del)'/);
});

function rosterInit({ mode, rosterResults }) {
    const calls = { roster: 0, denied: 0, filters: 0, states: [] };
    const button = {
        hidden: true,
        addEventListener(_type, listener) { this.click = listener; }
    };
    const env = {
        calls, rosterResults,
        window: { location: { search: '' } },
        document: { getElementById: id => (id === 'scheduleRangeRetryBtn' ? button : null) },
        setScheduleRangeLoadState: (state, options) => calls.states.push([state, options?.error])
    };
    const init = new Function(...Object.keys(env), `
        let staffScheduleInitPromise = null, staffScheduleInitialized = false;
        const noop = () => {};
        const hydrateScheduleExpandedGroups = noop, bindStaffMobileSchedule = noop,
            syncStaffScheduleCapabilities = noop, addPasswordQaAccountLauncher = noop, loadStaffPersonalSchedule = noop,
            renderStaffPulseSwitcher = noop, parseScheduleDateInput = noop, normalizeScheduleFocusStaffId = noop,
            scheduleFocusStaffIdFromLocation = noop;
        const ensureStaffScheduleShell = () => ({});
        const staffScheduleRequestContext = () => 'same';
        const hydrateActionPermissions = async () => ({});
        const fetchHrProfessions = async () => ({ success: true });
        const fetchStaff = async () => rosterResults[calls.roster++];
        const clearStaffScheduleAccessState = () => { calls.denied++; };
        const renderDeptFilter = () => { calls.filters++; };
        ${extractFunction('showScheduleRosterLoadError')}
        async ${extractFunction('initStaffSchedulePage')}
        return initStaffSchedulePage;`)(...Object.values(env));
    return { calls, button, init: () => init({ user: { id: 1, name: 'Test' } }) };
}

test('a failed roster load shows an error with a working retry instead of an empty team', async () => {
    const { calls, button, init } = rosterInit({
        rosterResults: [{ success: false, status: 500 }, { success: false, status: 403 }]
    });
    await init();
    assert.deepEqual(calls.states.at(-1), ['error', 'Список працівників не отримано.']);
    assert.equal(calls.filters, 0, 'the empty team is not drawn');
    assert.equal(button.hidden, false);

    button.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.roster, 2, 'retry asks the server again');
    assert.equal(calls.denied, 1, 'the second answer is handled as usual');
});

test('a lost answer while clearing a replacement is reported and unlocks the window', async () => {
    const notices = [];
    const calls = [];
    const clear = new Function('notices', 'calls', `
        const console = { error() {} };
        const StaffState = { editingCell: { rangeKey: 'range', staffId: 1, date: '2026-12-23' } };
        const scheduleRangeDataReady = () => true, scheduleCommittedRangeKey = () => 'range';
        const getEditingScheduleEntry = () => ({ id: 5 }), isReplacementEntry = () => true;
        const beginScheduleModalMutation = () => true, finishScheduleModalMutation = () => calls.push('finished');
        const scheduleStaffById = () => null, scheduleStaffDisplayName = () => 'Test';
        const scheduleEntrySegmentsForUi = () => [], scheduleShiftDateTimeLabel = () => '';
        const confirmModal = async () => true, scheduleModalSessionIsCurrent = () => true;
        const clearScheduleReplacement = async () => { throw new TypeError('Failed to fetch'); };
        const showNotification = (text, type) => notices.push([text, type]);
        async ${extractFunction('handleClearReplacement')}
        return handleClearReplacement;`)(notices, calls);
    await clear();
    assert.equal(notices.length, 1);
    assert.match(notices[0][0], /перевірте, чи скасовано підміну/);
    assert.equal(notices[0][1], 'error');
    assert.deepEqual(calls, ['finished']);
});

test('the schedule page can be installed as the CRM app', () => {
    const page = fs.readFileSync(path.join(__dirname, '..', 'staff.html'), 'utf8');
    const head = page.slice(0, page.indexOf('</head>'));
    assert.equal(head.match(/<link rel="manifest" href="\/manifest\.json">/g)?.length, 1);
});
