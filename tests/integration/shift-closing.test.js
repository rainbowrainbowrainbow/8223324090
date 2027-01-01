'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { getToken, request, BASE_URL } = require('../helpers');
const { assertSafeTestDatabaseUrl, assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');
const { CLOSING_ITEMS, HANDOVER_TOPICS } = require('../../config/shiftClosing');
const { bookingInstant } = require('../../services/bookingTaskRuleDecision');
const { saveCompanyWorkingHours } = require('../../services/companyWorkingHours');
const { runShiftClosing, workDay } = require('../../services/shiftClosing');
const { createTask } = require('../../services/taskEngine');

test('closing list and shift handover reach the next shift', async t => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(BASE_URL);
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString(), ssl: false });
    const suffix = crypto.randomBytes(6).toString('hex');
    const today = workDay();
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const tick = (day, time) => runShiftClosing(db, createTask, { now: new Date(bookingInstant(day, time)) });
    try {
        const creator = await getToken();
        const rootId = (await request('GET', '/api/auth/verify', null, creator)).data.user.id;
        const { rows: [org] } = await db.query("INSERT INTO organizations (slug, name) VALUES ($1, 'Synthetic Closing QA') RETURNING id", ['closing-' + suffix]);
        const { rows: [park] } = await db.query(`INSERT INTO businesses
            (organization_id, context_key, label, short_label, access_mode, modules)
            VALUES ($1, 'event_genix', 'Synthetic Park', 'Park', 'membership', '["training","hr","tasks","dashboard"]') RETURNING id`, [org.id]);
        await db.query("INSERT INTO organization_memberships (organization_id, user_id, role) VALUES ($1, $2, 'owner')", [org.id, rootId]);
        await db.query(`INSERT INTO business_memberships (organization_id, business_id, user_id, role, is_default)
            VALUES ($1, $2, $3, 'creator', true)`, [org.id, park.id, rootId]);
        const createActor = async (label, role, profession) => {
            const username = `closing.${label}.${suffix}`;
            const password = crypto.randomBytes(24).toString('base64url');
            const name = `Synthetic ${label}`;
            const created = await request('POST', '/api/users', { username, password, name, role,
                businessContexts: ['event_genix'], defaultBusinessContext: 'event_genix', activateMembership: true }, creator);
            assert.equal(created.status, 200, JSON.stringify(created.data));
            const id = Number(created.data.user.id);
            const staffId = 1000000 + id;
            await db.query("INSERT INTO staff (id, name, department, position, role_type) VALUES ($1, $2, 'admin', 'Synthetic QA', $3)", [staffId, name, profession]);
            await db.query(`INSERT INTO employee_profiles (user_id, staff_id, full_name) VALUES ($1, $2, $3)
                ON CONFLICT (user_id) WHERE user_id IS NOT NULL DO UPDATE SET staff_id = EXCLUDED.staff_id`, [id, staffId, name]);
            const login = await request('POST', '/api/auth/login', { username, password });
            assert.equal(login.status, 200);
            return { id, staffId, name, token: login.data.token };
        };
        const shift = (actor, day) => db.query(
            `INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status, profession_key)
             VALUES ($1, $2, '12:00', '23:00', 'working', 'admin')`, [actor.staffId, day]);
        const first = await createActor('first', 'admin', 'admin');
        const second = await createActor('second', 'animator', 'admin');
        const animator = await createActor('animator', 'animator', 'animator');
        const manager = await createActor('manager', 'hr', 'hr');
        const api = async (actor, method, path, body) => {
            const response = await fetch(BASE_URL + (path.startsWith('/api/') ? path : '/api/job-instructions' + path), { method,
                headers: { authorization: 'Bearer ' + actor.token, 'x-business-context': 'event_genix', 'content-type': 'application/json' },
                body: body === undefined ? undefined : JSON.stringify(body) });
            const payload = await response.json();
            return { status: response.status, data: payload.data, code: payload.code, raw: payload };
        };
        const closing = async actor => {
            const result = await api(actor, 'GET', '/closing');
            assert.equal(result.status, 200, JSON.stringify(result.raw));
            return result.data;
        };
        const tabFor = async actor => (await api(actor, 'GET', '/mine')).data.canViewClosing;
        const mark = (actor, taskId, item, body) => api(actor, 'PATCH', `/api/tasks/${taskId}/inspection/${item.id}`, body);
        const finish = (actor, taskId) => api(actor, 'PATCH', `/api/tasks/${taskId}/status`, { status: 'done' });

        await t.test('it is off at first and switched only with the right to manage staff', async () => {
            await shift(first, yesterday);
            assert.equal(await tick(yesterday, '19:30'), 0);
            assert.deepEqual([await tabFor(second), await tabFor(manager), await tabFor(animator)], [false, true, false]);
            assert.equal((await api(second, 'PUT', '/closing/settings', { enabled: true })).status, 403);
            assert.equal((await api(manager, 'PUT', '/closing/settings', { enabled: 'yes' })).code, 'SHIFT_CLOSING_INVALID');
            const switched = await api(manager, 'PUT', '/closing/settings', { enabled: true });
            assert.equal(switched.status, 200, JSON.stringify(switched.raw));
            assert.equal(switched.data.enabled, true);
            assert.deepEqual([await tabFor(second), await tabFor(animator)], [true, false]);
            assert.equal((await api(animator, 'GET', '/closing')).code, 'SHIFT_CLOSING_DENIED');
        });

        await t.test('one list a day, only in the evening, and unfinished items reach the next shift', async () => {
            assert.equal(await tick(yesterday, '18:59'), 0);
            assert.deepEqual((await Promise.all([tick(yesterday, '19:00'), tick(yesterday, '19:00')])).sort(), [0, 1]);
            assert.equal(await tick(yesterday, '19:30'), 0);
            const { previous } = await closing(second);
            assert.equal(previous.day, yesterday);
            assert.deepEqual(previous.items.map(item => item.title), CLOSING_ITEMS);
            assert.equal(previous.unfinished.length, CLOSING_ITEMS.length);
            const { rows } = await db.query('SELECT owner_user_id, task_kind, category FROM tasks WHERE id = $1', [previous.taskId]);
            assert.deepEqual(rows, [{ owner_user_id: first.id, task_kind: 'checklist', category: 'admin' }]);
        });

        let list;
        await t.test('everyone on shift shares the list and each answer keeps its author', async () => {
            await shift(first, today);
            await tick(today, '19:30');
            await shift(second, today);
            await tick(today, '19:31');
            ({ current: list } = await closing(second));
            assert.equal(list.canWrite, true, 'a person who joined later can answer too');
            assert.equal(list.items.length, CLOSING_ITEMS.length);
            assert.equal((await mark(second, list.taskId, list.items[0], { status: 'ok' })).status, 200);
            assert.equal((await mark(first, list.taskId, list.items[1], { status: 'skipped' })).status, 400, 'a reason is required');
            assert.equal((await mark(first, list.taskId, list.items[1], { status: 'skipped', note: 'Synthetic reason' })).status, 200);
            const late = await mark(second, list.taskId, list.items[1], { status: 'ok', expectedStatus: 'pending' });
            assert.equal(late.code, 'TASK_CHECKLIST_ITEM_CHANGED', 'an old page does not erase a colleague’s reason');
            assert.notEqual((await mark(animator, list.taskId, list.items[2], { status: 'ok' })).status, 200);
            const { current } = await closing(first);
            assert.deepEqual(current.items.slice(0, 3).map(item => [item.status, item.note, item.by]),
                [['ok', '', second.name], ['skipped', 'Synthetic reason', first.name], ['pending', '', '']]);
            assert.ok(current.items[0].at);
        });

        await t.test('a person taken off the task by hand is not added back', async () => {
            const helpers = () => db.query('SELECT user_id FROM task_co_assignees WHERE task_id = $1', [list.taskId]);
            assert.deepEqual((await helpers()).rows, [{ user_id: second.id }]);
            await db.query('DELETE FROM task_co_assignees WHERE task_id = $1', [list.taskId]);
            await tick(today, '19:35');
            assert.equal((await helpers()).rowCount, 0);
            await db.query('INSERT INTO task_co_assignees (task_id, user_id) VALUES ($1, $2)', [list.taskId, second.id]);
        });

        await t.test('a day that closes early starts an hour before closing', async () => {
            const hours = { weekday: { start: '10:00', end: '18:00' }, weekend: { start: '10:00', end: '18:00' } };
            const { rows: [before] } = await db.query("SELECT value FROM settings WHERE key = 'company_working_hours'");
            const setHours = value => saveCompanyWorkingHours(db, value);
            const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
            await shift(first, tomorrow);
            await setHours(hours);
            try {
                assert.equal(await tick(tomorrow, '16:59'), 0);
                assert.equal(await tick(tomorrow, '18:01'), 0);
                assert.equal(await tick(tomorrow, '17:00'), 1);
            } finally {
                await setHours(before ? JSON.parse(before.value) : { weekday: { start: '10:00', end: '20:00' }, weekend: { start: '10:00', end: '20:00' } });
            }
        });

        await t.test('a handover keeps both texts when two people write at once', async () => {
            const save = (actor, baseId, topics, day = today) => api(actor, 'POST', '/closing/handover', { day, baseId, topics });
            assert.equal((await save(first, null, { cash: '  ' })).code, 'SHIFT_HANDOVER_EMPTY');
            assert.equal((await save(animator, null, { cash: 'Forged' })).status, 403);
            assert.equal((await save(manager, null, { cash: 'Not on shift' })).code, 'SHIFT_HANDOVER_DENIED');
            assert.equal((await save(first, null, { cash: 'Old page' }, yesterday)).code, 'SHIFT_HANDOVER_CHANGED');
            const saved = await save(first, null, { cash: 'Synthetic cash\nSecond line', unknown: 'x' });
            assert.equal(saved.status, 200, JSON.stringify(saved.raw));
            const { handover } = saved.data.current;
            assert.equal(handover.author, first.name);
            assert.equal(handover.topics.cash, 'Synthetic cash\nSecond line');
            assert.deepEqual(Object.keys(handover.topics).sort(), HANDOVER_TOPICS.map(topic => topic.key).sort());
            assert.equal((await save(second, null, { cash: 'Overwrites' })).code, 'SHIFT_HANDOVER_CHANGED');
            const next = await save(second, handover.id, { cash: 'Newer' });
            assert.equal(next.data.current.handover.author, second.name);
            await assert.rejects(db.query("UPDATE shift_handovers SET topics = '{}' WHERE id = $1", [handover.id]), /append-only/);
            await assert.rejects(db.query('DELETE FROM shift_handovers WHERE id = $1', [handover.id]), /append-only/);
        });

        await t.test('the list finishes only when every item has an answer', async () => {
            assert.equal((await finish(first, list.taskId)).status, 409);
            for (const item of list.items.slice(2)) assert.equal((await mark(first, list.taskId, item, { status: 'ok' })).status, 200);
            const done = await finish(second, list.taskId);
            assert.equal(done.status, 200, JSON.stringify(done.raw));
            const { current } = await closing(first);
            assert.equal(current.status, 'done');
            assert.deepEqual(current.unfinished.map(item => item.note), ['Synthetic reason']);
        });

        await t.test('a deleted task leaves the handover and is not created again', async () => {
            await db.query('DELETE FROM tasks WHERE id = $1', [list.taskId]);
            assert.equal(await tick(today, '19:40'), 0);
            const { current } = await closing(manager);
            assert.deepEqual([current.status, current.canWrite, current.handover.author], ['deleted', false, second.name]);
        });
    } finally {
        await db.end();
    }
});
