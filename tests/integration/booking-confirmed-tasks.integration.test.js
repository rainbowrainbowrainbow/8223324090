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
    const api = async (method, url, body, business = context) => {
        const result = await authRequest(method, url + '?businessContext=' + business, body);
        assert.equal(result.status, 200, `${method} ${url}: ${JSON.stringify(result.data)}`);
        return result.data;
    };

    const { user: assignee } = await api('POST', '/api/users', {
        username: 'confirmed_later_worker', password: 'Qa-' + randomBytes(15).toString('base64url'),
        name: 'Тестовий виконавець', role: 'animator', businessContexts: [context, 'dar'], defaultBusinessContext: context
    });
    await db.query(
        `INSERT INTO products(id,business_context,code,timeline_code,label,name,category,duration,price,hosts,is_active)
         VALUES ($1,$2,'QA-C','QA-C','QA-C','Тестова програма','quest',60,0,1,true)`, [productId, context]
    );
    const rule = {
        name: 'Реквізит о 09:00', operation: 'booking_day_task', taskTitle: dayTask, createTime: '09:00',
        productIds: [productId], categories: [], assignment: { mode: 'person', userId: assignee.id }
    };
    async function enableRule(fields, business) {
        const catalog = await api('GET', '/api/booking-task-rules', undefined, business);
        const draft = await api('PUT', '/api/booking-task-rules', { expectedRevision: catalog.revision, rule: fields }, business);
        await api('PUT', '/api/booking-task-rules', {
            id: draft.rule.id, expectedRevision: draft.revision, rule: { ...fields, state: 'enabled' }
        }, business);
    }
    await enableRule(rule);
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
    async function runAt(date, time) {
        // The confirmation request answers before its fire-and-forget events are written.
        await delay(150);
        await settle();
        await checkBookingTaskRules({ db, now: Date.parse(`${date}T${time}:30+03:00`) });
    }
    /** Titles of the tasks of each booking, in the order of the bookings. */
    const taskTitles = async ids => {
        const { rows } = await db.query('SELECT source_id, title FROM tasks WHERE source_id = ANY($1::text[]) ORDER BY title', [ids]);
        return ids.map(id => rows.filter(row => row.source_id === id).map(row => row.title));
    };
    async function outcome(booking) {
        await runAt(booking.date, '09:00');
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
        // In the digest mode a Telegram message for the common group is stored before it is sent.
        const telegram = async () => (await db.query(
            'SELECT booking_id, notification_type FROM notification_queue WHERE booking_id = ANY($1::text[]) ORDER BY id', [[primaryId, activityId]])).rows;
        await db.query("INSERT INTO settings(key,value) VALUES ('notification_digest_mode','1hour'),('telegram_chat_id','-100200300') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value");
        t.after(() => db.query("DELETE FROM settings WHERE key = 'notification_digest_mode'").catch(() => {}));
        assert.deepEqual(await outcome(primary), { tasks: [], chat: [] });
        await setStatus('confirmed');
        assert.deepEqual((await outcome(primary)).chat, ['✅'], 'the team chat announces the banquet once');
        assert.deepEqual(await telegram(), [{ booking_id: primaryId, notification_type: 'create' }]);
        await api('PUT', `/api/banquets/${group.id}/booking-set`, {
            primaryBookingId: primaryId, primaryPatch: { status: 'confirmed' }, activities: [{ bookingId: activityId, status: 'confirmed' }],
            expectedGroupUpdatedAt: (await readGroup()).updated_at.toISOString()
        });
        assert.deepEqual((await outcome(primary)).chat, ['✅'], 'saving a confirmed banquet again is not a confirmation');
        assert.equal((await telegram()).length, 1);
        for (const status of ['preliminary', 'confirmed']) {
            await setStatus(status);
            await settle();
        }
        assert.deepEqual((await outcome(primary)).tasks, confirmedTasks);
        assert.deepEqual((await outcome(primary)).chat, ['✅', '⏳', '✅']);
        assert.deepEqual((await outcome({ id: activityId, date: main.date, programName: activity.programName })).chat, []);
        const { rows: confirmations } = await db.query(
            "SELECT payload FROM event_queue WHERE event_type = 'booking.confirmed' AND payload->>'booking_id' = ANY($1::text[])", [[primaryId, activityId]]);
        assert.deepEqual(confirmations.map(({ payload }) => payload.booking_id), [primaryId, primaryId]);
        assert.deepEqual(confirmations.flatMap(({ payload }) => Object.keys(payload))
            .filter(key => /price|amount|sum|deposit|customer|phone|telegram|note|child/i.test(key)), []);
        await db.query("DELETE FROM settings WHERE key = 'notification_digest_mode'");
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
        await db.query("UPDATE rule_definitions SET is_active = false WHERE code = 'qa_with_price'");
    });

    await t.test('a booking with notifications switched off stays silent', async () => {
        const booking = await create('silent');
        await db.query('UPDATE bookings SET skip_notification = true WHERE id = $1', [booking.id]);
        await confirm(booking);
        assert.deepEqual(await outcome(booking), { tasks: [], chat: [] });
        assert.deepEqual(await createdEvents(booking.id), []);
    });

    await t.test('a booking that lost its confirmation gets its day task only after a new one', async () => {
        const returned = await create('returned', { status: 'confirmed' });
        const left = await create('unconfirmed', { status: 'confirmed' });
        await settle();
        await unconfirm(returned);
        await unconfirm(left);
        await runAt(returned.date, '09:00');
        assert.deepEqual(await taskTitles([returned.id]), [[ruleTask]]);
        await confirm(returned);
        for (const time of ['10:00', '10:05']) await runAt(returned.date, time);
        assert.deepEqual(await taskTitles([returned.id]), [[ruleTask, dayTask].sort()]);
        const journal = async id => (await db.query('SELECT status, reason FROM booking_day_task_runs WHERE booking_id = $1', [id])).rows;
        await runAt(left.date, '09:00');
        assert.deepEqual(await taskTitles([left.id]), [[ruleTask]]);
        assert.deepEqual(await journal(left.id), [{ status: 'scheduled', reason: null }]);
        await runAt(left.date, '14:00');
        assert.deepEqual(await journal(left.id), [{ status: 'skipped', reason: 'booking_not_confirmed' }]);

        // The guests postponed without a date and agreed on a new one after the first day had passed.
        await db.query("UPDATE bookings SET date = '2099-06-20' WHERE id = $1", [left.id]);
        await runAt('2099-06-19', '09:00');
        assert.deepEqual(await taskTitles([left.id]), [[ruleTask]]);
        await confirm(left);
        await runAt('2099-06-19', '09:05');
        assert.deepEqual(await taskTitles([left.id]), [[ruleTask]]);
        await runAt('2099-06-20', '09:00');
        assert.deepEqual(await taskTitles([left.id]), [[ruleTask, dayTask].sort()]);
    });

    await t.test('recurring bookings get one day task each, on their own day', async () => {
        const { generateBookingsForTemplate } = require('../../services/recurring');
        const generate = async (status, room, from, to) => {
            await db.query(`INSERT INTO timeline_resources (business_context,resource_id,type,name,is_active)
                VALUES ($1,$2,'room',$2,true)`, [context, room]);
            const { rows: [template] } = await db.query(
                `INSERT INTO recurring_templates(pattern,interval_weeks,start_date,time_start,time_end,room,room_resource_id,product_id,
                    product_code,product_label,product_name,category,duration,price,hosts,status,created_by)
                 VALUES ('custom',1,'2099-01-01','14:00','15:00',$1::text,$1::text,$2,'QA-C','QA-C',$3,'quest',60,700,1,$4,'qa') RETURNING *`,
                [room, productId, 'QA програма ' + room, status]);
            template.days_of_week = [1, 2, 3, 4, 5, 6, 7];
            await db.query(`INSERT INTO lines_by_date (business_context,date,line_id,name,color,from_sheet)
                SELECT $1, day::date::text, $2 || day::date, 'QA line', '#008060', false FROM generate_series($3::date, $4::date, '1 day') day`,
            [context, room, from, to]);
            const first = await generateBookingsForTemplate(template, from, to);
            assert.deepEqual(first, { created: 3, skipped: 0, conflicts: [] });
            await generateBookingsForTemplate(template, from, to);
            const { rows } = await db.query('SELECT id, date FROM bookings WHERE recurring_template_id = $1 ORDER BY date', [template.id]);
            assert.equal(rows.length, 3);
            return rows.map(row => ({ ...row, programName: 'QA програма ' + room }));
        };
        const confirmed = await generate('confirmed', 'recurring-confirmed', '2099-07-01', '2099-07-03');
        const ids = confirmed.map(row => row.id);
        await runAt('2099-06-30', '09:00');
        assert.deepEqual(await taskTitles(ids), [[], [], []], 'nothing appears at creation');
        for (let run = 0; run < 2; run += 1) await runAt('2099-07-01', '09:00');
        assert.deepEqual(await taskTitles(ids), [[dayTask], [], []]);
        assert.deepEqual((await outcome(confirmed[1])).tasks.map(task => task.title), [dayTask]);
        assert.deepEqual((await outcome(confirmed[1])).chat, []);
        // Losing and getting back the confirmation is not a new booking.
        await unconfirm(confirmed[2]);
        await confirm(confirmed[2]);
        assert.deepEqual((await outcome(confirmed[2])).tasks.map(task => task.title), [dayTask]);

        const preliminary = await generate('preliminary', 'recurring-preliminary', '2099-07-05', '2099-07-07');
        await confirm(preliminary[1]);
        for (const row of preliminary) await runAt(row.date, '09:00');
        assert.deepEqual(await taskTitles(preliminary.map(row => row.id)), [[], [dayTask], []]);
    });

    await t.test('lessons of a series get one day task each, on their own day', async () => {
        const school = 'dar';
        const { initializeTimelineResources } = require('../../services/timelineResources');
        await db.query(`INSERT INTO settings(key,value) VALUES ('timeline_display:dar','{"mode":"education"}')
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
        await initializeTimelineResources(db, school, { types: ['cabinet'] });
        const { rows: [teacher] } = await db.query(
            "INSERT INTO staff(name,department,position,is_active) VALUES ('Тестовий викладач','education','Викладач',true) RETURNING id");
        await db.query('INSERT INTO education_teacher_memberships(business_context,staff_id) VALUES ($1,$2)', [school, teacher.id]);
        const { rows: [organization] } = await db.query("INSERT INTO organizations(slug,name) VALUES ('qa-school','QA school') RETURNING id");
        await db.query(`INSERT INTO businesses(organization_id,context_key,label,short_label,access_mode,modules)
            VALUES ($1,$2,'QA school','QA','compatibility','["timeline","tasks","settings"]')`, [organization.id, school]);
        await enableRule({ ...rule, productIds: [], categories: ['education'] }, school);
        const series = async (date, fields) => {
            const title = 'QA заняття ' + date;
            const saved = await api('POST', '/api/bookings/education-series', { booking: {
                date, time: '14:00', duration: 45, lineId: 'edu-cabinet-1', room: 'Кабінет 1', label: title, category: 'education',
                extraData: { educationLesson: {
                    mode: 'education_lesson', title, teacherId: String(teacher.id), teacherName: 'Тестовий викладач', seriesSize: 3, repeatEvery: 'daily'
                } }, ...fields
            } }, school);
            assert.equal(saved.bookings.length, 3);
            return saved.bookings;
        };
        const runLessons = async lessons => {
            await runAt('2099-08-31', '09:00');
            const atCreation = await taskTitles(lessons.map(lesson => lesson.id));
            const perDay = [];
            for (const { date } of lessons) {
                await runAt(date, '09:00');
                perDay.push((await taskTitles(lessons.map(lesson => lesson.id))).map(titles => titles.length));
            }
            return { atCreation, perDay };
        };
        assert.deepEqual(await runLessons(await series('2099-09-01', { status: 'confirmed' })),
            { atCreation: [[], [], []], perDay: [[1, 0, 0], [1, 1, 0], [1, 1, 1]] });

        const preliminary = await series('2099-09-07', { status: 'preliminary' });
        for (const lesson of preliminary.slice(0, 2)) {
            await api('POST', `/api/bookings/${lesson.id}/confirm`, { source: 'booking_panel' }, school);
        }
        assert.deepEqual(await runLessons(preliminary), { atCreation: [[], [], []], perDay: [[1, 0, 0], [1, 1, 0], [1, 1, 0]] });

        const silent = await series('2099-09-14', { status: 'preliminary', skipNotification: true });
        for (const lesson of silent) await api('POST', `/api/bookings/${lesson.id}/confirm`, { source: 'booking_panel' }, school);
        assert.deepEqual((await runLessons(silent)).perDay.at(-1), [0, 0, 0]);
        assert.deepEqual((await runLessons(await series('2099-09-21', { status: 'confirmed', skipNotification: true }))).perDay.at(-1), [0, 0, 0]);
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
