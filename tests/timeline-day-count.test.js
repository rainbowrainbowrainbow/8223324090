'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const read = name => fs.readFileSync(path.resolve(__dirname, '..', name), 'utf8');
const board = read('js/timeline-board.js');
const routeCode = read('routes/bookings.js');
const apiCode = read('js/api.js');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('day totals follow the authorized query before the room projection, with a second host counted once', async () => {
    let handler;
    const scope = {
        router: { get: (url, fn) => { handler = fn; } },
        validateDate: () => true, timelineContextFromRequest: () => 'event_genix',
        requireTimelineView: () => true, normalizeTimelineView: value => value,
        DEFAULT_BUSINESS_CONTEXT: 'event_genix', buildTimelineBookingVisibilityScope: () => 'AND visible',
        bookingContextSql: () => 'business_context', bookingActiveStatusSql: () => 'active',
        pool: { query: async sql => {
            assert.match(sql, /AND active\s+AND visible/);
            return { rows: [
                { id: 'a', room: 'R', status: 'confirmed' },
                { id: 'b', linkedTo: 'a', status: 'confirmed' },
                { id: 'c', status: 'preliminary' }
            ] };
        } },
        mapBookingRowWithVersion: row => row, attachRoomTimelineResourceResolution: (_, data) => data,
        projectBookingsForTimelineView: (data, mode) => mode === 'rooms' ? data.filter(x => x.room) : data,
        attachBanquetLinksToBookings: data => data, log: { error: (_, e) => { throw e; } }
    };
    vm.runInNewContext(routeCode.slice(routeCode.indexOf('function timelineDayBookingTotals('),
        routeCode.indexOf("router.post('/:id/banquet-links'")), scope);
    for (const mode of ['animators', 'rooms']) {
        const headers = new Map();
        let rows;
        await handler({ params: { date: '2027-01-10' }, query: { timelineView: mode } },
            { set: (key, value) => headers.set(key, value), json: data => { rows = data; } });
        assert.equal(headers.get('X-Timeline-Day-Bookings'), '2');
        assert.equal(headers.get('X-Timeline-Day-Preliminary'), '1');
        assert.equal(rows.length, mode === 'rooms' ? 1 : 3);
        const result = await vm.runInNewContext(apiCode.slice(apiCode.indexOf('async function apiGetBookings('),
            apiCode.indexOf('async function apiGetBookingById(')) + "\napiGetBookings('2027-01-10', {throwOnError: true})", {
            API_BASE: '/api', timelineApiUrlWithView: x => x, getTimelineAuthHeaders: () => ({}),
            handleAuthError: () => false,
            apiNetworkFetch: async () => ({ ok: true, headers, json: async () => rows.slice() })
        });
        assert.equal(result.timelineDayTotals.total, 2);
        assert.equal(result.timelineDayTotals.preliminary, 1);
        assert.deepEqual(Object.keys(result), Object.keys(rows));
        assert.equal(JSON.stringify(result), JSON.stringify(rows));
    }
});

async function setup(view, mobile) {
    const dom = new JSDOM(`<body class="timeline-dashboard-page timeline-mode-park timeline-view-${view}">
        <div id="periodSelector"><button class="period-btn active" data-period="1"></button></div>
        <div class="schedule-command-center"><div class="action-buttons"></div></div>
        <div id="timelineLines"><span class="afisha-line-count">3 події</span>
          <div class="timeline-line" data-assignment-allowed="true">
          <div class="grid-cell"></div><div class="booking-block afisha-block"></div></div>
        </div></body>`, { url: 'https://timeline.test/', runScripts: 'outside-only' });
    const w = dom.window;
    w.matchMedia = query => ({ matches: !mobile && query.includes('1025'), addEventListener() {} });
    w.canAccess = key => key === 'create_booking';
    w.eval(board);
    await tick();
    const publish = async (bookings, status = 'ready') => {
        w.dispatchEvent(new w.CustomEvent('timeline:summary-changed', { detail: { bookings, status, viewMode: 'day' } }));
        await tick();
    };
    return { w, publish };
}

for (const view of ['animators', 'rooms']) for (const mobile of [false, true]) {
    test(`compact day summary: ${view} on ${mobile ? 'phone' : 'desktop'}`, async () => {
        const { w, publish } = await setup(view, mobile);
        try {
            const lines = w.document.getElementById('timelineLines');
            const status = () => w.document.querySelector((mobile ? '.action-buttons' : '.tboard-head') + ' .tboard-counts');
            await publish([]);
            assert.equal(status().textContent, '0 бронювань · Оберіть вільний час');
            assert.equal(w.document.querySelectorAll('.tboard-counts[role="status"]').length, 1);
            assert.equal(lines.querySelector('.afisha-line-count').textContent, '3 події');
            w.isViewer = () => true;
            await publish([]);
            assert.equal(status().textContent, '0 бронювань');
            w.isViewer = () => false;
            lines.querySelector('.grid-cell').dataset.availability = 'unavailable';
            await publish([]);
            assert.equal(status().textContent, '0 бронювань');
            delete lines.querySelector('.grid-cell').dataset.availability;
            await publish([{ id: 1 }, { id: 2, linkedTo: 1 }, { id: 3, status: 'cancelled' }]);
            assert.equal(status().textContent, '1 бронювання');
            for (const [total, noun] of [[2, 'бронювання'], [11, 'бронювань'], [21, 'бронювання'], [125, 'бронювань']]) {
                lines.dataset.dayBookingCount = total;
                lines.dataset.dayPreliminaryCount = 1;
                await publish([]);
                assert.equal(status().textContent, total + ' ' + noun + ' · 1 попереднє');
            }
            await publish(null, 'loading');
            assert.equal(status().textContent, 'Завантажую день…');
            await publish(null, 'error');
            assert.equal(status().textContent, '');
            w.document.querySelector('.period-btn').classList.remove('active');
            await publish([]);
            assert.equal(w.TimelineBoard.showsDaySummary(), false);
            assert.equal(w.document.querySelector('.tboard-counts').textContent, '');
        } finally { w.close(); }
    });
}
