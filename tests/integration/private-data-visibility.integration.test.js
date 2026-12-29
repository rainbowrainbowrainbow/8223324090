'use strict';

// Real app, disposable database. Who may read what, and why:
// docs/access-decisions/ACCESS-2026-12-29-data-visibility.md

const test = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const ids = rows => rows.map(row => Number(row.id));
const minutesFromNow = minutes => new Date(Date.now() + minutes * 60000).toISOString();

test('private tasks, the event queue and planned messages reach only their readers', async t => {
    const f = await createParkWorkFixture(['director', 'accountant', 'manager', 'senior_manager', 'animator', 'instructor', 'director', 'director']);
    const { db, root, api, actors } = f;
    const [director, accountant, manager, senior, animator, instructor, parkDirector, darDirector] = actors;
    const eventBus = require('../../services/eventBus');
    try {
        // One director works in both businesses, one in Park only and one in the other business only.
        await db.query(`INSERT INTO business_memberships (organization_id, business_id, user_id, role) VALUES ($1, $2, $3, 'director')`,
            [f.org.id, f.dar.id, director.id]);
        await db.query('UPDATE business_memberships SET business_id = $1 WHERE user_id = $2', [f.dar.id, darDirector.id]);
        await db.query(`UPDATE businesses SET modules = '["tasks","timeline"]' WHERE id = $1`, [f.dar.id]);
        const addBooking = (id, context, date = '2099-01-01', status = 'cancelled') => db.query(`INSERT INTO bookings
            (id, date, time, line_id, program_code, label, program_name, category, duration, price, room, room_resource_id, status, business_context)
            VALUES ($1, $2, '12:00', 'qa', 'QA', $1, $1, 'quest', 60, 100, 'QA', 'qa-room', $3, $4)`, [id, date, status, context]);

        await t.test('the Center shows the same tasks as the Tasks section: own people, department and business', async () => {
            // The manager and the animator work in one department, the instructor in another.
            await db.query("UPDATE staff SET company_structure_node_id = 'qa-one' WHERE id = ANY($1)", [[manager.staffId, animator.staffId]]);
            await db.query("UPDATE staff SET company_structure_node_id = 'qa-two' WHERE id = $1", [instructor.staffId]);
            const addTask = async (title, visibility, owner, business = 'event_genix') => (await db.query(`INSERT INTO tasks
                (title, status, priority, visibility, task_mode, owner_user_id, assigned_to, created_by, date, deadline, business_context)
                VALUES ($1, 'todo', 'high', $2, $3, $4, $5, $5, (NOW() AT TIME ZONE 'Europe/Kyiv')::date::text, NOW() - INTERVAL '1 hour', $6)
                RETURNING id`, [title, visibility, visibility === 'team' ? 'work' : 'private', owner.id, owner.username, business])).rows[0].id;
            const counts = async (actor, business) => (await api(actor, 'GET', '/api/center/overview', undefined, business)).data.tasks;
            const readers = [root, director, accountant, manager, senior];
            const before = new Map();
            for (const actor of readers) before.set(actor, await counts(actor));
            const darBefore = await counts(director, 'dar');

            const team = await addTask('SYNTHETIC_TEAM', 'team', animator);
            const otherDepartment = await addTask('SYNTHETIC_OTHER_DEPARTMENT', 'team', instructor);
            const foreign = await addTask('SYNTHETIC_FOREIGN', 'team', animator, 'dar');
            const secret = await addTask('SYNTHETIC_PRIVATE', 'private', accountant);
            const mine = await addTask('SYNTHETIC_ME_ONLY', 'me_only', accountant);
            const watched = await addTask('SYNTHETIC_WATCHED', 'private', animator);
            const shared = await addTask('SYNTHETIC_SHARED', 'private', animator);
            await db.query('INSERT INTO task_observers (task_id, user_id) VALUES ($1, $2)', [watched, director.id]);
            await db.query('INSERT INTO task_co_assignees (task_id, user_id) VALUES ($1, $2)', [shared, manager.id]);
            const all = [team, otherDepartment, foreign, secret, mine, watched, shared];
            const common = [team, otherDepartment, foreign];
            const only = rows => ids(rows).filter(id => all.includes(id)).sort((x, y) => x - y);

            async function check(actor, expected, countBefore, business = 'event_genix') {
                const name = `${actor.role} in ${business}`;
                const get = async path => {
                    const response = await api(actor, 'GET', path, undefined, business);
                    assert.equal(response.status, 200, `${name}: ${path}`);
                    return response.data;
                };
                const section = await get('/api/tasks?limit=200');
                assert.deepEqual(only(Array.isArray(section) ? section : (section.tasks || section.items)), expected, `${name}: Tasks section`);
                const today = await get('/api/center/operations/today');
                assert.deepEqual(only(today.openTasks), expected, `${name}: operations`);
                assert.deepEqual(only(today.incidents.filter(issue => issue.ref?.taskId).map(issue => ({ id: issue.ref.taskId }))),
                    expected, `${name}: overdue warnings`);
                assert.deepEqual(only((await get('/api/center/tasks?status=todo')).tasks), expected, `${name}: task list by status`);
                const openCommon = expected.filter(id => common.includes(id));
                assert.deepEqual(only((await get('/api/center/tasks')).tasks), openCommon, `${name}: the open list has the common work only`);
                assert.deepEqual(only((await get('/api/center/briefing')).briefing.tasks.highPriority), openCommon, `${name}: briefing`);
                assert.equal((await counts(actor, business)).total - countBefore.total, expected.length, `${name}: counters`);
            }

            await check(root, [team, otherDepartment], before.get(root));
            await check(senior, [team, otherDepartment], before.get(senior));
            await check(director, [team, otherDepartment, watched], before.get(director));
            await check(accountant, [team, otherDepartment, secret, mine], before.get(accountant));
            await check(manager, [team, shared], before.get(manager));
            await check(director, [foreign], darBefore, 'dar');
            for (const path of ['overview', 'tasks', 'briefing', 'operations/today']) {
                const refused = await api(manager, 'GET', `/api/center/${path}`, undefined, 'dar');
                assert.equal(refused.status, 403, `a business without access: ${path}`);
            }
        });

        await t.test('the Center shows bookings, the action log and reports of the selected business only', async () => {
            const today = (await db.query("SELECT (NOW() AT TIME ZONE 'Europe/Kyiv')::date::text AS day")).rows[0].day;
            const mark = { event_genix: 'QA-CP-' + f.suffix, dar: 'QA-CD-' + f.suffix };
            for (const [context, id] of Object.entries(mark)) {
                await addBooking(id, context, today, 'confirmed');
                await db.query('INSERT INTO history (business_context, action, username, data) VALUES ($1, $2, $3, $4)',
                    [context, id, 'synthetic', JSON.stringify({ id })]);
                await db.query("INSERT INTO reports (type, category, description, submitted_by, business_context) VALUES ('expense', $1::text, $1::text, 'synthetic', $2)", [id, context]);
            }
            const paths = ['operations/today', 'briefing', 'event-log', 'program-performance'];
            const read = async (actor, path, business) => {
                const response = await api(actor, 'GET', '/api/center/' + path, undefined, business);
                assert.equal(response.status, 200, `${actor.role} ${path}: ${JSON.stringify(response.data)}`);
                return JSON.stringify(response.data);
            };
            for (const [actor, business] of [[parkDirector, 'event_genix'], [manager, 'event_genix'], [accountant, 'event_genix'],
                [darDirector, 'dar'], [director, 'event_genix'], [director, 'dar']]) {
                const other = business === 'dar' ? 'event_genix' : 'dar';
                for (const path of paths) {
                    const text = await read(actor, path, business);
                    assert.ok(text.includes(mark[business]), `${actor.role} in ${business}: ${path} keeps the own business`);
                    assert.ok(!text.includes(mark[other]), `${actor.role} in ${business}: ${path} hides the other business`);
                }
                const today = JSON.parse(await read(actor, 'operations/today', business));
                for (const list of [today.bookings.map(row => row.id), today.timelineEvents.map(row => row.title), today.pendingReports.map(row => row.category)]) {
                    assert.ok(list.includes(mark[business]) && !list.includes(mark[other]), `${actor.role} in ${business}: ${list}`);
                }
                // The only bookings of this month in either business.
                const { kpi } = JSON.parse(await read(actor, 'overview', business));
                assert.equal(kpi.today.bookings, 1, `${actor.role} in ${business}: counters`);
                const { heatmap } = JSON.parse(await read(actor, 'heatmap', business));
                assert.equal(heatmap.find(row => row.date === today.date).count, 1);
                await read(actor, 'cross-sell', business);
            }
            for (const path of [...paths, 'heatmap', 'cross-sell']) {
                assert.equal((await api(parkDirector, 'GET', '/api/center/' + path, undefined, 'dar')).status, 403, path);
            }
        });

        await t.test('the event queue shows, counts and keeps events by their business', async () => {
            const addEvent = async (table, type, payload) => (await db.query(
                `INSERT INTO ${table} (event_type, payload${table === 'event_queue' ? ', status' : ''})
                 VALUES ($1, $2::jsonb${table === 'event_queue' ? ", 'terminal_failed'" : ''}) RETURNING id`, [type, JSON.stringify(payload)])).rows[0].id;
            await addBooking('QA-P-' + f.suffix, 'event_genix');
            await addBooking('QA-D-' + f.suffix, 'dar');
            const one = async (sql, params) => (await db.query(sql, params)).rows[0].id;
            const darTask = await one("INSERT INTO tasks (title, created_by, business_context) VALUES ('SYNTHETIC_EVENT', 'synthetic', 'dar') RETURNING id");
            const darReview = await one("INSERT INTO event_reviews (business_context) VALUES ('dar') RETURNING id");
            const count = async (actor, business) => {
                const { queue, dead_letter: dead } = (await api(actor, 'GET', '/api/events/overview', undefined, business)).data;
                return { event_queue: Number(queue.total), event_dead_letter: Number(dead.count) };
            };
            const readers = [[parkDirector, 'event_genix'], [darDirector, 'dar'], [director, 'event_genix'], [director, 'dar'], [root, 'event_genix']];
            for (const [table, path] of [['event_queue', '/api/events'], ['event_dead_letter', '/api/events/dead-letter']]) {
                const before = [];
                for (const reader of readers) before.push((await count(...reader))[table]);
                const park = [
                    await addEvent(table, 'booking.created', { booking_id: 'QA-P-' + f.suffix, time: '12:00' }),
                    await addEvent(table, 'task.overdue', { business_context: 'event_genix' })
                ];
                const dar = [
                    await addEvent(table, 'booking.created', { booking_id: 'QA-D-' + f.suffix, time: '12:00' }),
                    // The stored record decides, not what the event says about itself.
                    await addEvent(table, 'booking.created', { booking_id: 'QA-D-' + f.suffix, business_context: 'event_genix' }),
                    await addEvent(table, 'task.overdue', { task_id: darTask }),
                    await addEvent(table, 'review.detractor', { review_id: darReview, booking_id: null, phone: 'synthetic' }),
                    await addEvent(table, 'finance.income', { businessContext: 'dar' })
                ];
                const unknown = [
                    await addEvent(table, 'certificate.created', { cert_id: 1, cert_code: 'SYNTHETIC' }),
                    await addEvent(table, 'ticket.sla_breached', { ticket_id: 1 }),
                    await addEvent(table, 'booking.cancelled', { booking_id: 'missing' })
                ];
                const all = [...park, ...dar, ...unknown];
                for (const actor of [accountant, manager, senior, animator]) {
                    const response = await api(actor, 'GET', path);
                    assert.equal(response.status, 403, `${actor.role}: ${path}`);
                    assert.doesNotMatch(JSON.stringify(response.data), /12:00/);
                }
                for (const [index, [actor, business]] of readers.entries()) {
                    const expected = [...(business === 'dar' ? dar : park), ...(actor === root ? unknown : [])].sort((a, b) => a - b);
                    const seen = await api(actor, 'GET', path, undefined, business);
                    assert.equal(seen.status, 200);
                    assert.deepEqual(ids(seen.data).filter(id => all.includes(id)).sort((a, b) => a - b), expected, `${path}: ${actor.role} ${index} in ${business}`);
                    assert.equal((await count(actor, business))[table] - before[index], expected.length, `${path}: counters of ${actor.role} ${index}`);
                }
            }
            assert.equal((await api(manager, 'GET', '/api/events/overview')).status, 403);
        });

        const type = 'synthetic.retry';
        const rule = `synthetic_retry_${f.suffix}`;
        const tasksOf = async title => (await db.query('SELECT COUNT(*)::int AS n FROM tasks WHERE title = $1', [title])).rows[0].n;

        await t.test('a retry runs the event exactly once and leaves nothing behind for the scheduler', async () => {
            await db.query(`INSERT INTO rule_definitions (code, name, trigger_event, conditions, actions, is_active)
                VALUES ($1, $1, $2, '{}', '[{"type":"create_task","title":"{mark}"}]', true)`, [rule, type]);
            const failed = async (mark, extra = {}) => (await db.query(`INSERT INTO event_queue (event_type, payload, status, attempts, next_retry_at)
                VALUES ($1, $2, 'failed', 1, NOW() + INTERVAL '1 hour') RETURNING id`,
            [type, JSON.stringify({ mark, business_context: 'event_genix', ...extra })])).rows[0].id;
            const status = async id => (await db.query('SELECT status FROM event_queue WHERE id = $1', [id])).rows[0].status;

            const mark = `SYNTHETIC_RETRY_${f.suffix}`;
            const id = await failed(mark);
            for (const actor of [manager, accountant]) assert.equal((await api(actor, 'POST', `/api/events/${id}/retry`)).status, 403);
            assert.equal((await api(darDirector, 'POST', `/api/events/${id}/retry`, undefined, 'dar')).status, 404);
            assert.equal(await status(id), 'failed');

            const answers = await Promise.all([1, 2, 3].map(() => api(parkDirector, 'POST', `/api/events/${id}/retry`)));
            assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 404, 404]);
            const done = answers.find(answer => answer.status === 200).data;
            assert.deepEqual([done.success, done.event.status], [true, 'processed']);
            for (let pass = 0; pass < 3; pass++) await eventBus.processFailedEvents();
            assert.equal(await tasksOf(mark), 1, 'the rule created one task');
            assert.equal(await status(id), 'processed');

            assert.equal((await api(parkDirector, 'POST', '/api/events/not-a-number/retry')).status, 404);

            // A retry by hand and the scheduler at the same moment.
            const raced = `SYNTHETIC_RACE_${f.suffix}`;
            const racedId = await failed(raced);
            await db.query('UPDATE event_queue SET next_retry_at = NULL WHERE id = $1', [racedId]);
            await Promise.all([eventBus.processFailedEvents(), api(parkDirector, 'POST', `/api/events/${racedId}/retry`), eventBus.processFailedEvents()]);
            for (let wait = 0; wait < 50 && await status(racedId) !== 'processed'; wait++) await new Promise(resolve => setTimeout(resolve, 100));
            assert.equal(await status(racedId), 'processed');
            assert.equal(await tasksOf(raced), 1);

            // It fails again: the person sees it and the scheduler goes on with it.
            const broken = `SYNTHETIC_BROKEN_${f.suffix}`;
            const brokenId = await failed(broken);
            await db.query(`UPDATE rule_definitions SET actions = '{"broken":true}' WHERE code = $1`, [rule]);
            const again = await api(parkDirector, 'POST', `/api/events/${brokenId}/retry`);
            assert.deepEqual([again.status, again.data.success, again.data.event.status, again.data.event.attempts], [200, false, 'failed', 1]);
            await db.query(`UPDATE rule_definitions SET actions = '[{"type":"create_task","title":"{mark}"}]' WHERE code = $1`, [rule]);
            await db.query('UPDATE event_queue SET next_retry_at = NOW() WHERE id = $1', [brokenId]);
            await eventBus.processFailedEvents();
            for (let wait = 0; wait < 50 && await status(brokenId) !== 'processed'; wait++) await new Promise(resolve => setTimeout(resolve, 100));
            assert.equal(await tasksOf(broken), 1);

            const log = async (actor, business) => (await api(actor, 'GET', '/api/events/rules/log', undefined, business)).data.map(row => row.event_id);
            assert.ok((await log(parkDirector)).includes(id));
            assert.ok(!(await log(darDirector, 'dar')).includes(id), 'the log follows the business of the event');
        });

        await t.test('an event published by hand always belongs to the selected business', async () => {
            const send = (actor, key, payload = {}, business) => api(actor, 'POST', '/api/events/publish',
                { event_type: 'synthetic.publish', payload, idempotency_key: `${key}-${f.suffix}` }, business);
            const stored = async key => (await db.query('SELECT payload FROM event_queue WHERE idempotency_key = $1', [`${key}-${f.suffix}`])).rows[0]?.payload;
            for (const actor of [accountant, manager, senior, animator, instructor]) {
                assert.equal((await send(actor, actor.role)).status, 403, actor.role);
                assert.equal(await stored(actor.role), undefined, `${actor.role}: nothing is stored`);
            }
            const foreignTask = (await db.query("SELECT id FROM tasks WHERE business_context = 'dar' LIMIT 1")).rows[0].id;
            for (const [key, actor, payload, expected] of [
                ['stated', parkDirector, { business_context: 'dar' }, 403],
                ['camel', parkDirector, { businessContext: 'dar' }, 403],
                ['mixed', parkDirector, { business_context: 'event_genix', businessContext: 'dar' }, 403],
                ['not-selected', director, { business_context: 'dar' }, 403],
                ['linked', parkDirector, { task_id: foreignTask }, 404],
                ['booking', parkDirector, { booking_id: 'QA-D-' + f.suffix }, 404]
            ]) {
                assert.equal((await send(actor, key, payload)).status, expected, key);
                assert.equal(await stored(key), undefined, `${key}: nothing is stored`);
            }
            for (const [key, actor, business] of [['park', parkDirector, 'event_genix'], ['both-park', director, 'event_genix'],
                ['both-dar', director, 'dar'], ['dar', darDirector, 'dar']]) {
                assert.equal((await send(actor, key, { note: 1 }, business)).status, 200, key);
                assert.deepEqual(await stored(key), { note: 1, business_context: business, businessContext: business });
            }
            await eventBus.publish('ticket.sla_breached', {}, `server-${f.suffix}`);
            assert.deepEqual(await stored('server'), {}, 'the server publishes as before');
        });

        await t.test('a planned message of a blocked person waits, and its author sees why', async () => {
            const { claimDueScheduledChatMessages } = require('../../services/chatScheduledAccess');
            const claim = async () => ids(await claimDueScheduledChatMessages(db, new Date().toISOString(), 20));
            const newChat = async name => {
                const created = await api(root, 'POST', '/api/chat/channels', { name: `Synthetic-${name}-${f.suffix}` });
                assert.equal(created.status, 201, JSON.stringify(created.data));
                for (const actor of [animator, manager]) {
                    assert.equal((await api(root, 'POST', `/api/chat/channels/${created.data.id}/members`, { userId: actor.id })).status, 200);
                }
                return created.data.id;
            };
            const [chat, otherChat] = [await newChat('blocked'), await newChat('open')];
            const plan = async (actor, channelId, minutes = 60) => {
                const planned = await api(actor, 'POST', `/api/chat/channels/${channelId}/schedule`,
                    { content: 'SYNTHETIC_PLANNED', scheduledAt: minutesFromNow(minutes) });
                assert.equal(planned.status, 201, JSON.stringify(planned.data));
                return planned.data.id;
            };
            const due = messageIds => db.query("UPDATE chat_messages SET scheduled_at = NOW() - INTERVAL '1 minute' WHERE id = ANY($1)", [messageIds]);
            const hold = async id => (await api(animator, 'GET', '/api/chat/scheduled')).data.find(row => row.id === id).hold;
            const block = until => db.query(`INSERT INTO chat_mutes (channel_id, user_id, muted_by, reason, muted_until)
                VALUES ($1, $2, 'manual', 'Synthetic', $3)`, [chat, animator.id, until]);

            const held = await plan(animator, chat);
            const afterBlock = await plan(animator, chat, 300);
            const elsewhere = await plan(animator, otherChat);
            const colleague = await plan(manager, chat);

            const until = minutesFromNow(120);
            await block(until);
            await due([held, elsewhere, colleague]);
            assert.deepEqual((await claim()).sort((a, b) => a - b), [elsewhere, colleague].sort((a, b) => a - b),
                'only the blocked person in that chat is held back');
            assert.deepEqual(await hold(held), { reason: 'blocked', until, willSend: true });
            assert.equal(await hold(afterBlock), null, 'planned for after the block: nothing holds it');

            // A longer block: the message will be too old by its end.
            const longer = minutesFromNow(60 * 48);
            await block(longer);
            assert.deepEqual(await hold(held), { reason: 'blocked', until: longer, willSend: false });
            assert.equal((await api(animator, 'PATCH', `/api/chat/scheduled/${held}`, { scheduledAt: minutesFromNow(60 * 49) })).status, 200);
            assert.equal(await hold(held), null, 'the author can move it past the block');

            await due([held]);
            await db.query("UPDATE chat_mutes SET muted_until = NOW() - INTERVAL '1 second' WHERE channel_id = $1", [chat]);
            assert.deepEqual(await claim(), [held], 'the block was lifted in time');

            const missed = await plan(animator, chat);
            await db.query("UPDATE chat_messages SET scheduled_at = NOW() - INTERVAL '25 hours' WHERE id = $1", [missed]);
            assert.deepEqual(await claim(), []);
            assert.deepEqual(await hold(missed), { reason: 'late' });
        });
    } finally {
        await db.end();
    }
});
