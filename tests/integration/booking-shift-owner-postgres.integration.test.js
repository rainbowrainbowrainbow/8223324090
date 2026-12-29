'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl, assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

test('automatic tasks belong to the person on shift and follow the booking', { skip: !enabled }, async t => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString() });
    t.after(() => db.end());

    const shiftConfig = require('../../config/shiftTaskOwners');
    const { assignBookingCleaning, assignBookingPreparation } = require('../../services/bookingShiftAssignment');
    const { checkBookingPreparationTasks } = require('../../services/bookingPreparationSync');
    const { checkRecurringTasks } = require('../../services/recurringTaskWorker');
    const { bookingActionIdentity } = require('../../services/bookingTaskOccurrence');
    const { loadRuleBooking } = require('../../services/bookingTaskRulePreview');
    const { shiftOwnerFields } = require('../../services/shiftTaskOwner');
    const { createTask } = require('../../services/taskEngine');

    const context = 'event_genix';
    const day = '2099-12-05';
    const nextDay = '2099-12-06';
    const emptyDay = '2099-12-20';
    const at = (time, date = day) => Date.parse(`${date}T${time}:00+02:00`);
    const iso = (time, date = day) => new Date(at(time, date)).toISOString();

    async function person(suffix, shifts) {
        const { rows: [user] } = await db.query(
            "INSERT INTO users(username, password_hash, name, role) VALUES ($1, 'test-only', $2, 'waiter') RETURNING id, username, name",
            [`shift_owner_${suffix}`, `Fixture shift ${suffix}`]
        );
        const { rows: [staff] } = await db.query(
            "INSERT INTO staff(name, department, position) VALUES ($1, 'service', 'waiter') RETURNING id", [user.name]
        );
        await db.query('INSERT INTO employee_profiles(user_id, staff_id, full_name) VALUES ($1, $2, $3)', [user.id, staff.id, user.name]);
        for (const [date, start, end, profession] of shifts) {
            await db.query(`INSERT INTO staff_schedule(staff_id,date,shift_start,shift_end,status,profession_key)
                            VALUES ($1,$2,$3,$4,'working',$5)`, [staff.id, date, start, end, profession]);
        }
        return user;
    }
    const dayWaiters = [
        await person('day_a', [[day, '10:00', '18:00', 'waiter']]),
        await person('day_b', [[day, '10:00', '18:00', 'waiter']])
    ];
    const nightWaiter = await person('night', [[day, '20:00', '04:00', 'waiter']]);
    const duty = await person('duty', [[day, '09:00', '22:00', 'admin'], [nextDay, '09:00', '22:00', 'admin']]);

    async function booking(id, date, time, room = 'Зала Марвел') {
        await db.query(
            `INSERT INTO bookings(id,business_context,date,time,line_id,program_id,program_code,label,program_name,category,
                                  duration,price,hosts,room,room_resource_id,status,created_by)
             VALUES ($1,$2,$3,$4,$1,'party','TEST',$1,$1,'event',60,0,1,$5,'fixture-room','confirmed','isolated_test')`,
            [id, context, date, time, room]
        );
    }
    async function transaction(work) {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const result = await work(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }
    async function prepare(id, now) {
        await transaction(async client => {
            const row = await loadRuleBooking(client, { businessContext: context, bookingId: id });
            const operation = 'day_of_preparation';
            const { owner, dueAt, marker } = await assignBookingPreparation(client, { businessContext: context, booking: row, operation, now });
            await createTask({
                title: `Підготовка ${row.room} ${row.time}`, description: `Готовність: ${row.room}`,
                source_type: 'booking', source_id: id, date: row.date, businessContext: context, created_by: 'rule_engine',
                deadline: dueAt, ...shiftOwnerFields(owner),
                control_meta: { bookingAction: bookingActionIdentity(operation, row), shiftAssignment: marker }
            }, { pool: client, skipNotifications: true });
        });
        return task(id);
    }
    async function task(id) {
        const { rows } = await db.query(
            "SELECT *, deadline AT TIME ZONE 'UTC' AS due FROM tasks WHERE source_id = $1 ORDER BY id", [id]
        );
        assert.equal(rows.length, 1, `${id} must have exactly one task`);
        return rows[0];
    }
    const sync = (time, date) => checkBookingPreparationTasks({ db, now: at(time, date) });

    // Two people on the same shift share the work, and the room is due an hour before the event.
    await booking('shift-first', day, '14:00');
    await booking('shift-second', day, '14:00');
    const first = await prepare('shift-first', at('09:00'));
    const second = await prepare('shift-second', at('09:00'));
    assert.deepEqual([first.owner_user_id, second.owner_user_id].sort((a, b) => a - b),
        dayWaiters.map(user => user.id).sort((a, b) => a - b));
    assert.equal(first.due.toISOString(), iso('13:00'));
    assert.equal(first.control_meta.shiftAssignment.reason, 'on_shift');

    // A shift that crosses midnight still counts on the next calendar day.
    await booking('shift-midnight', nextDay, '02:00');
    const midnight = await prepare('shift-midnight', at('19:00'));
    assert.equal(midnight.owner_user_id, nightWaiter.id);
    assert.equal(midnight.due.toISOString(), iso('01:00', nextDay));

    // The waiter named in the banquet wins over the balance.
    await booking('shift-named', day, '15:00');
    await db.query("UPDATE bookings SET extra_data = jsonb_build_object('waiterResponsible', $1::text) WHERE id = 'shift-named'",
        [dayWaiters[1].name]);
    const named = await prepare('shift-named', at('09:00'));
    assert.equal(named.owner_user_id, dayWaiters[1].id);
    assert.equal(named.control_meta.shiftAssignment.reason, 'named_person');

    // An empty shift leaves the task without a person but keeps the deadline.
    await booking('shift-empty', emptyDay, '14:00');
    const empty = await prepare('shift-empty', at('09:00', emptyDay));
    assert.equal(empty.owner_user_id, null);
    assert.equal(empty.control_meta.shiftAssignment.reason, 'nobody_on_shift');
    assert.equal(empty.due.toISOString(), iso('13:00', emptyDay));

    // Nothing changed: the sync job must not touch the tasks.
    await sync('10:30');
    assert.equal((await task('shift-first')).version, first.version);
    assert.equal((await task('shift-second')).owner_user_id, second.owner_user_id);

    // An excuse belongs to the person who gave it: it never passes to the next one.
    const excuse = {
        excuse_requested_at: new Date(at('10:40')), excuse_requested_by_user_id: first.owner_user_id, excuse_reason: 'Захворів',
        excuse_decision: 'rejected', excuse_decided_at: new Date(at('10:50')), excuse_decided_by_user_id: duty.id
    };
    const giveExcuse = id => db.query(
        `UPDATE tasks SET excuse_requested_at = $2, excuse_requested_by_user_id = $3, excuse_reason = $4,
                excuse_decision = $5, excuse_decided_at = $6, excuse_decided_by_user_id = $7 WHERE id = $1`,
        [id, ...Object.values(excuse)]
    );
    const excuseLeft = row => Object.keys(excuse).filter(column => row[column] !== null);
    await giveExcuse(first.id);
    await db.query("UPDATE bookings SET room = 'Зала Космос' WHERE id = 'shift-first'");
    await sync('10:55');
    const sameOwner = await task('shift-first');
    assert.match(sameOwner.title, /Космос/);
    assert.equal(sameOwner.excuse_reason, excuse.excuse_reason);

    // A new time moves the deadline and the text, and picks the person of the new hour.
    await db.query("UPDATE bookings SET time = '21:30' WHERE id = 'shift-first'");
    await sync('11:00');
    const later = await task('shift-first');
    assert.deepEqual(excuseLeft(later), []);
    assert.equal(later.id, first.id);
    assert.equal(later.owner_user_id, nightWaiter.id);
    assert.equal(later.due.toISOString(), iso('20:30'));
    assert.match(later.title, /21:30/);
    await sync('11:02');
    assert.equal((await task('shift-first')).version, later.version);

    // A person chosen by hand stays when the time changes.
    await db.query("UPDATE tasks SET owner_user_id = $1 WHERE source_id = 'shift-second'", [duty.id]);
    await db.query("UPDATE bookings SET time = '16:00' WHERE id = 'shift-second'");
    await sync('11:04');
    const manual = await task('shift-second');
    assert.equal(manual.owner_user_id, duty.id);
    assert.equal(manual.due.toISOString(), iso('15:00'));

    // A cancelled booking archives the task; the same task returns with the booking.
    await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = 'shift-first'");
    await sync('11:06');
    const cancelled = await task('shift-first');
    assert.equal(cancelled.status, 'archived');
    assert.equal(cancelled.archive_reason, 'booking_preparation_cancelled');
    await db.query("UPDATE bookings SET status = 'confirmed' WHERE id = 'shift-first'");
    await sync('11:08');
    const restored = await task('shift-first');
    assert.equal(restored.status, 'todo');
    assert.equal(restored.archived_at, null);
    assert.equal(restored.owner_user_id, nightWaiter.id);

    // A booking moved to another day releases today's task.
    await db.query("UPDATE bookings SET date = $1 WHERE id = 'shift-named'", [emptyDay]);
    await sync('11:10');
    assert.equal((await task('shift-named')).archive_reason, 'booking_preparation_moved');
    await db.query("UPDATE bookings SET date = $1 WHERE id = 'shift-named'", [day]);
    await sync('11:12');
    assert.equal((await task('shift-named')).status, 'todo');

    // Finished work is never reopened or archived.
    await db.query("UPDATE tasks SET status = 'done', completed_at = NOW() WHERE source_id = 'shift-second'");
    await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = 'shift-second'");
    await sync('11:14');
    assert.equal((await task('shift-second')).status, 'done');

    // Cleaning after closing time waits for the first person of the next morning.
    await booking('shift-cleaning', day, '22:30');
    await transaction(async client => {
        const { owner, marker } = await assignBookingCleaning(client, { businessContext: context, moments: [at('23:30')], now: at('23:30') });
        assert.equal(owner, null);
        await createTask({
            title: 'Прибирання', source_type: 'booking', source_id: 'shift-cleaning', date: day, businessContext: context,
            created_by: 'rule_engine', control_meta: { shiftAssignment: marker }
        }, { pool: client, skipNotifications: true });
    });
    await sync('23:40');
    assert.equal((await task('shift-cleaning')).owner_user_id, null);
    await sync('09:30', nextDay);
    assert.equal((await task('shift-cleaning')).owner_user_id, duty.id);

    // The same holds when a reply task follows the conversation to another person.
    const { updateActiveReplyEscalationTaskForMessage } = require('../../services/replyEscalation');
    const reply = await createTask({
        title: 'Fixture reply', source_type: 'conversation_reply', source_id: 'fixture-message', businessContext: context,
        created_by: 'isolated_test', ...shiftOwnerFields(dayWaiters[0])
    }, { pool: db, skipNotifications: true });
    await giveExcuse(reply.id);
    const followOwner = async ownerUserId => (await updateActiveReplyEscalationTaskForMessage(
        'fixture-message', { ownerUserId }, { pool: db }
    ))[0];
    assert.equal((await followOwner(dayWaiters[0].id)).excuse_reason, excuse.excuse_reason);
    assert.deepEqual(excuseLeft(await followOwner(duty.id)), []);

    // The switch turns both the choice and the sync off.
    shiftConfig.SHIFT_TASK_OWNERS_ENABLED = false;
    try {
        await booking('shift-disabled', day, '14:00');
        assert.equal((await prepare('shift-disabled', at('09:00'))).owner_user_id, null);
        await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = 'shift-disabled'");
        await sync('11:16');
        assert.notEqual((await task('shift-disabled')).status, 'archived');
    } finally {
        shiftConfig.SHIFT_TASK_OWNERS_ENABLED = true;
    }

    // A recurring template without a person goes to the duty admin, once a day.
    await db.query(`INSERT INTO task_templates(title,business_context,recurrence_pattern,is_active,created_by)
                    VALUES ('Fixture shift recurring',$1,'daily',true,'isolated_test')`, [context]);
    await checkRecurringTasks({ db, now: at('08:00') });
    await checkRecurringTasks({ db, now: at('08:10') });
    const { rows: recurring } = await db.query("SELECT * FROM tasks WHERE title = 'Fixture shift recurring'");
    assert.equal(recurring.length, 1);
    assert.equal(recurring[0].owner_user_id, duty.id);

    // A meeting assignment belongs to its assignee, not to the author.
    const { rows: [author] } = await db.query('SELECT id FROM users WHERE username = $1', [process.env.TEST_USER]);
    const former = await person('former', []);
    await db.query('UPDATE users SET is_active = false WHERE id = $1', [former.id]);
    const { rows: [meeting] } = await db.query(
        "INSERT INTO meeting_notes(title, meeting_date, created_by) VALUES ('Fixture meeting', $1, $2) RETURNING id", [day, author.id]
    );
    const { rows: items } = await db.query(
        `INSERT INTO meeting_action_items(meeting_id, description, assigned_to, due_date)
         VALUES ($1, 'Fixture assigned', $2, $4), ($1, 'Fixture former', $3, NULL) RETURNING id`,
        [meeting.id, dayWaiters[0].id, former.id, nextDay]
    );
    const base = assertSafeIsolatedTestUrl(process.env.TEST_URL).origin;
    const post = (path, body, headers = {}) => fetch(base + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
    });
    const login = await post('/api/auth/login', { username: process.env.TEST_USER, password: process.env.TEST_PASS });
    assert.equal(login.status, 200);
    const loginBody = await login.json();
    const response = await post(`/api/notes/meeting/${meeting.id}/create-tasks`, {},
        { authorization: `Bearer ${loginBody.accessToken || loginBody.token}` });
    assert.equal(response.status, 200);
    const { rows: meetingTasks } = await db.query(
        "SELECT owner_user_id, date, description FROM tasks WHERE source_type = 'meeting_action' AND source_id = ANY($1::text[]) ORDER BY source_id::int",
        [items.map(item => String(item.id))]
    );
    assert.deepEqual(meetingTasks.map(row => row.owner_user_id), [dayWaiters[0].id, author.id]);
    assert.equal(meetingTasks[0].date, nextDay);
    assert.match(meetingTasks[1].description, /не має активного облікового запису/);
});
