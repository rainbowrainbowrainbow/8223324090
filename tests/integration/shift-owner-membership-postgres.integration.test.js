'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

test('automatic tasks find the person on shift when the business uses memberships', { skip: !enabled }, async t => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString() });
    const { assignableOwnerById, pickShiftTaskOwner } = require('../../services/shiftTaskOwner');
    const { saveBookingTaskRule } = require('../../services/bookingTaskRuleStore');
    const { checkBookingTaskRules } = require('../../services/bookingTaskRuleWorker');

    const context = 'event_genix';
    const day = '2099-10-17';
    const at = time => Date.parse(`${day}T${time}:00+03:00`);
    const { rows: [creator] } = await db.query('SELECT id FROM users WHERE username = $1', [process.env.TEST_USER]);
    const { rows: [before] } = await db.query(
        'SELECT organization_id, access_mode, status FROM businesses WHERE context_key = $1', [context]);
    const { rows: [organization] } = await db.query(
        "INSERT INTO organizations(slug, name) VALUES ('shift-owner-membership', 'Shift owner fixture') RETURNING id");
    const { rows: [park] } = await db.query(
        `INSERT INTO businesses(organization_id, context_key, label, short_label, access_mode, modules)
         VALUES ($1, $2, 'Fixture Park', 'Park', 'compatibility', '[]'::jsonb)
         ON CONFLICT (context_key) DO UPDATE SET status = 'active' RETURNING id, organization_id`, [organization.id, context]);
    const settingKeys = [`booking_task_rules:${context}`, `booking_task_rule_observation:${context}`];
    const { rows: settingsBefore } = await db.query('SELECT key, value FROM settings WHERE key = ANY($1::text[])', [settingKeys]);
    const userIds = [];
    const staffIds = [];
    // Later files share this database, so the business and its rules return to their first state.
    t.after(async () => {
        try {
            await db.query('DELETE FROM settings WHERE key = ANY($1::text[])', [settingKeys]);
            for (const row of settingsBefore) await db.query('INSERT INTO settings(key, value) VALUES ($1, $2)', [row.key, row.value]);
            await db.query("DELETE FROM tasks WHERE source_id = 'membership-pinata' AND source_module = 'booking_task_rules'");
            await db.query("DELETE FROM bookings WHERE id = 'membership-pinata'");
            await db.query('DELETE FROM staff_schedule WHERE staff_id = ANY($1::int[])', [staffIds]);
            await db.query('DELETE FROM business_memberships WHERE user_id = ANY($1::int[])', [userIds]);
            await db.query('DELETE FROM organization_memberships WHERE user_id = ANY($1::int[])', [userIds]);
            await db.query('UPDATE users SET is_active = false WHERE id = ANY($1::int[])', [userIds]);
            await db.query('UPDATE staff SET is_active = false WHERE id = ANY($1::int[])', [staffIds]);
            if (before) await db.query('UPDATE businesses SET access_mode = $2, status = $3 WHERE id = $1', [park.id, before.access_mode, before.status]);
            else await db.query('DELETE FROM businesses WHERE id = $1', [park.id]);
        } finally {
            await db.end();
        }
    });
    const setMode = mode => db.query('UPDATE businesses SET access_mode = $2 WHERE id = $1', [park.id, mode]);

    async function person(suffix, profession, member) {
        const { rows: [user] } = await db.query(
            "INSERT INTO users(username, password_hash, name, role) VALUES ($1, 'test-only', $2, 'waiter') RETURNING id",
            [`shift_member_${suffix}`, `Fixture member ${suffix}`]);
        const { rows: [staff] } = await db.query(
            "INSERT INTO staff(name, department, position) VALUES ($1, 'service', 'waiter') RETURNING id", [`Fixture member ${suffix}`]);
        userIds.push(user.id);
        staffIds.push(staff.id);
        await db.query('INSERT INTO employee_profiles(user_id, staff_id, full_name) VALUES ($1, $2, $3)',
            [user.id, staff.id, `Fixture member ${suffix}`]);
        await db.query(`INSERT INTO staff_schedule(staff_id,date,shift_start,shift_end,status,profession_key)
                        VALUES ($1,$2,'10:00','20:00','working',$3)`, [staff.id, day, profession]);
        if (member !== null) {
            await db.query('INSERT INTO organization_memberships(organization_id, user_id) VALUES ($1, $2)', [park.organization_id, user.id]);
            await db.query(`INSERT INTO business_memberships(business_id, organization_id, user_id, role, is_active)
                            VALUES ($1, $2, $3, 'waiter', $4)`, [park.id, park.organization_id, user.id, member]);
        }
        return user.id;
    }
    const member = await person('active', 'waiter', true);
    const former = await person('former', 'cleaner', false);
    const outsider = await person('outsider', 'admin', null);
    const pick = async profession => {
        const { owner, reason } = await pickShiftTaskOwner(db, { businessContext: context, professions: [profession], at: at('12:00'), now: at('12:00') });
        return [owner?.id ?? null, reason];
    };
    const byId = async userId => (await assignableOwnerById(db, { businessContext: context, userId }))?.id ?? null;

    await t.test('without memberships the account alone is enough', async () => {
        await setMode('compatibility');
        assert.deepEqual(await pick('waiter'), [member, 'on_shift']);
        assert.deepEqual(await pick('admin'), [outsider, 'on_shift']);
        assert.equal(await byId(outsider), outsider);
    });

    await t.test('with memberships the active member on shift gets the task', async () => {
        await setMode('membership');
        assert.deepEqual(await pick('waiter'), [member, 'on_shift']);
        assert.equal(await byId(member), member);
    });

    await t.test('with memberships nobody outside the business is found', async () => {
        await setMode('membership');
        for (const [profession, userId] of [['cleaner', former], ['admin', outsider]]) {
            assert.deepEqual(await pick(profession), [null, 'nobody_on_shift']);
            assert.equal(await byId(userId), null);
        }
    });

    await t.test('booking rules assign the member on shift too', async () => {
        await setMode('membership');
        await db.query(
            `INSERT INTO bookings(id,business_context,date,time,line_id,program_id,program_code,label,program_name,category,
                                  duration,price,hosts,room,room_resource_id,status,created_by,pinata_mode,pinata_number)
             VALUES ('membership-pinata',$1,$2,'17:00','membership-pinata','pinata','TEST','Fixture','Fixture','pinata',
                     60,0,1,'Fixture room','fixture-room','confirmed','isolated_test','park','12')`, [context, day]);
        const input = { name: 'Fixture membership rule', operation: 'pinata_print', availableMinutesBefore: 120, dueMinutesBefore: 30,
            assignment: { mode: 'shift', professionKey: 'waiter' } };
        const { rows: [stored] } = await db.query('SELECT value FROM settings WHERE key = $1', [`booking_task_rules:${context}`]);
        const expectedRevision = stored ? JSON.parse(stored.value).revision : 0;
        const draft = await saveBookingTaskRule(db, { businessContext: context, expectedRevision, input, actorUserId: creator.id });
        await saveBookingTaskRule(db, { businessContext: context, expectedRevision: draft.revision, id: draft.rule.id,
            input: { ...input, state: 'enabled' }, actorUserId: creator.id });
        await checkBookingTaskRules({ db, now: at('15:30') });
        const { rows } = await db.query("SELECT owner_user_id FROM tasks WHERE source_id = 'membership-pinata' AND source_module = 'booking_task_rules'");
        assert.deepEqual(rows.map(row => row.owner_user_id), [member]);
    });
});
