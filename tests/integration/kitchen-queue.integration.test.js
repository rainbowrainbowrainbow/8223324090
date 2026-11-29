'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { projectKitchenQueue, rescheduleKitchenServing, kitchenServingChanged } = require('../../services/kitchenQueue');

test('moving one serving merges with its target time, preserves package fields and moves its food marker', () => {
    const before = { booking_package: {
        ticketSubtotal: 480,
        menu_positions: [
            { id: 'pizza', title: 'Піца', serving_time: '13:15', quantity: 2 },
            { id: 'drink', title: 'Сік', serving_time: '13:45', quantity: 1 }
        ],
        service_events: [{ type: 'food_service', time: '13:15' }, { type: 'cake', time: '13:15' }]
    } };
    const next = rescheduleKitchenServing(JSON.stringify(before), '13:15', '13:45');
    assert.equal(next.booking_package.ticketSubtotal, 480);
    assert.deepEqual(next.booking_package.service_events.map(x => x.time), ['13:45', '13:15']);
    const queue = projectKitchenQueue([{ id: 'BQ', room: 'Зала', extra_data: next }]);
    assert.equal(queue.length, 1);
    assert.equal(queue[0].time, '13:45');
    assert.deepEqual(queue[0].items.map(item => item.quantity), [2, 1]);
    assert.equal(rescheduleKitchenServing(next, '13:15', '14:00'), null);
    assert.equal(kitchenServingChanged({ role: 'cook' }, 'event_genix', before, next), true);
    assert.equal(kitchenServingChanged({ role: 'cook' }, 'event_genix', before, { bookingPackage: null }), false);
    assert.equal(kitchenServingChanged({ role: 'manager' }, 'event_genix', before, next), false);
    assert.equal(kitchenServingChanged({ role: 'cook' }, 'dar', before, next), false);
});

test('EG-08 actual CRM: manager reschedules one serving and both kitchen roles see it after reload', {
    timeout: 120000, skip: !process.env.EG08_PLAYWRIGHT
}, async () => {
    const origin = new URL(process.env.TEST_URL);
    assert.equal(origin.hostname, '127.0.0.1');
    const { chromium } = require(process.env.EG08_PLAYWRIGHT);
    const date = '2027-06-20';
    const scope = '?businessContext=event_genix';
    const queue = '/api/kitchen-queue' + scope + '&date=' + date;
    async function api(path, { token, method = 'GET', body } = {}) {
        const response = await fetch(new URL(path, origin), {
            method,
            headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(15000)
        });
        return { status: response.status, data: await response.json() };
    }
    async function login(username, password) {
        const result = await api('/api/auth/login', { method: 'POST', body: { username, password } });
        assert.equal(result.status, 200);
        return result.data;
    }
    const accessToken = session => session.accessToken || session.token;
    const admin = accessToken(await login(process.env.TEST_USER, process.env.TEST_PASS));
    const roles = {};
    for (const role of ['manager', 'cook', 'head_chef', 'reception']) {
        const username = 'qa_eg08_' + role;
        const password = 'Eg08!' + randomBytes(16).toString('hex');
        const created = await api('/api/users', { method: 'POST', token: admin, body: {
            username, password, role, name: 'EG-08 ' + role, businessContexts: ['event_genix'],
            defaultBusinessContext: 'event_genix'
        } });
        assert.equal(created.status, 200, JSON.stringify(created.data));
        roles[role] = await login(username, password);
    }
    const resources = await api('/api/timeline/resources' + scope + '&type=room', { token: admin });
    assert.equal(resources.status, 200);
    const room = resources.data.resources[0]?.name || 'Рок';
    const customer = await api('/api/customers' + scope, {
        token: admin, method: 'POST', body: { name: 'EG-08 QA', phone: '', childName: 'QA' }
    });
    assert.equal(customer.status, 200);
    const packageData = servingTime => ({
        schemaVersion: 2, source: 'eg08-test', menuPositions: [{
            id: 'eg08-menu', title: 'EG-08 Піца', quantity: 1, unitPrice: 100, subtotal: 100,
            servingTime, servingUnit: 'порція', kitchenType: 'menu'
        }], serviceEvents: [], positionsSubtotal: 100, finalTotal: 100
    });
    const created = await api('/api/bookings' + scope, { method: 'POST', token: admin, body: {
        date, time: '13:00', duration: 90, lineId: 'banquet-service', room, label: 'EG-08 QA',
        category: 'banquet', status: 'confirmed', programCode: 'EG08', price: 100, skipNotification: true,
        bookingPackage: packageData('13:15'), customerId: (customer.data.customer || customer.data).id,
        customerName: 'EG-08 QA', childName: 'QA'
    } });
    assert.equal(created.status, 200, JSON.stringify(created.data));
    const bookingId = created.data.booking.id;
    const manager = accessToken(roles.manager);
    const bypass = await api('/api/bookings/' + bookingId + scope, {
        token: admin, method: 'PUT', body: { bookingPackage: packageData('13:45') }
    });
    assert.equal(bypass.status, 403, JSON.stringify(bypass.data));
    const read = await api(queue, { token: manager });
    assert.equal(read.status, 200, JSON.stringify(read.data));
    assert.deepEqual(read.data.servings.map(x => x.time), ['13:15']);
    assert.equal((await api(queue, { token: accessToken(roles.reception) })).status, 403);
    assert.equal((await api('/api/kitchen-queue?businessContext=dar&date=' + date, { token: manager })).status, 403);
    const patch = '/api/kitchen-queue/' + bookingId + scope;
    const change = { from: '13:15', to: '13:45', version: read.data.servings[0].version };
    for (const role of ['cook', 'head_chef']) {
        const token = accessToken(roles[role]);
        assert.equal((await api(patch, { token, method: 'PATCH', body: change })).status, 403);
        const visible = await api(queue, { token });
        assert.equal(visible.status, 200, JSON.stringify(visible.data));
        assert.equal(visible.data.canEdit, false);
        assert(!('bookingId' in visible.data.servings[0]));
    }
    const browser = await chromium.launch({ headless: true });
    try {
        for (const [role, time] of [['manager', '13:15'], ['cook', '13:45'], ['head_chef', '13:45']]) {
            const context = await browser.newContext({ serviceWorkers: 'block' });
            try {
                await context.route('**/*', route =>
                    new URL(route.request().url()).origin === origin.origin ? route.continue() : route.abort());
                if (context.routeWebSocket) await context.routeWebSocket('**/*', socket => socket.close());
                await context.addInitScript(session => {
                    if (sessionStorage.getItem('eg08-initialized')) return;
                    sessionStorage.setItem('eg08-initialized', '1');
                    for (const key of ['pzp_token', 'pzp_access_token']) {
                        localStorage.setItem(key, session.accessToken || session.token);
                    }
                    if (session.refreshToken) localStorage.setItem('pzp_refresh_token', session.refreshToken);
                    localStorage.setItem('pzp_current_user', JSON.stringify(session.user));
                    localStorage.setItem('pzp_crm_business_context', 'event_genix');
                }, roles[role]);
                const page = await context.newPage();
                page.setDefaultTimeout(14000);
                const path = new URL('/kitchen-queue', origin).toString();
                await page.goto(path, { waitUntil: 'domcontentloaded' });
                async function expectQueue(expectedTime) {
                    await page.locator('.queue-time').filter({ hasText: expectedTime }).waitFor();
                    assert.equal(await page.locator('.queue-serving').count(), 1);
                    assert.equal(await page.locator('.queue-time').innerText(), expectedTime);
                }
                await page.waitForFunction(() => Boolean(document.getElementById('queueDate')?.value));
                await page.locator('#queueDate').fill(date);
                await expectQueue(time);
                const editors = page.locator('.queue-edit');
                assert.equal(await editors.count(), role === 'manager' ? 1 : 0);
                if (role === 'manager') {
                    await editors.locator('input').fill('13:45');
                    const saved = page.waitForResponse(r =>
                        r.request().method() === 'PATCH' && new URL(r.url()).pathname === '/api/kitchen-queue/' + bookingId);
                    await editors.locator('button').click();
                    assert.equal((await saved).status(), 200);
                    await page.locator('.queue-time').filter({ hasText: '13:45' }).waitFor();
                }
                await page.reload({ waitUntil: 'domcontentloaded' });
                await expectQueue('13:45');
                assert.equal(await page.locator('#queueDate').inputValue(), date);
            } finally {
                await context.close();
            }
        }
    } finally {
        await browser.close();
    }
    assert.equal((await api(patch, { token: manager, method: 'PATCH', body: change })).status, 409);
    const detail = await api('/api/bookings/detail/' + bookingId + scope, { token: manager });
    assert.equal(detail.data.booking.extraData.bookingPackage.menuPositions[0].servingTime, '13:45');
});
