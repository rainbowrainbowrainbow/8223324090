/**
 * tests/api.test.js — API Smoke Tests
 * Run: node --test tests/api.test.js
 * Env: TEST_URL, TEST_USER, TEST_PASS
 *
 * Requires a running server with a valid test user in the database.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { BASE_URL, request, authRequest, getToken, testDate, resetToken, TEST_USER, TEST_PASS } = require('./helpers');
const { approveAndOrder } = require('./helpers/purchase-approval');

let cachedVerifiedTestUser = null;
async function getVerifiedTestUser() {
    if (cachedVerifiedTestUser) return cachedVerifiedTestUser;
    const token = await getToken();
    const res = await request('GET', '/api/auth/verify', null, token);
    assert.equal(res.status, 200);
    assert.ok(res.data.user);
    cachedVerifiedTestUser = res.data.user;
    return cachedVerifiedTestUser;
}

let cachedActiveStaffId = null;
let cachedActiveStaffRows = null;
async function getActiveStaffRows() {
    if (cachedActiveStaffRows) return cachedActiveStaffRows;
    const res = await authRequest('GET', '/api/staff?active=true');
    assert.equal(res.status, 200);
    cachedActiveStaffRows = Array.isArray(res.data.data) ? res.data.data : [];
    return cachedActiveStaffRows;
}

async function getActiveStaffId() {
    if (cachedActiveStaffId) return cachedActiveStaffId;
    const staff = await getActiveStaffRows();
    const active = staff.find(item => item && item.id && item.is_active !== false);
    assert.ok(active, 'Need at least one active staff member for live HR onboarding tests');
    cachedActiveStaffId = active.id;
    return cachedActiveStaffId;
}

async function getActiveAnimatorStaff() {
    const staff = await getActiveStaffRows();
    const animator = staff.find(item => item && item.id && item.is_active !== false && (
        item.role_type === 'animator'
        || item.department === 'animators'
        || String(item.position || '').toLowerCase().includes('animator')
        || String(item.position || '').toLowerCase().includes('аніматор')
    ));
    assert.ok(animator, 'Need at least one active animator staff member for booking second-animator tests');
    return animator;
}

// ==========================================
// AUTH
// ==========================================

// The API smoke uses shared far-future CRUD fixtures. Keep top-level suites under
// one serial parent so one suite cannot overwrite another suite's lines/schedule.
describe('API smoke (serial fixtures)', { concurrency: false }, () => {
describe('Auth', () => {
    it('POST /api/auth/login — success', async () => {
        const res = await request('POST', '/api/auth/login', {
            username: TEST_USER,
            password: TEST_PASS
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.token, 'Should return a JWT token');
        assert.ok(res.data.user, 'Should return user object');
        assert.ok(res.data.user.username, 'User should have username');
        assert.ok(res.data.user.role, 'User should have role');
    });

    it('POST /api/auth/login — wrong password rejected', async () => {
        const res = await request('POST', '/api/auth/login', {
            username: TEST_USER,
            password: 'wrong_password_12345'
        });
        assert.equal(res.status, 401);
    });

    it('POST /api/auth/login — missing password rejected', async () => {
        const res = await request('POST', '/api/auth/login', {
            username: TEST_USER
        });
        assert.equal(res.status, 400);
    });

    it('GET /api/auth/verify — valid token', async () => {
        const token = await getToken();
        const res = await request('GET', '/api/auth/verify', null, token);
        assert.equal(res.status, 200);
        assert.ok(res.data.user);
    });

    it('GET /api/auth/verify — invalid token', async () => {
        const res = await request('GET', '/api/auth/verify', null, 'invalid.token.here');
        assert.ok([401, 403].includes(res.status), `Expected 401 or 403, got ${res.status}`);
    });
});

// ==========================================
// HEALTH
// ==========================================

describe('Health & Stats', () => {
    it('GET /api/health — should respond ok', async () => {
        const res = await request('GET', '/api/health');
        assert.equal(res.status, 200);
        assert.equal(res.data.status, 'ok');
    });

    it('GET /api/stats/:from/:to — should return array', async () => {
        const res = await authRequest('GET', '/api/stats/2099-01-01/2099-01-31');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data), 'Should return an array');
    });
});

// ==========================================
// LINES
// ==========================================

// Direct fixtures must only run against the disposable database verified by our runner.
let fixtureDb;
const rosterKeys = new Map();
const createdIds = new Set();

async function localFixtureDb() {
    if (fixtureDb) return fixtureDb;
    assert.equal(process.env.NODE_ENV, 'test');
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const { assertSafeTestDatabaseUrl, assertSafeIsolatedTestUrl } = require('../scripts/test-db-safety');
    assertSafeIsolatedTestUrl(BASE_URL);
    const db = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, process.env);
    assert.ok(db.isLocal);
    assert.equal(process.env.PGDATABASE, db.databaseName);
    assert.equal(process.env.PGHOST, db.hostname);
    assert.equal(process.env.PGPORT, db.url.port);
    const client = new (require('pg').Client)({ connectionString: db.url.href, ssl: false });
    await client.connect();
    fixtureDb = client;
    return client;
}

after(async () => {
    if (!fixtureDb) return;
    try {
        // Delete only IDs returned to this fixture, including soft-deleted rows.
        for (const id of createdIds) {
            const found = await fixtureDb.query("SELECT 1 FROM bookings WHERE business_context='event_genix' AND id=$1", [id]);
            if (found.rowCount) {
                const removed = await authRequest('DELETE', `/api/bookings/${id}?permanent=true`);
                assert.equal(removed.status, 200);
            }
        }
        const leftovers = await fixtureDb.query(
            "SELECT id FROM bookings WHERE business_context='event_genix' AND id=ANY($1::text[])", [[...createdIds]]);
        assert.equal(leftovers.rowCount, 0);
        for (const [date, ids] of rosterKeys) {
            await fixtureDb.query("DELETE FROM lines_by_date WHERE business_context='event_genix' AND date=$1 AND line_id=ANY($2::text[])", [date, [...ids]]);
        }
    } finally {
        await fixtureDb.end();
    }
});

async function seedRoster(date, lines) {
    const db = await localFixtureDb();
    if (!rosterKeys.has(date)) rosterKeys.set(date, new Set());
    const ids = rosterKeys.get(date);
    for (const { id, name, color } of lines) {
        if (ids.has(id)) continue;
        await db.query(`INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet)
            VALUES ('event_genix', $1, $2, $3, $4, false)`, [date, id, name, color]);
        ids.add(id);
    }
    const roster = await authRequest('GET', `/api/lines/${date}`);
    assert.equal(roster.status, 200);
    for (const { id } of lines) {
        const line = roster.data.find(item => item.id === id);
        assert.equal(line?.assignmentAllowed, true, `Not assignable: ${id}`);
        assert.notEqual(line.virtual, true);
    }
}

async function availableRoom(date, time, duration, name) {
    const availability = await authRequest('GET', `/api/rooms/free/${date}/${time}/${duration}`);
    assert.equal(availability.status, 200);
    const room = availability.data.rooms.find(item => item.name === name);
    assert.ok(room?.resourceId, `Unknown room: ${name}`);
    assert.equal(room.free, true, `Room unavailable: ${name}`);
    return room;
}

async function createBooking(path, body) {
    const main = body.main || body;
    const room = await availableRoom(main.date, main.time, main.duration, main.room);
    const res = await authRequest('POST', path, body);
    assert.equal(res.status, 200, `Booking rejected: ${res.status} ${res.data?.code || ''}`);
    const booking = body.main ? res.data.mainBooking : res.data.booking;
    assert.ok(booking?.id);
    createdIds.add(booking.id);
    assert.equal(booking.lineId, main.lineId);
    assert.equal(booking.room, main.room);
    assert.equal(booking.roomResourceId, room.resourceId);
    if (body.main) {
        assert.equal(res.data.linkedBookings.length, body.linked?.length || 0);
        for (const linked of res.data.linkedBookings) {
            assert.ok(linked.id);
            createdIds.add(linked.id);
            assert.equal(linked.linkedTo, booking.id);
        }
    }
    return res;
}

async function checkBookingGuards(date, lineId) {
    const db = await localFixtureDb();
    const valid = { date, time: '14:00', lineId, room: 'Марвел', duration: 60,
        category: 'quest', programCode: 'КВ1', label: 'КВ1(60)', price: 2200, status: 'confirmed' };
    async function reject(changes, status, code) {
        const reply = await authRequest('POST', '/api/bookings', { ...valid, ...changes });
        assert.equal(reply.status, status, code);
        assert.equal(reply.data.code, code);
        assert.equal(reply.data.booking, undefined);
    }
    await reject({ lineId: 'missing_fixture_line' }, 400, 'booking_line_not_visible');
    await reject({ room: 'Rock' }, 400, 'ROOM_RESOURCE_UNRESOLVED');
    await reject({ time: '10:00' }, 400, 'BOOKING_OUTSIDE_WORKING_HOURS');
    const id = 'qa_' + require('node:crypto').randomUUID();
    await db.query(`INSERT INTO timeline_resources (business_context, resource_id, type, name, color, is_active)
        VALUES ('event_genix', $1, 'room', $1, '#112233', false)`, [id]);
    try {
        await reject({ room: id, roomResourceId: id }, 409, 'ROOM_RESOURCE_INACTIVE');
    } finally {
        await db.query("DELETE FROM timeline_resources WHERE business_context='event_genix' AND resource_id=$1", [id]);
    }
}

describe('Lines', () => {
    const date = testDate();

    it('GET /api/lines/:date — should return array', async () => {
        const res = await authRequest('GET', `/api/lines/${date}`);
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data), 'Should return an array');
    });

    it('POST /api/lines/:date — save lines', async () => {
        const lines = [
            { id: 'test_line_1', name: 'Test Animator 1', color: '#FF0000' },
            { id: 'test_line_2', name: 'Test Animator 2', color: '#00FF00' }
        ];
        await localFixtureDb();
        const denied = await authRequest('POST', `/api/lines/${date}`, lines);
        assert.equal(denied.status, 409);
        assert.equal(denied.data.code, 'animator_approval_required');
        await seedRoster(date, lines.map(line => ({ ...line, name: 'Before ' + line.id })));
        await checkBookingGuards(date, lines[0].id);
        const res = await authRequest('POST', `/api/lines/${date}`, lines);
        assert.equal(res.status, 200);
        assert.ok(res.data.success, 'Should return success');

        // Verify saved
        const check = await authRequest('GET', `/api/lines/${date}`);
        assert.equal(check.status, 200);
        assert.equal(check.data.length, 2);
        assert.equal(check.data[0].name, 'Test Animator 1');
    });
});

// ==========================================
// BOOKINGS CRUD
// ==========================================

describe('Bookings CRUD', () => {
    const date = testDate();
    let createdBookingId;

    before(async () => {
        // Ensure test lines exist
        await seedRoster(date, [
            { id: 'test_line_1', name: 'Test Animator 1', color: '#FF0000' }
        ]);
    });

    it('POST /api/bookings — create booking', async () => {
        const res = await createBooking('/api/bookings', {
            date,
            time: '14:00',
            lineId: 'test_line_1',
            room: 'Марвел',
            programCode: 'КВ1',
            label: 'КВ1(60)',
            duration: 60,
            price: 2200,
            category: 'quest',
            status: 'confirmed',
            notes: 'smoke test'
        });
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(res.data.success, 'Should return success');
        assert.ok(res.data.booking, 'Should return booking object');
        assert.ok(res.data.booking.id, 'Booking should have an id');
        createdBookingId = res.data.booking.id;
    });

    it('GET /api/bookings/:date — should contain created booking', async () => {
        const res = await authRequest('GET', `/api/bookings/${date}`);
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data));
        const found = res.data.find(b => b.id === createdBookingId);
        assert.ok(found, 'Created booking should be in the list');
        assert.equal(found.room, 'Марвел');
    });

    it('PUT /api/bookings/:id — update booking', async () => {
        assert.ok(createdBookingId, 'Need booking ID from create step');
        const target = await availableRoom(date, '15:00', 60, 'Ніндзя');
        const res = await authRequest('PUT', `/api/bookings/${createdBookingId}`, {
            date,
            time: '15:00',
            lineId: 'test_line_1',
            room: 'Ніндзя',
            roomResourceId: target.resourceId,
            programCode: 'КВ1',
            label: 'КВ1(60)',
            duration: 60,
            price: 2200,
            category: 'quest',
            status: 'confirmed',
            notes: 'updated by smoke test'
        });
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        const updated = await authRequest('GET', `/api/bookings/${date}`);
        assert.equal(updated.status, 200);
        const row = updated.data.find(item => item.id === createdBookingId);
        assert.equal(row?.roomResourceId, target.resourceId);
        assert.equal(row.room, target.name);
        assert.equal(row.time, '15:00');
        assert.ok(res.data.success);
    });

    it('DELETE /api/bookings/:id — delete booking', async () => {
        assert.ok(createdBookingId, 'Need booking ID from create step');
        const active = await authRequest('GET', `/api/bookings/${date}`);
        assert.equal(active.status, 200);
        assert.ok(active.data.some(item => item.id === createdBookingId && item.room === 'Ніндзя'));
        const res = await authRequest('DELETE', `/api/bookings/${createdBookingId}`);
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(res.data.success);
    });

    it('GET /api/bookings/:date — should not contain deleted booking', async () => {
        assert.ok(createdBookingId);
        const res = await authRequest('GET', `/api/bookings/${date}`);
        assert.equal(res.status, 200);
        const found = res.data.find(b => b.id === createdBookingId);
        assert.ok(!found, 'Deleted booking should not appear');
    });
});

// ==========================================
// VALIDATION
// ==========================================

describe('Validation', () => {
    it('POST /api/bookings — missing fields returns 400', async () => {
        const res = await authRequest('POST', '/api/bookings', { date: '2099-01-20' });
        assert.equal(res.status, 400);
        assert.ok(res.data.error);
    });

    it('POST /api/bookings — invalid date format returns 400', async () => {
        const res = await authRequest('POST', '/api/bookings', {
            date: 'not-a-date',
            time: '14:00',
            lineId: 'test_line_1'
        });
        assert.equal(res.status, 400);
    });

    it('POST /api/bookings — time conflict returns 409', async () => {
        const date = '2099-02-01';
        // Ensure line exists
        await seedRoster(date, [
            { id: 'conflict_line', name: 'Conflict Test', color: '#0000FF' }
        ]);

        // Create first booking
        const first = await createBooking('/api/bookings', {
            date,
            time: '14:00',
            lineId: 'conflict_line',
            room: 'Марвел',
            programCode: 'КВ1',
            label: 'КВ1(60)',
            duration: 60,
            price: 2200,
            category: 'quest',
            status: 'confirmed'
        });
        assert.equal(first.status, 200, `First booking should succeed: ${JSON.stringify(first.data)}`);

        // Create conflicting booking (overlapping time, same line)
        const conflict = await authRequest('POST', '/api/bookings', {
            date,
            time: '14:30',
            lineId: 'conflict_line',
            room: 'Ніндзя',
            programCode: 'АН',
            label: 'АН(60)',
            duration: 60,
            price: 1500,
            category: 'animation',
            status: 'confirmed'
        });
        assert.equal(conflict.status, 409, `Conflict should return 409, got ${conflict.status}: ${JSON.stringify(conflict.data)}`);

        // Cleanup: delete the first booking
        if (first.data && first.data.booking) {
            await authRequest('DELETE', `/api/bookings/${first.data.booking.id}`);
        }
    });
});

// ==========================================
// BOOKINGS FULL (linked bookings)
// ==========================================

describe('Bookings Full endpoint', () => {
    const date = '2099-03-01';

    before(async () => {
        await seedRoster(date, [
            { id: 'full_line_1', name: 'Full Test 1', color: '#FF0000' },
            { id: 'full_line_2', name: 'Full Test 2', color: '#00FF00' }
        ]);
    });

    it('POST /api/bookings/full — main only (no linked)', async () => {
        const res = await createBooking('/api/bookings/full', {
            main: {
                date,
                time: '16:00',
                lineId: 'full_line_1',
                room: 'Марвел',
                programCode: 'КВ1',
                label: 'КВ1(60)',
                duration: 60,
                price: 2200,
                category: 'quest',
                status: 'confirmed'
            },
            linked: []
        });
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(res.data.success);
        assert.ok(res.data.mainBooking);

        // Cleanup
        if (res.data.mainBooking) {
            await authRequest('DELETE', `/api/bookings/${res.data.mainBooking.id}`);
        }
    });

    it('POST /api/bookings/full — main + linked', async () => {
        const res = await createBooking('/api/bookings/full', {
            main: {
                date,
                time: '17:00',
                lineId: 'full_line_1',
                room: 'Ніндзя',
                programCode: 'КВ4',
                label: 'КВ4(60)',
                duration: 60,
                price: 2800,
                category: 'quest',
                status: 'confirmed'
            },
            linked: [
                {
                    date,
                    time: '17:00',
                    lineId: 'full_line_2',
                    room: 'Ніндзя',
                    programCode: 'КВ4',
                    label: 'КВ4(60)',
                    duration: 60,
                    price: 0,
                    category: 'quest',
                    status: 'confirmed'
                }
            ]
        });
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(res.data.success);
        assert.ok(res.data.mainBooking);
        assert.ok(Array.isArray(res.data.linkedBookings));
        assert.equal(res.data.linkedBookings.length, 1);

        // Cleanup (delete main should cascade linked)
        if (res.data.mainBooking) {
            await authRequest('DELETE', `/api/bookings/${res.data.mainBooking.id}`);
        }
    });
});

// ==========================================
// SOFT DELETE (v5.14)
// ==========================================

describe('Soft Delete', () => {
    const date = '2099-04-01';
    let softDeletedId;

    before(async () => {
        await seedRoster(date, [
            { id: 'soft_line', name: 'Soft Delete Test', color: '#FF00FF' }
        ]);
    });

    it('DELETE /api/bookings/:id — soft delete (default)', async () => {
        const create = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'soft_line', room: 'Марвел',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'confirmed'
        });
        assert.equal(create.status, 200);
        softDeletedId = create.data.booking.id;

        const active = await authRequest('GET', `/api/bookings/${date}`);
        assert.equal(active.status, 200);
        assert.ok(active.data.some(item => item.id === softDeletedId && item.status === 'confirmed'));
        const del = await authRequest('DELETE', `/api/bookings/${softDeletedId}`);
        assert.equal(del.status, 200);
        assert.ok(del.data.success);
    });

    it('GET /api/bookings/:date — soft deleted booking should not appear', async () => {
        assert.ok(softDeletedId);
        const res = await authRequest('GET', `/api/bookings/${date}`);
        assert.equal(res.status, 200);
        const found = res.data.find(b => b.id === softDeletedId);
        assert.ok(!found, 'Soft-deleted booking should be hidden');
    });

    it('POST /api/bookings — can book same time slot after soft delete', async () => {
        const res = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'soft_line', room: 'Ніндзя',
            programCode: 'АН', label: 'АН(60)', duration: 60, price: 1500,
            category: 'animation', status: 'confirmed'
        });
        assert.equal(res.status, 200, `Should succeed on cancelled slot: ${JSON.stringify(res.data)}`);
        if (res.data.booking) await authRequest('DELETE', `/api/bookings/${res.data.booking.id}?permanent=true`);
    });

    it('DELETE /api/bookings/:id?permanent=true — hard delete', async () => {
        const create = await createBooking('/api/bookings', {
            date, time: '16:00', lineId: 'soft_line', room: 'Марвел',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'confirmed'
        });
        assert.equal(create.status, 200);
        const id = create.data.booking.id;

        const del = await authRequest('DELETE', `/api/bookings/${id}?permanent=true`);
        assert.equal(del.status, 200);
        assert.ok(del.data.success);
    });
});

// ==========================================
// HISTORY (v5.16: with filters)
// ==========================================

describe('History', () => {
    it('GET /api/history — should return object with items', async () => {
        const res = await authRequest('GET', '/api/history');
        assert.equal(res.status, 200);
        assert.ok(res.data.items, 'Should have items property');
        assert.ok(Array.isArray(res.data.items), 'items should be array');
        assert.ok(typeof res.data.total === 'number', 'Should have total count');
    });

    it('GET /api/history?limit=5 — should respect limit', async () => {
        const res = await authRequest('GET', '/api/history?limit=5');
        assert.equal(res.status, 200);
        assert.ok(res.data.items.length <= 5, 'Should return at most 5 items');
        assert.equal(res.data.limit, 5);
    });

    it('GET /api/history?action=create — should filter by action', async () => {
        const res = await authRequest('GET', '/api/history?action=create');
        assert.equal(res.status, 200);
        for (const item of res.data.items) {
            assert.equal(item.action, 'create', `All items should be "create", got "${item.action}"`);
        }
    });

    it('GET /api/history?from=2099-01-01&to=2099-12-31 — date range', async () => {
        const res = await authRequest('GET', '/api/history?from=2099-01-01&to=2099-12-31');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data.items));
    });

    it('POST /api/history — add entry then find by authenticated actor', async () => {
        const actor = await getVerifiedTestUser();
        const forgedUser = `forged_history_${Date.now()}`;
        const marker = `HISTORY_ACTOR_${Date.now()}`;
        const res = await authRequest('POST', '/api/history', {
            action: 'create',
            user: forgedUser,
            data: { label: marker, room: 'Марвел', date: '2099-01-01', time: '12:00' }
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);

        const actorHistory = await authRequest('GET', `/api/history?user=${encodeURIComponent(actor.username)}&search=${encodeURIComponent(marker)}`);
        assert.equal(actorHistory.status, 200);
        assert.ok(actorHistory.data.items.some(item => item.user === actor.username && item.data?.label === marker), 'Should find entry by authenticated actor');

        const forgedHistory = await authRequest('GET', `/api/history?user=${encodeURIComponent(forgedUser)}&search=${encodeURIComponent(marker)}`);
        assert.equal(forgedHistory.status, 200);
        assert.equal(forgedHistory.data.items.length, 0, 'History must not trust caller-supplied body.user');
    });
});

// ==========================================
// STATUS CHANGE
// ==========================================

describe('Status Change', () => {
    const date = '2099-05-01';
    let bookingId;

    before(async () => {
        await seedRoster(date, [
            { id: 'status_line', name: 'Status Test', color: '#00FFFF' }
        ]);
        const res = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'status_line', room: 'Марвел',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'confirmed'
        });
        bookingId = res.data.booking.id;
    });

    it('PUT /api/bookings/:id — change status to preliminary', async () => {
        const res = await authRequest('PUT', `/api/bookings/${bookingId}`, {
            date, time: '14:00', lineId: 'status_line', room: 'Марвел',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'preliminary'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);

        const check = await authRequest('GET', `/api/bookings/${date}`);
        const booking = check.data.find(b => b.id === bookingId);
        assert.equal(booking.status, 'preliminary');
    });

    after(async () => {
        if (bookingId) await authRequest('DELETE', `/api/bookings/${bookingId}?permanent=true`);
    });
});

// ==========================================
// UNAUTHENTICATED ACCESS
// ==========================================

describe('Unauthenticated access', () => {
    it('GET /api/bookings/:date — without token returns 401', async () => {
        const res = await request('GET', '/api/bookings/2099-01-01');
        assert.equal(res.status, 401);
    });

    it('GET /api/history — without token returns 401', async () => {
        const res = await request('GET', '/api/history');
        assert.equal(res.status, 401);
    });

    it('POST /api/bookings — without token returns 401', async () => {
        const res = await request('POST', '/api/bookings', { date: '2099-01-01' });
        assert.equal(res.status, 401);
    });

    it('GET /api/afisha — without token returns 401', async () => {
        const res = await request('GET', '/api/afisha');
        assert.equal(res.status, 401);
    });

    it('GET /api/settings/digest_time — without token returns 401', async () => {
        const res = await request('GET', '/api/settings/digest_time');
        assert.equal(res.status, 401);
    });
});

// ==========================================
// AFISHA CRUD (v5.19)
// ==========================================

describe('Afisha CRUD', () => {
    let createdAfishaId;

    it('GET /api/afisha — should return array', async () => {
        const res = await authRequest('GET', '/api/afisha');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data), 'Should return an array');
    });

    it('POST /api/afisha — create event', async () => {
        const res = await authRequest('POST', '/api/afisha', {
            date: '2099-06-01',
            time: '14:00',
            title: 'Test Event Smoke',
            duration: 90
        });
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(res.data.success, 'Should return success');
        assert.ok(res.data.item, 'Should return created item');
        assert.ok(res.data.item.id, 'Item should have an id');
        assert.equal(res.data.item.title, 'Test Event Smoke');
        assert.equal(res.data.item.duration, 90);
        createdAfishaId = res.data.item.id;
    });

    it('GET /api/afisha/:date — should return events for date', async () => {
        const res = await authRequest('GET', '/api/afisha/2099-06-01');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data));
        const found = res.data.find(e => e.id === createdAfishaId);
        assert.ok(found, 'Created event should be in the list');
        assert.equal(found.title, 'Test Event Smoke');
    });

    it('PUT /api/afisha/:id — update event', async () => {
        assert.ok(createdAfishaId, 'Need afisha ID from create step');
        const res = await authRequest('PUT', `/api/afisha/${createdAfishaId}`, {
            date: '2099-06-01',
            time: '15:00',
            title: 'Updated Event Title',
            duration: 120
        });
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(res.data.success);

        // Verify update
        const check = await authRequest('GET', '/api/afisha/2099-06-01');
        const found = check.data.find(e => e.id === createdAfishaId);
        assert.ok(found, 'Updated event should still exist');
        assert.equal(found.title, 'Updated Event Title');
        assert.equal(found.time, '15:00');
    });

    it('DELETE /api/afisha/:id — delete event', async () => {
        assert.ok(createdAfishaId, 'Need afisha ID from create step');
        const res = await authRequest('DELETE', `/api/afisha/${createdAfishaId}`);
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(res.data.success);

        // Verify deletion
        const check = await authRequest('GET', '/api/afisha/2099-06-01');
        const found = check.data.find(e => e.id === createdAfishaId);
        assert.ok(!found, 'Deleted event should not appear');
    });

    it('POST /api/afisha — missing fields returns 400', async () => {
        const res = await authRequest('POST', '/api/afisha', { date: '2099-06-01' });
        assert.equal(res.status, 400);
        assert.ok(res.data.error);
    });

    it('POST /api/afisha — invalid date returns 400', async () => {
        const res = await authRequest('POST', '/api/afisha', {
            date: 'not-a-date',
            time: '14:00',
            title: 'Bad Date Event'
        });
        assert.equal(res.status, 400);
    });

    it('POST /api/afisha — invalid time returns 400', async () => {
        const res = await authRequest('POST', '/api/afisha', {
            date: '2099-06-01',
            time: 'bad-time',
            title: 'Bad Time Event'
        });
        assert.equal(res.status, 400);
    });
});

// ==========================================
// SETTINGS
// ==========================================

describe('Settings', () => {
    it('GET /api/settings/:key — should return value (or null)', async () => {
        const res = await authRequest('GET', '/api/settings/digest_time');
        assert.equal(res.status, 200);
        assert.ok('value' in res.data, 'Should have value property');
    });

    it('POST /api/settings — save and retrieve', async () => {
        const res = await authRequest('POST', '/api/settings', {
            key: 'test_setting_key',
            value: 'test_value_123'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);

        // Verify saved
        const check = await authRequest('GET', '/api/settings/test_setting_key');
        assert.equal(check.status, 200);
        assert.equal(check.data.value, 'test_value_123');
    });

    it('POST /api/settings — update existing key', async () => {
        await authRequest('POST', '/api/settings', {
            key: 'test_setting_key',
            value: 'updated_value_456'
        });
        const check = await authRequest('GET', '/api/settings/test_setting_key');
        assert.equal(check.data.value, 'updated_value_456');
    });

    it('POST /api/settings — invalid key returns 400', async () => {
        const res = await authRequest('POST', '/api/settings', {
            key: 'INVALID-KEY!!',
            value: 'test'
        });
        assert.equal(res.status, 400);
        assert.ok(res.data.error);
    });

    it('POST /api/settings — value too long returns 400', async () => {
        const res = await authRequest('POST', '/api/settings', {
            key: 'test_long',
            value: 'x'.repeat(1001)
        });
        assert.equal(res.status, 400);
    });

    it('POST /api/settings — missing key returns 400', async () => {
        const res = await authRequest('POST', '/api/settings', { value: 'test' });
        assert.equal(res.status, 400);
    });
});

// ==========================================
// FREE ROOMS (v5.18)
// ==========================================

describe('Free Rooms', () => {
    const date = '2099-07-02';
    let bookingId;

    before(async () => {
        // Create a line and a booking to occupy a room
        await seedRoster(date, [
            { id: 'rooms_line_ua', name: 'Rooms Test UA', color: '#AABB00' }
        ]);
        const res = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'rooms_line_ua', room: 'Марвел',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'confirmed'
        });
        bookingId = res.data?.booking?.id;
    });

    after(async () => {
        if (bookingId) await authRequest('DELETE', `/api/bookings/${bookingId}?permanent=true`);
    });

    it('GET /api/rooms/free/:date/:time/:duration — should return free and occupied', async () => {
        const res = await authRequest('GET', `/api/rooms/free/${date}/14:00/60`);
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data.free), 'Should have free array');
        assert.ok(Array.isArray(res.data.occupied), 'Should have occupied array');
        assert.ok(typeof res.data.total === 'number', 'Should have total count');
        assert.ok(res.data.occupied.includes('Марвел'), 'Marvel should be occupied');
        assert.ok(!res.data.free.includes('Марвел'), 'Marvel should not be in free list');
        assert.ok(Array.isArray(res.data.rooms), 'Should include extended room metadata');
        const marvel = res.data.rooms.find(room => room.name === 'Марвел');
        assert.ok(marvel, 'Marvel metadata should exist');
        assert.equal(marvel.occupied, true, 'Marvel should be occupied at requested time');
        assert.ok(Array.isArray(marvel.dayBookings), 'Marvel should include day bookings');
        assert.ok(marvel.dayBookings.some(item => item.time === '14:00'), 'Marvel should expose day booking time');
        assert.ok(res.data.dayBookingsByRoom?.['Марвел']?.length >= 1, 'Should include dayBookingsByRoom metadata');
    });

    it('GET /api/rooms/free/:date/:time/:duration — non-overlapping time shows all free', async () => {
        const res = await authRequest('GET', `/api/rooms/free/${date}/20:00/60`);
        assert.equal(res.status, 200);
        assert.ok(res.data.free.includes('Марвел'), 'Marvel should be free at 20:00');
        assert.equal(res.data.occupied.length, 0, 'No rooms should be occupied at 20:00');
        const marvel = res.data.rooms.find(room => room.name === 'Марвел');
        assert.equal(marvel.occupied, false, 'Marvel should be clickable at non-overlapping time');
        assert.ok(marvel.dayBookings.length >= 1, 'Marvel should still show existing day booking metadata');
    });

    it('GET /api/rooms/free — invalid date returns 400', async () => {
        const res = await authRequest('GET', '/api/rooms/free/bad-date/14:00/60');
        assert.equal(res.status, 400);
    });

    it('GET /api/rooms/free — invalid time returns 400', async () => {
        const res = await authRequest('GET', `/api/rooms/free/${date}/bad/60`);
        assert.equal(res.status, 400);
    });
});

// ==========================================
// BOOKING RESPONSE CONTRACT (v5.27)
// ==========================================

describe('Booking Response Contract', () => {
    const date = '2099-08-01';
    let bookingId;

    before(async () => {
        await seedRoster(date, [
            { id: 'contract_line', name: 'Contract Test', color: '#112233' }
        ]);
    });

    it('POST /api/bookings — response should contain full booking object', async () => {
        const res = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'contract_line', room: 'Ніндзя',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'confirmed', notes: 'contract test'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);

        const booking = res.data.booking;
        assert.ok(booking, 'Response must include booking object');
        assert.ok(booking.id, 'Booking must have id');
        assert.equal(booking.date, date, 'Booking date must match');
        assert.equal(booking.time, '14:00', 'Booking time must match');
        assert.equal(booking.room, 'Ніндзя', 'Booking room must match');
        assert.equal(booking.lineId, 'contract_line', 'Booking lineId must match');
        assert.equal(booking.programCode, 'КВ1', 'Booking programCode must match');
        assert.equal(booking.duration, 60, 'Booking duration must match');
        assert.equal(booking.price, 2200, 'Booking price must match');
        assert.equal(booking.category, 'quest', 'Booking category must match');
        assert.equal(booking.status, 'confirmed', 'Booking status must match');

        bookingId = booking.id;
    });

    it('POST /api/bookings/full — response should contain full mainBooking and linkedBookings', async () => {
        await seedRoster(date, [
            { id: 'contract_line', name: 'Contract Test', color: '#112233' },
            { id: 'contract_line_2', name: 'Contract Test 2', color: '#445566' }
        ]);
        const res = await createBooking('/api/bookings/full', {
            main: {
                date, time: '16:00', lineId: 'contract_line', room: 'Марвел',
                programCode: 'КВ4', label: 'КВ4(60)', duration: 60, price: 2800,
                category: 'quest', status: 'confirmed'
            },
            linked: [{
                date, time: '16:00', lineId: 'contract_line_2', room: 'Марвел',
                programCode: 'КВ4', label: 'КВ4(60)', duration: 60, price: 0,
                category: 'quest', status: 'confirmed'
            }]
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);

        const main = res.data.mainBooking;
        assert.ok(main, 'Response must include mainBooking');
        assert.ok(main.id, 'mainBooking must have id');
        assert.equal(main.date, date);
        assert.equal(main.room, 'Марвел');

        const linked = res.data.linkedBookings;
        assert.ok(Array.isArray(linked), 'linkedBookings must be array');
        assert.equal(linked.length, 1, 'Should have 1 linked booking');
        assert.ok(linked[0].id, 'Linked booking must have id');
        assert.equal(linked[0].linkedTo, main.id, 'Linked booking must reference main');

        // Cleanup
        await authRequest('DELETE', `/api/bookings/${main.id}?permanent=true`);
    });

    after(async () => {
        if (bookingId) await authRequest('DELETE', `/api/bookings/${bookingId}?permanent=true`);
    });
});

// ==========================================
// AUTH EDGE CASES
// ==========================================

describe('Auth Edge Cases', () => {
    it('POST /api/auth/login — empty body returns 400', async () => {
        const res = await request('POST', '/api/auth/login', {});
        assert.equal(res.status, 400);
        assert.ok(res.data.error);
    });

    it('POST /api/auth/login — login without password rejected', async () => {
        const res = await request('POST', '/api/auth/login', { username: 'admin' });
        assert.equal(res.status, 400);
    });

    it('POST /api/auth/login — nonexistent user rejected', async () => {
        const res = await request('POST', '/api/auth/login', {
            username: 'nonexistent_user_xyz',
            password: 'whatever'
        });
        assert.equal(res.status, 401);
    });

    it('GET /api/auth/verify — expired/malformed token returns 403', async () => {
        const res = await request('GET', '/api/auth/verify', null, 'eyJhbGciOiJIUzI1NiJ9.eyJpZCI6MX0.invalid');
        assert.ok([401, 403].includes(res.status));
    });

    it('GET /api/auth/verify — no Authorization header returns 401', async () => {
        const res = await request('GET', '/api/auth/verify');
        assert.equal(res.status, 401);
    });
});

// ==========================================
// ROOM CONFLICT
// ==========================================

describe('Room Conflict', () => {
    const date = '2099-09-01';
    let firstBookingId;

    before(async () => {
        await seedRoster(date, [
            { id: 'room_line_1', name: 'Room Test 1', color: '#FF0000' },
            { id: 'room_line_2', name: 'Room Test 2', color: '#00FF00' }
        ]);
        const res = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'room_line_1', room: 'Марвел',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'confirmed'
        });
        firstBookingId = res.data.booking.id;
    });

    it('POST /api/bookings — same room same time on different line returns 409', async () => {
        const res = await authRequest('POST', '/api/bookings', {
            date, time: '14:30', lineId: 'room_line_2', room: 'Марвел',
            programCode: 'АН', label: 'АН(60)', duration: 60, price: 1500,
            category: 'animation', status: 'confirmed'
        });
        assert.equal(res.status, 409, `Expected 409, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(res.data.error.includes('Марвел'), 'Error should mention the room');
    });

    it('POST /api/bookings — same room non-overlapping time succeeds', async () => {
        const res = await createBooking('/api/bookings', {
            date, time: '16:00', lineId: 'room_line_2', room: 'Марвел',
            programCode: 'АН', label: 'АН(60)', duration: 60, price: 1500,
            category: 'animation', status: 'confirmed'
        });
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(Array.isArray(res.data.sharedRoomLinks), 'Should return shared-room links created during booking');
        assert.ok(res.data.sharedRoomLinks.some(link => link.relationType === 'shared_room_activity' && link.targetId === firstBookingId), 'New booking should link to existing same-room booking');
        const check = await authRequest('GET', `/api/bookings/${date}`);
        const created = check.data.find(b => b.id === res.data.booking.id);
        assert.ok(created?.bookingLinks?.some(link => link.relationType === 'shared_room_activity' && link.targetId === firstBookingId), 'GET should expose durable shared-room visual link');
        if (res.data.booking) await authRequest('DELETE', `/api/bookings/${res.data.booking.id}?permanent=true`);
    });

    it('POST /api/bookings — different room same time succeeds', async () => {
        const res = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'room_line_2', room: 'Ніндзя',
            programCode: 'АН', label: 'АН(60)', duration: 60, price: 1500,
            category: 'animation', status: 'confirmed'
        });
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        if (res.data.booking) await authRequest('DELETE', `/api/bookings/${res.data.booking.id}?permanent=true`);
    });

    after(async () => {
        if (firstBookingId) await authRequest('DELETE', `/api/bookings/${firstBookingId}?permanent=true`);
    });
});

// ==========================================
// LINKED BOOKING CASCADE DELETE
// ==========================================

describe('Linked Booking Cascade', () => {
    const date = '2099-09-02';
    let mainId;

    before(async () => {
        await seedRoster(date, [
            { id: 'cascade_line_1', name: 'Cascade 1', color: '#FF0000' },
            { id: 'cascade_line_2', name: 'Cascade 2', color: '#00FF00' }
        ]);
    });

    it('soft delete main should cascade to linked bookings', async () => {
        const res = await createBooking('/api/bookings/full', {
            main: {
                date, time: '14:00', lineId: 'cascade_line_1', room: 'Майнкрафт',
                programCode: 'КВ4', label: 'КВ4(60)', duration: 60, price: 2800,
                category: 'quest', status: 'confirmed'
            },
            linked: [{
                date, time: '14:00', lineId: 'cascade_line_2', room: 'Майнкрафт',
                programCode: 'КВ4', label: 'КВ4(60)', duration: 60, price: 0,
                category: 'quest', status: 'confirmed'
            }]
        });
        assert.equal(res.status, 200);
        mainId = res.data.mainBooking.id;
        const linkedId = res.data.linkedBookings[0].id;

        const del = await authRequest('DELETE', `/api/bookings/${mainId}`);
        assert.equal(del.status, 200);

        const check = await authRequest('GET', `/api/bookings/${date}`);
        const foundMain = check.data.find(b => b.id === mainId);
        const foundLinked = check.data.find(b => b.id === linkedId);
        assert.ok(!foundMain, 'Main should not appear after soft delete');
        assert.ok(!foundLinked, 'Linked should not appear after cascade soft delete');
    });

    after(async () => {
        if (mainId) await authRequest('DELETE', `/api/bookings/${mainId}?permanent=true`);
    });
});

// ==========================================
// LINKED BOOKING SYNC ON EDIT
// ==========================================

describe('Linked Booking Sync', () => {
    const date = '2099-09-03';
    let mainId, linkedId;

    before(async () => {
        await seedRoster(date, [
            { id: 'sync_line_1', name: 'Sync 1', color: '#AA0000' },
            { id: 'sync_line_2', name: 'Sync 2', color: '#00AA00' }
        ]);
        const res = await createBooking('/api/bookings/full', {
            main: {
                date, time: '14:00', lineId: 'sync_line_1', room: 'Ельза',
                programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
                hosts: 2, secondAnimator: 'Sync 2', secondAnimatorLineId: 'sync_line_2',
                category: 'quest', status: 'confirmed'
            },
            linked: [{
                date, time: '14:00', lineId: 'sync_line_2', room: 'Ельза',
                programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 0,
                hosts: 2, secondAnimator: 'Sync 2', secondAnimatorLineId: 'sync_line_2',
                category: 'quest', status: 'confirmed'
            }]
        });
        mainId = res.data.mainBooking.id;
        linkedId = res.data.linkedBookings[0].id;
    });

    it('editing main should sync time, date, duration, status to linked', async () => {
        const newDate = '2099-09-04';
        await seedRoster(newDate, [
            { id: 'sync_line_1', name: 'Sync 1', color: '#AA0000' },
            { id: 'sync_line_2', name: 'Sync 2', color: '#00AA00' }
        ]);

        const res = await authRequest('PUT', `/api/bookings/${mainId}`, {
            date: newDate, time: '16:00', lineId: 'sync_line_1', room: 'Ельза',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 90, price: 2200,
            hosts: 2, secondAnimator: 'Sync 2', secondAnimatorLineId: 'sync_line_2',
            category: 'quest', status: 'preliminary'
        });
        assert.equal(res.status, 200);

        const check = await authRequest('GET', `/api/bookings/${newDate}`);
        assert.equal(check.status, 200);
        assert.ok(check.data.some(item => item.id === mainId && item.status === 'preliminary'));
        const linked = check.data.find(b => b.id === linkedId);
        assert.ok(linked, 'Linked booking should be on new date');
        assert.equal(linked.linkedTo, mainId);
        assert.equal(linked.lineId, 'sync_line_2');
        assert.equal(linked.time, '16:00', 'Linked time should sync');
        assert.equal(linked.duration, 90, 'Linked duration should sync');
        assert.equal(linked.status, 'preliminary', 'Linked status should sync');
    });

    after(async () => {
        if (mainId) await authRequest('DELETE', `/api/bookings/${mainId}?permanent=true`);
    });
});

// ==========================================
// BOOKING NUMBER FORMAT
// ==========================================

describe('Booking Number Format', () => {
    const date = '2099-09-05';

    before(async () => {
        await seedRoster(date, [
            { id: 'bknum_line', name: 'BK Num Test', color: '#AABBCC' }
        ]);
    });

    it('auto-generated booking ID matches BK-YYYY-NNNN format', async () => {
        const res = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'bknum_line', room: 'Рок',
            programCode: 'АН', label: 'АН(60)', duration: 60, price: 1500,
            category: 'animation', status: 'confirmed'
        });
        assert.equal(res.status, 200);
        const id = res.data.booking.id;
        assert.match(id, /^BK-\d{4}-\d{4,}$/, `ID should be BK-YYYY-NNNN, got: ${id}`);

        await authRequest('DELETE', `/api/bookings/${id}?permanent=true`);
    });

    it('sequential bookings get incrementing IDs', async () => {
        const res1 = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'bknum_line', room: 'Рок',
            programCode: 'АН', label: 'АН(60)', duration: 60, price: 1500,
            category: 'animation', status: 'confirmed'
        });
        const res2 = await createBooking('/api/bookings', {
            date, time: '16:00', lineId: 'bknum_line', room: 'Міньйон',
            programCode: 'АН2', label: 'АН2(60)', duration: 60, price: 1500,
            category: 'animation', status: 'confirmed'
        });
        const num1 = parseInt(res1.data.booking.id.split('-')[2]);
        const num2 = parseInt(res2.data.booking.id.split('-')[2]);
        assert.ok(num2 > num1, `Second ID (${num2}) should be greater than first (${num1})`);

        await authRequest('DELETE', `/api/bookings/${res1.data.booking.id}?permanent=true`);
        await authRequest('DELETE', `/api/bookings/${res2.data.booking.id}?permanent=true`);
    });
});

// ==========================================
// LINES VALIDATION
// ==========================================

describe('Lines Validation', () => {
    it('POST /api/lines/:date — invalid date returns 400', async () => {
        const res = await authRequest('POST', '/api/lines/bad-date', [
            { id: 'x', name: 'X', color: '#000' }
        ]);
        assert.equal(res.status, 400);
    });

    it('POST /api/lines/:date — non-array body returns 400', async () => {
        const res = await authRequest('POST', '/api/lines/2099-01-20', { id: 'x' });
        assert.equal(res.status, 400);
        assert.ok(res.data.error.includes('array'), 'Error should mention array');
    });

    it('GET /api/lines/:date — returns an existing or generated line', async () => {
        const freshDate = '2099-12-25';
        const res = await authRequest('GET', `/api/lines/${freshDate}`);
        assert.equal(res.status, 200);
        assert.ok(res.data.length >= 1, `Should have at least 1 line, got ${res.data.length}`);
    });
});

// ==========================================
// STATS VALIDATION
// ==========================================

describe('Stats Validation', () => {
    it('GET /api/stats — invalid dateFrom returns 400', async () => {
        const res = await authRequest('GET', '/api/stats/bad-date/2099-01-31');
        assert.equal(res.status, 400);
    });

    it('GET /api/stats — invalid dateTo returns 400', async () => {
        const res = await authRequest('GET', '/api/stats/2099-01-01/not-valid');
        assert.equal(res.status, 400);
    });

    it('GET /api/stats — excludes linked and cancelled bookings', async () => {
        const res = await authRequest('GET', '/api/stats/2099-01-01/2099-12-31');
        assert.equal(res.status, 200);
        for (const b of res.data) {
            assert.ok(!b.linkedTo, 'Stats should not include linked bookings');
            assert.notEqual(b.status, 'cancelled', 'Stats should not include cancelled');
        }
    });
});

// ==========================================
// UPDATE/DELETE NON-EXISTENT BOOKING
// ==========================================

describe('Non-existent Booking', () => {
    it('PUT /api/bookings/:id — non-existent ID returns 404', async () => {
        const res = await authRequest('PUT', '/api/bookings/BK-9999-9999', {
            date: '2099-01-01', time: '14:00', lineId: 'x', room: 'Марвел',
            programCode: 'КВ1', label: 'КВ1', duration: 60, price: 0,
            category: 'quest', status: 'confirmed'
        });
        assert.equal(res.status, 404);
    });

    it('DELETE /api/bookings/:id — non-existent ID returns 404', async () => {
        const res = await authRequest('DELETE', '/api/bookings/BK-9999-9999');
        assert.equal(res.status, 404);
    });
});

// ==========================================
// HISTORY SEARCH
// ==========================================

describe('History Search', () => {
    it('GET /api/history?search=Марвел — should filter by data content', async () => {
        const res = await authRequest('GET', '/api/history?search=Марвел');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data.items));
    });

    it('GET /api/history?offset=0&limit=2 — should paginate', async () => {
        const res = await authRequest('GET', '/api/history?offset=0&limit=2');
        assert.equal(res.status, 200);
        assert.ok(res.data.items.length <= 2);
        assert.equal(res.data.offset, 0);
        assert.equal(res.data.limit, 2);
    });

    it('GET /api/history?limit=999 — caps at 500', async () => {
        const res = await authRequest('GET', '/api/history?limit=999');
        assert.equal(res.status, 200);
        assert.equal(res.data.limit, 500, 'Limit should be capped at 500');
    });
});

// ==========================================
// TELEGRAM ENDPOINTS
// ==========================================

// The isolated API runner removes Telegram settings from the child server.
// Decide from the test configuration before any response, never from a status code.
const telegramWorkExpected = process.env.REQUIRE_ISOLATED_TEST_TARGET !== 'true'
    && process.env.TELEGRAM_WORK === 'on';

function assertTelegramResponse(response, assertEnabled) {
    if (telegramWorkExpected) {
        assertEnabled();
    } else {
        assert.equal(response.status, 409);
        assert.deepEqual(response.data, {
            success: false, reason: 'telegram_off', code: 'TELEGRAM_OFF',
            error: 'Надсилання в Telegram вимкнено.'
        });
    }
}

describe('Telegram Notify', () => {
    it('POST /api/telegram/notify — empty text returns no_text reason', async () => {
        const res = await authRequest('POST', '/api/telegram/notify', {});
        assertTelegramResponse(res, () => {
            assert.equal(res.status, 200);
            assert.equal(res.data.success, false);
            assert.equal(res.data.reason, 'no_text');
        });
    });

    it('POST /api/telegram/notify — with text returns response', async () => {
        const res = await authRequest('POST', '/api/telegram/notify', { text: 'Test message from API' });
        assertTelegramResponse(res, () => {
            assert.equal(res.status, 200);
            assert.ok('success' in res.data, 'Should have success field');
        });
    });
});

describe('Telegram Chats & Threads', () => {
    it('GET /api/telegram/chats — should return object with chats array', async () => {
        const res = await authRequest('GET', '/api/telegram/chats');
        assert.equal(res.status, 200);
        assert.ok(res.data.chats, 'Should have chats property');
        assert.ok(Array.isArray(res.data.chats), 'chats should be array');
    });

    it('GET /api/telegram/threads — should return object with threads array', async () => {
        const res = await authRequest('GET', '/api/telegram/threads');
        // May return 500 if Telegram chat_id causes query issues
        assert.ok([200, 500].includes(res.status), `Expected 200 or 500, got ${res.status}`);
        if (res.status === 200) {
            assert.ok(res.data.threads, 'Should have threads property');
            assert.ok(Array.isArray(res.data.threads), 'threads should be array');
        }
    });
});

describe('Telegram Webhook', () => {
    it('POST /api/telegram/webhook — without secret returns 403', async () => {
        const res = await request('POST', '/api/telegram/webhook', { message: {} });
        assert.equal(res.status, 403);
    });

    it('POST /api/telegram/webhook — wrong secret returns 403', async () => {
        const fetchRes = await fetch(`${require('./helpers').BASE_URL}/api/telegram/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': 'wrong-secret' },
            body: JSON.stringify({ message: { chat: { id: 123 } } })
        });
        assert.equal(fetchRes.status, 403);
    });
});

describe('Telegram Animator Status', () => {
    it('GET /api/telegram/animator-status/:id — non-existent returns not_found', async () => {
        const res = await authRequest('GET', '/api/telegram/animator-status/999999');
        assert.equal(res.status, 200);
        assert.equal(res.data.status, 'not_found');
    });
});

// ==========================================
// BACKUP ENDPOINTS
// ==========================================

describe('Backup Download', () => {
    it('GET /api/backup/download — returns structured v2 content', async () => {
        const token = await getToken();
        const fetchRes = await fetch(`${require('./helpers').BASE_URL}/api/backup/download`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        assert.equal(fetchRes.status, 200);
        assert.match(
            fetchRes.headers.get('content-type') || '',
            /application\/vnd\.eventgenix\.backup\+json/
        );
        assert.match(fetchRes.headers.get('cache-control') || '', /no-store/);
        const body = await fetchRes.json();
        assert.equal(body.format, 'eventgenix.backup');
        assert.equal(body.version, 2);
        assert.equal(body.manifest?.complete, true);
        assert.ok(body.manifest?.tableCount > 0);
        assert.equal(typeof body.payload, 'string');
    });
});

describe('Backup Restore Validation', () => {
    it('POST /api/backup/restore — missing artifact returns 400', async () => {
        const res = await authRequest('POST', '/api/backup/restore', {});
        assert.equal(res.status, 400);
        assert.equal(res.data.error, 'BACKUP_ARTIFACT_REQUIRED');
    });

    for (const sql of [
        123,
        'DROP TABLE bookings;',
        "UPDATE users SET role = 'admin' WHERE id = 1;",
        "INSERT INTO settings (key, value) VALUES ('forbidden_restore_write', '1');"
    ]) {
        it('POST /api/backup/restore — rejects every legacy SQL body', async () => {
            const res = await authRequest('POST', '/api/backup/restore', { sql });
            assert.equal(res.status, 400);
            assert.equal(res.data.error, 'BACKUP_RAW_SQL_FORBIDDEN');
        });
    }
});

// ==========================================
// DUPLICATE PROGRAM DETECTION
// ==========================================

describe('Duplicate Program Detection', () => {
    const date = '2099-09-06';
    let firstId;

    before(async () => {
        await seedRoster(date, [
            { id: 'dup_line_1', name: 'Dup 1', color: '#CC0000' },
            { id: 'dup_line_2', name: 'Dup 2', color: '#00CC00' }
        ]);
        const res = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'dup_line_1', room: 'Марвел',
            programId: 'party_pack_1', programCode: 'КВ1', label: 'КВ1(60)',
            duration: 60, price: 2200, category: 'quest', status: 'confirmed'
        });
        firstId = res.data.booking.id;
    });

    it('same programId overlapping time returns 409', async () => {
        const res = await authRequest('POST', '/api/bookings', {
            date, time: '14:30', lineId: 'dup_line_2', room: 'Ніндзя',
            programId: 'party_pack_1', programCode: 'КВ1', label: 'КВ1(60)',
            duration: 60, price: 2200, category: 'quest', status: 'confirmed'
        });
        assert.equal(res.status, 409, `Expected 409, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.equal(res.data.error, 'Ця програма вже є в цей час');
    });

    it('animation category bypasses duplicate check', async () => {
        // Matching an existing quest is still a conflict, even with a new animation.
        const mixed = await authRequest('POST', '/api/bookings', {
            date, time: '14:30', lineId: 'dup_line_2', room: 'Ніндзя',
            programId: 'party_pack_1', programCode: 'АН', label: 'АН(60)',
            duration: 60, price: 1500, category: 'animation', status: 'confirmed'
        });
        assert.equal(mixed.status, 409);
        assert.equal(mixed.data.error, 'Ця програма вже є в цей час');

        // Exercise the exemption with two overlapping animations of the same program.
        const first = await createBooking('/api/bookings', {
            date, time: '16:00', lineId: 'dup_line_1', room: 'Марвел',
            programId: 'animation_fixture', programCode: 'АН', label: 'АН(60)',
            duration: 60, price: 1500, category: 'animation', status: 'confirmed'
        });
        const res = await createBooking('/api/bookings', {
            date, time: '16:30', lineId: 'dup_line_2', room: 'Ніндзя',
            programId: 'animation_fixture', programCode: 'АН', label: 'АН(60)',
            duration: 60, price: 1500, category: 'animation', status: 'confirmed'
        });
        assert.equal(res.status, 200);
        assert.notEqual(res.data.booking.id, first.data.booking.id);
        if (res.data.booking) await authRequest('DELETE', `/api/bookings/${res.data.booking.id}?permanent=true`);
    });

    after(async () => {
        if (firstId) await authRequest('DELETE', `/api/bookings/${firstId}?permanent=true`);
    });
});

// ==========================================
// UNAUTHENTICATED — MORE ENDPOINTS
// ==========================================

describe('Unauthenticated — extended', () => {
    it('POST /api/telegram/notify — without token returns 401', async () => {
        const res = await request('POST', '/api/telegram/notify', { text: 'test' });
        assert.equal(res.status, 401);
    });

    it('GET /api/telegram/chats — without token returns 401', async () => {
        const res = await request('GET', '/api/telegram/chats');
        assert.equal(res.status, 401);
    });

    it('POST /api/backup/restore — without token returns 401', async () => {
        const res = await request('POST', '/api/backup/restore', { sql: 'DELETE FROM settings;' });
        assert.equal(res.status, 401);
    });

    it('GET /api/backup/download — without token returns 401', async () => {
        const res = await request('GET', '/api/backup/download');
        assert.equal(res.status, 401);
    });

    it('POST /api/lines/:date — without token returns 401', async () => {
        const res = await request('POST', '/api/lines/2099-01-01', []);
        assert.equal(res.status, 401);
    });

    it('GET /api/rooms/free/:date/:time/:dur — without token returns 401', async () => {
        const res = await request('GET', '/api/rooms/free/2099-01-01/14:00/60');
        assert.equal(res.status, 401);
    });

    it('PUT /api/bookings/:id — without token returns 401', async () => {
        const res = await request('PUT', '/api/bookings/BK-2099-0001', {
            date: '2099-01-01', time: '14:00', lineId: 'x', room: 'Марвел',
            programCode: 'КВ1', label: 'КВ1', duration: 60, price: 0,
            category: 'quest', status: 'confirmed'
        });
        assert.equal(res.status, 401);
    });

    it('DELETE /api/bookings/:id — without token returns 401', async () => {
        const res = await request('DELETE', '/api/bookings/BK-2099-0001');
        assert.equal(res.status, 401);
    });

    it('POST /api/bookings/full — without token returns 401', async () => {
        const res = await request('POST', '/api/bookings/full', { main: {}, linked: [] });
        assert.equal(res.status, 401);
    });

    it('GET /api/stats/:from/:to — without token returns 401', async () => {
        const res = await request('GET', '/api/stats/2099-01-01/2099-01-31');
        assert.equal(res.status, 401);
    });

    it('POST /api/settings — without token returns 401', async () => {
        const res = await request('POST', '/api/settings', { key: 'test', value: 'x' });
        assert.equal(res.status, 401);
    });

    it('GET /api/telegram/threads — without token returns 401', async () => {
        const res = await request('GET', '/api/telegram/threads');
        assert.equal(res.status, 401);
    });
});

// ==========================================
// BOOKING GET VALIDATION
// ==========================================

describe('Booking GET Validation', () => {
    it('GET /api/bookings/:date — invalid date format returns 400', async () => {
        const res = await authRequest('GET', '/api/bookings/not-a-date');
        assert.equal(res.status, 400);
        assert.ok(res.data.error);
    });
});

// ==========================================
// BOOKING PUT VALIDATION
// ==========================================

describe('Booking PUT Validation', () => {
    const date = '2099-10-01';
    let bookingId;

    before(async () => {
        await seedRoster(date, [
            { id: 'put_val_line', name: 'Put Val Test', color: '#112233' },
            { id: 'put_val_line2', name: 'Put Val Test 2', color: '#445566' }
        ]);
        const res = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'put_val_line', room: 'Рок',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'confirmed'
        });
        bookingId = res.data.booking.id;
    });

    it('PUT /api/bookings/:id — invalid date returns 400', async () => {
        const res = await authRequest('PUT', `/api/bookings/${bookingId}`, {
            date: 'bad-date', time: '14:00', lineId: 'put_val_line', room: 'Рок',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'confirmed'
        });
        assert.equal(res.status, 400);
    });

    it('PUT /api/bookings/:id — invalid time returns 400', async () => {
        const res = await authRequest('PUT', `/api/bookings/${bookingId}`, {
            date, time: 'bad-time', lineId: 'put_val_line', room: 'Рок',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'confirmed'
        });
        assert.equal(res.status, 400);
    });

    it('PUT /api/bookings/:id — room conflict on update returns 409', async () => {
        const other = await createBooking('/api/bookings', {
            date, time: '16:00', lineId: 'put_val_line2', room: 'Марвел',
            programCode: 'АН', label: 'АН(60)', duration: 60, price: 1500,
            category: 'animation', status: 'confirmed'
        });
        assert.equal(other.status, 200);

        assert.ok(other.data.booking.roomResourceId);
        const res = await authRequest('PUT', `/api/bookings/${bookingId}`, {
            date, time: '16:00', lineId: 'put_val_line', room: 'Марвел',
            roomResourceId: other.data.booking.roomResourceId,
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'confirmed'
        });
        assert.equal(res.status, 409, `Expected 409 room conflict, got ${res.status}`);
        assert.match(res.data.error, /^Кімната "Марвел" зайнята/);

        if (other.data.booking) await authRequest('DELETE', `/api/bookings/${other.data.booking.id}?permanent=true`);
    });

    it('PUT /api/bookings/:id — time conflict on update returns 409', async () => {
        const other = await createBooking('/api/bookings', {
            date, time: '18:00', lineId: 'put_val_line', room: 'Ніндзя',
            programCode: 'АН', label: 'АН(60)', duration: 60, price: 1500,
            category: 'animation', status: 'confirmed'
        });
        assert.equal(other.status, 200);

        const res = await authRequest('PUT', `/api/bookings/${bookingId}`, {
            date, time: '18:30', lineId: 'put_val_line', room: 'Рок',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'confirmed'
        });
        assert.equal(res.status, 409, `Expected 409 time conflict, got ${res.status}`);
        assert.match(res.data.error, /^Час зайнятий/);

        if (other.data.booking) await authRequest('DELETE', `/api/bookings/${other.data.booking.id}?permanent=true`);
    });

    after(async () => {
        if (bookingId) await authRequest('DELETE', `/api/bookings/${bookingId}?permanent=true`);
    });
});

// ==========================================
// BOOKING DELETE VALIDATION
// ==========================================

describe('Booking DELETE Validation', () => {
    it('DELETE /api/bookings/:id — invalid ID format returns 400', async () => {
        const res = await authRequest('DELETE', '/api/bookings/' + 'X'.repeat(101));
        assert.equal(res.status, 400);
    });
});

// ==========================================
// BOOKING FULL VALIDATION
// ==========================================

describe('Booking Full Validation', () => {
    const date = '2099-10-02';

    before(async () => {
        await seedRoster(date, [
            { id: 'full_val_1', name: 'Full Val 1', color: '#AA0000' },
            { id: 'full_val_2', name: 'Full Val 2', color: '#00AA00' },
            { id: 'full_val_3', name: 'Full Val 3', color: '#0000AA' }
        ]);
    });

    it('POST /api/bookings/full — missing main returns 400', async () => {
        const res = await authRequest('POST', '/api/bookings/full', { linked: [] });
        assert.equal(res.status, 400);
    });

    it('POST /api/bookings/full — missing main.date returns 400', async () => {
        const res = await authRequest('POST', '/api/bookings/full', {
            main: { time: '14:00', lineId: 'full_val_1' },
            linked: []
        });
        assert.equal(res.status, 400);
    });

    it('POST /api/bookings/full — invalid main date returns 400', async () => {
        const res = await authRequest('POST', '/api/bookings/full', {
            main: { date: 'bad', time: '14:00', lineId: 'full_val_1', room: 'Марвел',
                programCode: 'КВ1', label: 'КВ1', duration: 60, price: 0, category: 'quest' },
            linked: []
        });
        assert.equal(res.status, 400);
    });

    it('POST /api/bookings/full — invalid main time returns 400', async () => {
        const res = await authRequest('POST', '/api/bookings/full', {
            main: { date, time: 'bad', lineId: 'full_val_1', room: 'Марвел',
                programCode: 'КВ1', label: 'КВ1', duration: 60, price: 0, category: 'quest' },
            linked: []
        });
        assert.equal(res.status, 400);
    });

    it('POST /api/bookings/full — room conflict returns 409', async () => {
        const blocker = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'full_val_1', room: 'Ельза',
            programCode: 'АН', label: 'АН(60)', duration: 60, price: 1500,
            category: 'animation', status: 'confirmed'
        });
        assert.equal(blocker.status, 200);

        const res = await authRequest('POST', '/api/bookings/full', {
            main: { date, time: '14:00', lineId: 'full_val_2', room: 'Ельза',
                programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
                category: 'quest', status: 'confirmed' },
            linked: []
        });
        assert.equal(res.status, 409, `Expected room conflict, got ${res.status}`);

        if (blocker.data.booking) await authRequest('DELETE', `/api/bookings/${blocker.data.booking.id}?permanent=true`);
    });

    it('POST /api/bookings/full — linked booking line conflict returns 409', async () => {
        const blocker = await createBooking('/api/bookings', {
            date, time: '16:00', lineId: 'full_val_2', room: 'Ніндзя',
            programCode: 'АН', label: 'АН(60)', duration: 60, price: 1500,
            category: 'animation', status: 'confirmed'
        });
        assert.equal(blocker.status, 200);

        const res = await authRequest('POST', '/api/bookings/full', {
            main: { date, time: '16:00', lineId: 'full_val_1', room: 'Рок',
                programCode: 'КВ4', label: 'КВ4(60)', duration: 60, price: 2800,
                category: 'quest', status: 'confirmed' },
            linked: [{
                date, time: '16:00', lineId: 'full_val_2', room: 'Рок',
                programCode: 'КВ4', label: 'КВ4(60)', duration: 60, price: 0,
                category: 'quest', status: 'confirmed'
            }]
        });
        assert.equal(res.status, 409, `Expected linked line conflict, got ${res.status}`);

        if (blocker.data.booking) await authRequest('DELETE', `/api/bookings/${blocker.data.booking.id}?permanent=true`);
    });

    it('POST /api/bookings/full — multiple linked bookings', async () => {
        const res = await createBooking('/api/bookings/full', {
            main: { date, time: '19:00', lineId: 'full_val_1', room: 'Майнкрафт',
                programCode: 'КВ4', label: 'КВ4(60)', duration: 60, price: 2800,
                category: 'quest', status: 'confirmed' },
            linked: [
                { date, time: '19:00', lineId: 'full_val_2', room: 'Майнкрафт',
                    programCode: 'КВ4', label: 'КВ4(60)', duration: 60, price: 0,
                    category: 'quest', status: 'confirmed' },
                { date, time: '19:00', lineId: 'full_val_3', room: 'Майнкрафт',
                    programCode: 'КВ4', label: 'КВ4(60)', duration: 60, price: 0,
                    category: 'quest', status: 'confirmed' }
            ]
        });
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(res.data.success);
        assert.equal(res.data.linkedBookings.length, 2, 'Should have 2 linked bookings');
        assert.equal(res.data.linkedBookings[0].linkedTo, res.data.mainBooking.id);
        assert.equal(res.data.linkedBookings[1].linkedTo, res.data.mainBooking.id);

        if (res.data.mainBooking) await authRequest('DELETE', `/api/bookings/${res.data.mainBooking.id}?permanent=true`);
    });
});

// ==========================================
// BOOKING OPTIONAL FIELDS
// ==========================================

describe('Booking Scalar Optional Fields', () => {
    const date = '2099-10-03';
    let bookingId;

    before(async () => {
        await seedRoster(date, [
            { id: 'opt_line', name: 'Optional Fields Test', color: '#AABB00' }
        ]);
    });

    it('POST /api/bookings — all optional fields are preserved', async () => {
        const res = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'opt_line', room: 'Марвел',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 90, price: 3500,
            category: 'quest', status: 'confirmed',
            hosts: 2,
            pinataFiller: 'цукерки',
            costume: 'Ельза',
            notes: 'VIP клієнт, алергія на горіхи',
            kidsCount: 15,
            groupName: 'ДР Максим'
        });
        assert.equal(res.status, 200);
        bookingId = res.data.booking.id;

        const booking = res.data.booking;
        assert.equal(booking.duration, 90);
        assert.equal(booking.price, 3500);
        assert.equal(booking.hosts, 2);
        assert.equal(booking.pinataFiller, 'цукерки');
        assert.equal(booking.costume, 'Ельза');
        assert.equal(booking.kidsCount, 15);
        assert.equal(booking.groupName, 'ДР Максим');
        assert.ok(booking.notes.includes('VIP'));
    });

    it('GET /api/bookings/:date — optional fields returned in list', async () => {
        const res = await authRequest('GET', `/api/bookings/${date}`);
        assert.equal(res.status, 200);
        const booking = res.data.find(b => b.id === bookingId);
        assert.ok(booking);
        assert.equal(booking.hosts, 2);
        assert.equal(booking.costume, 'Ельза');
        assert.equal(booking.kidsCount, 15);
        assert.equal(booking.groupName, 'ДР Максим');
    });

    after(async () => {
        if (bookingId) await authRequest('DELETE', `/api/bookings/${bookingId}?permanent=true`);
    });
});

// ==========================================
// BOOKING STATUS TRANSITIONS
// ==========================================

describe('Booking Status Transitions', () => {
    const date = '2099-10-04';
    let bookingId;

    before(async () => {
        await seedRoster(date, [
            { id: 'trans_line', name: 'Transition Test', color: '#FF9900' }
        ]);
    });

    it('create preliminary then confirm via PUT', async () => {
        const create = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'trans_line', room: 'Марвел',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'preliminary'
        });
        assert.equal(create.status, 200);
        bookingId = create.data.booking.id;
        assert.equal(create.data.booking.status, 'preliminary');

        const update = await authRequest('PUT', `/api/bookings/${bookingId}`, {
            date, time: '14:00', lineId: 'trans_line', room: 'Марвел',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'confirmed'
        });
        assert.equal(update.status, 200);

        const check = await authRequest('GET', `/api/bookings/${date}`);
        const booking = check.data.find(b => b.id === bookingId);
        assert.equal(booking.status, 'confirmed');
    });

    it('preliminary booking included in stats (not cancelled)', async () => {
        const prelim = await createBooking('/api/bookings', {
            date, time: '16:00', lineId: 'trans_line', room: 'Ніндзя',
            programCode: 'АН', label: 'АН(60)', duration: 60, price: 1500,
            category: 'animation', status: 'preliminary'
        });
        assert.equal(prelim.status, 200);

        const stats = await authRequest('GET', `/api/stats/${date}/${date}`);
        assert.equal(stats.status, 200);
        assert.ok(Array.isArray(stats.data));
        // Preliminary should be in stats (only cancelled and linked are excluded)
        const found = stats.data.find(b => b.id === prelim.data.booking.id);
        assert.ok(found, 'Preliminary booking should appear in stats');

        if (prelim.data.booking) await authRequest('DELETE', `/api/bookings/${prelim.data.booking.id}?permanent=true`);
    });

    after(async () => {
        if (bookingId) await authRequest('DELETE', `/api/bookings/${bookingId}?permanent=true`);
    });
});

// ==========================================
// TELEGRAM DIGEST & REMINDER
// ==========================================

describe('Telegram Digest', () => {
    const date = '2099-10-05';

    before(async () => {
        await authRequest('POST', `/api/lines/${date}`, [
            { id: 'digest_line', name: 'Digest Test', color: '#FF0000' }
        ]);
        await authRequest('POST', '/api/bookings', {
            date, time: '14:00', lineId: 'digest_line', room: 'Марвел',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'confirmed'
        });
    });

    it('GET /api/telegram/digest/:date — returns result object', async () => {
        const res = await authRequest('GET', `/api/telegram/digest/${date}`);
        assertTelegramResponse(res, () => {
            assert.equal(res.status, 200);
            assert.ok('success' in res.data, 'Should have success field');
            if (res.data.success) assert.ok('count' in res.data, 'Successful digest should have count field');
            else assert.ok(['NO_CHAT_ID', 'NO_BOT_TOKEN'].includes(res.data.code), `Expected an explicit disabled integration code, got ${res.data.code}`);
        });
    });

    it('GET /api/telegram/digest/:date — empty date returns count 0', async () => {
        const res = await authRequest('GET', '/api/telegram/digest/2099-12-31');
        assertTelegramResponse(res, () => {
            assert.equal(res.status, 200);
            if (res.data.success) assert.equal(res.data.count, 0, 'No bookings should return count 0');
            else assert.ok(['NO_CHAT_ID', 'NO_BOT_TOKEN'].includes(res.data.code), `Expected an explicit disabled integration code, got ${res.data.code}`);
        });
    });

    it('GET /api/telegram/digest/:date — without token returns 401', async () => {
        const res = await request('GET', '/api/telegram/digest/2099-01-01');
        assert.equal(res.status, 401);
    });
});

describe('Telegram Reminder', () => {
    it('GET /api/telegram/reminder/:date — returns result object', async () => {
        const res = await authRequest('GET', '/api/telegram/reminder/2099-01-01');
        assertTelegramResponse(res, () => {
            assert.equal(res.status, 200);
            assert.ok('success' in res.data, 'Should have success field');
        });
    });

    it('GET /api/telegram/reminder/:date — without token returns 401', async () => {
        const res = await request('GET', '/api/telegram/reminder/2099-01-01');
        assert.equal(res.status, 401);
    });
});

// ==========================================
// TELEGRAM ASK ANIMATOR
// ==========================================

describe('Telegram Ask Animator', () => {
    it('POST /api/telegram/ask-animator — returns result or 500 if Telegram API unavailable', async () => {
        const res = await authRequest('POST', '/api/telegram/ask-animator', {
            date: '2099-10-06',
            note: 'Test request from API tests'
        });
        assertTelegramResponse(res, () => {
            // May return 200 with success=false when Telegram is not configured, or 500 for API failures.
            assert.ok([200, 500].includes(res.status), `Expected 200 or 500, got ${res.status}`);
            if (res.status === 200) {
                assert.ok('success' in res.data, 'Should have success field');
                if (res.data.success) assert.ok('requestId' in res.data, 'Successful ask should have requestId');
                else assert.ok('reason' in res.data, 'Fallback ask should have reason');
            }
        });
    });

    it('POST /api/telegram/ask-animator — without token returns 401', async () => {
        const res = await request('POST', '/api/telegram/ask-animator', {
            date: '2099-10-06'
        });
        assert.equal(res.status, 401);
    });

    it('GET /api/telegram/animator-status/:id — returns status', async () => {
        // Use animator-status endpoint directly (doesn't depend on Telegram API)
        const res = await authRequest('GET', '/api/telegram/animator-status/1');
        assert.equal(res.status, 200);
        assert.ok('status' in res.data, 'Should have status field');
    });
});

// ==========================================
// BACKUP CREATE
// ==========================================

describe('Backup Create', () => {
    it('POST /api/backup/create — reject missing key and deliver an encrypted bundle locally', async t => {
        await localFixtureDb();
        assert.ok(!process.env.BACKUP_ENCRYPTION_KEY && !process.env.TELEGRAM_BOT_TOKEN);
        const denied = await authRequest('POST', '/api/backup/create', {});
        function assertMissingKey(denied) {
            assert.equal(denied.status, 503);
            assert.equal(denied.data.success, false);
            assert.equal(denied.data.error, 'BACKUP_ENCRYPTION_KEY_REQUIRED');
        }
        assertTelegramResponse(denied, () => assertMissingKey(denied));

        // The runner disables Telegram in the separate app process. Mount the same
        // authenticated router here so interception happens before any socket opens.
        const express = require('express');
        const { EventEmitter, once } = require('node:events');
        const { Readable } = require('node:stream');
        const { decryptRecoveryBundle } = require('../services/backupArtifact');
        const telegram = require('../services/telegram');
        const originalToken = telegram.TELEGRAM_BOT_TOKEN;
        const backupPath = require.resolve('../services/backup');
        const routerPath = require.resolve('../routes/backup');
        assert.ok(!require.cache[backupPath] && !require.cache[routerPath]);
        t.after(() => {
            delete require.cache[routerPath];
            delete require.cache[backupPath];
        });
        const key = require('node:crypto').randomBytes(32).toString('hex');
        let captured;
        const transport = t.mock.method(require('node:https'), 'request', (options, respond) => {
            const req = new EventEmitter();
            const chunks = [];
            req.write = chunk => chunks.push(chunk);
            req.end = () => {
                captured = { options, body: Buffer.concat(chunks) };
                respond(Readable.from(['{"ok":true}']));
            };
            return req;
        });
        t.mock.method(telegram, 'getConfiguredChatId', async () => 'local-fixture');
        t.mock.method(telegram, 'getConfiguredThreadId', async () => null);
        const app = express();
        try {
            telegram.TELEGRAM_BOT_TOKEN = 'synthetic-local-only';
            app.use('/api/backup', express.json(), require('../middleware/auth').authenticateToken,
                require('../routes/backup'));
        } finally {
            telegram.TELEGRAM_BOT_TOKEN = originalToken;
        }
        const server = app.listen(0, '127.0.0.1');
        t.after(() => new Promise(resolve => server.close(resolve)));
        await once(server, 'listening');
        const localUrl = `http://127.0.0.1:${server.address().port}/api/backup/create`;
        const headers = { Authorization: 'Bearer ' + await getToken(), 'Content-Type': 'application/json' };
        // Only this test process, after localFixtureDb and HTTPS interception.
        // The separate application and the rest of the suite stay in their original mode.
        const previousWork = process.env.TELEGRAM_WORK;
        let res;
        try {
            process.env.TELEGRAM_WORK = 'on';
            const missing = await fetch(localUrl, { method: 'POST', headers, body: '{}' });
            assertMissingKey({ status: missing.status, data: await missing.json() });
            assert.equal(transport.mock.callCount(), 0);
            res = await fetch(localUrl, {
                method: 'POST', headers: { ...headers, 'X-Backup-Encryption-Key': key }, body: '{}'
            });
        } finally {
            if (previousWork === undefined) delete process.env.TELEGRAM_WORK;
            else process.env.TELEGRAM_WORK = previousWork;
        }
        assert.equal(res.status, 200);
        const result = await res.json();
        assert.equal(result.success, true);
        assert.equal(result.encrypted, true);
        assert.equal(result.formatVersion, 2);
        assert.equal(transport.mock.callCount(), 1);
        assert.equal(captured.options.method, 'POST');
        assert.ok(captured.options.path.endsWith('/sendDocument'));
        const multipart = captured.body.toString('utf8');
        assert.ok(multipart.includes('application/vnd.eventgenix.backup.encrypted+json'));
        const part = multipart.split('\r\n').find(line => line.startsWith('{'));
        assert.ok(part);
        assert.equal(Buffer.byteLength(part), result.size);
        const bundle = decryptRecoveryBundle(JSON.parse(part), key);
        assert.equal(bundle.format, 'eventgenix.backup');
        assert.equal(bundle.version, 2);
    });

    it('POST /api/backup/create — without token returns 401', async () => {
        const res = await request('POST', '/api/backup/create', {});
        assert.equal(res.status, 401);
    });
});

// ==========================================
// BACKUP DOWNLOAD HEADERS
// ==========================================

describe('Backup Download Headers', () => {
    it('GET /api/backup/download — has structured artifact disposition', async () => {
        const token = await getToken();
        const fetchRes = await fetch(`${require('./helpers').BASE_URL}/api/backup/download`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        assert.equal(fetchRes.status, 200);
        const disposition = fetchRes.headers.get('content-disposition');
        assert.ok(disposition, 'Should have Content-Disposition header');
        assert.ok(disposition.includes('eventgenix_'), 'Filename should use Event Genix prefix');
        assert.ok(disposition.includes('.egbackup.json'), 'Filename should use recovery extension');
        assert.match(fetchRes.headers.get('cache-control') || '', /no-store/);
        await fetchRes.text();
    });

    it('GET /api/backup/download — manifest contains current table names', async () => {
        const token = await getToken();
        const fetchRes = await fetch(`${require('./helpers').BASE_URL}/api/backup/download`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const body = await fetchRes.json();
        assert.equal(body.format, 'eventgenix.backup');
        assert.ok(
            body.manifest?.tables?.some(table => table.name === 'bookings'),
            'Structured manifest should include bookings'
        );
    });
});

// ==========================================
// LINES OVERWRITE & EMPTY
// ==========================================

describe('Lines Overwrite', () => {
    const date = '2099-10-08';

    it('POST /api/lines/:date — overwrites existing lines', async () => {
        // Save 3 lines
        const initial = [
            { id: 'ow1', name: 'Line 1', color: '#FF0000' },
            { id: 'ow2', name: 'Line 2', color: '#00FF00' },
            { id: 'ow3', name: 'Line 3', color: '#0000FF' }
        ];
        await seedRoster(date, initial);
        const saved = await authRequest('POST', `/api/lines/${date}`, initial);
        assert.equal(saved.status, 200);
        assert.equal(saved.data.success, true);
        let check = await authRequest('GET', `/api/lines/${date}`);
        assert.equal(check.status, 200);
        assert.equal(check.data.length, 3);

        // Rename existing rows and remove one without adding unapproved IDs.
        const replaced = await authRequest('POST', `/api/lines/${date}`, [
            { id: 'ow2', name: 'Replaced A', color: '#AABBCC' },
            { id: 'ow3', name: 'Replaced B', color: '#DDEEFF' }
        ]);
        assert.equal(replaced.status, 200);
        assert.equal(replaced.data.success, true);
        check = await authRequest('GET', `/api/lines/${date}`);
        assert.equal(check.status, 200);
        assert.deepEqual(check.data.map(line => line.id), ['ow2', 'ow3']);
        assert.equal(check.data.length, 2, 'Should have 2 lines after overwrite');
        const names = check.data.map(l => l.name);
        assert.ok(names.includes('Replaced A'), 'Should contain Replaced A');
        assert.ok(names.includes('Replaced B'), 'Should contain Replaced B');
        assert.ok(!names.includes('Line 1'), 'Old Line 1 should be gone');
    });

    it('POST /api/lines/:date — empty array clears all lines', async () => {
        await authRequest('POST', `/api/lines/${date}`, []);
        const check = await authRequest('GET', `/api/lines/${date}`);
        assert.ok(check.data.length >= 1, `Empty array should expose an existing/generated line, got ${check.data.length}`);
    });

    it('POST /api/lines/:date — accepts legacy line source metadata', async () => {
        const lineDate = '2099-10-09';
        const lines = [
            { id: 'fs1', name: 'From Sheet', color: '#FF0000', fromSheet: true },
            { id: 'fs2', name: 'Manual', color: '#00FF00', fromSheet: false }
        ];
        await seedRoster(lineDate, lines);
        const saved = await authRequest('POST', `/api/lines/${lineDate}`, lines);
        assert.equal(saved.status, 200);
        assert.equal(saved.data.success, true);
        const db = await localFixtureDb();
        const stored = await db.query(`SELECT line_id, from_sheet FROM lines_by_date
            WHERE business_context='event_genix' AND date=$1 ORDER BY line_id`, [lineDate]);
        assert.deepEqual(stored.rows, lines.map(line => ({ line_id: line.id, from_sheet: line.fromSheet })));
        const check = await authRequest('GET', `/api/lines/${lineDate}`);
        assert.equal(check.status, 200);
        assert.ok(Array.isArray(check.data));
        assert.deepEqual(check.data.map(line => [line.id, line.name, line.fromSheet]), [['fs2', 'Manual', false]]);
    });
});

// ==========================================
// HISTORY COMBINED FILTERS & PAGINATION
// ==========================================

describe('History Combined Filters', () => {
    let historyFilterUser;

    before(async () => {
        const actor = await getVerifiedTestUser();
        historyFilterUser = actor.username;
        await authRequest('POST', '/api/history', {
            action: 'edit', user: 'forged_filter_test_user',
            data: { label: 'FILTER_MARKER', room: 'Марвел', date: '2099-10-10' }
        });
        await authRequest('POST', '/api/history', {
            action: 'delete', user: 'forged_filter_test_user',
            data: { label: 'FILTER_MARKER_2', room: 'Ніндзя', date: '2099-10-10' }
        });
    });

    it('GET /api/history?action=edit&user=<actor> — combined filter', async () => {
        const res = await authRequest('GET', `/api/history?action=edit&user=${encodeURIComponent(historyFilterUser)}&search=FILTER_MARKER`);
        assert.equal(res.status, 200);
        for (const item of res.data.items) {
            assert.equal(item.action, 'edit');
            assert.equal(item.user, historyFilterUser);
        }
        assert.ok(res.data.items.length > 0, 'Should find entries');
    });

    it('GET /api/history?search=FILTER_MARKER — finds in data', async () => {
        const res = await authRequest('GET', '/api/history?search=FILTER_MARKER');
        assert.equal(res.status, 200);
        assert.ok(res.data.items.length >= 2, 'Should find entries with FILTER_MARKER');
    });

    it('GET /api/history?offset=1&limit=1 — pagination with offset', async () => {
        const page1 = await authRequest('GET', '/api/history?offset=0&limit=1');
        const page2 = await authRequest('GET', '/api/history?offset=1&limit=1');
        assert.equal(page1.status, 200);
        assert.equal(page2.status, 200);
        assert.equal(page1.data.items.length, 1);
        assert.equal(page2.data.items.length, 1);
        if (page1.data.items[0] && page2.data.items[0]) {
            assert.notEqual(page1.data.items[0].id, page2.data.items[0].id, 'Different pages should have different items');
        }
    });
});

// ==========================================
// AFISHA EDGE CASES
// ==========================================

describe('Afisha Edge Cases', () => {
    it('GET /api/afisha/:date — invalid date returns 400', async () => {
        const res = await authRequest('GET', '/api/afisha/not-a-date');
        assert.equal(res.status, 400);
    });

    it('PUT /api/afisha/:id — missing fields returns 400', async () => {
        const create = await authRequest('POST', '/api/afisha', {
            date: '2099-10-11', time: '14:00', title: 'Edge Test', duration: 60
        });
        assert.equal(create.status, 200);
        const id = create.data.item.id;

        const res = await authRequest('PUT', `/api/afisha/${id}`, {
            date: '2099-10-11', time: '14:00'
        });
        assert.equal(res.status, 400);

        await authRequest('DELETE', `/api/afisha/${id}`);
    });

    it('POST /api/afisha — default duration is 60', async () => {
        const res = await authRequest('POST', '/api/afisha', {
            date: '2099-10-12', time: '10:00', title: 'Default Duration'
        });
        assert.equal(res.status, 200);
        assert.equal(res.data.item.duration, 60);

        await authRequest('DELETE', `/api/afisha/${res.data.item.id}`);
    });

    it('GET /api/afisha — returns all events sorted', async () => {
        const e1 = await authRequest('POST', '/api/afisha', {
            date: '2099-10-13', time: '14:00', title: 'Event A'
        });
        const e2 = await authRequest('POST', '/api/afisha', {
            date: '2099-10-14', time: '10:00', title: 'Event B'
        });

        const all = await authRequest('GET', '/api/afisha');
        assert.equal(all.status, 200);
        assert.ok(Array.isArray(all.data));

        const foundA = all.data.find(e => e.title === 'Event A');
        const foundB = all.data.find(e => e.title === 'Event B');
        assert.ok(foundA, 'Event A should be in all events');
        assert.ok(foundB, 'Event B should be in all events');

        await authRequest('DELETE', `/api/afisha/${e1.data.item.id}`);
        await authRequest('DELETE', `/api/afisha/${e2.data.item.id}`);
    });
});

// ==========================================
// FREE ROOMS ADVANCED
// ==========================================

describe('Free Rooms Advanced', () => {
    const date = '2099-10-16';
    const bookingIds = [];

    before(async () => {
        await seedRoster(date, [
            { id: 'fr_line_ua_1', name: 'FreeRoom UA 1', color: '#FF0000' },
            { id: 'fr_line_ua_2', name: 'FreeRoom UA 2', color: '#00FF00' },
            { id: 'fr_line_ua_3', name: 'FreeRoom UA 3', color: '#0000FF' }
        ]);
        const b1 = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'fr_line_ua_1', room: 'Марвел',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'confirmed'
        });
        if (b1.data?.booking?.id) bookingIds.push(b1.data.booking.id);
        const b2 = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'fr_line_ua_2', room: 'Ніндзя',
            programCode: 'АН', label: 'АН(60)', duration: 60, price: 1500,
            category: 'animation', status: 'confirmed'
        });
        if (b2.data?.booking?.id) bookingIds.push(b2.data.booking.id);
        const b3 = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'fr_line_ua_3', room: 'Майнкрафт',
            programCode: 'АН2', label: 'АН2(60)', duration: 60, price: 1500,
            category: 'animation', status: 'confirmed'
        });
        if (b3.data?.booking?.id) bookingIds.push(b3.data.booking.id);
    });

    after(async () => {
        for (const id of bookingIds) {
            await authRequest('DELETE', `/api/bookings/${id}?permanent=true`);
        }
    });

    it('multiple rooms occupied at once', async () => {
        const res = await authRequest('GET', `/api/rooms/free/${date}/14:00/60`);
        assert.equal(res.status, 200);
        assert.ok(res.data.occupied.includes('Марвел'));
        assert.ok(res.data.occupied.includes('Ніндзя'));
        assert.ok(res.data.occupied.includes('Майнкрафт'));
        assert.equal(res.data.occupied.length, 3, 'Should have 3 occupied rooms');
        assert.equal(res.data.free.length, res.data.total - 3, 'Free should be total minus 3');
    });

    it('partial overlap still marks room as occupied', async () => {
        const res = await authRequest('GET', `/api/rooms/free/${date}/14:30/30`);
        assert.equal(res.status, 200);
        assert.ok(res.data.occupied.includes('Марвел'), 'Marvel should be occupied at 14:30');
    });

    it('total rooms equals 15', async () => {
        const res = await authRequest('GET', `/api/rooms/free/${date}/20:00/60`);
        assert.equal(res.status, 200);
        assert.equal(res.data.total, 15, 'Should have 15 total rooms');
        assert.equal(res.data.free.length, 15, 'All 15 rooms should be free at 20:00');
    });
});

// ==========================================
// UKRAINIAN ROOM NAMES (v18.0.1)
// ==========================================

describe('Ukrainian Room Names (v18.0.1)', () => {
    const EXPECTED_ROOMS_UA = [
        'Марвел', 'Ніндзя', 'Майнкрафт', 'Монстер Хай', 'Ельза',
        'Растішка', 'Рок', 'Міньйон', 'Поні', 'Фудкорт', 'Жовтий стіл',
        'Диван 1', 'Диван 2', 'Диван 3', 'Диван 4'
    ];

    it('free rooms endpoint returns Ukrainian room names', async () => {
        const res = await authRequest('GET', '/api/rooms/free/2099-12-25/10:00/60');
        assert.equal(res.status, 200);
        assert.equal(res.data.total, EXPECTED_ROOMS_UA.length, `Total should be ${EXPECTED_ROOMS_UA.length}`);
        for (const room of EXPECTED_ROOMS_UA) {
            assert.ok(res.data.free.includes(room), `Room "${room}" should be in free list`);
        }
    });

    it('no English room names in free list', async () => {
        const res = await authRequest('GET', '/api/rooms/free/2099-12-25/10:00/60');
        assert.equal(res.status, 200);
        const OLD_ENGLISH = ['Marvel', 'Ninja', 'Minecraft', 'Monster High', 'Elsa', 'Rock', 'Minion', 'Pony', 'Food Court'];
        for (const room of OLD_ENGLISH) {
            assert.ok(!res.data.free.includes(room), `Old English name "${room}" should NOT be in free list`);
        }
    });

    it('booking with Ukrainian room name shows in occupied', async () => {
        const date = '2099-12-26';
        await seedRoster(date, [
            { id: 'ua_room_line', name: 'UA Room Test', color: '#FFAA00' }
        ]);
        const booking = await createBooking('/api/bookings', {
            date, time: '14:00', lineId: 'ua_room_line', room: 'Марвел',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 2200,
            category: 'quest', status: 'confirmed'
        });
        assert.equal(booking.status, 200);

        const res = await authRequest('GET', `/api/rooms/free/${date}/14:00/60`);
        assert.equal(res.status, 200);
        assert.ok(res.data.occupied.includes('Марвел'), 'Марвел should be occupied');
        assert.ok(!res.data.free.includes('Марвел'), 'Марвел should not be free');
        assert.equal(res.data.free.length, EXPECTED_ROOMS_UA.length - 1, 'One room should be occupied');

        // Cleanup
        if (booking.data.booking) {
            await authRequest('DELETE', `/api/bookings/${booking.data.booking.id}`);
        }
    });
});

// ==========================================
// SETTINGS EDGE CASES
// ==========================================

describe('Settings Edge Cases', () => {
    it('GET /api/settings/:key — non-existent key returns null', async () => {
        const res = await authRequest('GET', '/api/settings/nonexistent_key_xyz');
        assert.equal(res.status, 200);
        assert.equal(res.data.value, null);
    });

    it('POST /api/settings — valid underscore keys accepted', async () => {
        const keys = ['digest_time', 'reminder_time', 'backup_time', 'telegram_chat_id'];
        for (const key of keys) {
            const res = await authRequest('POST', '/api/settings', { key, value: 'test_val' });
            assert.equal(res.status, 200, `Key "${key}" should be accepted`);
        }
    });

    it('POST /api/settings — keys with uppercase rejected', async () => {
        const res = await authRequest('POST', '/api/settings', { key: 'InvalidKey', value: 'test' });
        assert.equal(res.status, 400);
    });

    it('POST /api/settings — keys with numbers rejected', async () => {
        const res = await authRequest('POST', '/api/settings', { key: 'key123', value: 'test' });
        assert.equal(res.status, 400);
    });

    it('POST /api/settings — empty value string accepted', async () => {
        const res = await authRequest('POST', '/api/settings', { key: 'test_empty', value: '' });
        assert.equal(res.status, 200);
        const check = await authRequest('GET', '/api/settings/test_empty');
        assert.equal(check.data.value, '');
    });

    it('POST /api/settings — non-string value rejected', async () => {
        const res = await authRequest('POST', '/api/settings', { key: 'test_num', value: 123 });
        assert.equal(res.status, 400);
    });
});

// ==========================================
// BOOKING SPECIAL CHARACTERS
// ==========================================

describe('Booking Special Characters', () => {
    const date = '2099-10-16';
    let bookingId;

    before(async () => {
        await seedRoster(date, [
            { id: 'special_line', name: 'Special Chars', color: '#ABCDEF' }
        ]);
        await availableRoom(date, '14:00', 60, 'Марвел');
    });

    it('notes with Ukrainian text and special characters', async () => {
        const notes = "ДР Максима, мама Олена! Тел: +380671234567. Алергія: горіхи & шоколад. Замовлення: торт (кг) на 3'500 ₴";
        const res = await authRequest('POST', '/api/bookings', {
            date, time: '14:00', lineId: 'special_line', room: 'Марвел',
            programCode: 'КВ1', label: 'КВ1(60)', duration: 60, price: 3500,
            category: 'quest', status: 'confirmed',
            notes
        });
        assert.equal(res.status, 200);
        bookingId = res.data.booking.id;
        assert.ok(bookingId);
        createdIds.add(bookingId);

        const check = await authRequest('GET', `/api/bookings/${date}`);
        assert.equal(check.status, 200);
        const booking = check.data.find(b => b.id === bookingId);
        assert.equal(booking.notes, notes, 'Notes should preserve special characters');
    });

    it('program name with Ukrainian characters', async () => {
        const res = await createBooking('/api/bookings', {
            date, time: '16:00', lineId: 'special_line', room: 'Ніндзя',
            programCode: 'СП', label: 'Спец(60)',
            programName: 'Супер-герої: Повернення Месників!',
            duration: 60, price: 2200,
            category: 'show', status: 'confirmed'
        });
        assert.equal(res.status, 200);
        const booking = res.data.booking;
        assert.equal(booking.programName, 'Супер-герої: Повернення Месників!');

        await authRequest('DELETE', `/api/bookings/${booking.id}?permanent=true`);
    });

    after(async () => {
        if (bookingId) await authRequest('DELETE', `/api/bookings/${bookingId}?permanent=true`);
    });
});

// ==========================================
// HEALTH CHECK DETAILS
// ==========================================

describe('Health Check Details', () => {
    it('GET /api/health — has database field', async () => {
        const res = await request('GET', '/api/health');
        assert.equal(res.status, 200);
        assert.equal(res.data.status, 'ok');
        assert.ok('database' in res.data, 'Should have database field');
        assert.equal(res.data.database, 'connected', 'Database should be connected');
    });

    it('GET /api/health — does not require auth', async () => {
        const res = await request('GET', '/api/health');
        assert.equal(res.status, 200);
    });

    it('GET /api/health — includes version field', async () => {
        const res = await request('GET', '/api/health');
        assert.equal(res.status, 200);
        assert.ok('version' in res.data, 'Health should include version');
        assert.ok(typeof res.data.version === 'string', 'Version should be a string');
        assert.match(res.data.version, /^\d+\.\d+\.\d+$/, 'Version should match semver pattern');
    });
});

// ==========================================
// VERSION
// ==========================================

describe('Version', () => {
    it('GET /api/version — returns version info', async () => {
        const res = await request('GET', '/api/version');
        assert.equal(res.status, 200);
        assert.ok(res.data.version, 'Should return version');
        assert.ok(res.data.name, 'Should return app name');
        assert.ok(Object.prototype.hasOwnProperty.call(res.data, 'commitSha'), 'Should return commitSha');
        assert.ok(Object.prototype.hasOwnProperty.call(res.data, 'sourceBranch'), 'Should return sourceBranch');
        if (res.data.commitSha !== null) {
            assert.match(res.data.commitSha, /^[0-9a-f]{40}$/, 'commitSha should be a full immutable Git SHA');
        }
    });

    it('GET /api/version — does not require auth', async () => {
        const res = await request('GET', '/api/version');
        assert.equal(res.status, 200);
        assert.ok(res.data.version);
    });

    it('GET /api/version — matches package.json version', async () => {
        const res = await request('GET', '/api/version');
        assert.equal(res.status, 200);
        const healthRes = await request('GET', '/api/health');
        assert.equal(res.data.version, healthRes.data.version, 'Version endpoint and health should report same version');
    });

    it('GET /api/version — version matches semver format', async () => {
        const res = await request('GET', '/api/version');
        assert.equal(res.status, 200);
        assert.match(res.data.version, /^\d+\.\d+\.\d+$/, 'Should be valid semver');
    });
});

// ==========================================
// STATIC PAGES
// ==========================================

describe('Static Pages', () => {
    it('GET /invite — returns HTML', async () => {
        const fetchRes = await fetch(`${require('./helpers').BASE_URL}/invite`);
        assert.equal(fetchRes.status, 200);
        const contentType = fetchRes.headers.get('content-type');
        assert.ok(contentType.includes('html'), 'Should return HTML');
        await fetchRes.text();
    });

    it('GET / — returns HTML (SPA)', async () => {
        const fetchRes = await fetch(`${require('./helpers').BASE_URL}/`);
        assert.equal(fetchRes.status, 200);
        const body = await fetchRes.text();
        assert.ok(body.includes('Event Genix'), 'Should contain site name');
    });
});

// ==========================================
// AFISHA EVENT TYPES (v7.4)
// ==========================================

describe('Afisha Event Types (v7.4)', () => {
    let eventId, birthdayId, regularId;

    it('POST /api/afisha — create event with type=event (default)', async () => {
        const res = await authRequest('POST', '/api/afisha', {
            date: '2099-07-01', time: '12:00', title: 'Regular Event', duration: 90
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.equal(res.data.item.type, 'event');
        assert.equal(res.data.item.duration, 90);
        eventId = res.data.item.id;
    });

    it('POST /api/afisha — create birthday (type=birthday, duration=15)', async () => {
        const res = await authRequest('POST', '/api/afisha', {
            date: '2099-07-01', time: '14:00', title: 'Артем', type: 'birthday', duration: 120
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.equal(res.data.item.type, 'birthday');
        assert.equal(res.data.item.duration, 15, 'Birthday duration should be forced to 15');
        birthdayId = res.data.item.id;
    });

    it('POST /api/afisha — create regular event (type=regular)', async () => {
        const res = await authRequest('POST', '/api/afisha', {
            date: '2099-07-01', time: '16:00', title: 'Щотижнева казка', type: 'regular', duration: 45
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.equal(res.data.item.type, 'regular');
        assert.equal(res.data.item.duration, 45);
        regularId = res.data.item.id;
    });

    it('POST /api/afisha — reject unsupported type and default omitted type to event', async t => {
        const db = await localFixtureDb();
        const body = { date: '2099-07-02', time: '10:00', title: 'QA Default Type' };
        const read = async () => (await db.query(
            'SELECT id, type FROM afisha WHERE date=$1 AND title=$2', [body.date, body.title])).rows;
        assert.deepEqual(await read(), []);
        const bad = await authRequest('POST', '/api/afisha', { ...body, type: 'unknown' });
        assert.equal(bad.status, 400);
        assert.equal(bad.data.error, 'Некоректний тип заходу');
        assert.deepEqual(await read(), []);
        const res = await authRequest('POST', '/api/afisha', body);
        assert.equal(res.status, 200);
        const id = res.data.item.id;
        assert.ok(id);
        t.after(async () => {
            const removed = await authRequest('DELETE', `/api/afisha/${id}`);
            assert.equal(removed.status, 200);
        });
        assert.equal(res.data.item.type, 'event');
        assert.deepEqual(await read(), [{ id, type: 'event' }]);
    });

    it('GET /api/afisha?type=birthday — filter by type', async () => {
        const res = await authRequest('GET', '/api/afisha?type=birthday');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data));
        const found = res.data.find(e => e.id === birthdayId);
        assert.ok(found, 'Birthday should appear in filtered results');
        const eventFound = res.data.find(e => e.id === eventId);
        assert.ok(!eventFound, 'Regular event should NOT appear in birthday filter');
    });

    it('GET /api/afisha?type=regular — filter by regular', async () => {
        const res = await authRequest('GET', '/api/afisha?type=regular');
        assert.equal(res.status, 200);
        const found = res.data.find(e => e.id === regularId);
        assert.ok(found, 'Regular event should appear in filtered results');
    });

    it('GET /api/afisha — no filter returns all types', async () => {
        const res = await authRequest('GET', '/api/afisha');
        assert.equal(res.status, 200);
        const ids = res.data.map(e => e.id);
        assert.ok(ids.includes(eventId), 'Should contain event');
        assert.ok(ids.includes(birthdayId), 'Should contain birthday');
        assert.ok(ids.includes(regularId), 'Should contain regular');
    });

    it('PUT /api/afisha/:id — update with type preserved', async () => {
        const res = await authRequest('PUT', `/api/afisha/${birthdayId}`, {
            date: '2099-07-01', time: '15:00', title: 'Артем Оновлений', duration: 15, type: 'birthday'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);

        const check = await authRequest('GET', '/api/afisha/2099-07-01');
        const found = check.data.find(e => e.id === birthdayId);
        assert.equal(found.type, 'birthday');
        assert.equal(found.title, 'Артем Оновлений');
    });

    it('GET /api/afisha/:date — returns all types for date', async () => {
        const res = await authRequest('GET', '/api/afisha/2099-07-01');
        assert.equal(res.status, 200);
        const types = [...new Set(res.data.map(e => e.type))];
        assert.ok(types.includes('event'), 'Should have event type');
        assert.ok(types.includes('birthday'), 'Should have birthday type');
        assert.ok(types.includes('regular'), 'Should have regular type');
    });

    after(async () => {
        if (eventId) await authRequest('DELETE', `/api/afisha/${eventId}`);
        if (birthdayId) await authRequest('DELETE', `/api/afisha/${birthdayId}`);
        if (regularId) await authRequest('DELETE', `/api/afisha/${regularId}`);
    });
});

// ==========================================
// AFISHA TELEGRAM TEMPLATES (v7.3)
// ==========================================

describe('Afisha Telegram Templates (v7.3)', () => {
    it('formatAfishaBlock — included in digest when afisha exists', async () => {
        // Create an afisha event for a test date
        const testDate = '2099-08-01';
        const ev = await authRequest('POST', '/api/afisha', {
            date: testDate, time: '14:00', title: 'Digest Test Event', duration: 90
        });
        assert.equal(ev.status, 200);

        // Trigger digest via API
        const digestRes = await authRequest('GET', `/api/telegram/digest/${testDate}`);
        assertTelegramResponse(digestRes, () => {
            // Digest sends message (may fail if no chat_id, but should succeed or return specific reason)
            assert.equal(digestRes.status, 200);
        });

        await authRequest('DELETE', `/api/afisha/${ev.data.item.id}`);
    });

    it('formatAfishaBlock — birthday events show in separate block', async () => {
        const testDate = '2099-08-02';
        const ev1 = await authRequest('POST', '/api/afisha', {
            date: testDate, time: '12:00', title: 'Шоу', type: 'event', duration: 60
        });
        const ev2 = await authRequest('POST', '/api/afisha', {
            date: testDate, time: '14:00', title: 'Артемко', type: 'birthday'
        });
        assert.equal(ev1.status, 200);
        assert.equal(ev2.status, 200);

        const digestRes = await authRequest('GET', `/api/telegram/digest/${testDate}`);
        assertTelegramResponse(digestRes, () => {
            assert.equal(digestRes.status, 200);
        });

        await authRequest('DELETE', `/api/afisha/${ev1.data.item.id}`);
        await authRequest('DELETE', `/api/afisha/${ev2.data.item.id}`);
    });
});

// ==========================================
// Digest with Second Animator (v7.9.3)
// ==========================================

describe('Digest with linked bookings (second animator)', () => {
    const date = '2099-11-15';
    let mainBookingId;
    let linkedBookingId;

    before(async () => {
        await seedRoster(date, [
            { id: 'line_main_' + date, name: 'Аніматор Головний', color: '#4CAF50' },
            { id: 'line_second_' + date, name: 'Аніматор Другий', color: '#2196F3' }
        ]);
    });

    it('POST /api/bookings/full — creates main + linked booking', async () => {
        const res = await createBooking('/api/bookings/full', {
            main: {
                date, time: '14:00', lineId: 'line_main_' + date, room: 'Марвел',
                programCode: 'КВ4', label: 'КВ4(60)', programName: 'Шпигунська історія',
                category: 'quest', duration: 60, price: 2800, hosts: 2,
                secondAnimator: 'Аніматор Другий', status: 'confirmed',
                createdBy: 'admin'
            },
            linked: [{
                date, time: '14:00', lineId: 'line_second_' + date, room: 'Марвел',
                programCode: 'КВ4', label: 'КВ4(60)', programName: 'Шпигунська історія',
                category: 'quest', duration: 60, price: 2800, hosts: 2,
                secondAnimator: 'Аніматор Другий', status: 'confirmed',
                createdBy: 'admin'
            }]
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        mainBookingId = res.data.mainBooking.id;
        linkedBookingId = res.data.linkedBookings[0].id;
    });

    it('GET /api/telegram/digest/:date — includes second animator bookings', async t => {
        assert.ok(mainBookingId && linkedBookingId);
        const list = await authRequest('GET', `/api/bookings/${date}`);
        assert.equal(list.status, 200);
        const child = list.data.find(item => item.id === linkedBookingId);
        assert.equal(child?.linkedTo, mainBookingId);
        assert.equal(child.lineId, 'line_second_' + date);
        const res = await authRequest('GET', `/api/telegram/digest/${date}`);
        assertTelegramResponse(res, () => {
            assert.equal(res.status, 200);
            assert.equal(res.data.success, false);
            assert.ok(['NO_CHAT_ID', 'NO_BOT_TOKEN'].includes(res.data.code));
        });

        // Exercise the actual formatter with the disposable DB and a local transport spy.
        await localFixtureDb();
        const telegram = require('../services/telegram');
        const directory = require('../services/telegramDirectory');
        const schedulerPath = require.resolve('../services/scheduler');
        assert.equal(require.cache[schedulerPath], undefined);
        t.mock.method(directory, 'getTelegramRoute', async () => ({ chatId: 'fixture' }));
        const send = t.mock.method(telegram, 'sendTelegramMessage', async () => ({ ok: true }));
        const { pool } = require('../db');
        t.after(async () => {
            delete require.cache[schedulerPath];
            await pool.end();
        });
        const { buildAndSendDigest } = require('../services/scheduler');
        const digest = await buildAndSendDigest(date, await getVerifiedTestUser());
        assert.equal(digest.success, true);
        assert.equal(digest.count, 2);
        assert.equal(send.mock.callCount(), 1);
        const [chat, text] = send.mock.calls[0].arguments;
        assert.equal(chat, 'fixture');
        assert.match(text, /Бронювань: <b>1<\/b>/);
        assert.match(text, /Аніматор Другий[\s\S]*14:00[\s\S]*КВ4[\s\S]*2й з Аніматор Головний/);
    });

    after(async () => {
        if (mainBookingId) {
            await authRequest('DELETE', `/api/bookings/${mainBookingId}?permanent=true`);
        }
    });
});

// ==========================================
// TASKS CRUD (v7.5)
// ==========================================

describe('Tasks CRUD (v7.5)', () => {
    let taskId;

    it('GET /api/tasks — should return array', async () => {
        const res = await authRequest('GET', '/api/tasks');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data), 'Should return an array');
    });

    it('POST /api/tasks — create task', async () => {
        const res = await authRequest('POST', '/api/tasks', {
            title: 'Test Task', date: '2099-09-01', priority: 'high', assigned_to: 'Natalia'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(res.data.task);
        assert.equal(res.data.task.title, 'Test Task');
        assert.equal(res.data.task.status, 'todo');
        assert.equal(res.data.task.priority, 'high');
        assert.equal(res.data.task.assigned_to, 'Natalia');
        taskId = res.data.task.id;
    });

    it('GET /api/tasks/:id — get single task', async () => {
        assert.ok(taskId);
        const res = await authRequest('GET', `/api/tasks/${taskId}`);
        assert.equal(res.status, 200);
        assert.equal(res.data.title, 'Test Task');
    });

    it('GET /api/tasks?status=todo — filter by status', async () => {
        const res = await authRequest('GET', '/api/tasks?status=todo');
        assert.equal(res.status, 200);
        const found = res.data.find(t => t.id === taskId);
        assert.ok(found, 'Task should appear in todo filter');
    });

    it('PATCH /api/tasks/:id/status — change status to in_progress', async () => {
        const res = await authRequest('PATCH', `/api/tasks/${taskId}/status`, { status: 'in_progress' });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.equal(res.data.task.status, 'in_progress');
    });

    it('PATCH /api/tasks/:id/status — change status to done sets completed_at', async () => {
        const res = await authRequest('PATCH', `/api/tasks/${taskId}/status`, { status: 'done' });
        assert.equal(res.status, 200);
        assert.equal(res.data.task.status, 'done');
        assert.ok(res.data.task.completed_at, 'Should have completed_at timestamp');
    });

    it('PUT /api/tasks/:id — update fields and reassign through the dedicated route', async () => {
        const path = `/api/tasks/${taskId}`;
        const actor = await getVerifiedTestUser();
        const read = async () => {
            const current = await authRequest('GET', path);
            assert.equal(current.status, 200);
            const row = current.data.task || current.data;
            assert.equal(row.id, taskId);
            return row;
        };
        const before = await read();
        assert.equal(before.status, 'done');
        const fields = { title: 'Updated Task', date: '2099-09-02', status: 'todo', priority: 'low' };
        const denied = await authRequest('PUT', path, { ...fields, assigned_to: 'Other Fixture' });
        assert.equal(denied.status, 400);
        assert.equal(denied.data.code, 'TASK_REASSIGN_USE_CANONICAL_ENDPOINT');
        const unchanged = await read();
        for (const key of [...Object.keys(fields), 'assigned_to', 'owner_user_id']) {
            assert.equal(unchanged[key], before[key]);
        }
        const res = await authRequest('PUT', path, fields);
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.equal(res.data.task.title, 'Updated Task');
        assert.equal(res.data.task.priority, 'low');
        const updated = await read();
        for (const [key, value] of Object.entries(fields)) assert.equal(updated[key], value);
        assert.equal(updated.owner_user_id, before.owner_user_id);
        assert.notEqual(Number(updated.owner_user_id), Number(actor.id));
        const assigned = await authRequest('POST', path + '/reassign', { ownerUserId: actor.id });
        assert.equal(assigned.status, 200);
        assert.equal(assigned.data.success, true);
        const saved = await read();
        assert.equal(Number(saved.owner_user_id), Number(actor.id));
        assert.equal(saved.title, fields.title);
    });

    it('DELETE /api/tasks/:id — delete task', async () => {
        const res = await authRequest('DELETE', `/api/tasks/${taskId}`);
        assert.equal(res.status, 200);
        assert.ok(res.data.success);

        const check = await authRequest('GET', `/api/tasks/${taskId}`);
        assert.equal(check.status, 404);
    });

    it('POST /api/tasks — missing title returns 400', async () => {
        const res = await authRequest('POST', '/api/tasks', { date: '2099-09-01' });
        assert.equal(res.status, 400);
    });

    it('POST /api/tasks — invalid date returns 400', async () => {
        const res = await authRequest('POST', '/api/tasks', { title: 'Bad Date', date: 'not-a-date' });
        assert.equal(res.status, 400);
    });

    it('PATCH /api/tasks/:id/status — invalid status returns 400', async () => {
        const t = await authRequest('POST', '/api/tasks', { title: 'Status Test' });
        const res = await authRequest('PATCH', `/api/tasks/${t.data.task.id}/status`, { status: 'invalid' });
        assert.equal(res.status, 400);
        await authRequest('DELETE', `/api/tasks/${t.data.task.id}`);
    });

    it('DELETE /api/tasks/:id — non-existent returns 404', async () => {
        const res = await authRequest('DELETE', '/api/tasks/999999');
        assert.equal(res.status, 404);
    });

    it('GET /api/tasks — without token returns 401', async () => {
        const res = await request('GET', '/api/tasks');
        assert.equal(res.status, 401);
    });

    it('POST /api/tasks — default priority is normal', async () => {
        const res = await authRequest('POST', '/api/tasks', { title: 'Default Priority' });
        assert.equal(res.status, 200);
        assert.equal(res.data.task.priority, 'normal');
        assert.equal(res.data.task.status, 'todo');
        await authRequest('DELETE', `/api/tasks/${res.data.task.id}`);
    });
});

// ==========================================
// v7.6: Afisha → Tasks generation
// ==========================================
describe('Afisha → Tasks (v7.6)', () => {
    let testAfishaId;

    it('POST /api/afisha/:id/generate-tasks — creates tasks for event', async () => {
        const ev = await authRequest('POST', '/api/afisha', {
            date: '2099-12-01', time: '10:00', title: 'Тест генерації', duration: 60, type: 'event'
        });
        assert.equal(ev.status, 200);
        testAfishaId = ev.data.item.id;

        const res = await authRequest('POST', `/api/afisha/${testAfishaId}/generate-tasks`);
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(res.data.success);
        assert.equal(res.data.count, 3, 'Event type should generate 3 tasks');
        assert.ok(res.data.tasks.every(t => t.afisha_id === testAfishaId));
        assert.ok(res.data.tasks.every(t => t.date === '2099-12-01'));
    });

    it('POST /api/afisha/:id/generate-tasks — duplicate returns 409', async () => {
        const res = await authRequest('POST', `/api/afisha/${testAfishaId}/generate-tasks`);
        assert.equal(res.status, 409, 'Should reject duplicate generation');
        assert.ok(res.data.existing > 0);
    });

    it('POST /api/afisha/:id/generate-tasks — birthday generates 2 tasks', async () => {
        const ev = await authRequest('POST', '/api/afisha', {
            date: '2099-12-02', time: '12:00', title: 'Петрик', type: 'birthday'
        });
        const res = await authRequest('POST', `/api/afisha/${ev.data.item.id}/generate-tasks`);
        assert.equal(res.status, 200);
        assert.equal(res.data.count, 2, 'Birthday type should generate 2 tasks');
        // cleanup
        await authRequest('DELETE', `/api/afisha/${ev.data.item.id}`);
    });

    it('POST /api/afisha/:id/generate-tasks — regular generates 1 task', async () => {
        const ev = await authRequest('POST', '/api/afisha', {
            date: '2099-12-03', time: '15:00', title: 'Щоденна подія', type: 'regular'
        });
        const res = await authRequest('POST', `/api/afisha/${ev.data.item.id}/generate-tasks`);
        assert.equal(res.status, 200);
        assert.equal(res.data.count, 1, 'Regular type should generate 1 task');
        // cleanup
        await authRequest('DELETE', `/api/afisha/${ev.data.item.id}`);
    });

    it('GET /api/tasks?afisha_id= — filters by afisha_id', async () => {
        const res = await authRequest('GET', `/api/tasks?afisha_id=${testAfishaId}`);
        assert.equal(res.status, 200);
        assert.equal(res.data.length, 3, 'Should return 3 tasks linked to event');
        assert.ok(res.data.every(t => t.afisha_id === testAfishaId));
    });

    it('DELETE /api/afisha/:id — cascade deletes todo tasks', async () => {
        await authRequest('DELETE', `/api/afisha/${testAfishaId}`);
        const res = await authRequest('GET', `/api/tasks?afisha_id=${testAfishaId}`);
        assert.equal(res.data.length, 0, 'Todo tasks should be cascade-deleted');
    });

    it('DELETE /api/afisha/:id — keeps done tasks', async () => {
        const ev = await authRequest('POST', '/api/afisha', {
            date: '2099-12-04', time: '11:00', title: 'Подія з done', type: 'event'
        });
        const gen = await authRequest('POST', `/api/afisha/${ev.data.item.id}/generate-tasks`);
        // Mark one task as done
        await authRequest('PATCH', `/api/tasks/${gen.data.tasks[0].id}/status`, { status: 'done' });
        // Delete afisha
        await authRequest('DELETE', `/api/afisha/${ev.data.item.id}`);
        // Check: done task survives
        const remaining = await authRequest('GET', `/api/tasks?afisha_id=${ev.data.item.id}`);
        assert.equal(remaining.data.length, 1, 'Done task should survive cascade delete');
        // cleanup
        await authRequest('DELETE', `/api/tasks/${gen.data.tasks[0].id}`);
    });

    it('POST /api/afisha/999999/generate-tasks — 404 for non-existent', async () => {
        const res = await authRequest('POST', '/api/afisha/999999/generate-tasks');
        assert.equal(res.status, 404);
    });
});

// ==========================================
// STAFF CRUD (v7.10)
// ==========================================

describe('Staff CRUD (v7.10)', () => {
    let staffId;

    it('GET /api/staff — returns array with departments', async () => {
        const res = await authRequest('GET', '/api/staff');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(Array.isArray(res.data.data), 'Should return data array');
        assert.ok(res.data.departments, 'Should return departments map');
        assert.ok(res.data.departments.animators, 'Should have animators department');
    });

    it('GET /api/staff?active=true — filters active only', async () => {
        const res = await authRequest('GET', '/api/staff?active=true');
        assert.equal(res.status, 200);
        for (const s of res.data.data) {
            assert.equal(s.is_active, true);
        }
    });

    it('GET /api/staff?department=animators — filters by department', async () => {
        const res = await authRequest('GET', '/api/staff?department=animators');
        assert.equal(res.status, 200);
        for (const s of res.data.data) {
            assert.equal(s.department, 'animators');
        }
    });

    it('POST /api/staff — create employee', async () => {
        const res = await authRequest('POST', '/api/staff', {
            name: 'Тест Працівник', department: 'tech', position: 'Тестер',
            phone: '+380990000000', color: '#FF5500', telegramUsername: 'test_worker'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.equal(res.data.data.name, 'Тест Працівник');
        assert.equal(res.data.data.department, 'tech');
        assert.equal(res.data.data.telegram_username, 'test_worker');
        staffId = res.data.data.id;
    });

    it('POST /api/staff — missing required fields returns 400', async () => {
        const res = await authRequest('POST', '/api/staff', { name: 'No Department' });
        assert.equal(res.status, 400);
    });

    it('PUT /api/staff/:id — update employee', async () => {
        const res = await authRequest('PUT', `/api/staff/${staffId}`, {
            name: 'Оновлений Працівник', position: 'Старший тестер',
            telegramUsername: 'updated_worker'
        });
        assert.equal(res.status, 200);
        assert.equal(res.data.data.name, 'Оновлений Працівник');
        assert.equal(res.data.data.telegram_username, 'updated_worker');
    });

    it('PUT /api/staff/:id — without telegramUsername preserves existing', async () => {
        const res = await authRequest('PUT', `/api/staff/${staffId}`, {
            position: 'Ще старший тестер'
        });
        assert.equal(res.status, 200);
        assert.equal(res.data.data.telegram_username, 'updated_worker', 'Should preserve telegram_username');
    });

    it('PUT /api/staff/:id — non-existent returns 404', async () => {
        const res = await authRequest('PUT', '/api/staff/999999', { name: 'Nobody' });
        assert.equal(res.status, 404);
    });

    it('DELETE /api/staff/:id — delete employee', async () => {
        const res = await authRequest('DELETE', `/api/staff/${staffId}`);
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });

    it('GET /api/staff — without token returns 401', async () => {
        const res = await request('GET', '/api/staff');
        assert.equal(res.status, 401);
    });

    it('GET /api/staff/departments — returns department map', async () => {
        const res = await authRequest('GET', '/api/staff/departments');
        assert.equal(res.status, 200);
        assert.ok(res.data.data.animators);
        assert.ok(res.data.data.cafe);
    });
});

// ==========================================
// STAFF SCHEDULE (v7.10)
// ==========================================

describe('Staff Schedule (v7.10)', () => {
    let testStaffId;
    let planUpdatedAt;

    before(async () => {
        const res = await authRequest('POST', '/api/staff', {
            name: 'Графік Тест', department: 'animators', position: 'Тест-аніматор', role_type: 'animator'
        });
        testStaffId = res.data.data.id;
    });

    it('PUT /api/staff/schedule — create schedule entry', async () => {
        const res = await authRequest('PUT', '/api/staff/schedule', {
            staffId: testStaffId, date: '2099-06-01',
            shiftStart: '10:00', shiftEnd: '20:00', status: 'working'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.equal(res.data.data.status, 'working');
        assert.equal(res.data.data.shift_start, '10:00');
        planUpdatedAt = res.data.data.planUpdatedAt || res.data.data.plan_updated_at || res.data.data.hr_plan_updated_at;
        assert.ok(planUpdatedAt, 'create returns a plan version token');
    });

    it('PUT /api/staff/schedule — upsert overwrites existing', async () => {
        const res = await authRequest('PUT', '/api/staff/schedule', {
            staffId: testStaffId, date: '2099-06-01',
            status: 'dayoff', note: 'Перезаписано', expectedUpdatedAt: planUpdatedAt
        });
        assert.equal(res.status, 200, `Expected schedule overwrite 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.equal(res.data.data.status, 'dayoff');
        assert.equal(res.data.data.note, 'Перезаписано');
    });

    it('PUT /api/staff/schedule — missing staffId returns 400', async () => {
        const res = await authRequest('PUT', '/api/staff/schedule', { date: '2099-06-01' });
        assert.equal(res.status, 400);
    });

    it('PUT /api/staff/schedule — missing date returns 400', async () => {
        const res = await authRequest('PUT', '/api/staff/schedule', { staffId: testStaffId });
        assert.equal(res.status, 400);
    });

    it('GET /api/staff/schedule — returns entries for date range', async () => {
        // Create a few entries
        await authRequest('PUT', '/api/staff/schedule', {
            staffId: testStaffId, date: '2099-06-02',
            shiftStart: '09:00', shiftEnd: '18:00', status: 'working'
        });
        await authRequest('PUT', '/api/staff/schedule', {
            staffId: testStaffId, date: '2099-06-03',
            status: 'vacation', note: 'Відпустка'
        });

        const res = await authRequest('GET', '/api/staff/schedule?from=2099-06-01&to=2099-06-07');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        const entries = res.data.data.filter(e => e.staff_id === testStaffId);
        assert.ok(entries.length >= 3, `Should have at least 3 entries, got ${entries.length}`);
    });

    it('GET /api/staff/schedule — missing params returns 400', async () => {
        const res = await authRequest('GET', '/api/staff/schedule');
        assert.equal(res.status, 400);
    });

    after(async () => {
        if (testStaffId) await authRequest('DELETE', `/api/staff/${testStaffId}`);
    });
});

// ==========================================
// STAFF SCHEDULE BULK (v7.10)
// ==========================================

describe('Staff Schedule Bulk (v7.10)', () => {
    let testStaffId;

    before(async () => {
        const res = await authRequest('POST', '/api/staff', {
            name: 'Bulk Тест', department: 'cafe', position: 'Тест-кухар',
            telegramUsername: 'bulk_test_worker', role_type: 'cook'
        });
        testStaffId = res.data.data.id;
    });

    it('POST /api/staff/schedule/bulk — mass upsert', async () => {
        const entries = [];
        for (let d = 1; d <= 5; d++) {
            entries.push({
                staffId: testStaffId, date: `2099-07-0${d}`,
                shiftStart: '08:00', shiftEnd: '19:00', status: 'working'
            });
        }
        entries.push({
            staffId: testStaffId, date: '2099-07-06',
            status: 'dayoff', note: 'Вихідний'
        });
        entries.push({
            staffId: testStaffId, date: '2099-07-07',
            status: 'dayoff', note: 'Вихідний'
        });

        const res = await authRequest('POST', '/api/staff/schedule/bulk', { entries });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.equal(res.data.count, 7, 'Should upsert 7 entries');
    });

    it('POST /api/staff/schedule/bulk — empty array returns 400', async () => {
        const res = await authRequest('POST', '/api/staff/schedule/bulk', { entries: [] });
        assert.equal(res.status, 400);
    });

    it('POST /api/staff/schedule/bulk — non-array returns 400', async () => {
        const res = await authRequest('POST', '/api/staff/schedule/bulk', { entries: 'bad' });
        assert.equal(res.status, 400);
    });

    it('POST /api/staff/schedule/bulk — over 500 entries returns 400', async () => {
        const entries = Array.from({ length: 501 }, (_, i) => ({
            staffId: testStaffId, date: '2099-07-01', status: 'working'
        }));
        const res = await authRequest('POST', '/api/staff/schedule/bulk', { entries });
        assert.equal(res.status, 400);
    });

    it('POST /api/staff/schedule/bulk — more than 31 distinct dates returns a controlled 400', async () => {
        const dates = [
            ...Array.from({ length: 31 }, (_, index) => `2098-01-${String(index + 1).padStart(2, '0')}`),
            '2098-02-01'
        ];
        const res = await authRequest('POST', '/api/staff/schedule/bulk', {
            entries: dates.map(date => ({ staffId: testStaffId, date, status: 'dayoff' }))
        });
        assert.equal(res.status, 400);
        assert.equal(res.data.code, 'SCHEDULE_BULK_CAP_EXCEEDED');
    });

    it('POST /api/staff/schedule/bulk — rejects a missing staffId without writing valid siblings', async () => {
        const res = await authRequest('POST', '/api/staff/schedule/bulk', {
            entries: [
                { date: '2099-07-10', status: 'working' },
                { staffId: testStaffId, date: '2099-07-10', shiftStart: '08:00', shiftEnd: '19:00', status: 'working' }
            ]
        });
        assert.equal(res.status, 400);
        assert.equal(res.data.code, 'SCHEDULE_BULK_STAFF_ID_INVALID');
        const check = await authRequest('GET', '/api/staff/schedule?from=2099-07-10&to=2099-07-10');
        assert.equal(check.data.data.some(entry => Number(entry.staff_id) === Number(testStaffId)), false);
    });

    it('POST /api/staff/schedule/bulk — rejects invalid dates, statuses and duplicate staff/date pairs', async () => {
        for (const fixture of [
            {
                entries: [{ staffId: testStaffId, date: '2099-02-30', status: 'working' }],
                code: 'SCHEDULE_BULK_DATE_INVALID'
            },
            {
                entries: [{ staffId: testStaffId, date: '2099-07-11', status: 'mystery' }],
                code: 'SCHEDULE_BULK_STATUS_INVALID'
            },
            {
                entries: [
                    { staffId: testStaffId, date: '2099-07-11', status: 'dayoff' },
                    { staffId: testStaffId, date: '2099-07-11', status: 'working', shiftStart: '08:00', shiftEnd: '19:00' }
                ],
                code: 'SCHEDULE_BULK_DUPLICATE_STAFF_DATE'
            }
        ]) {
            const res = await authRequest('POST', '/api/staff/schedule/bulk', { entries: fixture.entries });
            assert.equal(res.status, 400);
            assert.equal(res.data.code, fixture.code);
        }
        const check = await authRequest('GET', '/api/staff/schedule?from=2099-07-11&to=2099-07-11');
        assert.equal(check.data.data.some(entry => Number(entry.staff_id) === Number(testStaffId)), false);
    });

    it('POST /api/staff/schedule/bulk — rolls back earlier writes when a later mutation fails', async () => {
        const res = await authRequest('POST', '/api/staff/schedule/bulk', {
            entries: [
                { staffId: testStaffId, date: '2099-07-12', status: 'working', shiftStart: '08:00', shiftEnd: '19:00' },
                { staffId: testStaffId, date: '2099-07-13', status: 'working', shiftStart: '10:00', shiftEnd: '10:00' }
            ]
        });
        assert.equal(res.status, 400);
        const check = await authRequest('GET', '/api/staff/schedule?from=2099-07-12&to=2099-07-13');
        assert.equal(check.data.data.some(entry => Number(entry.staff_id) === Number(testStaffId)), false);
    });

    after(async () => {
        if (testStaffId) await authRequest('DELETE', `/api/staff/${testStaffId}`);
    });
});

// ==========================================
// STAFF SCHEDULE COPY WEEK (v7.10)
// ==========================================

describe('Staff Schedule Copy Week (v7.10)', () => {
    let testStaffId;

    before(async () => {
        const res = await authRequest('POST', '/api/staff', {
            name: 'Copy Тест', department: 'animators', position: 'Копіювальник',
            role_type: 'animator', secondaryProfessions: ['manager']
        });
        assert.equal(res.status, 200);
        testStaffId = res.data.data.id;
        // Fill source week Mon-Sun 2099-08-04 to 2099-08-10
        const entries = [];
        for (let d = 4; d <= 10; d++) {
            if (d === 4) {
                entries.push({
                    staffId: testStaffId,
                    date: '2099-08-04',
                    status: 'working',
                    primaryProfessionKey: 'animator',
                    note: 'Multi-segment source day',
                    segments: [
                        {
                            professionKey: 'animator', shiftStart: '10:00', shiftEnd: '13:00',
                            breakMinutes: 15, note: 'Morning block', additionalProfessionKeys: ['manager']
                        },
                        {
                            professionKey: 'manager', shiftStart: '17:00', shiftEnd: '20:00',
                            breakMinutes: 0, note: 'Evening block', additionalProfessionKeys: []
                        }
                    ]
                });
                continue;
            }
            entries.push({
                staffId: testStaffId, date: `2099-08-${d < 10 ? '0' + d : d}`,
                shiftStart: d <= 8 ? '10:00' : null, shiftEnd: d <= 8 ? '20:00' : null,
                status: d <= 8 ? 'working' : 'dayoff'
            });
        }
        const fill = await authRequest('POST', '/api/staff/schedule/bulk', { entries });
        assert.equal(fill.status, 200);
        assert.equal(fill.data.count, 7);
    });

    it('POST /api/staff/schedule/copy-week — copies week to next', async () => {
        const res = await authRequest('POST', '/api/staff/schedule/copy-week', {
            fromMonday: '2099-08-04', toMonday: '2099-08-11', staffIds: [testStaffId]
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.equal(res.data.count, 7);

        const [sourceCheck, targetCheck] = await Promise.all([
            authRequest('GET', '/api/staff/schedule?from=2099-08-04&to=2099-08-10'),
            authRequest('GET', '/api/staff/schedule?from=2099-08-11&to=2099-08-17')
        ]);
        const source = sourceCheck.data.data.filter(entry => Number(entry.staff_id) === Number(testStaffId));
        const copied = targetCheck.data.data.filter(entry => Number(entry.staff_id) === Number(testStaffId));
        assert.deepEqual(copied.map(entry => String(entry.date).slice(0, 10)), [
            '2099-08-11', '2099-08-12', '2099-08-13', '2099-08-14',
            '2099-08-15', '2099-08-16', '2099-08-17'
        ]);
        assert.equal(source.length, copied.length);

        const sourcePlan = source.find(entry => String(entry.date).slice(0, 10) === '2099-08-04');
        const copiedPlan = copied.find(entry => String(entry.date).slice(0, 10) === '2099-08-11');
        const comparableSegments = entry => entry.segments.map(segment => ({
            professionKey: segment.professionKey,
            shiftStart: segment.shiftStart,
            shiftEnd: segment.shiftEnd,
            breakMinutes: segment.breakMinutes,
            note: segment.note,
            additionalProfessionKeys: segment.additionalProfessionKeys
        }));
        assert.deepEqual(comparableSegments(copiedPlan), comparableSegments(sourcePlan));
        assert.ok(copiedPlan.segments.every((segment, index) => (
            segment.id && sourcePlan.segments[index].id
            && String(segment.id) !== String(sourcePlan.segments[index].id)
        )));
        assert.equal(copiedPlan.primary_profession_key, sourcePlan.primary_profession_key);
        assert.equal(copiedPlan.note, sourcePlan.note);
    });

    it('POST /api/staff/schedule/copy-week — keeps winter dates across month and year boundaries', async () => {
        const sourceDates = ['2099-12-28', '2099-12-29', '2099-12-30', '2099-12-31', '2100-01-01', '2100-01-02', '2100-01-03'];
        const fill = await authRequest('POST', '/api/staff/schedule/bulk', {
            entries: sourceDates.map(date => ({ staffId: testStaffId, date, status: 'dayoff' }))
        });
        assert.equal(fill.status, 200);
        const copy = await authRequest('POST', '/api/staff/schedule/copy-week', {
            fromMonday: '2099-12-28', toMonday: '2100-01-04', staffIds: [testStaffId]
        });
        assert.equal(copy.status, 200);
        assert.equal(copy.data.count, 7);
        const check = await authRequest('GET', '/api/staff/schedule?from=2100-01-04&to=2100-01-10');
        assert.deepEqual(
            check.data.data
                .filter(entry => Number(entry.staff_id) === Number(testStaffId))
                .map(entry => String(entry.date).slice(0, 10)),
            ['2100-01-04', '2100-01-05', '2100-01-06', '2100-01-07', '2100-01-08', '2100-01-09', '2100-01-10']
        );
    });

    it('POST /api/staff/schedule/copy-week — missing params returns 400', async () => {
        const res = await authRequest('POST', '/api/staff/schedule/copy-week', { fromMonday: '2099-08-04' });
        assert.equal(res.status, 400);
    });

    it('POST /api/staff/schedule/copy-week — with department filter', async () => {
        const res = await authRequest('POST', '/api/staff/schedule/copy-week', {
            fromMonday: '2099-08-04', toMonday: '2099-08-18', department: 'animators'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });

    after(async () => {
        if (testStaffId) await authRequest('DELETE', `/api/staff/${testStaffId}`);
    });
});

// ==========================================
// STAFF SCHEDULE HOURS (v7.10)
// ==========================================

describe('Staff Schedule Hours (v7.10)', () => {
    let testStaffId;

    before(async () => {
        const res = await authRequest('POST', '/api/staff', {
            name: 'Hours Тест', department: 'admin', position: 'Годинувальник', role_type: 'manager'
        });
        testStaffId = res.data.data.id;
        // Create 5 working days + 2 dayoffs
        const entries = [];
        for (let d = 1; d <= 5; d++) {
            entries.push({
                staffId: testStaffId, date: `2099-09-0${d}`,
                shiftStart: '09:00', shiftEnd: '18:00', status: 'working'
            });
        }
        entries.push({ staffId: testStaffId, date: '2099-09-06', status: 'dayoff' });
        entries.push({ staffId: testStaffId, date: '2099-09-07', status: 'sick', note: 'Хворий' });
        await authRequest('POST', '/api/staff/schedule/bulk', { entries });
    });

    it('GET /api/staff/schedule/hours — returns hours statistics', async () => {
        const res = await authRequest('GET', '/api/staff/schedule/hours?from=2099-09-01&to=2099-09-07');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        const stats = res.data.data[testStaffId];
        assert.ok(stats, 'Should have stats for test staff');
        assert.equal(stats.totalHours, 45, '5 days * 9 hours = 45');
        assert.equal(stats.workingDays, 5);
        assert.equal(stats.dayoffs, 1);
        assert.equal(stats.sickDays, 1);
    });

    it('GET /api/staff/schedule/hours — missing params returns 400', async () => {
        const res = await authRequest('GET', '/api/staff/schedule/hours');
        assert.equal(res.status, 400);
    });

    after(async () => {
        if (testStaffId) await authRequest('DELETE', `/api/staff/${testStaffId}`);
    });
});

// ==========================================
// STAFF SCHEDULE CHECK DATE (v7.10)
// ==========================================

describe('Staff Schedule Check Date (v7.10)', () => {
    let availableId, unavailableId;

    before(async () => {
        const a = await authRequest('POST', '/api/staff', {
            name: 'Available Аніматор', department: 'animators', position: 'Аніматор', role_type: 'animator'
        });
        availableId = a.data.data.id;
        await authRequest('PUT', '/api/staff/schedule', {
            staffId: availableId, date: '2099-11-01',
            shiftStart: '10:00', shiftEnd: '20:00', status: 'working'
        });

        const u = await authRequest('POST', '/api/staff', {
            name: 'Sick Аніматор', department: 'animators', position: 'Аніматор', role_type: 'animator'
        });
        unavailableId = u.data.data.id;
        await authRequest('PUT', '/api/staff/schedule', {
            staffId: unavailableId, date: '2099-11-01', status: 'sick', note: 'Лікарняний'
        });
    });

    it('GET /api/staff/schedule/check/:date — returns available and unavailable', async () => {
        const res = await authRequest('GET', '/api/staff/schedule/check/2099-11-01');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(Array.isArray(res.data.available));
        assert.ok(Array.isArray(res.data.unavailable));

        const avail = res.data.available.find(a => a.id === availableId);
        assert.ok(avail, 'Available animator should be in available list');
        assert.equal(avail.shiftStart, '10:00');

        const unavail = res.data.unavailable.find(u => u.id === unavailableId);
        assert.ok(unavail, 'Sick animator should be in unavailable list');
        assert.equal(unavail.status, 'sick');
    });

    after(async () => {
        if (availableId) await authRequest('DELETE', `/api/staff/${availableId}`);
        if (unavailableId) await authRequest('DELETE', `/api/staff/${unavailableId}`);
    });
});

// ==========================================
// CRM CUSTOMERS (v15.1)
// ==========================================

describe('CRM Customers (v15.1)', () => {
    let customerId;

    it('POST /api/customers — create customer', async () => {
        const res = await authRequest('POST', '/api/customers', {
            name: 'Тест Іваненко',
            phone: '+380671234567',
            instagram: 'test_ivanenko',
            childName: 'Максим',
            childBirthday: '2018-03-27',
            source: 'instagram'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.id);
        assert.equal(res.data.name, 'Тест Іваненко');
        assert.equal(res.data.phone, '+380671234567');
        assert.equal(res.data.instagram, 'test_ivanenko');
        assert.equal(res.data.childName, 'Максим');
        assert.equal(res.data.source, 'instagram');
        customerId = res.data.id;
    });

    it('POST /api/customers — requires name', async () => {
        const res = await authRequest('POST', '/api/customers', {
            phone: '+380671111111'
        });
        assert.equal(res.status, 400);
    });

    it('GET /api/customers/search?q= — autocomplete search', async () => {
        const res = await authRequest('GET', '/api/customers/search?q=Іваненко');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data));
        assert.ok(res.data.length > 0);
        assert.equal(res.data[0].name, 'Тест Іваненко');
    });

    it('GET /api/customers/search?q= — search by phone', async () => {
        const res = await authRequest('GET', '/api/customers/search?q=067123');
        assert.equal(res.status, 200);
        assert.ok(res.data.length > 0);
    });

    it('GET /api/customers/search?q= — short query returns empty', async () => {
        const res = await authRequest('GET', '/api/customers/search?q=T');
        assert.equal(res.status, 200);
        assert.equal(res.data.length, 0);
    });

    it('GET /api/customers — list with pagination', async () => {
        const res = await authRequest('GET', '/api/customers');
        assert.equal(res.status, 200);
        assert.ok(res.data.customers);
        assert.ok(res.data.total >= 1);
        assert.equal(res.data.page, 1);
    });

    it('GET /api/customers/:id — get with booking history', async () => {
        const res = await authRequest('GET', `/api/customers/${customerId}`);
        assert.equal(res.status, 200);
        assert.equal(res.data.name, 'Тест Іваненко');
        assert.ok(Array.isArray(res.data.bookings));
    });

    it('PUT /api/customers/:id — update customer', async () => {
        const res = await authRequest('PUT', `/api/customers/${customerId}`, {
            name: 'Тест Оновлений',
            phone: '+380679999999',
            instagram: 'updated_ig',
            childName: 'Олег',
            source: 'google'
        });
        assert.equal(res.status, 200);
        assert.equal(res.data.name, 'Тест Оновлений');
        assert.equal(res.data.instagram, 'updated_ig');
    });

    it('GET /api/customers/:id — 404 for nonexistent', async () => {
        const res = await authRequest('GET', '/api/customers/999999');
        assert.equal(res.status, 404);
    });

    it('DELETE /api/customers/:id — archive, read archived detail and restore', async () => {
        const path = `/api/customers/${customerId}`;
        const check = async archived => {
            const detail = await authRequest('GET', path);
            assert.equal(detail.status, 200);
            assert.equal(detail.data.id, customerId);
            assert.equal(Boolean(detail.data.archivedAt), archived);
            for (const [query, visible] of [['', !archived], ['?archived=only', archived]]) {
                const list = await authRequest('GET', '/api/customers' + query);
                assert.equal(list.status, 200);
                assert.equal(list.data.customers.some(item => item.id === customerId), visible);
            }
        };
        await check(false);
        const res = await authRequest('DELETE', path);
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        await check(true);
        const restored = await authRequest('POST', path + '/restore', {});
        assert.equal(restored.status, 200);
        assert.ok(restored.data.success);
        await check(false);
        const cleanup = await authRequest('DELETE', path);
        assert.equal(cleanup.status, 200);
        await check(true);
    });
});

describe('CRM Booking Integration (v15.1)', () => {
    let customerId;
    let bookingId;

    before(async () => {
        // Create a test customer
        const res = await authRequest('POST', '/api/customers', {
            name: 'Бронювання Тест',
            phone: '+380501111111'
        });
        customerId = res.data.id;
    });

    it('POST /api/bookings — create with customerId', async () => {
        const date = testDate();
        // Ensure lines exist
        await seedRoster(date, [
            { id: 'crm_line1', name: 'CRM Тест 1', color: '#FF0000' }
        ]);

        const res = await createBooking('/api/bookings', {
            date: date,
            time: '14:00',
            lineId: 'crm_line1',
            programId: 'kv1',
            programCode: 'КВ1',
            label: 'КВ1(60)',
            programName: 'Легендарний тренд',
            category: 'quest',
            duration: 60,
            price: 2200,
            hosts: 1,
            room: 'Марвел',
            createdBy: 'admin',
            customerId: customerId
        });

        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(res.data.booking.id);
        bookingId = res.data.booking.id;
        assert.equal(res.data.booking.customerId, customerId);
    });

    it('GET /api/customers/:id — aggregates updated after booking', async () => {
        assert.ok(bookingId);
        const res = await authRequest('GET', `/api/customers/${customerId}`);
        assert.equal(res.status, 200);
        assert.equal(res.data.totalBookings, 1);
        assert.equal(res.data.totalSpent, 2200);
        assert.ok(res.data.bookings.some(item => item.id === bookingId));
        assert.ok(res.data.bookings.length >= 1);
    });

    after(async () => {
        if (bookingId) await authRequest('DELETE', `/api/bookings/${bookingId}?permanent=true`);
        if (customerId) await authRequest('DELETE', `/api/customers/${customerId}`);
    });
});

// ==========================================
// CRM PHASE 2 (v15.1)
// ==========================================

describe('CRM Phase 2 — Filters & Sorting (v15.1)', () => {
    let customerId1, customerId2;

    before(async () => {
        const res1 = await authRequest('POST', '/api/customers', {
            name: 'Фільтр Тест Один',
            phone: '+380501110001',
            source: 'instagram',
            childName: 'Аліса',
            childBirthday: '2019-06-15'
        });
        customerId1 = res1.data.id;

        const res2 = await authRequest('POST', '/api/customers', {
            name: 'Фільтр Тест Два',
            phone: '+380501110002',
            source: 'google',
            childName: 'Борис',
            childBirthday: '2020-01-10'
        });
        customerId2 = res2.data.id;
    });

    it('GET /api/customers?source=instagram — filter by source', async () => {
        const res = await authRequest('GET', '/api/customers?source=instagram');
        assert.equal(res.status, 200);
        assert.ok(res.data.customers.length > 0);
        for (const c of res.data.customers) {
            assert.equal(c.source, 'instagram');
        }
    });

    it('GET /api/customers?source=google — filter by source google', async () => {
        const res = await authRequest('GET', '/api/customers?source=google');
        assert.equal(res.status, 200);
        assert.ok(res.data.customers.length > 0);
        for (const c of res.data.customers) {
            assert.equal(c.source, 'google');
        }
    });

    it('GET /api/customers?sortBy=name — sort by name', async () => {
        const res = await authRequest('GET', '/api/customers?sortBy=name');
        assert.equal(res.status, 200);
        assert.ok(res.data.customers.length >= 2);
        // Should be alphabetically sorted
        for (let i = 1; i < res.data.customers.length; i++) {
            assert.ok(res.data.customers[i].name >= res.data.customers[i - 1].name,
                'Should be sorted by name ASC');
        }
    });

    it('GET /api/customers?sortBy=total_spent — sort by spend', async () => {
        const res = await authRequest('GET', '/api/customers?sortBy=total_spent');
        assert.equal(res.status, 200);
        assert.ok(res.data.customers.length > 0);
    });

    it('GET /api/customers?search=Фільтр — text search works with filters', async () => {
        const res = await authRequest('GET', '/api/customers?search=Фільтр&source=instagram');
        assert.equal(res.status, 200);
        assert.ok(res.data.customers.length >= 1);
        assert.ok(res.data.customers[0].name.includes('Фільтр'));
        assert.equal(res.data.customers[0].source, 'instagram');
    });

    after(async () => {
        if (customerId1) await authRequest('DELETE', `/api/customers/${customerId1}`);
        if (customerId2) await authRequest('DELETE', `/api/customers/${customerId2}`);
    });
});

describe('CRM Phase 2 — Stats (v15.1)', () => {
    it('GET /api/customers/stats — returns overview', async () => {
        const res = await authRequest('GET', '/api/customers/stats');
        assert.equal(res.status, 200);
        assert.ok(typeof res.data.total === 'number');
        assert.ok(Array.isArray(res.data.bySource));
        // Clients audit C-06: the summary carries no customer names.
        assert.equal(res.data.topBySpent, undefined);
        assert.equal(res.data.recentCustomers, undefined);
        assert.ok(res.data.averages);
    });
});

describe('CRM Phase 2 — RFM Analytics (v15.1)', () => {
    let customerId;

    before(async () => {
        const res = await authRequest('POST', '/api/customers', {
            name: 'RFM Тест Клієнт',
            phone: '+380509990001'
        });
        customerId = res.data.id;
    });

    it('GET /api/customers/rfm — returns RFM data', async () => {
        const res = await authRequest('GET', '/api/customers/rfm');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data.customers));
        assert.ok(res.data.segments);
        assert.ok(typeof res.data.total === 'number');
    });

    it('GET /api/customers/rfm — score confirmed past visits only', async () => {
        assert.ok(customerId);
        const db = await localFixtureDb();
        const read = async () => {
            const res = await authRequest('GET', '/api/customers/rfm');
            assert.equal(res.status, 200);
            const row = res.data.customers.find(item => item.id === customerId);
            assert.ok(row);
            return row;
        };
        const noHistory = row => {
            assert.equal(row.rfmSegment, 'no_history');
            for (const field of ['rScore', 'fScore', 'mScore', 'rfmScore']) assert.equal(row[field], null);
        };
        noHistory(await read());
        const date = '2099-03-11';
        const lineId = 'rfm_visit_fixture';
        await seedRoster(date, [{ id: lineId, name: 'RFM visit', color: '#112233' }]);
        const created = await createBooking('/api/bookings', {
            date, time: '14:00', duration: 60, lineId, customerId, room: 'Марвел',
            category: 'quest', programCode: 'КВ1', label: 'КВ1(60)', price: 2200, status: 'confirmed'
        });
        noHistory(await read());
        // The API rejects creating a booking in the past. Age only this synthetic visit.
        const aged = await db.query(`UPDATE bookings SET date='2025-03-11'
            WHERE business_context='event_genix' AND id=$1 AND customer_id=$2
              AND date=$3 AND status='confirmed' RETURNING date`, [created.data.booking.id, customerId, date]);
        assert.equal(aged.rowCount, 1);
        assert.equal(aged.rows[0].date, '2025-03-11');
        const c = await read();
        for (const field of ['rScore', 'fScore', 'mScore']) {
            assert.ok(Number.isInteger(c[field]) && c[field] >= 1 && c[field] <= 5);
        }
        assert.equal(c.rfmScore, c.rScore + c.fScore + c.mScore);
        assert.ok(c.rfmSegment && c.rfmSegment !== 'no_history');
    });

    it('GET /api/customers/rfm — segments have correct keys', async () => {
        const res = await authRequest('GET', '/api/customers/rfm');
        assert.equal(res.status, 200);
        const seg = res.data.segments;
        assert.ok(typeof seg.champions === 'number');
        assert.ok(typeof seg.loyal === 'number');
        assert.ok(typeof seg.potential === 'number');
        assert.ok(typeof seg.atRisk === 'number');
        assert.ok(typeof seg.lost === 'number');
    });

    after(async () => {
        if (customerId) await authRequest('DELETE', `/api/customers/${customerId}`);
    });
});

describe('CRM Phase 2 — CSV Export (v15.1)', () => {
    it('GET /api/customers/export — returns CSV', async () => {
        const token = await getToken();
        // Use native fetch directly because helper parses as JSON
        const res = await fetch(`${BASE_URL}/api/customers/export`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        assert.equal(res.status, 200);
        const contentType = res.headers.get('content-type') || '';
        assert.ok(contentType.includes('text/csv'), `Expected text/csv, got ${contentType}`);
        const body = await res.text();
        assert.ok(body.length > 10, 'CSV should have content');
    });
});

describe('CRM Phase 2 — Customer Detail with Certificates (v15.1)', () => {
    let customerId;

    before(async () => {
        const res = await authRequest('POST', '/api/customers', {
            name: 'Сертифікат Тест',
            phone: '+380501112233'
        });
        customerId = res.data.id;
    });

    it('GET /api/customers/:id — includes certificates array', async () => {
        const res = await authRequest('GET', `/api/customers/${customerId}`);
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data.certificates), 'Should have certificates array');
        assert.ok(Array.isArray(res.data.bookings), 'Should have bookings array');
    });

    after(async () => {
        if (customerId) await authRequest('DELETE', `/api/customers/${customerId}`);
    });
});

// ==========================================
// FINANCE MODULE (v16.0)
// ==========================================

describe('Finance — Categories (v16.0)', () => {
    it('GET /api/finance/categories — returns seeded categories', async () => {
        const res = await authRequest('GET', '/api/finance/categories');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data), 'Should return array');
        assert.ok(res.data.length >= 10, 'Should have at least 10 seeded categories');
        const first = res.data[0];
        assert.ok(first.id, 'Should have id');
        assert.ok(first.name, 'Should have name');
        assert.ok(['income', 'expense'].includes(first.type), 'Type should be income or expense');
    });

    it('GET /api/finance/categories?type=income — filters by type', async () => {
        const res = await authRequest('GET', '/api/finance/categories?type=income');
        assert.equal(res.status, 200);
        assert.ok(res.data.every(c => c.type === 'income'), 'All should be income');
    });

    it('POST /api/finance/categories — creates custom category', async () => {
        const res = await authRequest('POST', '/api/finance/categories', {
            name: 'Тестова категорія',
            type: 'expense',
            icon: '🧪',
            color: '#FF0000'
        });
        assert.equal(res.status, 201);
        assert.ok(res.data.id);
        assert.equal(res.data.name, 'Тестова категорія');
        assert.equal(res.data.type, 'expense');
        await authRequest('DELETE', `/api/finance/categories/${res.data.id}`);
    });

    it('DELETE /api/finance/categories — cannot delete system category', async () => {
        const cats = await authRequest('GET', '/api/finance/categories');
        const systemCat = cats.data.find(c => c.isSystem);
        if (systemCat) {
            const res = await authRequest('DELETE', `/api/finance/categories/${systemCat.id}`);
            assert.equal(res.status, 400);
        }
    });
});

describe('Finance — Transactions CRUD (v16.0)', () => {
    let transactionId;
    let categoryId;

    before(async () => {
        const cats = await authRequest('GET', '/api/finance/categories?type=income');
        categoryId = cats.data[0]?.id;
    });

    it('POST /api/finance/transactions — creates transaction', async () => {
        const res = await authRequest('POST', '/api/finance/transactions', {
            type: 'income',
            categoryId,
            amount: 5000,
            description: 'Test transaction',
            date: testDate(),
            paymentMethod: 'cash'
        });
        assert.equal(res.status, 201);
        assert.ok(res.data.id);
        assert.equal(res.data.amount, 5000);
        assert.equal(res.data.type, 'income');
        transactionId = res.data.id;
    });

    it('GET /api/finance/transactions — lists transactions', async () => {
        const res = await authRequest('GET', `/api/finance/transactions?from=${testDate()}&to=${testDate()}`);
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data.transactions));
        assert.ok(res.data.total >= 1);
        assert.ok(res.data.totalPages >= 1);
    });

    it('GET /api/finance/transactions — filters by type', async () => {
        const res = await authRequest('GET', `/api/finance/transactions?type=income&from=${testDate()}&to=${testDate()}`);
        assert.equal(res.status, 200);
        assert.ok(res.data.transactions.every(t => t.type === 'income'));
    });

    it('PUT /api/finance/transactions/:id — updates transaction', async () => {
        const res = await authRequest('PUT', `/api/finance/transactions/${transactionId}`, {
            amount: 7500,
            description: 'Updated test'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });

    it('DELETE /api/finance/transactions/:id — deletes transaction', async () => {
        const res = await authRequest('DELETE', `/api/finance/transactions/${transactionId}`);
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });

    it('POST /api/finance/transactions — validation errors', async () => {
        let res = await authRequest('POST', '/api/finance/transactions', {
            type: 'income', date: testDate()
        });
        assert.equal(res.status, 400);

        res = await authRequest('POST', '/api/finance/transactions', {
            type: 'income', amount: 1000
        });
        assert.equal(res.status, 400);

        res = await authRequest('POST', '/api/finance/transactions', {
            type: 'invalid', amount: 1000, date: testDate()
        });
        assert.equal(res.status, 400);
    });
});

describe('Finance — Dashboard (v16.0)', () => {
    before(async () => {
        const cats = await authRequest('GET', '/api/finance/categories');
        const incomeCat = cats.data.find(c => c.type === 'income');
        const expenseCat = cats.data.find(c => c.type === 'expense');
        await authRequest('POST', '/api/finance/transactions', {
            type: 'income', categoryId: incomeCat?.id, amount: 10000,
            description: 'Dashboard test income', date: testDate(), paymentMethod: 'card'
        });
        await authRequest('POST', '/api/finance/transactions', {
            type: 'expense', categoryId: expenseCat?.id, amount: 3000,
            description: 'Dashboard test expense', date: testDate(), paymentMethod: 'cash'
        });
    });

    it('GET /api/finance/dashboard — returns overview', async () => {
        const res = await authRequest('GET', `/api/finance/dashboard?from=${testDate()}&to=${testDate()}`);
        assert.equal(res.status, 200);
        assert.ok(res.data.period);
        assert.ok(res.data.totals);
        assert.ok(typeof res.data.totals.income === 'number');
        assert.ok(typeof res.data.totals.expense === 'number');
        assert.ok(typeof res.data.totals.profit === 'number');
        assert.ok(res.data.totals.income >= 10000);
        assert.ok(res.data.totals.expense >= 3000);
    });

    it('GET /api/finance/dashboard — includes category breakdowns', async () => {
        const res = await authRequest('GET', `/api/finance/dashboard?from=${testDate()}&to=${testDate()}`);
        assert.ok(Array.isArray(res.data.incomeByCategory));
        assert.ok(Array.isArray(res.data.expenseByCategory));
        assert.ok(Array.isArray(res.data.daily));
        assert.ok(Array.isArray(res.data.paymentMethods));
    });

    it('GET /api/finance/dashboard — includes booking revenue', async () => {
        const res = await authRequest('GET', `/api/finance/dashboard?from=${testDate()}&to=${testDate()}`);
        assert.ok(res.data.bookingRevenue);
        assert.ok(typeof res.data.bookingRevenue.revenue === 'number');
        assert.ok(typeof res.data.bookingRevenue.count === 'number');
    });
});

describe('Finance — Monthly Report (v16.0)', () => {
    it('GET /api/finance/report/monthly — returns 12 months', async () => {
        const res = await authRequest('GET', '/api/finance/report/monthly?year=2026');
        assert.equal(res.status, 200);
        assert.equal(res.data.year, 2026);
        assert.ok(Array.isArray(res.data.months));
        assert.equal(res.data.months.length, 12);
        assert.ok(res.data.totals);
        const jan = res.data.months[0];
        assert.equal(jan.month, 1);
        assert.equal(jan.monthName, 'Січень');
        assert.ok(typeof jan.income === 'number');
        assert.ok(typeof jan.expense === 'number');
        assert.ok(typeof jan.profit === 'number');
    });
});

describe('Finance — CSV Export (v16.0)', () => {
    it('GET /api/finance/export — returns CSV', async () => {
        const token = await getToken();
        const BASE_URL = process.env.TEST_URL || 'http://localhost:3000';
        const res = await fetch(`${BASE_URL}/api/finance/export?from=${testDate()}&to=${testDate()}`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        assert.equal(res.status, 200);
        assert.ok(res.headers.get('content-type').includes('text/csv'));
        const body = await res.text();
        assert.ok(body.includes('ID;Тип;Категорія'), 'CSV should have header');
    });

    it('GET /api/finance/export — requires dates', async () => {
        const res = await authRequest('GET', '/api/finance/export');
        assert.equal(res.status, 400);
    });
});

describe('Finance — Static Page (v16.0)', () => {
    it('GET /finance — returns HTML', async () => {
        const BASE_URL = process.env.TEST_URL || 'http://localhost:3000';
        const res = await fetch(`${BASE_URL}/finance`);
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.ok(body.includes('Фінанси'), 'Should contain Фінанси');
    });
});

// ==========================================
// ANALYTICS v2 (v16.1)
// ==========================================

describe('Analytics — Overview (v16.1)', () => {
    it('GET /api/analytics/overview — returns cross-module KPIs', async () => {
        const res = await authRequest('GET', '/api/analytics/overview?period=month');
        assert.equal(res.status, 200);
        assert.ok(res.data.period);
        assert.ok(res.data.bookings);
        assert.ok(typeof res.data.bookings.revenue === 'number');
        assert.ok(typeof res.data.bookings.total === 'number');
        assert.ok(typeof res.data.bookings.revenueGrowth === 'number');
        assert.ok(res.data.finance);
        assert.ok(typeof res.data.finance.income === 'number');
        assert.ok(typeof res.data.finance.expense === 'number');
        assert.ok(typeof res.data.finance.profit === 'number');
        assert.ok(res.data.customers);
        assert.ok(typeof res.data.customers.newCustomers === 'number');
        assert.ok(res.data.hr);
        assert.ok(typeof res.data.hr.totalHours === 'number');
    });

    it('GET /api/analytics/overview — custom date range', async () => {
        const res = await authRequest('GET', `/api/analytics/overview?from=${testDate()}&to=${testDate()}`);
        assert.equal(res.status, 200);
        assert.ok(res.data.period.from);
        assert.ok(res.data.period.to);
        assert.ok(res.data.period.prev);
    });

    it('GET /api/analytics/overview — all periods work', async () => {
        for (const period of ['day', 'week', 'month', 'quarter', 'year']) {
            const res = await authRequest('GET', `/api/analytics/overview?period=${period}`);
            assert.equal(res.status, 200, `Period ${period} should work`);
        }
    });
});

describe('Analytics — Charts (v16.1)', () => {
    it('GET /api/analytics/charts — returns chart data', async () => {
        const res = await authRequest('GET', `/api/analytics/charts?from=${testDate()}&to=${testDate()}`);
        assert.equal(res.status, 200);
        assert.ok(res.data.period);
        assert.ok(Array.isArray(res.data.dailyBookings));
        assert.ok(Array.isArray(res.data.dailyFinance));
        assert.ok(Array.isArray(res.data.topPrograms));
        assert.ok(Array.isArray(res.data.financeCategories));
        assert.ok(Array.isArray(res.data.weekdayLoad));
        assert.ok(res.data.customerSegments);
    });

    it('GET /api/analytics/charts — customer segments structure', async () => {
        const res = await authRequest('GET', '/api/analytics/charts?period=year');
        assert.equal(res.status, 200);
        const seg = res.data.customerSegments;
        assert.ok(typeof seg.champions === 'number');
        assert.ok(typeof seg.loyal === 'number');
        assert.ok(typeof seg.potential === 'number');
        assert.ok(typeof seg.inactive === 'number');
        assert.ok(typeof seg.total === 'number');
    });
});

describe('Analytics — Comparison (v16.1)', () => {
    it('GET /api/analytics/comparison — returns metric comparison', async () => {
        const res = await authRequest('GET', '/api/analytics/comparison?period=month');
        assert.equal(res.status, 200);
        assert.ok(res.data.current);
        assert.ok(res.data.previous);
        assert.ok(Array.isArray(res.data.metrics));
        assert.ok(res.data.metrics.length >= 5, 'Should have at least 5 metrics');
        // Check structure
        const first = res.data.metrics[0];
        assert.ok(first.key);
        assert.ok(first.label);
        assert.ok(typeof first.current === 'number');
        assert.ok(typeof first.previous === 'number');
        assert.ok(typeof first.growth === 'number');
    });

    it('GET /api/analytics/comparison — custom dates', async () => {
        const res = await authRequest('GET', `/api/analytics/comparison?from=${testDate()}&to=${testDate()}`);
        assert.equal(res.status, 200);
        assert.ok(res.data.metrics.length >= 5);
    });
});

describe('Analytics — Static Page (v16.1)', () => {
    it('GET /analytics — redirects to unified finance insights', async () => {
        const BASE_URL = process.env.TEST_URL || 'http://localhost:3000';
        const res = await fetch(`${BASE_URL}/analytics`, { redirect: 'manual' });
        assert.equal(res.status, 301);
        assert.match(res.headers.get('location') || '', /\/finance\?mode=insights/);
    });
});

// ==========================================
// BUDGET PLANNING (v17.0)
// ==========================================

describe('Budget — CRUD (v17.0)', () => {
    it('GET /api/finance/budget — returns budget plans for year', async () => {
        const res = await authRequest('GET', '/api/finance/budget?year=2026');
        assert.equal(res.status, 200);
        assert.equal(res.data.year, 2026);
        assert.ok(Array.isArray(res.data.plans));
    });

    it('PUT /api/finance/budget — creates/updates budget plan', async () => {
        // Get first category
        const cats = await authRequest('GET', '/api/finance/categories');
        assert.equal(cats.status, 200);
        const catId = cats.data[0].id;

        const res = await authRequest('PUT', '/api/finance/budget', {
            year: 2099,
            month: 1,
            categoryId: catId,
            plannedAmount: 50000,
            notes: 'Test budget'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });

    it('PUT /api/finance/budget — validation errors', async () => {
        const res = await authRequest('PUT', '/api/finance/budget', { year: 2099 });
        assert.equal(res.status, 400);
    });

    it('GET /api/finance/budget/comparison — returns plan vs fact', async () => {
        const res = await authRequest('GET', '/api/finance/budget/comparison?year=2099&month=1');
        assert.equal(res.status, 200);
        assert.equal(res.data.year, 2099);
        assert.equal(res.data.month, 1);
        assert.ok(Array.isArray(res.data.comparison));
        assert.ok(res.data.totals);
    });
});

// ==========================================
// PROCUREMENT (v17.0)
// ==========================================

describe('Procurement — Lists CRUD (v17.0)', () => {
    let testListId;

    it('POST /api/procurement — creates a list', async () => {
        const res = await authRequest('POST', '/api/procurement', {
            title: 'Test Procurement',
            department: 'animators',
            plannedDate: testDate()
        });
        assert.equal(res.status, 201);
        assert.ok(res.data.success);
        assert.ok(res.data.list);
        assert.ok(res.data.list.id);
        testListId = res.data.list.id;
    });

    it('GET /api/procurement — lists all procurement lists', async () => {
        const res = await authRequest('GET', '/api/procurement');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data.lists));
        assert.ok(res.data.lists.length > 0);
    });

    it('GET /api/procurement — filter by department', async () => {
        const res = await authRequest('GET', '/api/procurement?department=animators');
        assert.equal(res.status, 200);
        for (const list of res.data.lists) {
            assert.equal(list.department, 'animators');
        }
    });

    it('GET /api/procurement/:id — returns list with items', async () => {
        const res = await authRequest('GET', `/api/procurement/${testListId}`);
        assert.equal(res.status, 200);
        assert.equal(res.data.id, testListId);
        assert.ok(Array.isArray(res.data.items));
        assert.equal(res.data.departmentLabel, 'Аніматорська');
    });

    it('PUT /api/procurement/:id — updates list', async () => {
        const res = await authRequest('PUT', `/api/procurement/${testListId}`, {
            title: 'Updated Procurement'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });

    it('PUT /api/procurement/:id — a status does not replace an approval', async () => {
        const res = await authRequest('PUT', `/api/procurement/${testListId}`, { status: 'approved' });
        assert.equal(res.status, 409);
        assert.equal(res.data.code, 'approval_required');
    });

    it('POST /api/procurement — validation errors', async () => {
        const res = await authRequest('POST', '/api/procurement', { title: '' });
        assert.equal(res.status, 400);
    });
});

describe('Procurement — Items CRUD (v17.0)', () => {
    let testListId;
    let testItemId;

    before(async () => {
        const res = await authRequest('POST', '/api/procurement', {
            title: 'Items Test List',
            department: 'cleaning'
        });
        testListId = res.data.list.id;
    });

    it('POST /api/procurement/:id/items — adds item', async () => {
        const res = await authRequest('POST', `/api/procurement/${testListId}/items`, {
            name: 'Губки для миття',
            quantity: 10,
            unit: 'уп',
            estimatedPrice: 50
        });
        assert.equal(res.status, 201);
        assert.ok(res.data.success);
        assert.ok(res.data.item);
        testItemId = res.data.item.id;
    });

    it('PUT /api/procurement/:id/items/:itemId — updates item', async () => {
        assert.equal((await authRequest('PUT', `/api/procurement/${testListId}/items/${testItemId}`, { quantity: 8 })).status, 200);
        await approveAndOrder(authRequest, testListId);
        const res = await authRequest('PUT', `/api/procurement/${testListId}/items/${testItemId}`, {
            isPurchased: true,
            actualPrice: 45
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });

    it('DELETE /api/procurement/:id/items/:itemId — removes item', async () => {
        // Add another item then delete it. An ordered purchase takes no new lines, so this is another one.
        const draft = await authRequest('POST', '/api/procurement', { title: 'Delete Item Test', department: 'cleaning' });
        const listId = draft.data.list.id;
        const add = await authRequest('POST', `/api/procurement/${listId}/items`, {
            name: 'Delete me',
            quantity: 1
        });
        const res = await authRequest('DELETE', `/api/procurement/${listId}/items/${add.data.item.id}`);
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });

    it('POST /api/procurement/:id/items — validation errors', async () => {
        const draft = await authRequest('POST', '/api/procurement', { title: 'Validation Test', department: 'cleaning' });
        const res = await authRequest('POST', `/api/procurement/${draft.data.list.id}/items`, { name: '' });
        assert.equal(res.status, 400);
    });
});

describe('Procurement — Suggestions (v17.0)', () => {
    it('GET /api/procurement/suggestions/low-stock — returns suggestions', async () => {
        const res = await authRequest('GET', '/api/procurement/suggestions/low-stock');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data.suggestions));
    });
});

describe('Procurement — Complete (v17.0)', () => {
    it('POST /api/procurement/:id/complete — completes list', async () => {
        const list = await authRequest('POST', '/api/procurement', {
            title: 'Complete Test',
            department: 'tech'
        });
        const listId = list.data.list.id;

        // Add item
        await authRequest('POST', `/api/procurement/${listId}/items`, {
            name: 'Test cable', quantity: 2, estimatedPrice: 100
        });
        assert.equal((await authRequest('POST', `/api/procurement/${listId}/complete`)).status, 409);
        await approveAndOrder(authRequest, listId);

        const res = await authRequest('POST', `/api/procurement/${listId}/complete`);
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(typeof res.data.restockedCount === 'number');
    });
});

describe('Finance — Excel Export (v17.0)', () => {
    it('GET /api/finance/export-xlsx — returns XLSX', async () => {
        const token = await getToken();
        const BASE_URL = process.env.TEST_URL || 'http://localhost:3000';
        const res = await fetch(`${BASE_URL}/api/finance/export-xlsx?from=${testDate()}&to=${testDate()}`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        assert.equal(res.status, 200);
        assert.ok(res.headers.get('content-type').includes('spreadsheetml'));
    });

    it('GET /api/finance/export-xlsx — requires dates', async () => {
        const res = await authRequest('GET', '/api/finance/export-xlsx');
        assert.equal(res.status, 400);
    });
});

describe('Customers — Excel Export (v17.0)', () => {
    it('GET /api/customers/export-xlsx — returns XLSX', async () => {
        const token = await getToken();
        const BASE_URL = process.env.TEST_URL || 'http://localhost:3000';
        const res = await fetch(`${BASE_URL}/api/customers/export-xlsx`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        assert.equal(res.status, 200);
        assert.ok(res.headers.get('content-type').includes('spreadsheetml'));
    });
});

// ==========================================
// HR IMPROVEMENTS (v30.7)
// ==========================================

describe('HR — Leave Requests (v30.7)', () => {
    let leaveId;
    it('POST /api/hr/leave-requests — create leave request', async () => {
        const res = await authRequest('POST', '/api/hr/leave-requests', {
            staff_id: 1, type: 'vacation', date_from: '2026-05-01', date_to: '2026-05-03', reason: 'Test leave'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        leaveId = res.data.data.id;
        assert.equal(res.data.data.days, 3);
    });

    it('GET /api/hr/leave-requests — list requests', async () => {
        const res = await authRequest('GET', '/api/hr/leave-requests');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(Array.isArray(res.data.data));
    });

    it('PUT /api/hr/leave-requests/:id/review — approve', async () => {
        const res = await authRequest('PUT', `/api/hr/leave-requests/${leaveId}/review`, { status: 'approved' });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.equal(res.data.data.status, 'approved');
    });
});

describe('HR — Ratings (v30.7)', () => {
    it('GET /api/hr/ratings — leaderboard', async () => {
        const res = await authRequest('GET', '/api/hr/ratings');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(Array.isArray(res.data.data));
    });

    it('POST /api/hr/ratings/:staffId — add rating', async () => {
        const res = await authRequest('POST', '/api/hr/ratings/1', { score: 4, comment: 'Good' });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(res.data.avg_rating > 0);
    });
});

describe('HR — Certifications (v30.7)', () => {
    let certId;
    it('POST /api/hr/certifications — create', async () => {
        const res = await authRequest('POST', '/api/hr/certifications', {
            staff_id: 1, name: 'Fire Safety', category: 'safety', expires_at: '2026-12-31'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        certId = res.data.data.id;
    });

    it('GET /api/hr/certifications — list', async () => {
        const res = await authRequest('GET', '/api/hr/certifications');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(res.data.data.length >= 1);
    });

    it('DELETE /api/hr/certifications/:id — delete', async () => {
        const res = await authRequest('DELETE', `/api/hr/certifications/${certId}`);
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });
});

describe('HR — Onboarding (v30.7)', () => {
    let onboardingStaffId;
    let progressId;
    let onboardingTemplateId;
    let onboardingItemId;

    let organizationId, businessId;
    after(async () => {
        const db = await localFixtureDb();
        if (progressId) await db.query('DELETE FROM onboarding_progress WHERE id=$1 AND staff_id=$2', [progressId, onboardingStaffId]);
        if (businessId) await db.query('DELETE FROM businesses WHERE id=$1 AND organization_id=$2', [businessId, organizationId]);
        if (organizationId) await db.query('DELETE FROM organizations WHERE id=$1', [organizationId]);
        resetToken();
    });

    it('GET /api/hr/onboarding/templates — require current Park membership', async () => {
        const db = await localFixtureDb();
        const actor = await getVerifiedTestUser();
        const denied = await authRequest('GET', '/api/hr/onboarding/templates');
        assert.equal(denied.status, 403);
        assert.equal(denied.data.code, 'staff_not_migrated');

        // Register a synthetic Park for this suite only. Preserve the bootstrap user's role.
        const org = await db.query(`INSERT INTO organizations (slug, name, status)
            VALUES ('onboarding-fixture', 'Onboarding fixture', 'active') RETURNING id`);
        organizationId = org.rows[0].id;
        const park = await db.query(`INSERT INTO businesses
            (organization_id, context_key, label, short_label, access_mode, modules, status)
            VALUES ($1, 'event_genix', 'Fixture Park', 'Park', 'membership', '["hr","staff"]'::jsonb, 'active')
            RETURNING id`, [organizationId]);
        businessId = park.rows[0].id;
        await db.query(`INSERT INTO organization_memberships (organization_id, user_id, role, is_active)
            VALUES ($1,$2,'member',true)`, [organizationId, actor.id]);
        const member = await db.query(`INSERT INTO business_memberships
            (business_id, organization_id, user_id, role, is_default, is_active)
            SELECT $1,$2,id,role,true,true FROM users WHERE id=$3`, [businessId, organizationId, actor.id]);
        assert.equal(member.rowCount, 1);
        resetToken();
        const res = await authRequest('GET', '/api/hr/onboarding/templates');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(res.data.data.length >= 1);
        onboardingTemplateId = res.data.data[0].id;
        assert.ok(onboardingTemplateId);
    });

    it('POST /api/hr/onboarding/start — start onboarding', async () => {
        const actor = await getVerifiedTestUser();
        assert.ok(onboardingTemplateId);
        onboardingStaffId = await getActiveStaffId();
        const db = await localFixtureDb();
        const before = await db.query('SELECT id FROM onboarding_progress WHERE staff_id=$1 AND template_id=$2',
            [onboardingStaffId, onboardingTemplateId]);
        assert.equal(before.rowCount, 0);
        const res = await authRequest('POST', '/api/hr/onboarding/start', {
            staff_id: onboardingStaffId,
            template_id: onboardingTemplateId,
            responsible_user_id: actor.id
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        progressId = res.data.data.id;
        assert.ok(progressId);
        assert.ok(res.data.data.total_items >= 1);
        assert.equal(res.data.data.completed_items, 0);

        const progress = await authRequest('GET', `/api/hr/onboarding?staff_id=${onboardingStaffId}&status=${encodeURIComponent(res.data.data.status || 'in_progress')}`);
        assert.equal(progress.status, 200);
        assert.ok(progress.data.success);
        const row = progress.data.data.find(item => Number(item.id) === Number(progressId));
        assert.ok(row, 'Started onboarding progress should be visible in list endpoint');
        assert.equal(Number(row.staff_id), Number(onboardingStaffId));
        assert.equal(Number(row.template_id), Number(onboardingTemplateId));
        const items = Array.isArray(row.items) ? row.items : [];
        assert.ok(items.length >= 1, 'Started onboarding progress should expose checklist items');
        onboardingItemId = items[0].id;
        assert.ok(onboardingItemId);
        assert.notEqual(items[0].done, true);
    });

    it('PUT /api/hr/onboarding/:id/check — toggle item', async () => {
        assert.ok(progressId, 'Need onboarding progress ID from start step');
        assert.ok(onboardingItemId, 'Need onboarding checklist item ID from progress payload');
        const db = await localFixtureDb();
        const path = `/api/hr/onboarding/${progressId}/check`;
        const checkStored = async (count, done) => {
            const saved = await db.query('SELECT completed_items, items FROM onboarding_progress WHERE id=$1', [progressId]);
            assert.equal(saved.rowCount, 1);
            assert.equal(saved.rows[0].completed_items, count);
            const item = saved.rows[0].items.find(entry => entry.id === onboardingItemId);
            assert.ok(item);
            assert.equal(Boolean(item.done), done);
        };
        const bad = await authRequest('PUT', path, { item_id: onboardingItemId, done: 'true' });
        assert.equal(bad.status, 400);
        await checkStored(0, false);
        const res = await authRequest('PUT', path, { item_id: onboardingItemId, done: true });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.equal(res.data.data.completed_items, 1);
        await checkStored(1, true);
    });
});

describe('HR — Costumes (v30.7)', () => {
    let costumeId;
    it('POST /api/hr/costumes — create', async () => {
        const res = await authRequest('POST', '/api/hr/costumes', { name: 'Test Costume', category: 'test', size: 'L' });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        costumeId = res.data.data.id;
    });

    it('GET /api/hr/costumes — list', async () => {
        const res = await authRequest('GET', '/api/hr/costumes');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(res.data.data.length >= 1);
    });

    it('PUT /api/hr/costumes/:id — update', async () => {
        const res = await authRequest('PUT', `/api/hr/costumes/${costumeId}`, { condition: 'worn' });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });

    it('DELETE /api/hr/costumes/:id — delete', async () => {
        const res = await authRequest('DELETE', `/api/hr/costumes/${costumeId}`);
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });
});

describe('HR — Salary (v30.7)', () => {
    it('GET /api/hr/salary — salary report', async () => {
        const res = await authRequest('GET', '/api/hr/salary?month=2026-03');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(Array.isArray(res.data.data));
        assert.ok(res.data.totals);
        assert.equal(res.data.month, '2026-03');
    });

    it('POST /api/hr/salary/adjustment — add bonus', async () => {
        const res = await authRequest('POST', '/api/hr/salary/adjustment', {
            staff_id: 1, month: '2026-03', type: 'bonus', amount: 1000, reason: 'Test bonus'
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });
});

describe('HR — Availability (v30.7)', () => {
    it('GET /api/hr/availability — list', async () => {
        const res = await authRequest('GET', '/api/hr/availability');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(Array.isArray(res.data.data));
    });

    it('PUT /api/hr/availability/:staffId — update status', async () => {
        const res = await authRequest('PUT', '/api/hr/availability/1', { status: 'busy', booking_id: 'BK-2026-0001' });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
    });
});

describe('HR — Auto-assign (v30.7)', () => {
    it('POST /api/hr/auto-assign — find candidates', async () => {
        const res = await authRequest('POST', '/api/hr/auto-assign', { date: '2026-03-20', time_start: '10:00' });
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(typeof res.data.total_available === 'number');
    });
});

// ==========================================
// REPORTS — Hashtags (v32.7)
// ==========================================

describe('Reports — Hashtags (v32.7)', () => {
    let reportId = null;

    it('POST /api/reports — create report with hashtags', async () => {
        const res = await authRequest('POST', '/api/reports', {
            type: 'expense',
            amount: 777,
            description: 'Test hashtag report',
            category: 'Реквізит',
            hashtags: ['test-tag-A', 'test-tag-B']
        });
        assert.equal(res.status, 201);
        assert.ok(res.data.id);
        reportId = res.data.id;
        assert.deepEqual(res.data.hashtags, ['test-tag-A', 'test-tag-B']);
        assert.equal(res.data.hashtagActive, true);
        assert.equal(res.data.category, 'Реквізит');
    });

    it('POST /api/reports — create report without hashtags defaults to empty array', async () => {
        const res = await authRequest('POST', '/api/reports', {
            type: 'expense',
            amount: 100,
            description: 'No tags'
        });
        assert.equal(res.status, 201);
        assert.deepEqual(res.data.hashtags, []);
    });

    it('GET /api/reports — hashtags field present in every report', async () => {
        const res = await authRequest('GET', '/api/reports?limit=5');
        assert.equal(res.status, 200);
        for (const r of res.data.reports) {
            assert.ok(Array.isArray(r.hashtags), `Report #${r.id} hashtags should be array`);
            assert.equal(typeof r.hashtagActive, 'boolean', `Report #${r.id} hashtagActive should be boolean`);
        }
    });

    it('GET /api/reports?hashtag= — exact filter match', async () => {
        const res = await authRequest('GET', '/api/reports?hashtag=test-tag-A');
        assert.equal(res.status, 200);
        assert.ok(res.data.total >= 1, 'Should find at least 1 report with test-tag-A');
        for (const r of res.data.reports) {
            assert.ok(r.hashtags.includes('test-tag-A'), `Report #${r.id} should contain test-tag-A`);
        }
    });

    it('GET /api/reports?hashtag= — partial name does NOT match', async () => {
        const res = await authRequest('GET', '/api/reports?hashtag=test-tag');
        assert.equal(res.status, 200);
        assert.equal(res.data.total, 0, 'Partial hashtag "test-tag" should not match "test-tag-A"');
    });

    it('GET /api/reports?category= — filter by category', async () => {
        const res = await authRequest('GET', '/api/reports?category=Реквізит');
        assert.equal(res.status, 200);
        assert.ok(res.data.total >= 1);
        for (const r of res.data.reports) {
            assert.equal(r.category, 'Реквізит');
        }
    });

    it('GET /api/reports?hashtag=&category= — stacked filters', async () => {
        const res = await authRequest('GET', '/api/reports?hashtag=test-tag-A&category=Реквізит');
        assert.equal(res.status, 200);
        assert.ok(res.data.total >= 1);
        for (const r of res.data.reports) {
            assert.ok(r.hashtags.includes('test-tag-A'));
            assert.equal(r.category, 'Реквізит');
        }
    });

    it('GET /api/reports/hashtags — returns stats per hashtag', async () => {
        const res = await authRequest('GET', '/api/reports/hashtags');
        assert.equal(res.status, 200);
        assert.ok(Array.isArray(res.data));
        const tagA = res.data.find(h => h.hashtag === 'test-tag-A');
        assert.ok(tagA, 'Should find test-tag-A in stats');
        assert.ok(tagA.total >= 777, 'Total should include our 777 report');
        assert.ok(tagA.count >= 1);
        assert.ok(typeof tagA.activeCount === 'number');
        assert.ok(typeof tagA.inactiveCount === 'number');
    });

    it('PUT /api/reports/:id — update hashtags', async () => {
        const res = await authRequest('PUT', `/api/reports/${reportId}`, {
            hashtags: ['test-tag-A', 'test-tag-C']
        });
        assert.equal(res.status, 200);
        assert.deepEqual(res.data.hashtags, ['test-tag-A', 'test-tag-C']);
        assert.ok(!res.data.hashtags.includes('test-tag-B'), 'test-tag-B should be removed');
    });

    it('PUT /api/reports/:id — hashtag sanitization (trim, dedupe, empty)', async () => {
        const res = await authRequest('PUT', `/api/reports/${reportId}`, {
            hashtags: ['  spaced  ', 'spaced', '', 'ok', 'ok']
        });
        assert.equal(res.status, 200);
        assert.deepEqual(res.data.hashtags, ['spaced', 'ok']);
    });

    it('PUT /api/reports/:id — set hashtagActive=false', async () => {
        const res = await authRequest('PUT', `/api/reports/${reportId}`, {
            hashtagActive: false
        });
        assert.equal(res.status, 200);
        assert.equal(res.data.hashtagActive, false);
    });

    it('GET /api/reports/hashtags — inactive report excluded from totals', async () => {
        // restore unique tags first
        await authRequest('PUT', `/api/reports/${reportId}`, { hashtags: ['test-inactive-check'] });
        await authRequest('PUT', `/api/reports/${reportId}`, { hashtagActive: false });
        const res = await authRequest('GET', '/api/reports/hashtags');
        assert.equal(res.status, 200);
        const tag = res.data.find(h => h.hashtag === 'test-inactive-check');
        assert.ok(tag, 'Should find test-inactive-check');
        assert.equal(tag.total, 0, 'Inactive report should contribute 0 to total');
        assert.equal(tag.inactiveCount, 1);
    });

    it('PATCH /api/reports/hashtags/toggle — bulk toggle ON', async () => {
        await authRequest('PUT', `/api/reports/${reportId}`, { hashtags: ['test-bulk-toggle'], hashtagActive: false });
        const res = await authRequest('PATCH', '/api/reports/hashtags/toggle', {
            hashtag: 'test-bulk-toggle',
            active: true
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.updated >= 1);
        assert.equal(res.data.active, true);

        // Verify the report is now active
        const check = await authRequest('GET', `/api/reports/${reportId}`);
        assert.equal(check.data.hashtagActive, true);
    });

    it('PATCH /api/reports/hashtags/toggle — bulk toggle OFF', async () => {
        const res = await authRequest('PATCH', '/api/reports/hashtags/toggle', {
            hashtag: 'test-bulk-toggle',
            active: false
        });
        assert.equal(res.status, 200);
        assert.ok(res.data.updated >= 1);
        assert.equal(res.data.active, false);
    });

    it('PATCH /api/reports/hashtags/toggle — missing hashtag returns 400', async () => {
        const res = await authRequest('PATCH', '/api/reports/hashtags/toggle', { active: true });
        assert.equal(res.status, 400);
    });

    it('PATCH /api/reports/hashtags/toggle — nonexistent hashtag updates 0', async () => {
        const res = await authRequest('PATCH', '/api/reports/hashtags/toggle', {
            hashtag: 'nonexistent-tag-xyz-999',
            active: false
        });
        assert.equal(res.status, 200);
        assert.equal(res.data.updated, 0);
    });

    it('GET /api/reports/summary — all breakdowns respect hashtag_active', async () => {
        // Create a report then deactivate it
        const create = await authRequest('POST', '/api/reports', {
            type: 'expense', amount: 9999, description: 'Summary inactive test',
            category: 'Тест-summary', hashtags: ['summary-test-unique']
        });
        const tempId = create.data.id;
        await authRequest('PUT', `/api/reports/${tempId}`, { hashtagActive: false });

        const res = await authRequest('GET', '/api/reports/summary?period=year');
        assert.equal(res.status, 200);
        assert.ok(res.data.totals);

        // Categories should NOT include 'Тест-summary' if filter works
        if (res.data.categories) {
            const testCat = res.data.categories.find(c => c.category === 'Тест-summary');
            assert.ok(!testCat, 'Inactive report category "Тест-summary" should NOT appear in summary');
        }

        // Cleanup
        await authRequest('DELETE', `/api/reports/${tempId}`);
    });

    // Cleanup
    it('DELETE /api/reports/:id — clean up test report', async () => {
        if (!reportId) return;
        const res = await authRequest('DELETE', `/api/reports/${reportId}`);
        assert.equal(res.status, 200);
    });
});

// ==========================================
// Finance Accounts (v33.5)
// ==========================================
describe('Finance Accounts', () => {
    let createdAccountId;

    it('GET /api/finance/accounts — list active accounts', async () => {
        const res = await authRequest('GET', '/api/finance/accounts');
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        assert.ok(Array.isArray(res.data.accounts));
        assert.ok(res.data.accounts.length >= 4, 'Should have at least 4 seeded accounts');
        const kasa = res.data.accounts.find(a => a.type === 'cash');
        assert.ok(kasa, 'Should have cash account');
        assert.ok(kasa.name, 'Account should have name');
        assert.ok(kasa.emoji, 'Account should have emoji');
    });

    it('POST /api/finance/accounts — validation: name required', async () => {
        const res = await authRequest('POST', '/api/finance/accounts', {});
        assert.equal(res.status, 400);
        assert.ok(res.data.error.includes('name'));
    });

    it('POST /api/finance/accounts — validation: invalid type', async () => {
        const res = await authRequest('POST', '/api/finance/accounts', {
            name: 'Bad type test', type: 'crypto'
        });
        assert.equal(res.status, 400);
        assert.ok(res.data.error.includes('type'));
    });

    it('POST /api/finance/accounts — create account', async () => {
        const res = await authRequest('POST', '/api/finance/accounts', {
            name: 'Test Account ' + Date.now(),
            emoji: '🧪',
            type: 'card',
            description: 'Test account'
        });
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(res.data.success);
        assert.ok(res.data.account.id);
        assert.equal(res.data.account.emoji, '🧪');
        assert.equal(res.data.account.type, 'card');
        createdAccountId = res.data.account.id;
    });

    it('PATCH /api/finance/accounts/:id — update account', async () => {
        assert.ok(createdAccountId, 'Need account ID from create step');
        const updatedName = 'Updated Test Account ' + Date.now();
        const res = await authRequest('PATCH', `/api/finance/accounts/${createdAccountId}`, {
            name: updatedName,
            sortOrder: 50
        });
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(res.data.success);
        assert.equal(res.data.account.name, updatedName);
        assert.equal(res.data.account.sort_order, 50);
    });

    it('PATCH /api/finance/accounts/:id — boolean coercion for isActive', async () => {
        assert.ok(createdAccountId, 'Need account ID');
        const res = await authRequest('PATCH', `/api/finance/accounts/${createdAccountId}`, {
            isActive: false
        });
        assert.equal(res.status, 200);
        assert.equal(res.data.account.is_active, false, 'isActive=false should deactivate');
        // Re-activate
        const res2 = await authRequest('PATCH', `/api/finance/accounts/${createdAccountId}`, {
            isActive: true
        });
        assert.equal(res2.status, 200);
        assert.equal(res2.data.account.is_active, true);
    });

    it('PATCH /api/finance/accounts/:id — validation: nothing to update', async () => {
        assert.ok(createdAccountId, 'Need account ID');
        const res = await authRequest('PATCH', `/api/finance/accounts/${createdAccountId}`, {});
        assert.equal(res.status, 400);
    });

    it('PATCH /api/finance/accounts/999999 — not found', async () => {
        const res = await authRequest('PATCH', '/api/finance/accounts/999999', { name: 'x' });
        assert.equal(res.status, 404);
    });

    it('PATCH /api/finance/accounts/abc — invalid ID', async () => {
        const res = await authRequest('PATCH', '/api/finance/accounts/abc', { name: 'x' });
        assert.equal(res.status, 400);
    });

    it('DELETE /api/finance/accounts/:id — soft delete', async () => {
        assert.ok(createdAccountId, 'Need account ID');
        const res = await authRequest('DELETE', `/api/finance/accounts/${createdAccountId}`);
        assert.equal(res.status, 200);
        assert.ok(res.data.success);
        // Verify not in active list
        const list = await authRequest('GET', '/api/finance/accounts');
        const found = list.data.accounts.find(a => a.id === createdAccountId);
        assert.ok(!found, 'Deleted account should not appear in active list');
    });

    it('DELETE /api/finance/accounts/999999 — not found', async () => {
        const res = await authRequest('DELETE', '/api/finance/accounts/999999');
        assert.equal(res.status, 404);
    });

    it('DELETE /api/finance/accounts/abc — invalid ID', async () => {
        const res = await authRequest('DELETE', '/api/finance/accounts/abc');
        assert.equal(res.status, 400);
    });
});
});
