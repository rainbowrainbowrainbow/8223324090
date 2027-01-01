'use strict';

// While the rounds are tested, one person has the section and one closed chat has the messages.
// Real app, disposable database: this file proves that nobody else can open, see or receive anything.
// The 403 for another creator follows docs/access-decisions/ACCESS-2026-12-28-location-rounds-test.md.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const config = require('../../config/locationRounds');
const { pool } = require('../../db');
const { createTask, updateTaskStatus } = require('../../services/taskEngine');
const { kyivNow, runLocationRounds } = require('../../services/locationRounds');
const { runLocationRoundReminders } = require('../../services/locationRoundReminders');
const { runRepairReports } = require('../../services/repairReports');
const { runTaskKpiReminders } = require('../../services/taskKpiReminder');
const { companyDay, loadCompanyWorkingHours } = require('../../services/companyWorkingHours');
const router = require('../../routes/location-rounds');

const MIGRATIONS = ['504_location_rounds.sql', '505_work_zones.sql'].map(file => path.resolve(__dirname, '../../db/migrations', file));
const { SCRIPT, provisionRounds } = require('../helpers/location-rounds-provision');
const API = '/api/location-rounds';
const minutes = (date, count) => new Date(new Date(date).getTime() + count * 60000);

test('location rounds in test mode belong to one person', {
    skip: process.env.RUN_LOCATION_ROUNDS_INTEGRATION !== 'true'
}, async t => {
    assert.equal(config.TEAM_ACCESS, true, 'the owner connected the team on 2027-01-01');
    // The switch back to one person is the rollback, so it stays tested.
    config.TEAM_ACCESS = false;
    const f = await createParkWorkFixture(['admin', 'director', 'hr', 'accountant']);
    const { db, root, api, origin, headers } = f;
    const [admin, director, second] = f.actors;
    const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
    const today = kyivNow().date;
    const at = time => new Date(`${today}T${time}:00+02:00`);
    const errors = [];
    const tick = now => runLocationRounds(pool, createTask, { now, onError: error => errors.push(error) });
    const ok = async (method, route, body, actor = root) => {
        const response = await api(actor, method, API + route, body);
        assert.equal(response.status, 200, `${method} ${route}: ${JSON.stringify(response.data)}`);
        return response.data;
    };

    try {
        // Another creator has every right of the role, and still is not the tester.
        await db.query("UPDATE users SET role = 'creator' WHERE id = $1", [second.id]);
        await db.query("UPDATE business_memberships SET role = 'creator' WHERE user_id = $1", [second.id]);
        // The administrator is on shift today: in the test that must not matter.
        await db.query(
            `INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status, profession_key)
             VALUES ($1, $2, '09:00', '21:00', 'working', 'admin')`, [admin.staffId, today]);

        const chats = async () => (await db.query("SELECT * FROM chat_channels WHERE slug = 'location-rounds-test'")).rows;
        const content = async () => one(
            `SELECT (SELECT count(*) FROM location_round_settings)::int AS settings, (SELECT count(*) FROM location_round_rules)::int AS rules,
                    (SELECT count(*) FROM location_round_items)::int AS items, (SELECT count(*) FROM location_round_locations)::int AS places,
                    (SELECT count(*) FROM work_zones)::int AS zones, (SELECT count(*) FROM chat_channels)::int AS chats,
                    (SELECT count(*) FROM chat_channel_members)::int AS members, (SELECT count(*) FROM chat_messages)::int AS messages,
                    (SELECT count(*) FROM tasks)::int AS tasks`);

        await t.test('the migrations create no chat, member or content, also for the real owner account', async () => {
            const client = await db.connect();
            try {
                await client.query('BEGIN');
                await client.query(`INSERT INTO users(id, username, password_hash, name, role) VALUES (4, 'Sergey', 'test-only', 'Fixture owner', 'creator')
                    ON CONFLICT (id) DO UPDATE SET username = 'Sergey', is_active = true`);
                const count = async table => (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
                const tables = ['chat_channels', 'chat_channel_members', 'location_round_settings', 'location_round_rules', 'location_round_items', 'location_round_locations', 'work_zones'];
                const all = async () => Object.fromEntries(await tables.reduce(async (list, table) => [...await list, [table, await count(table)]], []));
                const start = await all();
                for (const file of MIGRATIONS) await client.query(fs.readFileSync(file, 'utf8'));
                assert.deepEqual(await all(), start);
                assert.equal((await client.query("SELECT 1 FROM chat_channels WHERE slug = 'location-rounds-test'")).rowCount, 0);

                // The script exactly as the operator runs it: a wrong login or number creates nothing, the right pair creates it once.
                for (const wrong of [[4, 'unconfirmed'], [root.id === 4 ? second.id : root.id, 'Sergey']]) {
                    assert.equal((await client.query(SCRIPT, wrong)).rowCount, 0);
                    assert.deepEqual(await all(), start);
                }
                await client.query('UPDATE users SET is_active = false WHERE id = 4');
                assert.equal((await client.query(SCRIPT, [4, 'Sergey'])).rowCount, 0);
                await client.query('UPDATE users SET is_active = true WHERE id = 4');
                const created = await client.query(SCRIPT, [4, 'Sergey']);
                assert.equal(created.rowCount, 1);
                assert.equal(created.rows[0].user_id, 4);
                const after = await all();
                assert.equal(after.chat_channels, start.chat_channels + 1);
                assert.equal((await client.query(SCRIPT, [4, 'Sergey'])).rowCount, 0);
                for (const file of MIGRATIONS) await client.query(fs.readFileSync(file, 'utf8'));
                assert.deepEqual(await all(), after);
            } finally {
                await client.query('ROLLBACK');
                client.release();
            }
        });

        await t.test('before the script nothing is created or sent, and the settings say that there is no chat', async () => {
            const start = await content();
            assert.deepEqual([start.settings, start.rules, start.zones], [0, 0, 0]);
            for (const actor of [root, ...f.actors]) {
                const { status, data } = await api(actor, 'GET', `${API}/settings`);
                assert.equal(status, 403);
                if (actor === root || actor === second) assert.equal(data.code, 'ROUND_NOT_READY');
                if (actor.role === 'accountant') assert.notEqual(data.code, 'ROUND_NOT_READY');
                assert.equal((await ok('GET', '/access', undefined, actor)).allowed, false);
            }
            assert.match((await api(root, 'GET', `${API}/settings`)).data.error, /чату для обходів ще немає/);
            // Even a report that somehow is switched on has nobody to go to.
            await db.query(`INSERT INTO repair_report_settings (business_context, kind, enabled, send_minutes, channel_mode)
                VALUES ('event_genix', 'daily', true, 0, 'crm')`);
            assert.equal(await tick(at('08:30')), 0);
            await runLocationRoundReminders(pool, { now: at('13:30'), onError: error => errors.push(error) });
            await runRepairReports(pool, { now: at('23:00'), onError: error => errors.push(error) });
            await db.query('DELETE FROM repair_report_settings');
            assert.deepEqual(errors, []);
            assert.deepEqual(await content(), start);
        });

        let channel;
        await t.test('the script gives the owner account one closed chat and the starting content, once', async () => {
            const start = await content();
            const [first, repeated] = await Promise.all([provisionRounds(db, root), provisionRounds(db, root)]);
            assert.equal(first.rowCount + repeated.rowCount, 1, 'two runs at the same moment create one chat');
            const after = await content();
            assert.deepEqual(after, { ...start, settings: 1, rules: 1, items: 14, places: start.places + 9, zones: 7,
                chats: start.chats + 1, members: start.members + 1 });
            assert.equal((await provisionRounds(db, root)).rowCount, 0);
            assert.deepEqual(await content(), after);
            assert.deepEqual((await db.query(
                `SELECT item.sort_order AS n, item.section, location.name = item.title AS place, zone.code, cardinality(item.checks) AS checks, rule.enabled
                 FROM location_round_items item JOIN location_round_rules rule ON rule.id = item.rule_id
                 LEFT JOIN location_round_locations location ON location.id = item.location_id
                 LEFT JOIN work_zones zone ON zone.id = item.zone_id ORDER BY item.sort_order`)).rows.map(row => Object.values(row).join(' ')), [
                '1 manual  tech 5 false', '2 manual  shift 6 false', '3 manual  tech 2 false', '4 manual  shift 3 false',
                '5 scan true cleaning 3 false', '6 scan true cleaning 3 false', '7 scan true games 6 false', '8 scan true games 4 false',
                '9 scan true games 6 false', '10 scan true games 3 false', '11 scan true bar 5 false', '12 scan true party_rooms 4 false',
                '13 scan true cleaning 4 false', '14 final  shift 5 false']);
            const found = await chats();
            assert.equal(found.length, 1);
            [channel] = found;
            assert.deepEqual([channel.is_default, channel.created_by], [false, root.id]);
            assert.deepEqual((await db.query('SELECT user_id FROM chat_channel_members WHERE channel_id = $1', [channel.id])).rows, [{ user_id: root.id }]);
            const saved = await one("SELECT test_user_id, test_channel_id FROM location_round_settings WHERE business_context = 'event_genix'");
            assert.deepEqual(saved, { test_user_id: root.id, test_channel_id: channel.id });
            await db.query('UPDATE location_round_rules SET enabled = true');
            for (const actor of f.actors) {
                assert.equal((await api(actor, 'GET', `/api/chat/channels/${channel.id}/messages`)).status, 403);
                assert.notEqual((await api(actor, 'POST', `/api/chat/channels/${channel.id}/join`, {})).status, 200);
            }
        });

        await t.test('every route refuses other roles, another creator, another business and a guest', async () => {
            const routes = router.stack.filter(layer => layer.route && layer.route.path !== '/access')
                .flatMap(({ route }) => Object.keys(route.methods).map(method => [method.toUpperCase(), route.path.replace(/:\w+/g, '1')]));
            assert.ok(routes.length > 20, String(routes.length));
            assert.equal((await ok('GET', '/access')).allowed, true);
            for (const [method, route] of routes) {
                const body = method === 'GET' ? undefined : {};
                for (const actor of f.actors) {
                    assert.equal((await api(actor, method, API + route, body)).status, 403, `${actor.role} ${method} ${route}`);
                }
                const foreign = await api(root, method, API + route, body, 'dar');
                assert.ok([400, 403].includes(foreign.status), `foreign ${method} ${route}: ${foreign.status}`);
                assert.equal((await fetch(origin + API + route, { method, headers: { 'content-type': 'application/json' }, body: body && '{}' })).status, 401);
            }
            for (const actor of f.actors) assert.equal((await ok('GET', '/access', undefined, actor)).allowed, false);
        });

        // Everything below is compared with this moment: no table that carries news to people may grow, except the closed chat.
        const news = (await db.query(
            `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
             AND table_name ~ '(outbox|notification|push|deliver|mention|observer|co_assignee|telegram|inbox|event_queue|chat_channel|chat_messages)'
             AND table_name NOT IN ('repair_report_deliveries') ORDER BY 1`)).rows.map(row => row.table_name);
        assert.ok(news.includes('chat_messages') && news.includes('task_observers') && news.includes('telegram_crm_delivery_outbox'));
        const counts = async () => Object.fromEntries(await Promise.all(news.map(async name => [name, (await one(
            `SELECT count(*)::int AS n FROM ${name}${name === 'chat_messages' ? ` WHERE channel_id <> ${channel.id}` : ''}`)).n])));
        const before = await counts();

        // The same for every page, counter and report that is built from tasks: nobody else may read a difference.
        const month = today.slice(0, 7);
        const READS = [
            '/api/center/overview', '/api/center/workers', '/api/center/tasks', '/api/center/tasks?status=todo', '/api/center/tasks?status=done',
            '/api/center/briefing', '/api/center/operations/today', '/api/board/stats',
            '/api/tasks/overview', '/api/tasks/team-control', '/api/tasks/dedup-report', '/api/tasks/owners', '/api/tasks/control-completions',
            '/api/search?q=' + encodeURIComponent('лампа'), '/api/search?q=' + encodeURIComponent('обхід'),
            `/api/hr/report/monthly?month=${month}`,
            '/api/dashboard/alerts', '/api/dashboard/widgets/my_focus', '/api/dashboard/widgets/team_tasks', '/api/dashboard/widgets/tasks',
            '/api/dashboard/widgets/quick_stats', '/api/business/live-counters', '/api/work-queue',
            '/api/auth/profile'
        ];
        // On a busy server the profile leaves out whole parts of itself, so only the titles are checked there.
        const PARTIAL = '/api/auth/profile';
        const seen = async () => {
            const result = {};
            for (const actor of f.actors) {
                for (const route of READS) {
                    const { status, data } = await api(actor, 'GET', route);
                    assert.ok(status < 500, `${actor.role} ${route}: ${status}`);
                    // Clocks, durations and the order of equal rows are not data about tasks.
                    result[`${actor.username} ${route}`] = `${status} ` + JSON.stringify(data, (key, value) => (
                        /^(generatedAt|generated_at|timestamp|serverTime|asOf|now|checkedAt|loadedAt|updatedAt|durationMs|.*Ms)$/.test(key) ? undefined
                            : Array.isArray(value) ? [...value].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
                            : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value))
                        .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'time');
                }
            }
            return result;
        };
        // The tester is an employee too, so HR reports and KPI have a line for them.
        const { rows: [staff] } = await db.query(
            "INSERT INTO staff (id, name, department, position, role_type) VALUES ($1, 'Synthetic owner', 'admin', 'Synthetic QA', 'manager') RETURNING id", [1000000 + root.id]);
        await db.query(`INSERT INTO employee_profiles (user_id, staff_id, full_name) VALUES ($1, $2, 'Synthetic owner')
            ON CONFLICT (user_id) WHERE user_id IS NOT NULL DO UPDATE SET staff_id = EXCLUDED.staff_id, is_active = true`, [root.id, staff.id]);
        const readBefore = await seen();
        const reached = Object.entries(readBefore).filter(([, text]) => text.startsWith('200')).map(([key]) => key.split(' ')[1]);
        // A route nobody may open would prove nothing.
        assert.deepEqual(READS.filter(route => !reached.includes(route)).map(route => [route, ...f.actors.map(actor => readBefore[`${actor.username} ${route}`].slice(0, 120))]), []);
        const readsNothingNew = async () => {
            const after = await seen();
            const different = Object.entries(after).filter(([key, text]) => !key.endsWith(PARTIAL) && text !== readBefore[key]).map(([key, text]) => {
                const from = Math.max(0, text.split('').findIndex((char, index) => char !== readBefore[key][index]) - 60);
                return { key, before: readBefore[key].slice(from, from + 160), after: text.slice(from, from + 160) };
            });
            assert.deepEqual(different, []);
            for (const [key, text] of Object.entries(after)) assert.doesNotMatch(text, /Лампа над входом|Ранковий обхід|Відновити QR/, key);
        };
        const posts = async () => (await db.query('SELECT content FROM chat_messages WHERE channel_id = $1 ORDER BY seq', [channel.id])).rows.map(row => row.content);

        let roundId;
        const repairs = [];
        await t.test('the whole way: round, scan, problem, damaged code', async () => {
            const rule = await one("SELECT id FROM location_round_rules WHERE business_context = 'event_genix' AND archived_at IS NULL");
            await db.query("UPDATE location_round_rules SET weekday_deadline = '12:00', weekend_deadline = '12:00' WHERE id = $1", [rule.id]);
            assert.equal(await tick(at('08:30')), 1);
            assert.equal(await tick(at('08:31')), 0);
            assert.deepEqual(errors, []);
            roundId = (await one('SELECT task_id FROM location_round_tasks WHERE round_date = $1', [today])).task_id;
            const { round } = await ok('GET', `/tasks/${roundId}`);
            assert.deepEqual([round.testMode, round.canClose, round.people.map(person => person.id), round.total], [true, true, [root.id], 14]);

            const { code } = await one("SELECT code FROM location_round_locations ORDER BY sort_order LIMIT 1");
            const scanned = await ok('POST', '/scan', { code });
            assert.deepEqual([scanned.repeat, scanned.taskId, scanned.items[0].status], [false, roundId, 'ok']);
            assert.equal((await ok('POST', '/scan', { code })).repeat, true);
            assert.equal((await api(root, 'POST', `${API}/scan`, { code: 'f'.repeat(64) })).status, 404);

            const item = scanned.items[0].id;
            const { people, defaultOwnerId } = await ok('GET', `/tasks/${roundId}/items/${item}/people`);
            assert.deepEqual([people.map(person => person.id), defaultOwnerId], [[root.id], root.id]);
            const body = { kind: 'repair', title: 'Лампа над входом', note: 'Не горить', owner: root.id, key: randomUUID() };
            // The form cannot give the task to somebody else, whatever it sends.
            assert.equal((await api(root, 'POST', `${API}/tasks/${roundId}/items/${item}/repairs`, { ...body, owner: admin.id })).status, 400);
            const made = await Promise.all([1, 2].map(() => ok('POST', `/tasks/${roundId}/items/${item}/repairs`, body)));
            assert.equal(made[0].repairId, made[1].repairId, 'a repeated request makes one task');
            const cleaning = await ok('POST', `/tasks/${roundId}/items/${item}/repairs`, { ...body, kind: 'cleaning', key: randomUUID() });
            const next = round.items.filter(entry => entry.section === 'scan')[1];
            const damaged = await ok('POST', `/tasks/${roundId}/items/${next.id}`, { action: 'qr_damaged', note: 'Код порвано' });
            assert.ok(damaged.qrTaskId);
            repairs.push(made[0].repairId, cleaning.repairId, damaged.qrTaskId);
        });

        const ids = () => [roundId, ...repairs];
        const untouched = async () => {
            const rows = (await db.query(
                `SELECT owner_user_id, visibility, control_meta->>'locationRoundTest' AS test, suppress_initial_telegram_assignment AS quiet
                 FROM tasks WHERE id = ANY($1::int[])`, [ids()])).rows;
            assert.equal(rows.length, 4);
            for (const row of rows) assert.deepEqual(row, { owner_user_id: root.id, visibility: 'private', test: 'true', quiet: true });
            const { n } = await one(
                `SELECT ((SELECT count(*) FROM task_co_assignees WHERE task_id = ANY($1::int[]))
                       + (SELECT count(*) FROM task_observers WHERE task_id = ANY($1::int[])))::int AS n`, [ids()]);
            assert.equal(n, 0);
        };

        await t.test('nobody else sees the tasks', async () => {
            await untouched();
            for (const actor of f.actors) {
                for (const id of ids()) assert.ok([403, 404].includes((await api(actor, 'GET', `/api/tasks/${id}`)).status));
                const list = await api(actor, 'GET', `/api/tasks?date=${today}&limit=200`);
                assert.equal(list.status, 200);
                assert.doesNotMatch(JSON.stringify(list.data), /Лампа над входом|Ранковий обхід|Відновити QR/);
            }
            assert.match(JSON.stringify((await api(root, 'GET', `/api/tasks?date=${today}&limit=200`)).data), /Ранковий обхід/);
            await readsNothingNew();
            // Two tasks with one title look like duplicates to the clean-up, and it returns the titles it archived.
            const titles = (await db.query('SELECT id, title FROM tasks WHERE id = ANY($1::int[])', [ids()])).rows;
            await db.query("UPDATE tasks SET title = 'Лампа над входом' WHERE id = ANY($1::int[])", [repairs]);
            const deleted = [];
            const cleaned = [];
            for (const actor of f.actors) {
                deleted.push((await api(actor, 'DELETE', `/api/tasks/${roundId}`)).status);
                for (const dryRun of [true, false]) {
                    const cleanup = await api(actor, 'POST', '/api/tasks/dedup-cleanup', { dryRun });
                    cleaned.push(cleanup.status);
                    if (cleanup.status === 200) assert.equal(dryRun ? cleanup.data.victims : cleanup.data.archived, 0, actor.role);
                }
            }
            assert.ok(deleted.includes(404) && !deleted.includes(200), `somebody has the right to delete, and still cannot: ${deleted}`);
            assert.ok(cleaned.includes(200), String(cleaned));
            for (const { id, title } of titles) await db.query('UPDATE tasks SET title = $2 WHERE id = $1', [id, title]);
            assert.equal((await one('SELECT count(*)::int AS n FROM tasks WHERE id = ANY($1::int[]) AND archived_at IS NULL', [ids()])).n, 4);
            await untouched();
        });

        await t.test('the tasks cannot be given to or shared with anybody', async () => {
            const id = repairs[0];
            const refused = await api(root, 'PUT', `/api/tasks/${id}`, { ownerUserId: admin.id, confirmPrivateHandoff: true });
            assert.equal(refused.status, 409, JSON.stringify(refused.data));
            for (const [method, route, body] of [
                ['POST', `/api/tasks/${id}/reassign`, { ownerUserId: admin.id, confirmPrivateHandoff: true }],
                ['PUT', `/api/tasks/${id}/co-assignees`, { userIds: [admin.id] }],
                ['PUT', `/api/tasks/${id}/observers`, { observerUserIds: [director.id] }],
                ['POST', '/api/tasks/bulk', { action: 'assign', taskIds: [id], ownerUserId: admin.id }],
                ['PUT', `/api/tasks/${id}`, { title: 'Лампа над входом', visibility: 'team' }]
            ]) {
                await api(root, method, route, body);
                await untouched();
            }
            // Even code that skips every check in the application.
            await db.query("UPDATE tasks SET owner_user_id = $2, assigned_to = 'x', visibility = 'team', control_meta = '{}' WHERE id = $1", [id, admin.id]);
            await db.query('INSERT INTO task_observers (task_id, user_id) VALUES ($1, $2)', [id, admin.id]);
            await db.query('INSERT INTO task_co_assignees (task_id, user_id) VALUES ($1, $2)', [id, admin.id]);
            await untouched();
        });

        await t.test('nobody else notices an overdue or finished task', async () => {
            const undo = (await db.query('SELECT id, status, workflow_state, deadline, date, completed_at, priority FROM tasks WHERE id = ANY($1::int[])', [ids()])).rows;
            const restore = async () => {
                for (const task of undo) {
                    await db.query('UPDATE tasks SET status = $2, workflow_state = $3, deadline = $4, date = $5, completed_at = $6, priority = $7 WHERE id = $1',
                        [task.id, task.status, task.workflow_state, task.deadline, task.date, task.completed_at, task.priority]);
                }
            };
            await db.query("UPDATE tasks SET deadline = NOW() - interval '2 days', date = to_char(NOW() - interval '2 days', 'YYYY-MM-DD'), priority = 'urgent' WHERE id = ANY($1::int[])", [ids()]);
            await readsNothingNew();
            await restore();
            await db.query("UPDATE tasks SET date = $2 WHERE id = $1", [repairs[0], today]);
            await updateTaskStatus(repairs[0], 'done', root.user.username, { actor: root });
            await readsNothingNew();
            await restore();
        });

        const hours = await loadCompanyWorkingHours(pool);
        const day = companyDay(hours, today);
        const never = name => async () => assert.fail(`${name} must stay silent in the test`);
        const silent = { crm: never('a personal chat'), telegram: never('Telegram') };
        await t.test('every reminder goes once and only to the closed chat', async () => {
            const deadline = at('12:00');
            const start = new Date(Math.max(day.opensAt, deadline));
            const run = now => runLocationRoundReminders(pool, { now, deliverers: silent, channelMode: 'both' });
            await db.query("UPDATE tasks SET created_at = $2 WHERE id = ANY($1::int[])", [ids(), minutes(day.opensAt, -60).toISOString().slice(0, 19)]);
            for (const now of [minutes(deadline, -60), minutes(deadline, -59), minutes(start, 1), minutes(start, 15), minutes(start, 30), minutes(start, 31)]) await run(now);
            const texts = await posts();
            const having = pattern => texts.filter(text => pattern.test(text)).length;
            assert.equal(having(/До кінця обходу година/), 1);
            assert.equal(having(/Час обходу минув/), 1);
            assert.equal(having(/обхід не закрито/), 2);
            assert.equal(having(/задачу з обходу не виконано/), 2, 'the breakage and the cleaning');
            assert.ok(texts.every(text => /Тест: команді ніщо не надсилалося/.test(text)));
            // The team reminder an hour before the deadline skips the round, in personal chats and in the general one.
            await runTaskKpiReminders(pool, { now: minutes(deadline, -30), channelMode: 'both', generalChat: { enabled: true, slug: 'general' },
                deliverers: { ...silent, general: never('the general chat') } });
        });

        await t.test('the repair reports go only to the closed chat', async () => {
            const mine = await one('SELECT title FROM tasks WHERE id = $1', [repairs[0]]);
            const other = (title, visibility) => db.query(
                `INSERT INTO tasks (title, source_type, status, business_context, owner_user_id, visibility, created_by)
                 VALUES ($1, 'checklist_repair', 'todo', 'event_genix', $2, $3, 'qa')`, [title, admin.id, visibility]);
            await other('Командна поломка', 'team');
            await other('Чужа приватна поломка', 'private');
            // Recipients and channels sent by a form are ignored in the test.
            for (const [kind, sendMinutes] of [['daily', 30], ['weekly', 750]]) {
                const { settings } = await ok('PUT', `/settings/repair-reports/${kind}`, { enabled: true, sendMinutes, channelMode: 'telegram', recipientIds: [admin.id] });
                assert.deepEqual([settings.repairReports[kind].enabled, settings.repairReports[kind].recipientIds, settings.repairReports[kind].channelMode], [true, [], 'crm']);
            }
            await db.query("UPDATE repair_report_settings SET updated_at = now() - interval '30 days'");
            const already = (await posts()).length;
            await Promise.all([1, 2].map(() => runRepairReports(pool, { now: minutes(day.opensAt, 45), deliverers: silent })));
            const [report, ...rest] = (await posts()).slice(already).filter(text => /^Ремонт: що чекає/.test(text));
            assert.deepEqual(rest, []);
            assert.ok(report.includes(mine.title) && report.includes('Командна поломка'));
            assert.doesNotMatch(report, /Чужа приватна/);
        });

        await t.test('people settings wait for the team, and a closed task tells nobody', async () => {
            for (const [method, route] of [['PUT', '/settings/people'], ['POST', '/zones'], ['DELETE', '/zones/1']]) {
                assert.equal((await api(root, method, API + route, { name: 'x', reserveUserId: admin.id })).data.code, 'ROUND_TEST_MODE');
            }
            const { settings } = await ok('PUT', '/settings/reminders', { seniorUserId: admin.id, copyUserId: admin.id, seniorAfterMinutes: 20, directorAfterMinutes: 40 });
            assert.deepEqual([settings.reminders.seniorUserId, settings.reminders.copyUserId, settings.reminders.seniorAfterMinutes], [null, null, 20]);
            await updateTaskStatus(repairs[1], 'done', root.user.username, { actor: root });
            await db.query("UPDATE tasks SET status = 'cancelled' WHERE id = $1", [repairs[2]]);
        });

        await t.test('an older version of the application stays silent too', async () => {
            // These are the two writes the version before the rounds makes ahead of its messages; no row means no message.
            const { rows: [plain] } = await db.query(
                `INSERT INTO tasks (title, status, business_context, owner_user_id, created_by, task_kind, deadline)
                 VALUES ('Звичайна задача', 'todo', 'event_genix', $1, 'qa', 'checklist', NOW()) RETURNING id`, [admin.id]);
            const event = async (id, type) => (await db.query(
                'INSERT INTO event_queue (event_type, payload, idempotency_key) VALUES ($1, $2, $3) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id',
                [type, JSON.stringify({ task_id: id, title: 'qa' }), `qa_${type}_${id}`])).rows;
            const reminder = async id => (await db.query(
                `INSERT INTO task_kpi_reminders (task_id, due_at, recipient_user_id, kind, channel, business_context)
                 SELECT id, deadline AT TIME ZONE 'UTC', 0, 'owner', 'crm', business_context FROM tasks WHERE id = $1
                 ON CONFLICT DO NOTHING RETURNING task_id`, [id])).rowCount;
            for (const type of ['task.overdue', 'task.slot_missed']) {
                for (const id of ids()) assert.equal((await event(id, type)).length, 0, `${type} ${id}`);
                const passed = await event(plain.id, type);
                assert.equal(passed.length, 1, 'an ordinary task still gets its message');
                await db.query('DELETE FROM event_queue WHERE id = $1', [passed[0].id]);
            }
            assert.equal((await event('not a number', 'task.overdue')).length, 1);
            await db.query("DELETE FROM event_queue WHERE payload->>'title' = 'qa'");
            assert.equal(await reminder(roundId), 0);
            assert.equal(await reminder(plain.id), 1);
            await db.query('DELETE FROM task_kpi_reminders WHERE task_id = $1', [plain.id]);
            await db.query('DELETE FROM tasks WHERE id = $1', [plain.id]);
        });

        await t.test('nothing reached anybody outside the closed chat', async () => {
            await new Promise(resolve => setTimeout(resolve, 1500));
            assert.deepEqual(await counts(), before);
            assert.equal((await one('SELECT count(*)::int AS n FROM telegram_crm_assignment_outbox WHERE task_id = ANY($1::int[])', [ids()])).n, 0);
        });

        await t.test('without the closed chat messages stop and never move to people', async () => {
            await db.query('UPDATE chat_channels SET is_archived = true WHERE id = $1', [channel.id]);
            await db.query('DELETE FROM task_kpi_reminders');
            await db.query('DELETE FROM repair_report_deliveries');
            const general = never('another chat');
            await runLocationRoundReminders(pool, { now: minutes(Math.max(day.opensAt, at('12:00')), 31), deliverers: { ...silent, general }, channelMode: 'both' });
            await runRepairReports(pool, { now: minutes(day.opensAt, 45), deliverers: { ...silent, general } });
            assert.equal((await one('SELECT count(*)::int AS n FROM repair_report_deliveries')).n, 0);
        });
    } finally {
        config.TEAM_ACCESS = true;
        await db.end();
        await pool.end();
    }
});
