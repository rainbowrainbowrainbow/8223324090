'use strict';

// «День» (day_timeline, D-38 / П-6) and «Афіша сьогодні» (afisha_today, D-39 / П-7).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { evalDashboardWidgetScripts } = require('./helpers/dashboard-widget-scripts');
const { DASHBOARD_WIDGET_REGISTRY, buildDashboardWidgetCatalog } = require('../services/dashboardSignals');
const { DASHBOARD_WIDGET_CAPABILITIES, canAccessDashboardWidget } = require('../services/dashboardWidgetAccess');
const { DEFAULT_WIDGETS, getDefaultWidgets } = require('../config/roles');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

function createWindow({ fetchImpl, user = { id: 7, role: 'animator', staffIds: [42] } } = {}) {
    const dom = new JSDOM('<!doctype html><body><div id="w"></div></body>', {
        url: 'https://crm.test/dashboard',
        runScripts: 'outside-only'
    });
    const win = dom.window;
    win.AppState = { currentUser: user };
    win.getRealUserRole = current => current.role;
    win.getUserRole = () => win.AppState.currentUser.role;
    win.resolveCapability = () => ({ allowed: true, source: 'role' });
    win.fetch = fetchImpl || (async () => ({ ok: true, status: 200, json: async () => [] }));
    evalDashboardWidgetScripts(win);
    return win;
}

function roomBooking(overrides = {}) {
    return {
        id: 'BK-1',
        time: '12:00',
        duration: 60,
        label: 'Олена',
        programName: 'Квест',
        status: 'confirmed',
        room: 'Marvel',
        lineId: '42',
        timelineProjection: {
            timelineView: 'rooms',
            resourceId: 'room-marvel',
            resourceName: 'Marvel',
            sourceLineId: '42',
            lineId: '42',
            displaySurface: 'booking_block'
        },
        ...overrides
    };
}

const ROOMS_ANSWER = [
    roomBooking(),
    roomBooking({ id: 'BK-2', time: '10:30', duration: 90, programName: 'Аквагрим', lineId: '7',
        timelineProjection: { resourceId: 'room-ninja', resourceName: 'Ninja', sourceLineId: '7', lineId: '7', displaySurface: 'booking_block' } }),
    roomBooking({ id: 'BK-3', time: '15:00', duration: 60, programName: 'Шоу', lineId: '9',
        extraData: { bookingWorkspace: { secondAnimatorLineId: '42' } },
        timelineProjection: { resourceId: 'room-ninja', resourceName: 'Ninja', sourceLineId: '9', lineId: '9', displaySurface: 'service_marker' } }),
    roomBooking({ id: 'BK-4', time: '16:00', status: 'cancelled' }),
    roomBooking({ id: 'BK-5', time: '17:00', timelineProjection: { resourceId: 'room-marvel', resourceName: 'Marvel', sourceLineId: '42', displaySurface: 'hidden' } })
];

const AFISHA_ANSWER = [
    { id: 1, date: '2026-12-13', time: '11:00', title: 'Шоу бульбашок', duration: 45, type: 'event' },
    { id: 2, date: '2026-12-13', time: '19:00', title: 'Дискотека', duration: 60, type: 'regular' },
    { id: 3, date: '2026-12-13', time: '14:00', title: 'Вітання іменинників', duration: 15, type: 'birthday',
        birthday_slots: [
            { key: 'first', time: '14:00', duration: 15, mode: 'auto', line_ids: [], conflict: false },
            { key: 'second', time: '18:10', duration: 15, mode: 'manual', line_ids: ['42'], conflict: false }
        ] },
    { id: 4, date: '2026-12-13', time: '16:00', title: 'Вітання', duration: 15, type: 'greeting',
        birthday_slots: [{ key: 'single', time: '16:00', duration: 15, mode: 'auto', line_ids: [], conflict: true, conflict_kind: 'no_available_slot' }] }
];

test('both widgets are server registry entries with a registry right and role defaults (D-18, AC-24)', () => {
    const entries = Object.fromEntries(DASHBOARD_WIDGET_REGISTRY.map(entry => [entry.type, entry]));
    assert.equal(entries.day_timeline.title, 'День');
    assert.equal(entries.day_timeline.defaultSize, 'wide');
    assert.equal(entries.afisha_today.title, 'Афіша сьогодні');
    assert.equal(entries.day_timeline.retired, false);
    assert.equal(DASHBOARD_WIDGET_CAPABILITIES.day_timeline, '/', 'same right as the timeline page and /api/bookings/:date');
    assert.equal(DASHBOARD_WIDGET_CAPABILITIES.afisha_today, '/afisha');

    // П-6: managers, animators, art directors and leaders; П-7: admin, animator, marketer, leaders.
    for (const role of ['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'admin', 'animator', 'art_director']) {
        assert.ok(getDefaultWidgets(role).includes('day_timeline'), `${role} has «День»`);
    }
    for (const role of ['creator', 'director', 'vice_director', 'senior_manager', 'admin', 'animator', 'marketer']) {
        assert.ok(getDefaultWidgets(role).includes('afisha_today'), `${role} has «Афіша сьогодні»`);
    }
    assert.equal(getDefaultWidgets('animator')[0], 'day_timeline', 'animators start with «Мої події»');
    assert.equal(getDefaultWidgets('accountant').includes('day_timeline'), false);

    const catalog = buildDashboardWidgetCatalog({ role: 'animator', defaultWidgetsByRole: DEFAULT_WIDGETS, getDefaultWidgets,
        canAccess: type => canAccessDashboardWidget({ role: 'animator' }, type) });
    assert.ok(catalog.defaults.includes('day_timeline'));
    assert.equal(catalog.registry.find(entry => entry.type === 'afisha_today').available, true);
});

test('«День» consumes the rooms answer as is: server rooms, visible rows only, «мої події» by server line', () => {
    const win = createWindow();
    const { day } = win.DashboardWidgets;
    const payload = day.buildDayPayload(ROOMS_ANSWER, { date: '2026-12-13', staffIds: new Set(['42']) });
    assert.equal(payload.href, '/?date=2026-12-13');
    assert.equal(payload.total, 3, 'cancelled and hidden rows are not drawn');
    assert.deepEqual(plain(payload.rooms.map(room => [room.name, room.events.map(item => item.id)])), [
        ['Ninja', ['BK-2', 'BK-3']],
        ['Marvel', ['BK-1']]
    ]);
    assert.deepEqual(plain(payload.mine.map(item => item.id)), ['BK-1', 'BK-3'], 'own line and second-animator line');
    assert.deepEqual(plain(payload.axis), { start: 600, end: 1200 });

    const noStaff = day.buildDayPayload(ROOMS_ANSWER, { date: '2026-12-13', staffIds: new Set() });
    assert.equal(noStaff.mine.length, 0);
    assert.equal(noStaff.hasStaffLink, false);
});

test('«День» renders links to the timeline only, tracks at full density and a room list when compact', () => {
    const win = createWindow();
    const { registry, day } = win.DashboardWidgets;
    const payload = day.buildDayPayload(ROOMS_ANSWER, { date: '2026-12-13', staffIds: new Set(['42']) });
    const container = win.document.getElementById('w');

    registry.render('day_timeline', container, payload, { density: 'full' });
    assert.ok(container.querySelector('.day-tracks'));
    assert.equal(container.querySelectorAll('.day-block').length, 3);
    assert.equal(container.querySelectorAll('.day-block.is-mine').length, 2);
    assert.match(container.querySelector('.day-mine').textContent, /Мої події/);
    const hrefs = [...container.querySelectorAll('a')].map(link => link.getAttribute('href'));
    assert.ok(hrefs.length > 0);
    assert.ok(hrefs.every(href => href === '/?date=2026-12-13'), 'every click goes to the timeline for the date');
    assert.equal(container.querySelectorAll('[onclick]').length, 0, 'no in-place booking opening');
    assert.ok([...container.querySelectorAll('.day-block')].every(link => link.getAttribute('aria-label')));

    registry.render('day_timeline', container, payload, { density: 'compact' });
    assert.equal(container.querySelector('.day-tracks'), null);
    assert.equal(container.querySelectorAll('.day-room-row').length, 2);
    assert.ok(container.classList.contains('live-compact'));

    registry.render('day_timeline', container, day.buildDayPayload([], { date: '2026-12-13', staffIds: new Set() }), {});
    assert.match(container.textContent, /подій немає/);
});

test('«Афіша сьогодні» splits events from greeting slots and marks free slots from server line_ids', () => {
    const win = createWindow();
    const { registry, afisha } = win.DashboardWidgets;
    const payload = afisha.buildAfishaPayload(AFISHA_ANSWER, { date: '2026-12-13' });
    assert.deepEqual(plain(payload.events.map(item => item.title)), ['Шоу бульбашок', 'Дискотека']);
    assert.deepEqual(plain(payload.slots.map(slot => [slot.time, slot.state])), [
        ['14:00', 'free'],
        ['16:00', 'no-time'],
        ['18:10', 'assigned']
    ]);
    assert.equal(payload.freeSlots, 1);
    assert.equal(payload.href, '/afisha');

    const container = win.document.getElementById('w');
    registry.render('afisha_today', container, payload, {});
    assert.equal(container.querySelectorAll('.afisha-event').length, 2);
    assert.equal(container.querySelectorAll('.afisha-slot.is-free').length, 1);
    assert.match(container.textContent, /Немає вільного часу/);
    const hrefs = [...container.querySelectorAll('a')].map(link => link.getAttribute('href'));
    assert.ok(hrefs.includes('/afisha'));
    assert.ok(hrefs.includes('/?date=2026-12-13'));

    registry.render('afisha_today', container, afisha.buildAfishaPayload([], { date: '2026-12-13' }), {});
    assert.match(container.textContent, /Заходів в афіші сьогодні немає/);
    assert.match(container.textContent, /Слотів привітань сьогодні немає/);
});

test('each widget makes one request to the existing API, deduped, wrapped in the widget envelope', async () => {
    const calls = [];
    const win = createWindow({
        fetchImpl: async url => {
            calls.push(String(url));
            await new Promise(resolve => setTimeout(resolve, 5));
            const body = String(url).startsWith('/api/afisha/') ? AFISHA_ANSWER : ROOMS_ANSWER;
            return { ok: true, status: 200, json: async () => body };
        }
    });
    const { data, util } = win.DashboardWidgets;
    const today = util.getKyivDateKey();
    const [first, second, afishaResult] = await Promise.all([
        data.loadWidget('day_timeline'),
        data.loadWidget('day_timeline'),
        data.loadWidget('afisha_today')
    ]);
    assert.deepEqual(calls.sort(), [`/api/afisha/${today}`, `/api/bookings/${today}?timelineView=rooms`]);
    assert.equal(first.success, true);
    assert.equal(second.success, true);
    assert.equal(first.data.total, 3);
    assert.equal(first.data.mine.length, 2, 'staffIds come from the signed-in account');
    assert.equal(afishaResult.data.slots.length, 3);

    const cached = await data.loadWidget('day_timeline');
    assert.equal(cached.cached, true);
    assert.equal(calls.length, 2, 'TTL cache: no extra request');
});

test('a 403 from the timeline API is a denied state, not an error', async () => {
    const win = createWindow({ fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ success: false }) }) });
    const result = await win.DashboardWidgets.data.loadWidget('day_timeline');
    assert.equal(result.denied, true);
});

test('the widgets never render booking details or touch protected timeline code', () => {
    for (const file of ['js/dashboard-widgets/day.js', 'js/dashboard-widgets/afisha.js']) {
        const source = read(file);
        assert.doesNotMatch(source, /showBookingDetails|apiGetBookingById|resolveBookingDetailsRecord|\/api\/bookings\/detail|bookingDetails/,
            `${file} has no alternate booking detail path`);
        assert.doesNotMatch(source, /method:\s*['"](POST|PUT|PATCH|DELETE)/i, `${file} is read-only`);
        assert.doesNotMatch(source, /\brole\s*===|includes\([^)]*\.role\)/, `${file} has no hard-coded role checks`);
    }
    assert.match(read('css/dashboard.css'), /@import url\("\.\/dashboard-day\.css"\)/);
});
