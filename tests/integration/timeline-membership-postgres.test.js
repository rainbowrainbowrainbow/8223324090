'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { Pool } = require('pg');
const express = require('express');
const jwt = require('jsonwebtoken');

const localSocket = process.env.BUSINESS_MEMBERSHIP_LOCAL_POSTGRES_TEST === '1';
const fixtureUrl = process.env.BUSINESS_MEMBERSHIP_TEST_DATABASE_URL;

function localConnection() {
    assert.notEqual(process.env.NODE_ENV, 'production');
    for (const key of ['RAILWAY_ENVIRONMENT', 'RAILWAY_PROJECT_ID', 'RAILWAY_SERVICE_ID']) assert.ok(!process.env[key]);
    if (localSocket) {
        assert.equal(process.platform, 'linux');
        return { host: '/var/run/postgresql', user: 'postgres', database: 'postgres' };
    }
    const url = new URL(fixtureUrl);
    assert.ok(['postgres:', 'postgresql:'].includes(url.protocol));
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    assert.match(url.pathname, /(?:^|[_-])(test|testing|ci|disposable)(?:[_-]|$)/i);
    assert.doesNotMatch(url.pathname, /(?:^|[_-])(prod|production|live)(?:[_-]|$)/i);
    assert.notEqual(fixtureUrl, process.env.DATABASE_URL);
    return { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 5432),
        user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
        database: decodeURIComponent(url.pathname.slice(1)), ssl: false };
}

test('actual booking and timeline HTTP routes preserve membership context with PostgreSQL', {
    skip: !localSocket && !fixtureUrl,
    timeout: 180000
}, async t => {
    const connection = localConnection();
    const database = 'eventgenix_membership_test_' + crypto.randomUUID().replaceAll('-', '');
    assert.match(database, /^eventgenix_membership_test_[a-f0-9]{32}$/);
    const admin = new Pool({ ...connection, max: 1, connectionTimeoutMillis: 5000 });
    const dbId = require.resolve('../../db');
    const originalDb = require.cache[dbId];
    let pool;
    let server;
    let auth;
    let created = false;
    try {
        await admin.query(`CREATE DATABASE "${database}"`);
        created = true;
        pool = new Pool({ ...connection, database, max: 8, connectionTimeoutMillis: 5000 });
        await pool.query(`
            CREATE TABLE users (
                id SERIAL PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'animator', extra_roles TEXT[] NOT NULL DEFAULT '{}',
                page_allowlist TEXT[] NOT NULL DEFAULT '{}', page_denylist TEXT[] NOT NULL DEFAULT '{}',
                action_allowlist TEXT[] NOT NULL DEFAULT '{}', action_denylist TEXT[] NOT NULL DEFAULT '{}',
                business_contexts TEXT[] NOT NULL DEFAULT '{event_genix,dar}', default_business_context TEXT DEFAULT 'dar',
                telegram_chat_id TEXT, telegram_username TEXT, is_active BOOLEAN NOT NULL DEFAULT true,
                session_revoked_at TIMESTAMPTZ, last_seen_at TIMESTAMPTZ
            );
            CREATE TABLE employee_profiles (user_id INT REFERENCES users(id), staff_id INT,
                is_active BOOLEAN DEFAULT true, last_activity_at TIMESTAMPTZ);
            CREATE TABLE staff (id SERIAL PRIMARY KEY, name TEXT, color TEXT, telegram_username TEXT, telegram_id TEXT,
                is_active BOOLEAN DEFAULT true, hr_pool_status TEXT DEFAULT 'core',
                is_freelance BOOLEAN DEFAULT false, termination_date DATE);
            CREATE TABLE staff_schedule (staff_id INT, date TEXT, shift_start TEXT, shift_end TEXT, status TEXT);
            CREATE TABLE hr_shifts (id SERIAL PRIMARY KEY, staff_id INT, shift_date DATE);
            CREATE TABLE hr_shift_segments (id SERIAL PRIMARY KEY, hr_shift_id INT, planned_start TEXT,
                planned_end TEXT, sort_order INT, profession_key TEXT);
            CREATE TABLE hr_shift_segment_roles (segment_id INT, profession_key TEXT);
            CREATE TABLE afisha (id SERIAL PRIMARY KEY, date TEXT, line_id TEXT);
            CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
            CREATE TABLE customers (id INT PRIMARY KEY, business_context TEXT, name TEXT, archived_at TIMESTAMPTZ, archived_by INTEGER);
            CREATE TABLE banquet_groups (id INT PRIMARY KEY, business_context TEXT, primary_booking_id TEXT, customer_id INT, status TEXT);
            CREATE TABLE banquet_group_bookings (booking_id TEXT, business_context TEXT, group_id INT, role TEXT);
            CREATE TABLE bookings (
                id VARCHAR(50) PRIMARY KEY, business_context TEXT NOT NULL, date TEXT, time TEXT, line_id TEXT,
                program_id TEXT, program_code TEXT, label TEXT, program_name TEXT, category TEXT,
                duration INT, price NUMERIC, hosts INT, second_animator TEXT, pinata_filler TEXT, pinata_mode TEXT,
                pinata_number TEXT, pinata_filler_number TEXT, client_pinata_service_price NUMERIC,
                client_pinata_service_note TEXT, costume TEXT, room TEXT, room_resource_id TEXT, notes TEXT,
                created_by TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(),
                linked_to TEXT, status TEXT DEFAULT 'confirmed', kids_count INT, group_name TEXT, extra_data JSONB,
                skip_notification BOOLEAN, customer_id INT, payment_method TEXT, certificate_id INT,
                confirmed_at TIMESTAMPTZ, confirmed_by INT, confirmation_note TEXT, confirmation_source TEXT,
                banquet_guests INT, banquet_adults INT, banquet_tables INT, banquet_menu JSONB
            );
            CREATE TABLE products (id TEXT PRIMARY KEY, business_context TEXT, timeline_code TEXT);
            CREATE TABLE booking_banquet_links (id SERIAL PRIMARY KEY, business_context TEXT,
                booking_a_id TEXT, booking_b_id TEXT, relation_type TEXT, label TEXT,
                created_at TIMESTAMPTZ DEFAULT NOW(), created_by TEXT);
            CREATE TABLE lines_by_date (id SERIAL PRIMARY KEY, business_context TEXT NOT NULL,
                date TEXT, line_id TEXT, name TEXT, color TEXT, from_sheet BOOLEAN);
            CREATE TABLE admin_audit_log (id SERIAL PRIMARY KEY, action TEXT, category TEXT,
                username TEXT, target TEXT, details JSONB, ip_address TEXT, request_id TEXT);
        `);
        for (const migration of ['239_timeline_resource_multi_cabinet_engine.sql', '357_organizations_business_memberships.sql']) {
            await pool.query(fs.readFileSync(path.join(__dirname, '../../db/migrations', migration), 'utf8'));
        }
        require.cache[dbId] = { id: dbId, filename: dbId, loaded: true, exports: { pool } };
        auth = require('../../middleware/auth');
        const { apiAuthBoundary } = require('../../middleware/apiAuthBoundary');
        const { businessScopeWriteGuard } = require('../../middleware/businessScopeGuard');
        const app = express();
        app.use(express.json());
        // Match the real server's authentication and aggregate-write boundary order.
        app.use('/api', apiAuthBoundary(auth.authenticateToken));
        app.use('/api', businessScopeWriteGuard);
        app.use('/api/bookings', require('../../routes/bookings'));
        app.use('/api/lines', require('../../routes/lines'));
        app.use('/api/timeline', require('../../routes/timeline-resources'));
        server = await new Promise(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        const base = `http://127.0.0.1:${server.address().port}`;
        async function request(actor, method, route, body, headers = {}) {
            const response = await fetch(base + route, { method,
                headers: { Authorization: 'Bearer ' + actor.token, 'Content-Type': 'application/json', ...headers },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
            return { status: response.status, body: await response.json() };
        }
        async function reset({ parkRole = 'animator', darRole = 'director', darOnly = false } = {}) {
            await pool.query(`TRUNCATE customers, banquet_groups, banquet_group_bookings, bookings, products, booking_banquet_links, timeline_resources,
                lines_by_date, admin_audit_log, employee_profiles, staff, business_memberships,
                organization_memberships, businesses, organizations, users RESTART IDENTITY CASCADE;
                INSERT INTO organizations (id, slug, name) VALUES (1, 'timeline-a', 'Timeline A'), (2, 'timeline-b', 'Timeline B');
                INSERT INTO businesses (id, organization_id, context_key, label, short_label, access_mode, modules) VALUES
                (1, 1, 'event_genix', 'Fixture Park', 'Park', 'membership', '["timeline"]'),
                (2, 1, 'dar', 'Fixture Dar', 'Dar', 'membership', '["timeline"]'),
                (3, 2, 'fixture_other', 'Fixture Other', 'Other', 'membership', '["timeline"]');
                INSERT INTO bookings (id, business_context, date, time, line_id, label, created_by, duration, price, hosts) VALUES
                ('park-private', 'event_genix', '2026-09-12', '12:00', '999', 'Park private', 'other', 60, 0, 1),
                ('dar-private', 'dar', '2026-09-12', '12:00', '999', 'Dar private', 'other', 60, 0, 1),
                ('other-private', 'fixture_other', '2026-09-12', '12:00', '999', 'Other private', 'other', 60, 0, 1);
                INSERT INTO timeline_resources (business_context, resource_id, type, name) VALUES
                ('event_genix', 'shared-resource', 'cabinet', 'Park resource'),
                ('dar', 'shared-resource', 'cabinet', 'Dar resource');`);
            auth.authenticateToken._activityCache?.clear();
            const actor = (await pool.query("INSERT INTO users (username, name, role) VALUES ($1, 'Timeline fixture', 'creator') RETURNING *",
                ['timeline_' + crypto.randomUUID().replaceAll('-', '')])).rows[0];
            await pool.query("INSERT INTO organization_memberships (organization_id, user_id, role) VALUES (1, $1, 'member')", [actor.id]);
            if (!darOnly) await pool.query(`INSERT INTO business_memberships (business_id, organization_id, user_id, role)
                VALUES (1, 1, $1, $2)`, [actor.id, parkRole]);
            await pool.query(`INSERT INTO business_memberships (business_id, organization_id, user_id, role, is_default)
                VALUES (2, 1, $1, $2, true)`, [actor.id, darRole]);
            actor.token = jwt.sign({ ...auth.buildAuthUserPayload(actor), sessionIssuedAt: Date.now() },
                auth.JWT_SECRET, { expiresIn: '5m' });
            return actor;
        }
        async function dataSnapshot() {
            return (await pool.query(`SELECT
                (SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY id), '[]') FROM bookings b) AS bookings,
                (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY id), '[]') FROM timeline_resources r) AS resources,
                (SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY id), '[]') FROM lines_by_date l) AS lines`)).rows[0];
        }

        await t.test('default Dar detail and day reads use its membership without Park role lending', async () => {
            const actor = await reset();
            const detail = await request(actor, 'GET', '/api/bookings/detail/dar-private');
            assert.equal(detail.status, 200);
            assert.equal(detail.body.booking.businessContext, 'dar');
            assert.equal((await request(actor, 'GET', '/api/bookings/detail/park-private')).status, 404);
            assert.equal((await request(actor, 'GET', '/api/bookings/detail/park-private?businessContext=event_genix')).status, 200);
            const day = await request(actor, 'GET', '/api/bookings/2026-09-12');
            assert.equal(day.status, 200);
            assert.deepEqual(day.body.map(row => row.id), ['dar-private']);
        });

        await t.test('Park animator reads the whole timeline and details but cannot mutate or cross businesses', async () => {
            const actor = await reset({ parkRole: 'animator', darRole: 'animator' });
            const before = await dataSnapshot();
            const day = await request(actor, 'GET', '/api/bookings/2026-09-12?businessContext=event_genix');
            assert.equal(day.status, 200);
            assert.deepEqual(day.body.map(row => row.id), ['park-private']);
            const detail = await request(actor, 'GET', '/api/bookings/detail/park-private?businessContext=event_genix');
            assert.equal(detail.status, 200);
            assert.equal(detail.body.booking.id, 'park-private');
            assert.equal((await request(actor, 'GET', '/api/bookings/detail/dar-private?businessContext=dar')).status, 404);
            assert.equal((await request(actor, 'GET', '/api/bookings/detail/other-private?businessContext=fixture_other')).status, 403);
            for (const [method, route, body] of [
                ['POST', '/api/bookings', {}],
                ['PUT', '/api/bookings/park-private', { notes: 'Forbidden' }],
                ['DELETE', '/api/bookings/park-private', undefined]
            ]) assert.equal((await request(actor, method, route + '?businessContext=event_genix', body)).status, 403);
            assert.deepEqual(await dataSnapshot(), before);

            await pool.query("UPDATE business_memberships SET action_denylist = ARRAY['view_all'] WHERE user_id = $1 AND business_id = 1", [actor.id]);
            const denied = await request(actor, 'GET', '/api/bookings/2026-09-12?businessContext=event_genix');
            assert.equal(denied.status, 200);
            assert.deepEqual(denied.body, []);
            assert.equal((await request(actor, 'GET', '/api/bookings/detail/park-private?businessContext=event_genix')).status, 404);
        });

        await t.test('role presets enforce booking contacts, revenue and denied mutations through direct APIs', async () => {
            for (const role of ['reception', 'animator', 'accountant', 'hr', 'it_specialist', 'marketer', 'art_director']) {
                const actor = await reset({ parkRole: role, darRole: 'animator' });
                await pool.query(`UPDATE bookings SET notes = 'synthetic private contact', price = 1200,
                    extra_data = '{"customerPhone":"synthetic-private"}' WHERE id = 'park-private'`);
                const detail = await request(actor, 'GET', '/api/bookings/detail/park-private?businessContext=event_genix');
                if (['hr', 'it_specialist'].includes(role)) {
                    assert.equal(detail.status, 404, role);
                } else {
                    assert.equal(detail.status, 200, role);
                    const booking = detail.body.booking;
                    assert.equal(booking.id, 'park-private');
                    assert.equal(Boolean(booking.extraData), role === 'reception', `${role}: contact container`);
                    assert.equal(booking.price !== undefined, role === 'accountant', `${role}: financial field`);
                    if (role !== 'reception') assert.equal(booking.notes, undefined, `${role}: private notes`);
                }
                if (role !== 'reception') {
                    for (const [method, route, body] of [
                        ['POST', '/api/bookings', {}], ['PUT', '/api/bookings/park-private', { notes: 'forbidden' }],
                        ['DELETE', '/api/bookings/park-private', undefined]
                    ]) assert.equal((await request(actor, method, route + '?businessContext=event_genix', body)).status, 403, `${role} ${method}`);
                }
            }
        });

        await t.test('both instructor presets see only their assigned events in rooms with independent field boundaries', async () => {
            for (const role of ['instructor', 'senior_instructor']) {
                const actor = await reset({ parkRole: role, darRole: 'instructor' });
                await pool.query(`INSERT INTO timeline_resources (business_context, resource_id, type, name, metadata, is_active) VALUES
                    ('event_genix', 'zone-active', 'room', 'Synthetic active zone', '{"workArea":"game_zone"}', true),
                    ('event_genix', 'zone-inactive', 'room', 'Synthetic inactive zone', '{"workArea":"game_zone"}', false),
                    ('event_genix', 'room-plain', 'room', 'Game zone label is not authority', '{}', true),
                    ('dar', 'foreign-zone', 'room', 'Synthetic foreign zone', '{"workArea":"game_zone"}', true),
                    ('event_genix', 'not-room', 'animator', 'Synthetic non-room zone', '{"workArea":"game_zone"}', true);
                    INSERT INTO customers VALUES (901, 'event_genix', 'Synthetic private contact');
                    INSERT INTO bookings (id, business_context, date, time, line_id, room_resource_id, room, label,
                        created_by, duration, price, hosts, notes, customer_id) VALUES
                    ('zone-booking', 'event_genix', '2026-09-12', '13:00', '999', 'zone-active', 'Synthetic active zone', 'Synthetic zone event', 'other', 60, 1500, 1, 'private note', 901),
                    ('inactive-booking', 'event_genix', '2026-09-12', '13:00', '999', 'zone-inactive', 'Synthetic inactive zone', 'Inactive', 'other', 60, 0, 1, NULL, NULL),
                    ('plain-booking', 'event_genix', '2026-09-12', '13:00', '999', 'room-plain', 'Game zone label is not authority', 'Plain', 'other', 60, 0, 1, NULL, NULL),
                    ('foreign-booking', 'event_genix', '2026-09-12', '13:00', '999', 'foreign-zone', 'Synthetic foreign zone', 'Foreign', 'other', 60, 0, 1, NULL, NULL),
                    ('non-room-booking', 'event_genix', '2026-09-12', '13:00', '999', 'not-room', 'Synthetic non-room zone', 'Non-room', 'other', 60, 0, 1, NULL, NULL),
                    ('alias-zone-booking', 'event_genix', '2026-09-12', '14:00', '999', NULL, 'Synthetic active zone', 'Alias is not authority', 'other', 60, 0, 1, NULL, NULL),
                    ('other-in-zone', 'event_genix', '2026-09-12', '15:00', '999', 'zone-active', 'Synthetic active zone', 'Other assignment', 'other', 60, 0, 1, NULL, NULL);`);
                const staff = (await pool.query("INSERT INTO staff (name) VALUES ('Synthetic instructor') RETURNING id")).rows[0];
                await pool.query('INSERT INTO employee_profiles (user_id, staff_id) VALUES ($1, $2)', [actor.id, staff.id]);
                await pool.query("UPDATE bookings SET line_id = $1 WHERE id = 'zone-booking'", [String(staff.id)]);
                const before = await dataSnapshot();
                const query = '?businessContext=event_genix';
                const day = await request(actor, 'GET', '/api/bookings/2026-09-12' + query);
                assert.equal(day.status, 200, role);
                assert.deepEqual(day.body.map(row => row.id), ['zone-booking']);
                const detail = await request(actor, 'GET', '/api/bookings/detail/zone-booking' + query);
                assert.equal(detail.status, 200);
                assert.equal(detail.body.booking.roomResourceId, 'zone-active');
                for (const key of ['price', 'notes', 'customerId', 'customerName', 'extraData']) assert.equal(detail.body.booking[key], undefined, key);
                for (const id of ['inactive-booking', 'plain-booking', 'foreign-booking', 'non-room-booking', 'alias-zone-booking', 'other-in-zone']) {
                    assert.equal((await request(actor, 'GET', '/api/bookings/detail/' + id + query)).status, 404, id);
                }
                const rooms = await request(actor, 'GET', '/api/lines/2026-09-12' + query + '&timelineView=rooms');
                assert.equal(rooms.status, 200);
                assert.deepEqual(rooms.body.map(row => row.id), ['zone-active'], 'no unclassified/fallback/quarantine resources');
                const catalog = await request(actor, 'GET', '/api/timeline/resources' + query + '&includeInactive=true');
                assert.equal(catalog.status, 200);
                assert.deepEqual(catalog.body.resources.map(row => row.resourceId), ['zone-active']);
                const availability = await request(actor, 'GET', '/api/timeline/resources/availability' + query + '&type=room&date=2026-09-12&time=13:00');
                assert.equal(availability.status, 200);
                assert.deepEqual(availability.body.resources.map(row => row.resourceId), ['zone-active']);
                const dayBookings = availability.body.resources[0].dayBookings;
                assert.deepEqual(dayBookings.filter(row => row.id).map(row => row.id), ['zone-booking']);
                assert.deepEqual(dayBookings.filter(row => row.unavailable), [{ time: '15:00', duration: 60, unavailable: true }]);
                assert.equal(dayBookings[0].customerName, undefined);
                assert.equal(dayBookings[0].customerId, undefined);
                for (const [method, route, body] of [
                    ['POST', '/api/bookings', {}], ['PUT', '/api/bookings/zone-booking', { notes: 'forbidden' }],
                    ['DELETE', '/api/bookings/zone-booking', undefined], ['POST', '/api/timeline/resources', { type: 'room', name: 'Forbidden' }]
                ]) assert.equal((await request(actor, method, route + query, body)).status, 403);
                assert.deepEqual(await dataSnapshot(), before);
                await pool.query("UPDATE business_memberships SET action_denylist = ARRAY['timeline.game_zones.view'] WHERE user_id = $1 AND business_id = 1", [actor.id]);
                assert.deepEqual((await request(actor, 'GET', '/api/bookings/2026-09-12' + query)).body.map(row => row.id), ['zone-booking']);
                assert.equal((await request(actor, 'GET', '/api/bookings/detail/zone-booking' + query)).status, 200);
                assert.deepEqual((await request(actor, 'GET', '/api/lines/2026-09-12' + query + '&timelineView=rooms')).body, []);
                await pool.query('UPDATE employee_profiles SET is_active = false WHERE user_id = $1', [actor.id]);
                assert.equal((await request(actor, 'GET', '/api/bookings/detail/zone-booking' + query)).status, 404);
            }
        });

        await t.test('zone reads honor membership extra roles, explicit grants/denials, disabled modules and revocation', async () => {
            const actor = await reset({ parkRole: 'cook' });
            await pool.query(`INSERT INTO timeline_resources (business_context, resource_id, type, name, metadata)
                VALUES ('event_genix', 'extra-zone', 'room', 'Synthetic extra-role zone', '{"workArea":"game_zone"}');
                INSERT INTO bookings (id, business_context, date, time, line_id, room_resource_id, label, duration, hosts)
                VALUES ('extra-zone-event', 'event_genix', '2026-09-12', '13:00', '999', 'extra-zone', 'Synthetic', 60, 1);`);
            const dayPath = '/api/bookings/2026-09-12?businessContext=event_genix';
            await pool.query("UPDATE business_memberships SET extra_roles = ARRAY['instructor'] WHERE user_id = $1 AND business_id = 1", [actor.id]);
            assert.deepEqual((await request(actor, 'GET', dayPath)).body, []);
            await pool.query("UPDATE business_memberships SET extra_roles = '{}' WHERE user_id = $1 AND business_id = 1", [actor.id]);
            assert.equal((await request(actor, 'GET', dayPath)).status, 403, 'global creator role cannot lend the zone page');
            await pool.query("UPDATE business_memberships SET role = 'security', action_allowlist = ARRAY['timeline.game_zones.view'] WHERE user_id = $1 AND business_id = 1", [actor.id]);
            const explicitlyGranted = await request(actor, 'GET', dayPath);
            assert.equal(explicitlyGranted.status, 200, 'separate timeline page preset is required; root page cannot be explicitly granted');
            assert.deepEqual(explicitlyGranted.body.map(row => row.id), ['extra-zone-event']);
            await pool.query("UPDATE business_memberships SET action_denylist = ARRAY['timeline.game_zones.view'] WHERE user_id = $1 AND business_id = 1", [actor.id]);
            assert.deepEqual((await request(actor, 'GET', dayPath)).body, []);
            await pool.query("UPDATE business_memberships SET action_denylist = '{}' WHERE user_id = $1 AND business_id = 1", [actor.id]);
            await pool.query("UPDATE businesses SET modules = '[]' WHERE id = 1");
            assert.equal((await request(actor, 'GET', dayPath)).status, 403);
            await pool.query("UPDATE businesses SET modules = '[\"timeline\"]' WHERE id = 1");
            await pool.query('UPDATE business_memberships SET is_active = false WHERE user_id = $1 AND business_id = 1', [actor.id]);
            assert.equal((await request(actor, 'GET', dayPath)).status, 403);
        });

        await t.test('instructor preset opens the page but cannot borrow broad scopes without durable zone assignments', async () => {
            const actor = await reset({ parkRole: 'instructor', darRole: 'director' });
            const day = await request(actor, 'GET', '/api/bookings/2026-09-12?businessContext=event_genix');
            assert.equal(day.status, 200);
            assert.deepEqual(day.body, [], 'unassigned game-zone records remain closed pending durable mapping');
            assert.equal((await request(actor, 'GET', '/api/bookings/detail/park-private?businessContext=event_genix')).status, 404);
            const staff = (await pool.query("INSERT INTO staff (name) VALUES ('Synthetic linked instructor') RETURNING id")).rows[0];
            await pool.query('INSERT INTO employee_profiles (user_id, staff_id) VALUES ($1, $2)', [actor.id, staff.id]);
            await pool.query(`UPDATE bookings SET extra_data = jsonb_build_object(
                'bookingWorkspace', jsonb_build_object('secondAnimatorLineId', $1::text))
                WHERE id = 'park-private'`, [String(staff.id)]);
            const assigned = await request(actor, 'GET', '/api/bookings/2026-09-12?businessContext=event_genix');
            assert.deepEqual(assigned.body.map(row => row.id), ['park-private']);
            const own = await request(actor, 'GET', '/api/bookings/detail/park-private?businessContext=event_genix');
            assert.equal(own.status, 200);
            for (const key of ['id', 'date', 'time', 'duration', 'label']) assert.equal(own.body.booking[key], assigned.body[0][key]);
            await pool.query('UPDATE staff SET is_active = false WHERE id = $1', [staff.id]);
            assert.equal((await request(actor, 'GET', '/api/bookings/detail/park-private?businessContext=event_genix')).status, 404);
            await pool.query("UPDATE business_memberships SET is_active = false WHERE user_id = $1 AND business_id = 1", [actor.id]);
            assert.equal((await request(actor, 'GET', '/api/bookings/2026-09-12?businessContext=event_genix')).status, 403);
        });

        await t.test('Dar-only account has timeline resources and lines without an implicit Park grant', async () => {
            const actor = await reset({ darOnly: true });
            const resources = await request(actor, 'GET', '/api/timeline/resources');
            assert.equal(resources.status, 200);
            assert.equal(resources.body.context, 'dar');
            assert.deepEqual(resources.body.resources.map(row => row.name), ['Dar resource']);
            const lines = await request(actor, 'GET', '/api/lines/2026-09-12');
            assert.equal(lines.status, 200);
            assert.ok(lines.body.every(row => row.businessContext === 'dar'));
            assert.equal((await request(actor, 'GET', '/api/bookings/detail/park-private?businessContext=park')).status, 403);
        });

        await t.test('Park aliases resolve the Park membership and same-role foreign business IDs remain hidden', async () => {
            const actor = await reset({ parkRole: 'director' });
            for (const alias of ['event_genix', 'park', 'park_zakrevsky', 'pzp']) {
                const detail = await request(actor, 'GET', '/api/bookings/detail/park-private?businessContext=' + alias);
                assert.equal(detail.status, 200);
                assert.equal(detail.body.booking.businessContext, 'event_genix');
            }
            assert.equal((await request(actor, 'GET', '/api/bookings/detail/other-private?businessContext=dar')).status, 404);
            assert.equal((await request(actor, 'GET', '/api/bookings/detail/other-private?businessContext=fixture_other')).status, 403);
            const link = await request(actor, 'POST', '/api/bookings/park-private/banquet-links?businessContext=park', { targetId: 'dar-private' });
            assert.equal(link.status, 404);
            assert.equal((await pool.query('SELECT COUNT(*)::int AS count FROM booking_banquet_links')).rows[0].count, 0);
        });

        await t.test('timeline resource and line settings require the current membership capability', async () => {
            const actor = await reset();
            const updated = await request(actor, 'PUT', '/api/timeline/resources/shared-resource', { name: 'Dar changed', type: 'cabinet' });
            assert.equal(updated.status, 200);
            assert.equal(updated.body.context, 'dar');
            const before = await dataSnapshot();
            for (const [method, route, body] of [
                ['POST', '/api/timeline/resources?businessContext=park', { name: 'Forbidden', type: 'cabinet' }],
                ['PUT', '/api/timeline/resources/shared-resource?businessContext=park', { name: 'Forbidden', type: 'cabinet' }],
                ['DELETE', '/api/timeline/resources/shared-resource?businessContext=park', undefined],
                ['POST', '/api/lines/2026-09-12?businessContext=park', []]
            ]) assert.equal((await request(actor, method, route, body)).status, 403);
            assert.deepEqual(await dataSnapshot(), before);
            await pool.query("UPDATE business_memberships SET role = 'animator' WHERE user_id = $1 AND business_id = 2", [actor.id]);
            assert.equal((await request(actor, 'PUT', '/api/timeline/resources/shared-resource', { name: 'Revoked change' })).status, 403);
            assert.deepEqual(await dataSnapshot(), before);
        });

        await t.test('Park manager cannot append a manual animator line without ParkRozvag approval', async () => {
            const actor = await reset({ parkRole: 'manager' });
            const route = '/api/lines/2026-09-12/manual?businessContext=event_genix&timelineView=animators';
            await pool.query(`INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet)
                VALUES ('event_genix', '2026-09-12', 'existing-line', 'Аніматор 1', '#123456', false),
                       ('dar', '2026-09-12', 'dar-line', 'Dar specialist', '#abcdef', false)`);
            assert.equal((await request(actor, 'POST', '/api/lines/2026-09-12?businessContext=event_genix', [])).status, 403);
            const before = await dataSnapshot();
            const directAdd = await request(actor, 'POST', route, { requestId: '11111111-1111-4111-8111-111111111111' });
            assert.equal(directAdd.status, 410);
            assert.equal(directAdd.body.code, 'animator_approval_required');
            const after = await dataSnapshot();
            assert.deepEqual(after, before);
            assert.ok(after.lines.some(line => line.line_id === 'existing-line'));
            assert.ok(after.lines.some(line => line.line_id === 'dar-line'));
            assert.equal((await request(actor, 'POST', route + '&businessScope=all',
                { requestId: '66666666-6666-4666-8666-666666666666' })).status, 403);
        });

        await t.test('whole-roster save cannot erase a concurrent manual addition', async () => {
            const actor = await reset({ parkRole: 'director' });
            const date = '2026-09-12';
            const replace = `/api/lines/${date}?businessContext=event_genix`;
            const firstId = 'manual_animator_77777777-7777-4777-8777-777777777777';
            const secondId = 'manual_animator_88888888-8888-4888-8888-888888888888';
            await pool.query(`INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet)
                VALUES ('event_genix', $1, $2, 'Аніматор 1', '#123456', false)`, [date, firstId]);
            const staleBaseIds = [firstId];
            // Simulate a successful group approval arriving after a manager loaded the roster.
            await pool.query(`INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet)
                VALUES ('event_genix', $1, $2, 'Аніматор 2', '#abcdef', false)`, [date, secondId]);
            const beforeStaleSave = await dataSnapshot();
            const stale = await request(actor, 'POST', replace, [], { 'X-Timeline-Manual-Line-Base': JSON.stringify(staleBaseIds) });
            assert.equal(stale.status, 409);
            assert.equal(stale.body.code, 'stale_manual_line_roster');
            assert.equal((await request(actor, 'POST', replace, [])).status, 409);
            assert.deepEqual(await dataSnapshot(), beforeStaleSave);
            const persisted = [firstId, secondId];
            const intentional = await request(actor, 'POST', replace, [], {
                'X-Timeline-Manual-Line-Base': JSON.stringify(persisted)
            });
            assert.equal(intentional.status, 200);
            assert.equal((await pool.query('SELECT COUNT(*)::int AS count FROM lines_by_date WHERE business_context = $1 AND date = $2',
                ['event_genix', date])).rows[0].count, 0);
            assert.equal((await pool.query('SELECT COUNT(*)::int AS count FROM lines_by_date WHERE business_context = $1',
                ['dar'])).rows[0].count, 0);
        });

        await t.test('legacy direct animator append never writes without ParkRozvag approval', async () => {
            const actor = await reset({ parkRole: 'animator' });
            const route = '/api/lines/2026-09-12/manual?businessContext=event_genix&timelineView=animators';
            const nonManager = await request(actor, 'POST', route, {});
            assert.equal(nonManager.status, 410);
            assert.equal(nonManager.body.code, 'animator_approval_required');
            await pool.query(`UPDATE business_memberships
                SET role = 'manager', action_denylist = ARRAY['create_booking']
                WHERE user_id = $1 AND business_id = 1`, [actor.id]);
            const deniedManager = await request(actor, 'POST', route, {});
            assert.equal(deniedManager.status, 410);
            assert.equal(deniedManager.body.code, 'animator_approval_required');
            assert.equal((await pool.query('SELECT COUNT(*)::int AS count FROM lines_by_date')).rows[0].count, 0);
        });

        await t.test('production aggregate middleware blocks all and multi mutations before domain writes', async () => {
            const actor = await reset({ parkRole: 'director' });
            const before = await dataSnapshot();
            for (const scope of ['businessScope=all', 'businessScope=multi&businessContexts=event_genix,dar']) {
                const suffix = '?businessContext=dar&' + scope;
                for (const [method, route, body] of [
                    ['POST', '/api/bookings', {}], ['PUT', '/api/bookings/dar-private', { notes: 'Forbidden' }],
                    ['PATCH', '/api/bookings/dar-private/payment', { paymentMethod: 'cash' }],
                    ['DELETE', '/api/bookings/dar-private', undefined],
                    ['POST', '/api/lines/2026-09-12', []],
                    ['PUT', '/api/timeline/resources/shared-resource', { name: 'Forbidden' }]
                ]) {
                    const denied = await request(actor, method, route + suffix, body);
                    assert.equal(denied.status, 403);
                    assert.equal(denied.body.code, 'business_scope_read_only');
                }
            }
            assert.deepEqual(await dataSnapshot(), before);
        });

        await t.test('ticket quote uses Dar by default and rejects conflicting membership context before pricing', async () => {
            const actor = await reset();
            const foreign = await request(actor, 'POST', '/api/bookings/ticket-quote', { bookingId: 'park-private' });
            assert.equal(foreign.status, 404);
            assert.equal(foreign.body.code, 'TICKET_BOOKING_NOT_FOUND');
            for (const contextSource of ['header', 'query']) {
                const mismatch = await request(actor, 'POST', '/api/bookings/ticket-quote' + (contextSource === 'query' ? '?businessContext=park' : ''),
                    { bookingId: 'park-private', businessContext: 'dar' }, contextSource === 'header' ? { 'X-Business-Context': 'park' } : {});
                assert.equal(mismatch.status, 403);
                assert.equal(mismatch.body.code, 'business_context_unavailable');
            }
        });
    } finally {
        if (server) {
            server.closeAllConnections();
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
        if (auth?.authenticateToken._activityCleanup) clearInterval(auth.authenticateToken._activityCleanup);
        if (originalDb) require.cache[dbId] = originalDb;
        else delete require.cache[dbId];
        if (pool) await pool.end();
        try {
            if (created) {
                await admin.query(`DROP DATABASE "${database}"`);
                assert.equal((await admin.query('SELECT datname FROM pg_database WHERE datname = $1', [database])).rowCount, 0);
            }
        } finally { await admin.end(); }
    }
});
