'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const { getParkWeekLoad } = require('../services/weekLoad');

const ROOT = path.resolve(__dirname, '..');
const page = fs.readFileSync(path.join(ROOT, 'js', 'center-page.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'center.html'), 'utf8');
const route = fs.readFileSync(path.join(ROOT, 'routes', 'center.js'), 'utf8');

const MONDAY = '2026-12-21';
const ROOMS = [
    { resource_id: 'room-a', name: 'Room A', short_name: 'A', metadata: { aliases: ['Old A'] } },
    { resource_id: 'room-b', name: 'Room B', short_name: 'B', metadata: {} },
    { resource_id: 'room-other', name: 'Інше', short_name: 'Інше', metadata: {} }
];

function booking(overrides) {
    return { date: MONDAY, time: '12:00', duration: 60, room: 'Room A', room_resource_id: null, line_id: '7', linked_to: null, ...overrides };
}

function fakeDb({ bookings = [], shifts = {} }) {
    const calls = [];
    return {
        calls,
        async query(sql, params) {
            calls.push({ sql, params });
            if (sql.includes('FROM timeline_resources')) return { rows: ROOMS };
            if (sql.includes('FROM staff_schedule')) return { rows: shifts[params[0]] || [] };
            if (sql.includes('FROM bookings b')) return { rows: bookings };
            throw new Error('Unexpected query');
        }
    };
}

function shift(id, name, start, end) {
    return { staff_id: id, name, status: 'working', shift_start: start, shift_end: end, availability_windows: [{ start, end }], active_assignments: [] };
}

const byName = (rows, name) => rows.find(row => row.name === name);

test('room load merges overlapping bookings and stays inside opening hours', async () => {
    const db = fakeDb({ bookings: [
        booking({}),
        booking({ time: '12:30', room: ' old a ', line_id: 'banquet-service' }),
        booking({ time: '19:00', duration: 180, room: 'Renamed', room_resource_id: 'room-a' }),
        booking({ time: '15:00', duration: 0 }),
        booking({ room: 'Інше' }),
        booking({ room: 'Demolished' }),
        booking({ room: 'Demolished', linked_to: 'BK-1' })
    ] });
    const load = await getParkWeekLoad(db, MONDAY);

    assert.deepEqual([load.from, load.to], ['2026-12-21', '2026-12-27']);
    // Five weekdays of 8 hours and two weekend days of 10 hours.
    assert.deepEqual(byName(load.rooms.rows, 'Room A'), { name: 'Room A', busyMinutes: 150, availableMinutes: 3600, percent: 4 });
    assert.equal(byName(load.rooms.rows, 'Room B').percent, 0, 'an empty room stays in the list');
    assert.equal(byName(load.rooms.rows, 'Інше'), undefined);
    assert.equal(load.rooms.rows[0].name, 'Room A', 'the busiest room comes first');
    assert.equal(load.rooms.unlisted, 1, 'a linked copy is not counted twice');
});

test('bookings are read for the park week without cancelled or QA rows', async () => {
    const db = fakeDb({});
    await getParkWeekLoad(db, MONDAY);
    const query = db.calls.find(call => call.sql.includes('FROM bookings b') && !call.sql.includes('staff_schedule'));
    assert.deepEqual(query.params, ['event_genix', '2026-12-21', '2026-12-27']);
    assert.match(query.sql, /<> 'cancelled'/);
    assert.ok(query.sql.includes(require('../services/financeQaReadScope').businessBookingSql('b')));
});

test('animator load is the share of the shift spent on programs', async () => {
    const load = await getParkWeekLoad(fakeDb({
        shifts: {
            '2026-12-21': [shift(7, 'Ann', '12:00', '16:00'), shift(8, 'Bob', '12:00', '20:00')],
            '2026-12-22': [shift(7, 'Ann', '12:00', '16:00')],
            '2026-12-23': [shift(9, 'Night', '20:00', '02:00')]
        },
        bookings: [
            booking({}),
            booking({ time: '15:00', duration: 120 }),
            booking({ line_id: '8', linked_to: 'BK-1' }),
            booking({ date: '2026-12-23', time: '23:00', duration: 120, line_id: '9' }),
            booking({ date: '2026-12-24' }),
            booking({ line_id: 'banquet-service' }),
            booking({ line_id: 'room-takeaway' })
        ]
    }), MONDAY);
    const { rows, withoutShift } = load.animators;

    assert.deepEqual(byName(rows, 'Ann'), { name: 'Ann', busyMinutes: 120, availableMinutes: 480, percent: 25 }, 'time after the shift is not counted');
    assert.equal(byName(rows, 'Bob').busyMinutes, 60, 'the second animator gets the linked booking');
    assert.deepEqual(byName(rows, 'Night'), { name: 'Night', busyMinutes: 120, availableMinutes: 360, percent: 33 });
    assert.deepEqual(rows.map(row => row.name), ['Night', 'Ann', 'Bob']);
    assert.equal(withoutShift, 1);
});

test('route is read-only and refuses to show a partial booking view', () => {
    const start = route.indexOf("router.get('/week-load'");
    const source = route.slice(start, route.indexOf('// SEASONAL HEATMAP', start));
    assert.ok(start > 0);
    assert.match(source, /requireBusinessScope\(req, res, scope\)/);
    assert.match(source, /selectedContexts\.includes\(PARK_CONTEXT\)/);
    assert.match(source, /condition !== 'TRUE'/);
});

function createPage(respond) {
    const dom = new JSDOM('<div id="weekLoadContent"></div>', { runScripts: 'outside-only' });
    const urls = [];
    Object.assign(dom.getInternalVMContext(), {
        console: { error() {} },
        API_BASE: '/api',
        CRM_BUSINESS_CONTEXTS: { event_genix: { label: 'Event Genix' } },
        getAuthHeaders: () => ({}),
        centerScopedApiUrl: url => url,
        fetch: async url => { urls.push(url); return respond(); },
        formatPrice: String
    });
    const slice = (from, to) => {
        const start = page.indexOf(from);
        const end = page.indexOf(to, start);
        assert.ok(start >= 0 && end > start, from);
        return page.slice(start, end);
    };
    dom.window.eval(`
        const escapeHtml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;');
        ${slice('function centerPlural', '\n}\n')}\n}
        ${slice('function centerStateHtml', '\n}\n')}\n}
        ${slice('function setContainerState', '\n}\n')}\n}
        ${slice('function setContainerLoading', '\n}\n')}\n}
        ${slice('const CENTER_WEEKDAYS', 'async function loadCharts()')}
        ${slice('function centerLoadHours', 'async function loadWeekLoad')}
        ${slice('async function loadWeekLoad', '\n}\n')}\n}
        window.loadWeekLoad = loadWeekLoad;`);
    return { load: dom.window.loadWeekLoad, content: dom.window.document.getElementById('weekLoadContent'), urls };
}

const answer = (body, ok = true) => async () => ({ ok, status: ok ? 200 : 500, json: async () => body });

test('page shows both cards, names the period and explains what is left out', async () => {
    const view = createPage(answer({
        success: true, available: true, businessContext: 'event_genix', from: '2026-12-21', to: '2026-12-27',
        rooms: { rows: [{ name: '<b>A</b>', busyMinutes: 2952, availableMinutes: 3600, percent: 82 }], unlisted: 2 },
        animators: { rows: [], withoutShift: 1 }
    }));
    await view.load();
    const text = view.content.textContent.replace(/\s+/g, ' ');

    assert.deepEqual(view.urls, ['/api/center/week-load']);
    assert.match(text, /Event Genix · уся команда · пн–нд, 21–27 грудня, разом із майбутніми бронями/);
    assert.match(text, /<b>A<\/b> 82 %49,2 з 60 год/);
    assert.equal(view.content.querySelector('.center-load-track i').style.width, '82%');
    assert.match(text, /На цей тиждень немає змін аніматорів/);
    assert.match(text, /2 броні, бо кімнати немає/);
    assert.match(text, /1 програма, бо/);
});

test('page has clear states for another business, a partial view and a failure', async () => {
    const other = createPage(answer({ success: true, available: false, reason: 'business' }));
    await other.load();
    assert.match(other.content.textContent, /лише для парку/);

    const partial = createPage(answer({ success: true, available: false, reason: 'visibility' }));
    await partial.load();
    assert.match(partial.content.textContent, /лише частину броней/);

    const failed = createPage(answer({ success: false }, false));
    await failed.load();
    assert.ok(failed.content.querySelector('.center-state.is-error'));
});

test('section is lazy and sits right after the lead path section', () => {
    assert.match(page, /weekLoadSection: loadWeekLoad/);
    assert.match(html, /id="leadPathSection"[\s\S]*?id="weekLoadSection"[\s\S]*?id="hotLeadsSection"/);
    assert.match(html, /id="weekLoadContent"/);
});
