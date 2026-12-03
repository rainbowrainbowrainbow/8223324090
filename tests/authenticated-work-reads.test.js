'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { checkAuthenticatedWorkReads } = require('../services/authenticatedWorkReads');

test('work proof reads six fixed local authenticated APIs and returns no response content', async () => {
    const seen = [];
    const server = http.createServer((req, res) => {
        seen.push({ path: req.url, bearer: req.headers.authorization, context: req.headers['x-business-context'] });
        res.setHeader('content-type', 'application/json');
        const body = req.url.startsWith('/api/auth/profile') ? { user: { id: 71 }, private: 'synthetic-private' }
            : req.url.startsWith('/api/tasks') ? { success: true }
                : req.url.startsWith('/api/staff') ? { success: true, data: [] }
                    : req.url.startsWith('/api/training') ? { success: true, courses: [] } : [];
        res.end(JSON.stringify(body));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        const result = await checkAuthenticatedWorkReads({ socket: { localPort: server.address().port },
            headers: { authorization: 'Bearer synthetic-only', host: 'untrusted.invalid', 'x-forwarded-host': 'untrusted.invalid' },
            body: { path: 'https://untrusted.invalid' } }, { userId: 71, businessContext: 'event_genix' });
        assert.equal(result.length, 6);
        assert.ok(result.every(item => item.passed && item.probe === 'authenticated_api'));
        assert.equal(seen.length, 6);
        assert.ok(seen.every(item => item.bearer === 'Bearer synthetic-only' && item.context === 'event_genix'));
        assert.ok(seen.every(item => item.path.startsWith('/api/')));
        assert.doesNotMatch(JSON.stringify(result), /synthetic-private|synthetic-only|user/);
    } finally { await new Promise(resolve => server.close(resolve)); }
});

test('work proof rejects unsuccessful JSON, redirects and wrong profile identities', async () => {
    const server = http.createServer((req, res) => {
        res.setHeader('content-type', 'application/json');
        if (req.url.startsWith('/api/chat')) { res.statusCode = 302; res.setHeader('location', 'https://untrusted.invalid'); }
        if (req.url.startsWith('/api/afisha')) return res.end('invalid JSON');
        res.end(JSON.stringify({ success: false, user: { id: 72 }, error: 'synthetic-private-error' }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        const result = await checkAuthenticatedWorkReads({ socket: { localPort: server.address().port },
            headers: { authorization: 'Bearer synthetic-only' } }, { userId: 71, businessContext: 'event_genix' });
        assert.ok(result.every(item => !item.passed));
        assert.equal(result.find(item => item.page === '/chat').httpStatus, 302);
        assert.doesNotMatch(JSON.stringify(result), /synthetic-private-error/);
    } finally { await new Promise(resolve => server.close(resolve)); }
    await assert.rejects(checkAuthenticatedWorkReads({ socket: { localPort: 80 }, headers: {} },
        { userId: 71, businessContext: 'event_genix' }), /context required/);
});

test('role-specific work probes keep event-detail failure separate from successful timetable and personal reads', async () => {
    const requests = [];
    const server = http.createServer((req, res) => {
        requests.push(req.url);
        res.setHeader('content-type', 'application/json');
        let body = [];
        if (req.url.startsWith('/api/auth/profile')) body = { user: { id: 71 } };
        if (req.url.startsWith('/api/tasks')) body = { success: true };
        if (req.url.startsWith('/api/staff')) body = { success: true, data: [] };
        if (req.url.startsWith('/api/training')) body = { success: true, courses: [] };
        if (req.url.startsWith('/api/dashboard/widgets/my_schedule')) {
            body = { data: { today: new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' }), shifts: [] } };
        }
        if (req.url.startsWith('/api/kitchen-queue')) body = { servings: [{ name: 'private-serving' }] };
        if (req.url.startsWith('/api/bookings/')) body = [
            { id: 'game-zone-demo', lineId: 'other-zone' },
            { id: 'owned-in-zone-demo', lineId: '13' },
            { id: 'assigned-demo', lineId: '13', customer: 'private-customer' }
        ];
        if (req.url === '/api/bookings/detail/owned-in-zone-demo') body = { booking: { id: 'owned-in-zone-demo' } };
        if (req.url === '/api/bookings/detail/assigned-demo') res.statusCode = 404;
        res.end(JSON.stringify(body));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        const req = { socket: { localPort: server.address().port }, headers: { authorization: 'Bearer synthetic-only' } };
        const check = (role) => checkAuthenticatedWorkReads(req, { userId: 71, businessContext: 'event_genix', role, staffId: 13 });
        const waiter = (await check('waiter')).filter(result => result.journey);
        assert.deepEqual(waiter.map(result => [result.journey, result.status]), [['ownShifts', 'no_data']]);
        assert.ok(requests.every(url => !url.startsWith('/api/bookings/') && !url.startsWith('/api/kitchen-queue')));
        const cook = (await check('cook')).find(result => result.journey === 'events');
        assert.equal(cook.passed, true);
        const instructor = await check('instructor');
        assert.ok(requests.includes('/api/bookings/detail/owned-in-zone-demo'));
        assert.ok(requests.includes('/api/bookings/detail/assigned-demo'));
        assert.ok(!requests.includes('/api/bookings/detail/game-zone-demo'));
        assert.equal(instructor.find(result => result.journey === 'ownShifts').passed, true);
        assert.deepEqual(instructor.find(result => result.journey === 'events'), {
            journey: 'events', passed: false, probe: 'authenticated_api', httpStatus: 404, status: 'failed'
        });
        assert.doesNotMatch(JSON.stringify([waiter, cook, instructor]), /private-customer|private-serving|assigned-demo|synthetic-only/);
    } finally { await new Promise(resolve => server.close(resolve)); }
});
