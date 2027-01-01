const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');

function read(file) {
    return fs.readFileSync(path.join(ROOT, file), 'utf8');
}

function functionBlock(source, name) {
    const start = source.indexOf(`function ${name}`);
    assert.ok(start >= 0, `${name} should exist`);
    const next = source.indexOf('\nfunction ', start + 1);
    return source.slice(start, next >= 0 ? next : source.length);
}

test('booking drawer deducts only the amount received and confirmed by accounting', () => {
    const source = read('js/booking.js');
    const amount = vm.runInNewContext(`(${functionBlock(source, 'confirmedBookingDepositAmount')})`);
    const deposit = { amount: 600, expectedAmount: 600 };
    assert.equal(amount({ state: 'pending', deposit }), 0);
    assert.equal(amount({ state: 'verified', deposit }), 0);
    assert.equal(amount({ state: 'verified', deposit: { ...deposit, paidAmount: 450 } }), 450);
    assert.equal(amount({ state: 'cancelled', deposit: { ...deposit, paidAmount: 450 } }), 0);
    assert.equal(amount({ state: 'verified', deposit: { amount: 500 } }), 500);
    assert.match(functionBlock(source, 'renderBookingPackageSummary'), /depositHydration\.confirmedAmount/);
});

test('booking banquet detail renders backend-backed deposit status field', () => {
    const api = read('js/api.js');
    const booking = read('js/booking.js');
    const banquetDetail = read('js/booking-banquet-detail.js');
    const css = read('css/timeline.css');

    assert.match(api, /function apiGetBanquetDepositByBooking\(bookingId\)/);
    assert.match(api, /\/banquets\/by-booking\/\$\{encodeURIComponent\(bookingId\)\}\/deposit/);
    assert.match(api, /function apiGetBanquetDepositByGroup\(groupId\)/);
    assert.match(api, /\/banquets\/\$\{encodeURIComponent\(groupId\)\}\/deposit/);

    assert.match(banquetDetail, /function renderBanquetDepositStatusSection\(anchorBooking = \{\}, snapshot = null, projection = \{ loading: true \}\)/);
    assert.match(banquetDetail, /renderBanquetDepositStatusSection\(anchorBooking, snapshot\)/);
    assert.match(banquetDetail, /id="bookingBanquetDepositStatus"/);
    assert.match(booking, /function renderBanquetDepositStatusSection\(anchorBooking = \{\}, snapshot = null, projection = \{ loading: true \}\)/);
    assert.match(booking, /bookingBanquetDetailRendererCall\('renderBanquetDepositStatusSection', arguments\)/);
    assert.match(booking, /loadBanquetDepositStatusForDetails\(booking, banquetSnapshot\)/);
    assert.match(css, /\.booking-banquet-deposit/);
});

test('deposit UI uses group projection first and never treats paid_amount as deposit status', () => {
    const booking = read('js/booking.js');
    const loadBlock = functionBlock(booking, 'loadBanquetDepositStatusForDetails');
    const labelBlock = functionBlock(booking, 'bookingDetailDepositStatusLabel');
    const warningsBlock = functionBlock(booking, 'bookingDetailDepositWarnings');

    assert.ok(
        loadBlock.indexOf('apiGetBanquetDepositByGroup(groupId)') < loadBlock.indexOf('apiGetBanquetDepositByBooking(primaryBookingId)'),
        'group deposit projection should be preferred before primary booking fallback'
    );
    assert.doesNotMatch(labelBlock, /paidAmount|paid_amount|paymentStatus|payment_status/);
    assert.match(warningsBlock, /paid_amount \/ payment_status/);
    assert.match(warningsBlock, /bookingDetailDepositHasCanonicalRecord\(projection\)/);
});

test('banquet booking-set sends explicit manager deposit clear instead of empty fields', () => {
    const booking = read('js/booking.js');
    const html = read('index.html');
    const hydrateBlock = functionBlock(booking, 'hydrateBookingDepositFromServer');
    const stateBlock = functionBlock(booking, 'setBookingDepositHydrationState');
    const renderBlock = functionBlock(booking, 'renderBookingDepositHydrationStatus');
    const payloadBlock = functionBlock(booking, 'buildBanquetBookingSetPayload');

    assert.match(html, /<option value="">Не задано<\/option>/);
    assert.match(html, /<option value="Не потрібен">Не потрібен<\/option>/);
    assert.doesNotMatch(html, /bookingDepositDueDate/);
    assert.match(html, /Менеджер вказує очікувану суму, статус і коментар/);
    assert.match(hydrateBlock, /const hadDeposit = Boolean\(projection\?\.deposit && projection\.state !== 'cancelled'\)/);
    assert.match(hydrateBlock, /const deposit = hadDeposit \? bookingDepositFromProjection\(projection\) : null/);
    assert.match(hydrateBlock, /setBookingDepositFormData\(hadDeposit \? projection : null\)/);
    assert.match(hydrateBlock, /dueDate: deposit\?\.dueDate \|\| null/);
    assert.match(hydrateBlock, /setBookingDepositHydrationState\(cleanBookingId, 'failed', false, err\?\.message \|\| err\)/);
    assert.match(stateBlock, /dueDate: normalizedDetails\.dueDate \|\| null/);
    assert.match(stateBlock, /renderBookingDepositHydrationStatus\(state\)/);
    assert.match(renderBlock, /setBookingDepositFieldsLocked\(shouldLock\)/);
    assert.match(renderBlock, /Завдаток не завантажився/);
    assert.match(booking, /id = 'bookingDepositRetryBtn'/);
    assert.match(booking, /hydrateBookingDepositFromServer\(bookingId\)/);
    assert.match(booking, /const clearRequested = status === 'Не потрібен'/);
    assert.match(payloadBlock, /const depositCanMutate = depositHydration\.status === 'loaded'/);
    assert.match(payloadBlock, /formData\.deposit\?\.provided && primaryBookingId && !depositCanMutate/);
    assert.match(payloadBlock, /primaryPatch\.deposit\.operation = formData\.deposit\.operation \|\| null/);
    assert.doesNotMatch(payloadBlock, /depositWasLoaded/);
    assert.doesNotMatch(payloadBlock, /provided:\s*true[\s\S]*expectedAmount:\s*null[\s\S]*managerStatus:\s*null/);
    assert.match(payloadBlock, /delete primaryPatch\.deposit/);
    assert.match(payloadBlock, /delete primaryPatch\.banquetDeposit/);
});
test('deposit hydration failure locks manager fields and exposes retry action in the booking form', () => {
    const booking = read('js/booking.js');
    const helperStart = booking.indexOf('const BOOKING_DEPOSIT_FIELD_IDS');
    const helperEnd = booking.indexOf('function getBookingDepositFormData', helperStart);
    const stateStart = booking.indexOf('function setBookingDepositHydrationState');
    const stateEnd = booking.indexOf('function resetBookingDepositHydrationState', stateStart);
    assert.ok(helperStart >= 0 && helperEnd > helperStart, 'deposit hydration UI helpers should exist');
    assert.ok(stateStart >= 0 && stateEnd > stateStart, 'deposit hydration state helper should exist');

    const dom = new JSDOM(`<!doctype html><html><body>
        <section id="bookingDepositSection">
            <div class="booking-section-heading"></div>
            <input id="bookingDepositExpectedAmount">
            <select id="bookingDepositManagerStatus"></select>
            <textarea id="bookingDepositManagerNote"></textarea>
        </section>
    </body></html>`);
    const sandbox = {
        document: dom.window.document,
        BookingDrawerState: {},
        console
    };
    vm.createContext(sandbox);
    vm.runInContext(`
        ${booking.slice(helperStart, helperEnd)}
        ${booking.slice(stateStart, stateEnd)}
        globalThis.__depositHelpers = { setBookingDepositHydrationState };
    `, sandbox, { filename: 'js/booking.js#deposit-hydration-test' });

    sandbox.__depositHelpers.setBookingDepositHydrationState('BK-1', 'loading', true);
    assert.equal(dom.window.document.getElementById('bookingDepositExpectedAmount').disabled, true);
    assert.equal(dom.window.document.getElementById('bookingDepositHydrationStatus').hidden, false);
    assert.equal(dom.window.document.getElementById('bookingDepositRetryBtn').hidden, true);

    sandbox.__depositHelpers.setBookingDepositHydrationState('BK-1', 'failed', true, 'network');
    assert.equal(dom.window.document.getElementById('bookingDepositManagerNote').disabled, true);
    assert.match(dom.window.document.getElementById('bookingDepositHydrationMessage').textContent, /Завдаток не завантажився/);
    assert.equal(dom.window.document.getElementById('bookingDepositRetryBtn').hidden, false);
    assert.equal(dom.window.document.getElementById('bookingDepositRetryBtn').disabled, false);

    sandbox.__depositHelpers.setBookingDepositHydrationState('BK-1', 'loaded', true);
    assert.equal(dom.window.document.getElementById('bookingDepositExpectedAmount').disabled, false);
    assert.equal(dom.window.document.getElementById('bookingDepositHydrationStatus').hidden, true);
});


test('deposit form preserves loaded due date after deadline input is removed from manager drawer', () => {
    const booking = read('js/booking.js');
    const helperStart = booking.indexOf('function normalizeBookingDepositAmount');
    const helperEnd = booking.indexOf('function bookingDepositFromProjection', helperStart);
    assert.ok(helperStart >= 0 && helperEnd > helperStart, 'deposit form helpers should exist');

    const dom = new JSDOM(`<!doctype html><html><body>
        <section id="bookingDepositSection">
            <input id="bookingDepositExpectedAmount" value="2000">
            <select id="bookingDepositManagerStatus">
                <option value=""></option>
                <option value="Потрібна перевірка бухгалтерії" selected>Потрібна перевірка бухгалтерії</option>
            </select>
            <textarea id="bookingDepositManagerNote">Оплачено касиру</textarea>
        </section>
    </body></html>`);
    const sandbox = {
        document: dom.window.document,
        BookingDrawerState: {
            depositHydration: {
                bookingId: 'BK-2',
                status: 'loaded',
                hadDeposit: true,
                dueDate: '2026-08-15'
            }
        },
        console
    };
    vm.createContext(sandbox);
    vm.runInContext(`
        ${booking.slice(helperStart, helperEnd)}
        globalThis.__depositHelpers = { getBookingDepositFormData };
    `, sandbox, { filename: 'js/booking.js#deposit-form-test' });

    const payload = sandbox.__depositHelpers.getBookingDepositFormData();
    assert.equal(payload.provided, true);
    assert.equal(payload.expectedAmount, 2000);
    assert.equal(payload.dueDate, '2026-08-15');
    assert.equal(payload.managerStatus, 'Потрібна перевірка бухгалтерії');
    assert.equal(payload.managerNote, 'Оплачено касиру');
});

test('deposit form maps Not required status to explicit clear operation', () => {
    const booking = read('js/booking.js');
    const helperStart = booking.indexOf('function normalizeBookingDepositAmount');
    const helperEnd = booking.indexOf('function bookingDepositFromProjection', helperStart);
    assert.ok(helperStart >= 0 && helperEnd > helperStart, 'deposit form helpers should exist');

    const dom = new JSDOM(`<!doctype html><html><body>
        <section id="bookingDepositSection">
            <input id="bookingDepositExpectedAmount" value="2000">
            <select id="bookingDepositManagerStatus">
                <option value=""></option>
                <option value="Не потрібен" selected>Не потрібен</option>
            </select>
            <textarea id="bookingDepositManagerNote">clear this</textarea>
        </section>
    </body></html>`);
    const sandbox = {
        document: dom.window.document,
        BookingDrawerState: {
            depositHydration: {
                bookingId: 'BK-3',
                status: 'loaded',
                hadDeposit: true,
                dueDate: '2026-08-15'
            }
        },
        console
    };
    vm.createContext(sandbox);
    vm.runInContext(`
        ${booking.slice(helperStart, helperEnd)}
        globalThis.__depositHelpers = { getBookingDepositFormData };
    `, sandbox, { filename: 'js/booking.js#deposit-clear-form-test' });

    const payload = sandbox.__depositHelpers.getBookingDepositFormData();
    assert.equal(payload.provided, true);
    assert.equal(payload.operation, 'clear');
    assert.equal(payload.expectedAmount, null);
    assert.equal(payload.dueDate, null);
    assert.equal(payload.managerStatus, null);
    assert.equal(payload.managerNote, null);
});

test('a typed deposit is whole hryvnias: kopecks are named as a mistake and never rounded', () => {
    const booking = read('js/booking.js');
    const api = vm.runInNewContext(`${functionBlock(booking, 'normalizeBookingDepositAmount')}
        ${functionBlock(booking, 'readBookingDepositAmount')}
        ({ normalizeBookingDepositAmount, readBookingDepositAmount })`);
    for (const [text, amount] of [['', null], ['2000', 2000], [' 2 000 ', 2000], ['2000,00', 2000], [0, 0]]) {
        assert.deepEqual({ ...api.readBookingDepositAmount(text) }, { amount, error: '' }, String(text));
    }
    for (const text of ['1999,50', '1999.5', '0,01']) {
        assert.match(api.readBookingDepositAmount(text).error, /цілими гривнями/);
        assert.equal(api.normalizeBookingDepositAmount(text), null, text);
    }
    for (const text of ['-5', 'дві тисячі', '1e3', '20,0,0']) assert.match(api.readBookingDepositAmount(text).error, /має бути числом/, text);
});

test('the deposit field explains itself before anything is typed', () => {
    const field = new JSDOM(read('index.html')).window.document.getElementById('bookingDepositExpectedAmount');
    assert.equal(field.type, 'text');
    assert.equal(field.inputMode || field.getAttribute('inputmode'), 'numeric');
    assert.match(field.ownerDocument.getElementById(field.getAttribute('aria-describedby')).textContent, /Лише цілі гривні/);
});
