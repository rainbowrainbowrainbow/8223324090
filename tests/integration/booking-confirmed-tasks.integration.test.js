'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { authRequest } = require('../helpers');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

// A booking confirmed later must reach the same point as one that was confirmed from the start.
test('a confirmed preliminary booking gets the tasks of a new confirmed one, exactly once', { skip: !enabled }, async t => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString() });
    t.after(() => db.end());
    const { processOutbox } = require('../../services/eventBus');
    const { checkBookingTaskRules } = require('../../services/bookingTaskRuleWorker');
    const context = 'event_genix';
    const productId = 'qa-confirmed-later';
    const dayTask = 'Підготувати реквізит до свята';
    const ruleTask = 'Замовити кульки';
    const api = async (method, url, body) => {
        const result = await authRequest(method, url + '?businessContext=' + context, body);
        assert.equal(result.status, 200, `${method} ${url}: ${JSON.stringify(result.data)}`);
        return result.data;
    };

    const { user: assignee } = await api('POST', '/api/users', {
        username: 'confirmed_later_worker', password: 'Qa-' + randomBytes(15).toString('base64url'),
        name: 'Тестовий виконавець', role: 'animator', businessContexts: [context], defaultBusinessContext: context
    });
    await db.query(
        `INSERT INTO products(id,business_context,code,timeline_code,label,name,category,duration,price,hosts,is_active)
         VALUES ($1,$2,'QA-C','QA-C','QA-C','Тестова програма','quest',60,0,1,true)`, [productId, context]
    );
    const rule = {
        name: 'Реквізит о 09:00', operation: 'booking_day_task', taskTitle: dayTask, createTime: '09:00',
        productIds: [productId], categories: [], assignment: { mode: 'person', userId: assignee.id }
    };
    const catalog = await api('GET', '/api/booking-task-rules');
    const draft = await api('PUT', '/api/booking-task-rules', { expectedRevision: catalog.revision, rule });
    await api('PUT', '/api/booking-task-rules', {
        id: draft.rule.id, expectedRevision: draft.revision, rule: { ...rule, state: 'enabled' }
    });
    await db.query(
        `INSERT INTO rule_definitions(code,name,trigger_event,conditions,actions,is_active)
         VALUES ('qa_confirmed_later','QA own rule','booking.created','{"status":"confirmed"}',$1,true)`,
        [JSON.stringify([{ type: 'create_task', title: ruleTask }])]
    );

    let day = 0;
    async function payload(suffix, fields = {}) {
        const date = fields.date || `2099-05-${String(++day).padStart(2, '0')}`;
        const line = 'confirmed_later_' + suffix;
        await db.query(`INSERT INTO lines_by_date (business_context,date,line_id,name,color,from_sheet)
            VALUES ($1,$2,$3,'QA line','#008060',false)`, [context, date, line]);
        await db.query(`INSERT INTO timeline_resources (business_context,resource_id,type,name,is_active)
            VALUES ($1,$2,'room',$2,true)`, [context, line]);
        return {
            date, time: '14:00', lineId: line, room: line, roomResourceId: line, programCode: 'QA-C', programName: 'QA програма ' + suffix,
            programId: productId, label: 'QA-C', duration: 60, price: 0, category: 'quest', status: 'preliminary', ...fields
        };
    }
    const create = async (suffix, fields) => (await api('POST', '/api/bookings', await payload(suffix, fields))).booking;
    const confirm = booking => api('POST', `/api/bookings/${booking.id}/confirm`, { source: 'booking_panel' });
    const unconfirm = booking => api('POST', `/api/bookings/${booking.id}/preliminary`, { source: 'booking_panel' });
    const createdEvents = async id => (await db.query(
        `SELECT payload, status FROM event_queue WHERE event_type = 'booking.created' AND payload->>'booking_id' = $1`, [id])).rows;

    /** Delivers every waiting event and waits until its rules are done. */
    async function settle() {
        const deadline = Date.now() + 20_000;
        for (;;) {
            await processOutbox();
            const { rows: [left] } = await db.query(
                `SELECT (SELECT count(*) FROM outbox_events WHERE published_at IS NULL)::int AS outbox,
                        (SELECT count(*) FROM event_queue WHERE status = 'pending')::int AS queue`);
            if (!left.outbox && !left.queue) return;
            assert.ok(Date.now() < deadline, 'events are still waiting: ' + JSON.stringify(left));
            await delay(50);
        }
    }
    async function outcome(booking) {
        // The confirmation request answers before its fire-and-forget events are written.
        await delay(150);
        await settle();
        await checkBookingTaskRules({ db, now: Date.parse(booking.date + 'T09:00:30+03:00') });
        const { rows: tasks } = await db.query(
            'SELECT title, date, owner_user_id FROM tasks WHERE source_id = $1 ORDER BY title', [booking.id]);
        const { rows: chat } = await db.query(
            'SELECT content FROM chat_messages WHERE content LIKE $1 ORDER BY id', ['%' + booking.programName + '%']);
        return { tasks: tasks.map(({ title, owner_user_id: owner }) => ({ title, owner })), chat: chat.map(row => row.content.slice(0, 1)) };
    }

    const direct = await create('direct', { status: 'confirmed' });
    const expected = await outcome(direct);
    assert.deepEqual(expected.tasks.map(task => task.title).sort(), [dayTask, ruleTask].sort());
    assert.equal(expected.tasks.find(task => task.title === dayTask).owner, assignee.id);
    assert.equal(expected.chat.length, 1);
    // Rules of a new booking belong to the moment of creation: a confirmation starts the day task only.
    const confirmedTasks = expected.tasks.filter(task => task.title === dayTask);

    await t.test('confirmed with the button', async () => {
        const booking = await create('button');
        const before = await outcome(booking);
        assert.deepEqual(before, { tasks: [], chat: [] });
        assert.deepEqual(await createdEvents(booking.id), []);
        await confirm(booking);
        const after = await outcome(booking);
        assert.deepEqual(after.tasks, confirmedTasks);
        assert.equal(after.chat.length, 1, 'the team chat announces the confirmation once');
        const [event, extra] = await createdEvents(booking.id);
        assert.equal(extra, undefined);
        assert.equal(event.payload.status, 'confirmed');
        assert.deepEqual(Object.keys(event.payload).filter(key => /price|amount|sum|deposit|customer|phone|telegram|note|child/i.test(key)), []);

        await unconfirm(booking);
        await confirm(booking);
        assert.deepEqual((await outcome(booking)).tasks, confirmedTasks);
        assert.equal((await createdEvents(booking.id)).length, 1);
    });

    await t.test('confirmed in the edit form', async () => {
        const booking = await create('form');
        await api('PUT', '/api/bookings/' + booking.id, { status: 'confirmed' });
        assert.deepEqual((await outcome(booking)).tasks, confirmedTasks);
        await api('PUT', '/api/bookings/' + booking.id, { status: 'preliminary' });
        await api('PUT', '/api/bookings/' + booking.id, { status: 'confirmed' });
        assert.deepEqual((await outcome(booking)).tasks, confirmedTasks);
        assert.equal((await createdEvents(booking.id)).length, 1);
    });

    await t.test('two people press confirm at the same moment', async () => {
        const booking = await create('double');
        await Promise.all([confirm(booking), confirm(booking)]);
        assert.deepEqual((await outcome(booking)).tasks, confirmedTasks);
        assert.equal((await createdEvents(booking.id)).length, 1);
    });

    await t.test('a booking announced at creation is not announced again', async () => {
        await unconfirm(direct);
        // The relay clears delivered rows after a week; the queue still remembers the event.
        await db.query('DELETE FROM outbox_events WHERE aggregate_id = $1', [direct.id]);
        await confirm(direct);
        assert.deepEqual((await outcome(direct)).tasks, expected.tasks);
        assert.equal((await createdEvents(direct.id)).length, 1);
    });

    await t.test('a banquet is confirmed as a whole', async () => {
        const main = await payload('banquet');
        const activity = await payload('activity', { date: main.date, time: '15:00', room: main.room, roomResourceId: main.roomResourceId });
        const saved = await api('POST', '/api/bookings/full', {
            main, linked: [], banquetActivities: [activity], banquetContext: { mode: 'new', groupId: null, guestArrivalTime: '13:30' }
        });
        const primaryId = saved.mainBooking.id;
        const readGroup = async () => (await db.query(
            'SELECT id, updated_at FROM banquet_groups WHERE primary_booking_id = $1', [primaryId])).rows[0];
        const group = await readGroup();
        assert.ok(group, 'the fixture must be a banquet group');
        const activityId = (await db.query(
            "SELECT booking_id FROM banquet_group_bookings WHERE group_id = $1 AND role = 'activity'", [group.id])).rows[0].booking_id;
        const setStatus = async status => api('PUT', `/api/banquets/${group.id}/booking-set`, {
            primaryBookingId: primaryId, primaryPatch: { status }, activities: [{ bookingId: activityId, status }],
            expectedGroupUpdatedAt: (await readGroup()).updated_at.toISOString()
        });
        const primary = { id: primaryId, date: main.date, programName: main.programName };
        assert.deepEqual((await outcome(primary)).tasks, []);
        for (const status of ['confirmed', 'preliminary', 'confirmed']) await setStatus(status);
        assert.deepEqual((await outcome(primary)).tasks, confirmedTasks);
        assert.equal((await createdEvents(primaryId)).length, 1);
        // The day task belongs to the primary booking, and rules are silent for the member program too.
        assert.deepEqual((await outcome({ id: activityId, date: main.date, programName: activity.programName })).tasks, []);
        const [memberEvent] = await createdEvents(activityId);
        assert.equal(memberEvent.payload.banquet_parent_id, primaryId);
    });

    await t.test('no rule of a new booking runs at a confirmation, whatever it does', async () => {
        await db.query(`INSERT INTO rule_definitions(code,name,trigger_event,actions,is_active) VALUES ('qa_with_price','QA price','booking.created',$1,true)`,
            [JSON.stringify([{ type: 'create_task', title: 'Нагадати про {price}' }])]);
        await db.query("UPDATE rule_definitions SET is_active = true WHERE trigger_event = 'booking.created'");
        const booking = await create('every-rule');
        await confirm(booking);
        assert.deepEqual((await outcome(booking)).tasks, confirmedTasks);
        const { rows: [event] } = await db.query(
            `SELECT id, status FROM event_queue WHERE event_type = 'booking.created' AND payload->>'booking_id' = $1`, [booking.id]);
        assert.equal(event.status, 'processed');
        assert.equal((await db.query('SELECT 1 FROM rule_execution_log WHERE event_id = $1', [event.id])).rowCount, 0);
        // The same rules still run for a booking that is confirmed from the start.
        const titles = (await outcome(await create('every-rule-direct', { status: 'confirmed' }))).tasks.map(task => task.title);
        assert.ok(titles.includes(ruleTask) && titles.some(title => title.startsWith('Нагадати про')), JSON.stringify(titles));
    });

    await t.test('a booking with notifications switched off stays silent', async () => {
        const booking = await create('silent');
        await db.query('UPDATE bookings SET skip_notification = true WHERE id = $1', [booking.id]);
        await confirm(booking);
        assert.deepEqual(await outcome(booking), { tasks: [], chat: [] });
        assert.deepEqual(await createdEvents(booking.id), []);
    });

    await t.test('a booking confirmed before this release gets nothing by itself', async () => {
        const booking = await create('old');
        await db.query("UPDATE bookings SET status = 'confirmed', confirmed_at = NOW() WHERE id = $1", [booking.id]);
        assert.deepEqual((await outcome(booking)).tasks, []);
        await api('PUT', '/api/bookings/' + booking.id, { notes: 'Лише нотатка' });
        assert.deepEqual((await outcome(booking)).tasks, []);
        // The report query sees this booking only: every other one is announced, silent or still preliminary.
        const { rows } = await db.query(await readFile(path.resolve(__dirname, '../../scripts/count-confirmed-bookings-without-announcement.sql'), 'utf8'));
        assert.deepEqual(rows, [{ business_context: context, not_announced: 1, recurring_not_announced: 0, without_day_task: 1 }]);
    });
});
