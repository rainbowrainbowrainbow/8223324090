'use strict';

// Real app, disposable database. Who may read what, and why:
// docs/access-decisions/ACCESS-2026-12-29-data-visibility.md

const test = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const ids = rows => rows.map(row => Number(row.id));
const minutesFromNow = minutes => new Date(Date.now() + minutes * 60000).toISOString();

test('private tasks, the event queue and planned messages reach only their readers', async t => {
    const f = await createParkWorkFixture(['director', 'accountant', 'manager', 'senior_manager', 'animator']);
    const { db, root, api, actors } = f;
    const [director, accountant, manager, senior, animator] = actors;
    try {
        await t.test('the Center shows a private task only to the people who see it in Tasks', async () => {
            const addTask = async (title, visibility, owner) => (await db.query(`INSERT INTO tasks
                (title, status, priority, visibility, task_mode, owner_user_id, assigned_to, created_by, date, deadline, business_context)
                VALUES ($1, 'todo', 'high', $2, $3, $4, $5, $5, (NOW() AT TIME ZONE 'Europe/Kyiv')::date::text, NOW() - INTERVAL '1 hour', 'event_genix')
                RETURNING id`, [title, visibility, visibility === 'team' ? 'work' : 'private', owner.id, owner.username])).rows[0].id;
            const before = new Map();
            const counts = async actor => (await api(actor, 'GET', '/api/center/overview')).data.tasks;
            const readers = [root, director, accountant, manager, senior];
            for (const actor of readers) before.set(actor, await counts(actor));

            const team = await addTask('SYNTHETIC_TEAM', 'team', animator);
            const secret = await addTask('SYNTHETIC_PRIVATE', 'private', accountant);
            const mine = await addTask('SYNTHETIC_ME_ONLY', 'me_only', accountant);
            const watched = await addTask('SYNTHETIC_WATCHED', 'private', animator);
            const shared = await addTask('SYNTHETIC_SHARED', 'private', animator);
            await db.query('INSERT INTO task_observers (task_id, user_id) VALUES ($1, $2)', [watched, director.id]);
            await db.query('INSERT INTO task_co_assignees (task_id, user_id) VALUES ($1, $2)', [shared, manager.id]);
            const all = [team, secret, mine, watched, shared];
            const allowed = new Map([
                [root, [team]], [senior, [team]],
                [director, [team, watched]], [manager, [team, shared]], [accountant, [team, secret, mine]]
            ]);

            for (const actor of readers) {
                const expected = allowed.get(actor);
                const only = rows => ids(rows).filter(id => all.includes(id)).sort((a, b) => a - b);
                const private_ = expected.filter(id => id !== team);
                const section = await api(actor, 'GET', '/api/tasks?limit=200');
                assert.equal(section.status, 200);
                const sectionRows = Array.isArray(section.data) ? section.data : (section.data.tasks || section.data.items);
                assert.deepEqual(only(sectionRows).filter(id => id !== team), private_, `${actor.role}: Tasks section`);

                const today = (await api(actor, 'GET', '/api/center/operations/today')).data;
                assert.deepEqual(only(today.openTasks), expected, `${actor.role}: operations`);
                assert.deepEqual(today.incidents.filter(issue => all.includes(issue.ref?.taskId)).map(issue => issue.ref.taskId).sort((a, b) => a - b),
                    expected, `${actor.role}: overdue warnings`);
                const list = (await api(actor, 'GET', '/api/center/tasks')).data;
                assert.deepEqual(only(list.tasks), [team], `${actor.role}: the open list has the common work only`);
                const byStatus = (await api(actor, 'GET', '/api/center/tasks?status=todo')).data;
                assert.deepEqual(only(byStatus.tasks), expected, `${actor.role}: task list by status`);
                const filtered = (await api(actor, 'GET', `/api/center/tasks?status=todo&assignee=${accountant.username}`)).data;
                assert.deepEqual(only(filtered.tasks), actor === accountant ? [secret, mine] : [], `${actor.role}: filtered list`);
                const briefing = (await api(actor, 'GET', '/api/center/briefing')).data.briefing.tasks;
                assert.deepEqual(only(briefing.highPriority), [team], `${actor.role}: briefing`);
                assert.equal((await counts(actor)).total - before.get(actor).total, expected.length, `${actor.role}: counters`);
            }
        });

        await t.test('the event queue opens only with the settings right and only for the own business', async () => {
            const addEvent = async (table, type, payload) => (await db.query(
                `INSERT INTO ${table} (event_type, payload${table === 'event_queue' ? ', status' : ''})
                 VALUES ($1, $2::jsonb${table === 'event_queue' ? ", 'failed'" : ''}) RETURNING id`, [type, JSON.stringify(payload)])).rows[0].id;
            const suffix = f.suffix;
            for (const [id, context] of [['QA-P-' + suffix, 'event_genix'], ['QA-D-' + suffix, 'dar']]) {
                await db.query(`INSERT INTO bookings (id, date, time, line_id, program_code, label, program_name, category, duration, price, room, status, business_context)
                    VALUES ($1, '2099-01-01', '12:00', 'qa', 'QA', 'QA', 'Synthetic', 'quest', 60, 0, 'QA', 'cancelled', $2)`, [id, context]);
            }
            for (const [table, path] of [['event_queue', '/api/events'], ['event_dead_letter', '/api/events/dead-letter']]) {
                const own = await addEvent(table, 'booking.created', { booking_id: 'QA-P-' + suffix, time: '12:00' });
                const plain = await addEvent(table, 'ticket.sla_breached', { ticket: 1 });
                const foreign = await addEvent(table, 'booking.created', { booking_id: 'QA-D-' + suffix, time: '12:00' });
                // The stored booking decides, not what the event says about itself.
                const mislabelled = await addEvent(table, 'booking.created', { booking_id: 'QA-D-' + suffix, business_context: 'event_genix' });
                const orphan = await addEvent(table, 'booking.cancelled', { booking_id: 'missing' });
                for (const actor of [accountant, manager, senior, animator]) {
                    const response = await api(actor, 'GET', path);
                    assert.equal(response.status, 403, `${actor.role}: ${path}`);
                    assert.doesNotMatch(JSON.stringify(response.data), /12:00/);
                }
                const seen = await api(director, 'GET', path);
                assert.equal(seen.status, 200);
                const listed = ids(seen.data);
                assert.ok(listed.includes(own) && listed.includes(plain));
                for (const id of [foreign, mislabelled, orphan]) assert.ok(!listed.includes(id), `${path}: event ${id} stays closed`);
                if (table !== 'event_queue') continue;
                assert.equal((await api(manager, 'POST', `/api/events/${own}/retry`)).status, 403);
                assert.equal((await api(manager, 'GET', '/api/events/overview')).status, 403);
            }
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
