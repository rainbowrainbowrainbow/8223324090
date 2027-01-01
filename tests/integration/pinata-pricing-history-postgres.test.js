'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { after, before, describe, it } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { authRequest } = require('../helpers');
const { loadPinataServicePages } = require('../../services/bookingPinataCatalog');

const date = '2099-03-14';
const room = 'Жовтий стіл';
const roomResourceId = 'room-yellow-table';
const lineId = 'pinata-history-line';
const menuPosition = { title: 'Fixture menu', quantity: 1, unitPrice: 100 };
const isolated = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

describe('Historical pinata pricing over HTTP and PostgreSQL', { skip: !isolated }, () => {
    let pool;

    before(async () => {
        const testDb = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, {
            ...process.env,
            DATABASE_URL: ''
        });
        pool = new Pool({
            connectionString: testDb.url.toString(),
            ssl: testDb.isLocal ? false : { rejectUnauthorized: false }
        });
        await pool.query(`
            INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet)
            VALUES ('event_genix', $1, $2, 'Pinata pricing fixture', '#FF0000', false)
        `, [date, lineId]);
        await pool.query(`
            INSERT INTO price_rules (code, name, value, product_id, effective_from)
            VALUES
                ('pinata_fixture_standard', 'Fixture standard', 900, 'pinata', $1),
                ('pinata_fixture_custom', 'Fixture custom', 1200, 'pinata_custom', $1)
        `, [date]);
        await pool.query(`
            UPDATE catalog_pages SET price_label = 'M 400 ₴ · L 600 ₴'
            WHERE catalog_id = 'pinyata' AND title = 'Наповнення до піньят'
        `);
    });

    after(async () => pool?.end());

    async function insertPinata({ id, time, number, program = 'pinata', filler = '2M',
        fillerNumber = null, price, extra = {}, banquetMenu = null }) {
        await pool.query(`
            INSERT INTO bookings (id, date, time, line_id, program_id, program_code,
                label, program_name, category, duration, price, hosts, room, room_resource_id,
                status, pinata_mode, pinata_number, pinata_filler, extra_data, banquet_menu, pinata_filler_number)
            VALUES ($1, $2, $3, $4, $5, 'PIN', $6, $6, 'pinata', 15, $7, 1, $8, $9,
                'confirmed', 'park', $10, $11, $12::jsonb, $13, $14)
        `, [id, date, time, lineId, program, `Піньята №${number}`, price, room, roomResourceId,
            number, filler, JSON.stringify(extra), banquetMenu, fillerNumber]);
    }

    async function readBooking(id) {
        const result = await pool.query('SELECT * FROM bookings WHERE id = $1', [id]);
        assert.equal(result.rowCount, 1);
        return result.rows[0];
    }

    it('saves only a note on historical model №535 at 1000 UAH', async () => {
        const id = 'pinata-history-535';
        await insertPinata({ id, time: '12:00', number: '535', program: 'pinata_custom', price: 1000 });
        const result = await authRequest('PUT', `/api/bookings/${id}?businessContext=event_genix`, {
            notes: 'A note on the historical booking'
        });
        assert.equal(result.status, 200, JSON.stringify(result.data));
        const saved = await readBooking(id);
        assert.equal(saved.notes, 'A note on the historical booking');
        assert.equal(Number(saved.price), 1000);
    });

    it('keeps the new filler and price when a concurrent request updates only the note', async () => {
        const id = 'pinata-history-concurrent';
        const endpoint = `/api/bookings/${id}?businessContext=event_genix`;
        const notes = 'Notes saved while the filler was being changed';
        await insertPinata({ id, time: '11:00', number: '525', filler: '1M', price: 1300 });

        async function waitForBookingLocks(expected) {
            const deadline = Date.now() + 10000;
            while (Date.now() < deadline) {
                const { rows: [state] } = await pool.query(`
                    SELECT count(*)::int AS waiting FROM pg_stat_activity
                    WHERE datname = current_database() AND wait_event_type = 'Lock'
                      AND query LIKE 'SELECT * FROM bookings WHERE id = $1% FOR UPDATE'
                `);
                if (state.waiting === expected) return;
                await delay(25);
            }
            assert.fail(`Expected ${expected} booking updates waiting for the row lock`);
        }

        const blocker = await pool.connect();
        const requests = [];
        try {
            await blocker.query('BEGIN');
            await blocker.query('SELECT id FROM bookings WHERE id = $1 FOR UPDATE', [id]);
            requests.push(authRequest('PUT', endpoint, { pinataFiller: '1L' }));
            await waitForBookingLocks(1);
            requests.push(authRequest('PUT', endpoint, { notes }));
            await waitForBookingLocks(2);
        } finally {
            await blocker.query('ROLLBACK');
            blocker.release();
            await Promise.allSettled(requests);
        }
        const [fillerUpdate, noteUpdate] = await Promise.all(requests);
        assert.equal(fillerUpdate.status, 200, JSON.stringify(fillerUpdate.data));
        assert.equal(Number(fillerUpdate.data.booking.price), 1500);
        assert.equal(noteUpdate.status, 200, JSON.stringify(noteUpdate.data));
        const saved = await readBooking(id);
        assert.equal(saved.notes, notes);
        assert.equal(saved.pinata_filler, '1L');
        assert.equal(Number(saved.price), 1500);
    });

    async function seedGroup(groupId, primaryId, activityId = null) {
        const group = await pool.query(`
            WITH new_group AS (
                INSERT INTO banquet_groups (id, primary_booking_id, date, room, room_resource_id, guest_arrival_time)
                VALUES ($1, $2, $3, $4, $5, '13:30') RETURNING id, updated_at
            ), members AS (
                INSERT INTO banquet_group_bookings (group_id, booking_id, role, sort_order)
                SELECT id, $2, 'primary', 10 FROM new_group
                UNION ALL
                SELECT id, $6::varchar, 'activity', 20 FROM new_group WHERE $6 IS NOT NULL
            )
            SELECT updated_at FROM new_group
        `, [groupId, primaryId, date, room, roomResourceId, activityId]);
        return group.rows[0].updated_at.toISOString();
    }

    it('keeps each banquet pinata price when the schedule and menu change', async () => {
        const groupId = 'pinata-history-banquet';
        const primaryId = 'pinata-history-2xl';
        const activityId = 'pinata-history-2m';
        await insertPinata({ id: primaryId, time: '14:00', number: '531', filler: '2XL', price: 800,
            extra: { bookingPackage: { schemaVersion: 2, programBasePrice: 700, positionsSubtotal: 100,
                entrySubtotal: 0, finalTotal: 800, menuPositions: [menuPosition] } } });
        await insertPinata({ id: activityId, time: '15:00', number: 'P-32', price: 700 });
        const expectedGroupUpdatedAt = await seedGroup(groupId, primaryId, activityId);

        const result = await authRequest('PUT', `/api/banquets/${groupId}/booking-set?businessContext=event_genix`, {
            primaryBookingId: primaryId,
            primaryPatch: { menuPositions: [{ ...menuPosition, quantity: 3 }] },
            activities: [
                { bookingId: activityId, time: '15:15', pinataNumber: '№532', price: 1 },
                { date, time: '15:45', lineId, room, roomResourceId, programId: 'pinata', programCode: 'PIN',
                    label: 'New group activity', category: 'pinata', duration: 15, pinataMode: 'park',
                    pinataNumber: '530', pinataFiller: '2M', price: 1 }
            ],
            expectedGroupUpdatedAt
        });
        assert.equal(result.status, 200, JSON.stringify(result.data));
        const [primary, activity] = await Promise.all([readBooking(primaryId), readBooking(activityId)]);
        const bookingPackage = primary.extra_data.bookingPackage;
        assert.equal(bookingPackage.programBasePrice, 700);
        assert.equal(bookingPackage.positionsSubtotal, 300);
        assert.equal(bookingPackage.finalTotal, 1000);
        assert.equal(Number(primary.price), 1000);
        assert.equal(primary.extra_data.priceSnapshot.finalPrice, 1000);
        assert.equal(activity.time, '15:15');
        assert.equal(Number(activity.price), 700);
        const newActivity = result.data.activityBookings.find(booking => booking.id !== activityId);
        assert.ok(newActivity);
        assert.equal(Number((await readBooking(newActivity.id)).price), 900);
        assert.equal(activity.extra_data.multiActivity.totalPrice, 2600);
    });

    it('recovers the base from the stored subtotals when the date changes', async () => {
        const id = 'pinata-history-missing-base';
        const newDate = '2099-03-15';
        await insertPinata({ id, time: '12:30', number: '534', price: 800,
            extra: { booking_package: { schema_version: 2, positions_subtotal: 100, entry_subtotal: 0,
                final_total: 800, menu_positions: [menuPosition] } } });
        const result = await authRequest('PUT', `/api/bookings/${id}?businessContext=event_genix`, {
            date: newDate
        });
        assert.equal(result.status, 200, JSON.stringify(result.data));
        const saved = await readBooking(id);
        assert.equal(saved.date, newDate);
        assert.equal(Number(saved.price), 800);
        assert.equal(saved.extra_data.bookingPackage.programBasePrice, 700);
    });

    it('identifies an opaque legacy banquet total and rolls back the edit', async () => {
        const id = 'pinata-history-opaque';
        const groupId = 'pinata-history-opaque-banquet';
        await insertPinata({ id, time: '17:00', number: '533', price: 1800,
            banquetMenu: 'Legacy text without a subtotal' });
        const expectedGroupUpdatedAt = await seedGroup(groupId, id);
        const result = await authRequest('PUT', `/api/banquets/${groupId}/booking-set?businessContext=event_genix`, {
            primaryBookingId: id,
            primaryPatch: { time: '17:15' },
            activities: [],
            expectedGroupUpdatedAt
        });
        assert.equal(result.status, 422, JSON.stringify(result.data));
        assert.equal(result.data.code, 'HISTORICAL_PINATA_PRICE_UNRESOLVED');
        assert.equal(result.data.details.bookingId, id);
        const saved = await readBooking(id);
        assert.equal(Number(saved.price), 1800);
        assert.equal(saved.time, '17:00');

        await pool.query(`UPDATE bookings SET extra_data = $2::jsonb WHERE id = $1`, [
            id, JSON.stringify({ pinataCatalogQuote: { number: '533', filler: '2M', total: 700 } })
        ]);
        const opaqueMenu = await authRequest('PUT', `/api/banquets/${groupId}/booking-set?businessContext=event_genix`, {
            primaryBookingId: id,
            primaryPatch: { time: '17:15' },
            activities: [],
            expectedGroupUpdatedAt
        });
        assert.equal(opaqueMenu.status, 422, JSON.stringify(opaqueMenu.data));
        assert.equal(opaqueMenu.data.code, 'HISTORICAL_PINATA_PRICE_UNRESOLVED');
        assert.equal(Number((await readBooking(id)).price), 1800);

        const itemizedMenu = await authRequest('PUT', `/api/banquets/${groupId}/booking-set?businessContext=event_genix`, {
            primaryBookingId: id,
            primaryPatch: { menuPositions: [menuPosition] },
            activities: [],
            expectedGroupUpdatedAt
        });
        assert.equal(itemizedMenu.status, 200, JSON.stringify(itemizedMenu.data));
        const itemized = await readBooking(id);
        assert.equal(itemized.extra_data.bookingPackage.programBasePrice, 700);
        assert.equal(Number(itemized.price), 800);
    });

    it('recognizes a customer-owned filler alias and reprices an actual filler number change', async () => {
        const id = 'pinata-history-filler-number';
        await insertPinata({ id, time: '13:00', number: '536', filler: null, fillerNumber: 'Свій наповнювач',
            price: 700, extra: { pinataCatalogQuote: { number: '536', filler: 'client_filler', total: 700 } } });
        const preserved = await authRequest('PUT', `/api/bookings/${id}?businessContext=event_genix`, {
            pinataFillerNumber: 'client_filler', price: 1,
            extraData: { pinataCatalogQuote: { number: '536', filler: 'client_filler', total: 1 } }
        });
        assert.equal(preserved.status, 200, JSON.stringify(preserved.data));
        let saved = await readBooking(id);
        assert.equal(Number(saved.price), 700);
        assert.equal(saved.extra_data.pinataCatalogQuote.total, 700);

        const changed = await authRequest('PUT', `/api/bookings/${id}?businessContext=event_genix`, {
            pinataFillerNumber: 'new-number'
        });
        assert.equal(changed.status, 200, JSON.stringify(changed.data));
        saved = await readBooking(id);
        assert.equal(saved.pinata_filler_number, 'new-number');
        assert.equal(Number(saved.price), 900);
    });

    it('prices a new Minecraft 2 №525 booking and a changed filler from the catalog', async () => {
        const pinataCatalogQuote = { programId: 'pinata', number: '525', filler: '1M', total: 1 };
        const created = await authRequest('POST', '/api/bookings?businessContext=event_genix', {
            date, time: '16:00', lineId, room, roomResourceId, programId: 'pinata', programCode: 'PIN',
            label: 'Minecraft 2 №525', programName: 'Minecraft 2', category: 'pinata', duration: 15,
            pinataMode: 'park', pinataNumber: '525', pinataFiller: '1M', price: 1,
            extraData: { pinataCatalogQuote }, skipNotification: true
        });
        assert.equal(created.status, 200, JSON.stringify(created.data));
        const id = created.data.booking.id;
        assert.equal(Number((await readBooking(id)).price), 1300);

        const result = await authRequest('PUT', `/api/bookings/${id}?businessContext=event_genix`, {
            pinataFiller: '1L', price: 1
        });
        assert.equal(result.status, 200, JSON.stringify(result.data));
        const saved = await readBooking(id);
        assert.equal(saved.pinata_filler, '1L');
        assert.equal(Number(saved.price), 1500);
        assert.equal(saved.extra_data.pinataCatalogQuote.filler, '1L');
        assert.equal(saved.extra_data.pinataCatalogQuote.total, 1500);
    });

    const PINATA_RULES = ['pinata_client_service', 'pinata_filler_m', 'pinata_filler_l'];
    const seedSql = fs.readFileSync(path.join(__dirname, '../../db/migrations/541_pinata_service_price_rules.sql'), 'utf8');

    async function seededPrices() {
        const { rows } = await pool.query('SELECT code, value FROM price_rules WHERE code = ANY($1::text[])', [PINATA_RULES]);
        const byCode = Object.fromEntries(rows.map(row => [row.code, row.value]));
        return PINATA_RULES.map(code => byCode[code]);
    }

    it('copies the current page prices into the price centre without changing any amount', async () => {
        await pool.query(`
            INSERT INTO catalog_pages (catalog_id, page_number, title, price, price_label)
            VALUES ('pinyata', 901, 'Допомога з вашою піньятою', 450, 'від 450 ₴'),
                   ('pinyata', 902, 'Наповнення до піньят', NULL, NULL)
        `);
        try {
            const labels = [
                ['M 1\u00a0400 ₴ · L 1 600 ₴', [450, 1400, 1600]],
                ['M 400 ₴ · L 600 ₴', [450, 400, 600]],
                ['M 0 ₴ · L 700 ₴', [450, 400, 700]],
                ['за домовленістю', [450, 400, 600]]
            ];
            for (const [label, expected] of labels) {
                await pool.query("UPDATE catalog_pages SET price_label = $1 WHERE catalog_id = 'pinyata' AND page_number = 902", [label]);
                await pool.query('DELETE FROM price_rules WHERE code = ANY($1::text[])', [PINATA_RULES]);
                const before = await loadPinataServicePages(pool);
                await pool.query(seedSql);
                assert.deepEqual(await seededPrices(), expected, label);
                assert.deepEqual(await loadPinataServicePages(pool), before, label);
            }
            await pool.query("UPDATE price_rules SET value = 777 WHERE code = 'pinata_filler_m'");
            await pool.query(seedSql);
            assert.equal((await seededPrices())[1], 777, 'an operator price survives a repeated seed');
        } finally {
            await pool.query("DELETE FROM catalog_pages WHERE catalog_id = 'pinyata' AND page_number IN (901, 902)");
            await pool.query('DELETE FROM price_rules WHERE code = ANY($1::text[])', [PINATA_RULES]);
            await pool.query(seedSql);
        }
    });

    it('prices a booking by the price centre and keeps a scheduled price for its day', async () => {
        const create = time => authRequest('POST', '/api/bookings?businessContext=event_genix', {
            date, time, lineId, room, roomResourceId, programId: 'pinata', programCode: 'PIN',
            label: 'Minecraft 2 №525', programName: 'Minecraft 2', category: 'pinata', duration: 15,
            pinataMode: 'park', pinataNumber: '525', pinataFiller: '1M', price: 1,
            extraData: { pinataCatalogQuote: { programId: 'pinata', number: '525', filler: '1M', total: 1 } },
            skipNotification: true
        });
        const status = day => authRequest('GET', `/api/warehouse/pinata-status?businessContext=event_genix&priceDate=${day}`);
        try {
            await pool.query("UPDATE price_rules SET value = 450 WHERE code = 'pinata_filler_m'");
            const current = await create('18:00');
            assert.equal(current.status, 200, JSON.stringify(current.data));
            assert.equal(Number((await readBooking(current.data.booking.id)).price), 1350);

            // The new price starts the day after the event, so the event keeps the earlier amount.
            await pool.query("UPDATE price_rules SET value = 500, effective_from = '2099-03-15' WHERE code = 'pinata_filler_m'");
            assert.equal((await status('2099-03-14')).data.bookingCatalog.fillerPrices['1M'], 400);
            assert.equal((await status('2099-03-15')).data.bookingCatalog.fillerPrices['1M'], 500);
            assert.equal((await status('15.03.2099')).status, 400);
            const scheduled = await create('18:30');
            assert.equal(scheduled.status, 200, JSON.stringify(scheduled.data));
            assert.equal(Number((await readBooking(scheduled.data.booking.id)).price), 1300);
        } finally {
            await pool.query("UPDATE price_rules SET value = 400, effective_from = NULL WHERE code = 'pinata_filler_m'");
        }
    });
});
