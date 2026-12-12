const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

// D-33: every source of the global websocket alert broadcaster was hard-coded empty for privacy,
// so it only ever emitted an empty list every 60 s and on every booking write. It is removed;
// the alert bell reads GET /api/dashboard/alerts per user.
test('the empty dashboard alert broadcaster is gone from routes, startup and booking writes', () => {
    const dashboard = read('routes/dashboard.js');
    assert.doesNotMatch(dashboard, /broadcastAlerts|startAlertBroadcaster|triggerAlertBroadcast|alert:updated/);

    const server = read('server.js');
    assert.doesNotMatch(server, /startAlertBroadcaster/);

    const bookings = read('routes/bookings.js');
    assert.doesNotMatch(bookings, /triggerAlertBroadcast|_alertPush/);

    const schedulerSurface = read('config/schedulerSurface.js');
    assert.doesNotMatch(schedulerSurface, /dashboardAlertBroadcaster/);
});

test('the dashboard router no longer exports broadcaster hooks', () => {
    const exported = require('../routes/dashboard');
    assert.equal(exported.startAlertBroadcaster, undefined);
    assert.equal(exported.triggerAlertBroadcast, undefined);
});

test('GET /api/dashboard/roles is removed (D-33)', () => {
    assert.doesNotMatch(read('routes/dashboard.js'), /router\.get\('\/roles'/);
});
