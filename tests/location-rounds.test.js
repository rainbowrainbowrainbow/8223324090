'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
    activeChecks, distanceMeters, evaluatePresence, fastScanners, isPublicNetwork, networkOf, presenceReason
} = require('../services/locationRoundPresence');
const { normalizeRule } = require('../services/locationRoundRules');
const { kyivNow } = require('../services/locationRounds');

const PARK = { lat: 10, lng: 20 };
const settings = {
    geo_enabled: true, wifi_enabled: true, ...PARK, radius_m: 150, wifi_network: '203.0.113.7', fast_enabled: true, fast_seconds: 60
};
const inside = { status: 'ok', lat: 10.0005, lng: 20, accuracy: 20 };
const outside = { status: 'ok', lat: 10.05, lng: 20, accuracy: 20 };
const code = expected => error => error.code === expected;

test('presence marks: both checks green, one yellow, none red', () => {
    const mark = (geo, ip) => evaluatePresence(settings, { geo, ip }).mark;
    assert.equal(mark(inside, '203.0.113.7'), 'green');
    assert.equal(mark(inside, '198.51.100.1'), 'yellow');
    assert.equal(mark(outside, '203.0.113.7'), 'yellow');
    assert.equal(mark(outside, '198.51.100.1'), 'red');
});

test('a switched-off or unfinished check never lowers the mark', () => {
    const geoOnly = { ...settings, wifi_enabled: false };
    assert.equal(evaluatePresence(geoOnly, { geo: inside, ip: '198.51.100.1' }).mark, 'green');
    assert.equal(evaluatePresence({ ...settings, geo_enabled: false }, { ip: '203.0.113.7' }).mark, 'green');
    assert.deepEqual(activeChecks({ ...settings, lat: null }), { geo: false, wifi: true });
    const off = evaluatePresence({ ...settings, geo_enabled: false, wifi_enabled: false }, {});
    assert.deepEqual([off.mark, off.geoState, off.wifiState], [null, 'off', 'off']);
    assert.equal(presenceReason({ geo_state: 'off', wifi_state: 'off' }), 'Перевірку місця було вимкнено');
});

test('coordinates are kept only for a scan outside the park', () => {
    assert.equal(evaluatePresence(settings, { geo: inside, ip: '198.51.100.1' }).point, null);
    assert.equal(evaluatePresence(settings, { geo: outside, ip: '203.0.113.7' }).point, null);
    assert.equal(evaluatePresence(settings, { geo: outside, ip: '198.51.100.1' }).point.lat, 10.05);
});

test('refused, missing and undetermined geolocation are different answers', () => {
    assert.throws(() => evaluatePresence(settings, { ip: '203.0.113.7' }), code('ROUND_GEO_REQUIRED'));
    assert.throws(() => evaluatePresence(settings, { geo: { status: 'denied' }, ip: '203.0.113.7' }), code('ROUND_GEO_DENIED'));
    const vague = { ...inside, accuracy: 5000 };
    assert.throws(() => evaluatePresence(settings, { geo: vague, ip: '198.51.100.1' }), code('ROUND_GEO_UNDETERMINED'));
    assert.equal(evaluatePresence(settings, { geo: vague, ip: '203.0.113.7' }).mark, 'yellow');
    const manual = evaluatePresence(settings, { geo: { status: 'unknown' }, ip: '198.51.100.1', acceptUnknown: true });
    assert.deepEqual([manual.unknown, manual.mark, manual.point], [true, 'red', null]);
});

test('distance respects the reported accuracy at the edge of the radius', () => {
    assert.ok(Math.abs(distanceMeters(PARK, { lat: 10.001, lng: 20 }) - 111) < 1);
    const edge = accuracy => evaluatePresence({ ...settings, wifi_enabled: false }, { geo: { ...inside, lat: 10.0015, accuracy } }).mark;
    assert.equal(edge(5), 'red');
    assert.equal(edge(30), 'green');
});

test('networks: IPv4 whole, IPv6 by prefix, private addresses are not a park network', () => {
    assert.equal(networkOf('::ffff:203.0.113.7'), '203.0.113.7');
    assert.equal(networkOf('2001:db8:1:2:aaaa::1'), networkOf('2001:db8:1:2:bbbb:cccc:0:9'));
    assert.notEqual(networkOf('2001:db8:1:2::1'), networkOf('2001:db8:1:3::1'));
    assert.equal(networkOf('garbage'), null);
    assert.equal(isPublicNetwork(networkOf('192.168.1.5')), false);
    assert.equal(isPublicNetwork(networkOf('100.64.0.1')), false);
    assert.equal(isPublicNetwork(networkOf('fe80::1')), false);
    assert.equal(isPublicNetwork(networkOf('203.0.113.7')), true);
});

test('fast scanning is counted per person and only for real scans', () => {
    const scan = (user, location, second, method = 'scan') => ({
        user_id: user, user_name: `U${user}`, location_id: location, method, closed_items: 1,
        created_at: new Date(Date.UTC(2099, 0, 1, 6, 0, second))
    });
    const together = [scan(1, 1, 0), scan(2, 2, 5), scan(1, 3, 10), scan(2, 4, 15)];
    assert.deepEqual(fastScanners(together, settings), []);
    const fast = [...together, scan(1, 5, 20)];
    assert.deepEqual(fastScanners(fast, settings), [{ userId: 1, name: 'U1', locations: 3, seconds: 20 }]);
    assert.deepEqual(fastScanners(fast, { ...settings, fast_enabled: false }), []);
    assert.deepEqual(fastScanners(fast, { ...settings, fast_seconds: 10 }), []);
});

test('rule form is validated before it is saved', () => {
    const body = {
        title: 'Обхід', enabled: true, weekdays: [6, 1, 1], createTime: '08:00', weekdayDeadline: '12:00', weekendDeadline: '10:00',
        items: [{ section: 'scan', title: 'Гардероб', checks: ['Чистота'], locationId: 4 }, { section: 'manual', title: 'Каси', locationId: 9 }]
    };
    const rule = normalizeRule(body);
    assert.deepEqual(rule.weekdays, [1, 6]);
    assert.deepEqual(rule.items.map(item => item.locationId), [4, null]);
    for (const change of [{ weekdays: [] }, { weekdays: [8] }, { createTime: '11:00' }, { createTime: '25:00' }, { items: [] },
        { items: [{ section: 'other', title: 'x' }] }, { title: ' ' }, { enabled: 'yes' }]) {
        assert.throws(() => normalizeRule({ ...body, ...change }), undefined, JSON.stringify(change));
    }
});

test('the round day follows Kyiv time across the summer clock change', () => {
    assert.deepEqual(kyivNow(new Date('2027-01-03T22:30:00Z')), { date: '2027-01-04', time: '00:30', weekday: 1 });
    assert.deepEqual(kyivNow(new Date('2027-07-03T21:30:00Z')), { date: '2027-07-04', time: '00:30', weekday: 7 });
});
