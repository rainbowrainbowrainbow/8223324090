'use strict';

// Covers the bot switched on; tests/telegram-work-off.test.js covers it switched off.
process.env.TELEGRAM_WORK = 'on';

const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl, assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';
const dbTest = (name, work) => test(name, { skip: !enabled }, work);

const context = 'event_genix';
const DIPLOMA = 'Fixture диплом';
const CAPSULE = 'Fixture капсула часу';
const EVENT_DAY = '2099-06-10';
const kyivDay = (shift = 0) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', dateStyle: 'short' })
    .format(new Date(Date.now() + shift * 86_400_000));

let db;
let manager;
let onShift;
let director;
let headers;

const user = async (name, role, extra = {}) => (await db.query(
    "INSERT INTO users(username, password_hash, name, role, is_active) VALUES ($1, 'test-only', $2, $3, $4) RETURNING id, username, name",
    [`repair_${name}`, `Fixture repair ${name}`, role, extra.active !== false]
)).rows[0];
const row = async id => (await db.query('SELECT * FROM tasks WHERE id = $1', [id])).rows[0];
const rows = async (table, key, id) => (await db.query(`SELECT * FROM ${table} WHERE ${key} = $1 ORDER BY id`, [id])).rows;
const quoteTasks = id => rows('tasks', "source_module = 'graduation' AND source_id", String(id));
const quoteStates = id => rows('graduation_automation_state', 'graduation_quote_id', id);
/** The routes run a decision in their own transaction. */
async function decide(action, id, body, role, person) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await require('../../services/taskOutcome')[action](id, body, { ...person, role }, { pool: client, publish: async () => {} });
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}
const judge = (id, outcome) => decide('setTaskOutcome', id, { outcome }, 'director', director);
const ops = () => require('../../services/graduationOpsAutomation');

async function booking(id, { date = EVENT_DAY, time = '14:00', extra = {} } = {}) {
    await db.query(
        `INSERT INTO bookings(id, business_context, date, time, line_id, program_id, program_code, label, program_name, category,
                              duration, price, hosts, room, room_resource_id, status, created_by, extra_data)
         VALUES ($1, $2, $3, $4, $1, 'party', 'TEST', $1, $1, 'event', 60, 0, 1, 'Жовтий стіл', 'room-yellow-table', 'confirmed', $5, $6::jsonb)`,
        [id, context, date, time, manager.username, JSON.stringify(extra)]
    );
    return (await db.query('SELECT * FROM bookings WHERE id = $1', [id])).rows[0];
}

let quoteNumber = 0;
async function quote(services, { eventDate = EVENT_DAY, startTime = null, createdBy = manager.username, bookingId = null, businessContext = context } = {}) {
    quoteNumber += 1;
    return (await db.query(
        `INSERT INTO graduation_quotes (quote_number, booking_id, selected_services, status, created_by, event_date, event_start_time, business_context)
         VALUES ($1, $2, $3::jsonb, 'approved', $4, $5, $6, $7) RETURNING id`,
        [`REPAIR-${quoteNumber}`, bookingId, JSON.stringify(services.map(name => ({ name }))), createdBy, eventDate, startTime, businessContext]
    )).rows[0].id;
}
const sync = (id, businessContext = context) => ops().syncGraduationOpsForQuote(id, { query: db, skipHermesOutbox: true, businessContext });
const setServices = (id, services) => db.query('UPDATE graduation_quotes SET selected_services = $2::jsonb WHERE id = $1',
    [id, JSON.stringify(services.map(name => ({ name })))]);
const isoUtc = async (id, column) => (await db.query(`SELECT (${column} AT TIME ZONE 'UTC') AS value FROM tasks WHERE id = $1`, [id]))
    .rows[0].value?.toISOString() || null;

before(async () => {
    if (!enabled) return;
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    db = new Pool({ connectionString: target.url.toString(), options: '-c timezone=UTC' });
    manager = await user('manager', 'manager');
    onShift = await user('on_shift', 'manager');
    director = await user('director', 'director');
    const { rows: [staff] } = await db.query(
        "INSERT INTO staff(name, department, position) VALUES ($1, 'service', 'manager') RETURNING id", [onShift.name]
    );
    await db.query('INSERT INTO employee_profiles(user_id, staff_id, full_name) VALUES ($1, $2, $3)', [onShift.id, staff.id, onShift.name]);
    for (const date of [kyivDay(-1), kyivDay(), kyivDay(1)]) {
        await db.query(`INSERT INTO staff_schedule(staff_id, date, shift_start, shift_end, status, profession_key)
                        VALUES ($1, $2, '00:00', '23:59', 'working', 'manager')`, [staff.id, date]);
    }
    const base = assertSafeIsolatedTestUrl(process.env.TEST_URL).origin;
    const login = await fetch(`${base}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: process.env.TEST_USER, password: process.env.TEST_PASS })
    });
    const body = await login.json();
    headers = { 'Content-Type': 'application/json', authorization: `Bearer ${body.accessToken || body.token}` };
});
after(() => db?.end());

dbTest('a graduation without a diploma or a capsule is checked to the end', async () => {
    const id = await quote([DIPLOMA, CAPSULE]);
    const { printReminder, capsulePrep } = (await sync(id)).tasks;

    await setServices(id, [DIPLOMA]);
    const withoutCapsule = await sync(id);
    assert.equal(withoutCapsule.tasks.printReminder.id, printReminder.id);
    const cancelled = await row(capsulePrep.id);
    assert.deepEqual([cancelled.status, cancelled.workflow_state, cancelled.archive_reason], ['done', 'archived', 'capsule service removed']);
    assert.equal(cancelled.control_meta.cancelReason, 'capsule service removed');

    // The service returns, and so does the task that the check itself had closed.
    await setServices(id, [CAPSULE]);
    assert.equal((await sync(id)).tasks.capsulePrep.id, capsulePrep.id);
    assert.deepEqual([(await row(capsulePrep.id)).status, (await row(printReminder.id)).archive_reason], ['todo', 'diploma service removed']);
});

dbTest('a graduation with a date and no time has deadlines', async () => {
    const { missingRoster, printReminder, capsulePrep } = (await sync(await quote([DIPLOMA, CAPSULE]))).tasks;
    // 10:00, 10:00 the day before and 12:00 three days before, Kyiv summer time.
    assert.equal(await isoUtc(missingRoster.id, 'deadline'), '2099-06-10T07:00:00.000Z');
    assert.equal(await isoUtc(printReminder.id, 'deadline'), '2099-06-09T07:00:00.000Z');
    assert.equal(await isoUtc(printReminder.id, 'remind_at'), '2099-06-09T07:00:00.000Z');
    assert.equal(await isoUtc(capsulePrep.id, 'deadline'), '2099-06-07T09:00:00.000Z');
    assert.deepEqual([missingRoster.date, printReminder.date, capsulePrep.date], ['2099-06-10', '2099-06-09', '2099-06-07']);
    assert.match(missingRoster.description, /2099-06-10 час ще не вказано/);

    const timed = (await sync(await quote([DIPLOMA], { startTime: '12:30' }))).tasks.missingRoster;
    assert.equal(await isoUtc(timed.id, 'deadline'), '2099-06-10T09:30:00.000Z');
    const undated = (await sync(await quote([DIPLOMA], { eventDate: null }))).tasks.missingRoster;
    assert.equal(await isoUtc(undated.id, 'deadline'), null);
});

dbTest('the diploma print message is sent once and only for an open task', async t => {
    const telegram = require('../../services/telegram');
    const sent = [];
    t.mock.method(telegram, 'getConfiguredChatId', async () => 'fixture-chat');
    t.mock.method(telegram, 'sendTelegramMessage', async (chat, text) => { sent.push(text); });
    const eventDate = kyivDay(1);
    const [open, done, missed] = [await quote([DIPLOMA], { eventDate }), await quote([DIPLOMA], { eventDate }), await quote([DIPLOMA], { eventDate })];
    await sync(open);
    const { id: doneId } = (await sync(done)).tasks.printReminder;
    const { id: missedId } = (await sync(missed)).tasks.printReminder;
    await db.query("UPDATE tasks SET status = 'done', workflow_state = 'done', completed_at = NOW() WHERE id = $1", [doneId]);
    await judge(missedId, 'missed');

    const dispatch = () => ops().dispatchDuePrintReminders({ query: db, businessContext: context });
    await dispatch();
    const about = id => sent.filter(text => text.includes(`/quotes/${id}/`) || text.includes(`REPAIR-${id}`)).length;
    const number = async id => (await db.query('SELECT quote_number FROM graduation_quotes WHERE id = $1', [id])).rows[0].quote_number.split('-')[1];
    assert.deepEqual([about(await number(open)), about(await number(done)), about(await number(missed))], [1, 0, 0]);
    await sync(open);
    await dispatch();
    assert.equal(about(await number(open)), 1);

    // The event of today still needs its diplomas, the one of yesterday does not.
    const today = await quote([DIPLOMA], { eventDate: kyivDay() });
    const over = await quote([DIPLOMA], { eventDate: kyivDay(-1) });
    const moved = await booking('REPAIR-PRINT-OVER', { date: kyivDay(-1) });
    const overByBooking = await quote([DIPLOMA], { eventDate, bookingId: moved.id });
    for (const id of [today, over, overByBooking]) await sync(id);
    await dispatch();
    assert.deepEqual([about(await number(today)), about(await number(over)), about(await number(overByBooking))], [1, 0, 0]);
});

dbTest('the diploma message of another company never goes to the park', async t => {
    const telegram = require('../../services/telegram');
    const sent = [];
    t.mock.method(telegram, 'getConfiguredChatId', async () => 'fixture-park-chat');
    t.mock.method(telegram, 'sendTelegramMessage', async chat => { sent.push(chat); });
    const parkArtist = await user('park_artist', 'art_director');
    const other = await user('other_artist', 'art_director');
    // Later tests expect a park without an art director.
    t.after(() => db.query('UPDATE users SET is_active = false WHERE id = ANY($1::int[])', [[parkArtist.id, other.id]]));
    for (const [person, chat] of [[parkArtist, 700001], [other, 700002]]) {
        await db.query('INSERT INTO employee_profiles(user_id, full_name, telegram_chat_id) VALUES ($1, $2, $3)', [person.id, person.name, chat]);
    }
    const { rows: [business] } = await db.query(
        `WITH organization AS (
             INSERT INTO organizations(slug, name) VALUES ('repair-print', 'Fixture print company') RETURNING id
         )
         INSERT INTO businesses(organization_id, context_key, label, short_label, access_mode, modules)
         SELECT id, 'repair_print', 'Fixture print', 'Print', 'membership', '["graduation"]' FROM organization
         RETURNING id, organization_id, context_key`
    );
    const remind = async () => {
        const id = await quote([DIPLOMA], { eventDate: kyivDay(1), createdBy: null, businessContext: business.context_key });
        await sync(id, business.context_key);
        await ops().dispatchDuePrintReminders({ query: db, businessContext: business.context_key });
        return (await quoteStates(id)).find(state => state.automation_key === ops().AUTOMATION_PRINT);
    };
    const nobody = await remind();
    assert.deepEqual(sent, []);
    assert.deepEqual([nobody.state, nobody.not_ready_reason, Boolean(nobody.task_id)], ['blocked', 'no_telegram_recipient', true]);

    await db.query("INSERT INTO organization_memberships(organization_id, user_id, role) VALUES ($1, $2, 'member')", [business.organization_id, other.id]);
    await db.query("INSERT INTO business_memberships(organization_id, business_id, user_id, role) VALUES ($1, $2, $3, 'art_director')",
        [business.organization_id, business.id, other.id]);
    await remind();
    assert.ok(sent.length > 0);
    assert.deepEqual([...new Set(sent.map(String))], ['700002'], 'only its own art director');
});

dbTest('a graduation task without a named person goes to the manager on shift', async () => {
    const { missingRoster, printReminder, capsulePrep } = (await sync(await quote([DIPLOMA, CAPSULE], { createdBy: null }))).tasks;
    for (const task of [missingRoster, printReminder, capsulePrep]) {
        assert.deepEqual([task.owner_user_id, task.assigned_to, task.owner], [onShift.id, onShift.name, onShift.name], task.source_type);
    }
    const named = (await sync(await quote([DIPLOMA]))).tasks.missingRoster;
    assert.equal(named.owner_user_id, manager.id);

    const { rows: [business] } = await db.query(
        `WITH organization AS (
             INSERT INTO organizations(slug, name) VALUES ('repair-other', 'Fixture other company') RETURNING id
         )
         INSERT INTO businesses(organization_id, context_key, label, short_label, access_mode, modules)
         SELECT id, 'repair_other', 'Fixture other', 'Other', 'membership', '["graduation"]' FROM organization RETURNING context_key`
    );
    const foreign = (await sync(await quote([DIPLOMA], { createdBy: null, businessContext: business.context_key }), business.context_key)).tasks;
    assert.equal(foreign.missingRoster.business_context, business.context_key);
    assert.equal(foreign.missingRoster.owner_user_id, null, 'the shift of one company never answers for another');
    assert.equal(foreign.missingRoster.assigned_to, 'Менеджер');
});

dbTest('a person chosen by hand keeps the task and the reason when no manager is found', async () => {
    const id = await quote([DIPLOMA, CAPSULE], { createdBy: null });
    const { capsulePrep } = (await sync(id)).tasks;
    const chosen = await user('chosen', 'admin');
    const reassigned = await api('POST', `/api/tasks/${capsulePrep.id}/reassign`, { ownerUserId: chosen.id });
    assert.equal(reassigned.status, 200);
    await decide('requestTaskExcuse', capsulePrep.id, { reason: 'Захворів' }, 'admin', chosen);
    await sync(id);
    await sync(id);
    const kept = await row(capsulePrep.id);
    assert.deepEqual([kept.owner_user_id, kept.assigned_to, kept.excuse_reason], [chosen.id, chosen.name, 'Захворів']);
    assert.ok(kept.excuse_requested_at);

    // Somebody who no longer works here cannot keep it.
    await db.query('UPDATE users SET is_active = false WHERE id = $1', [chosen.id]);
    await sync(id);
    const passed = await row(capsulePrep.id);
    assert.deepEqual([passed.owner_user_id, passed.excuse_requested_at, passed.excuse_reason], [onShift.id, null, null]);
});

dbTest('a person chosen by hand wins over the manager of the graduation', async () => {
    const id = await quote([DIPLOMA, CAPSULE]);
    const { missingRoster, printReminder, capsulePrep } = (await sync(id)).tasks;
    assert.equal(capsulePrep.owner_user_id, manager.id);
    const chosen = await user('chosen_over_manager', 'admin');
    assert.equal((await api('POST', `/api/tasks/${capsulePrep.id}/reassign`, { ownerUserId: chosen.id })).status, 200);
    assert.equal((await api('PUT', `/api/tasks/${printReminder.id}`, { ownerUserId: chosen.id })).status, 200);
    await decide('requestTaskExcuse', capsulePrep.id, { reason: 'Захворів' }, 'admin', chosen);
    await sync(id);
    let kept = await row(capsulePrep.id);
    assert.deepEqual([kept.owner_user_id, kept.assigned_to, kept.excuse_reason], [chosen.id, chosen.name, 'Захворів']);
    assert.equal((await row(printReminder.id)).owner_user_id, chosen.id);

    // Another manager takes over only the task that nobody moved by hand.
    const nextManager = await user('next_manager', 'manager');
    await db.query('UPDATE graduation_quotes SET created_by = $2 WHERE id = $1', [id, nextManager.username]);
    await sync(id);
    await sync(id);
    assert.equal((await row(missingRoster.id)).owner_user_id, nextManager.id);
    kept = await row(capsulePrep.id);
    assert.deepEqual([kept.owner_user_id, kept.excuse_reason], [chosen.id, 'Захворів']);

    await db.query('UPDATE users SET is_active = false WHERE id = $1', [chosen.id]);
    await sync(id);
    assert.equal((await row(capsulePrep.id)).owner_user_id, nextManager.id);
});

dbTest('a deadline moved by hand stays until the graduation itself moves to another day', async () => {
    const id = await quote([DIPLOMA, CAPSULE], { startTime: '12:00' });
    const { missingRoster, printReminder } = (await sync(id)).tasks;
    const timing = async task => [(await row(task.id)).date, await isoUtc(task.id, 'deadline'), await isoUtc(task.id, 'remind_at')];
    const moved = '2099-06-05T08:00:00.000Z';
    assert.equal((await api('POST', `/api/tasks/${printReminder.id}/reschedule`, { deadline: moved })).status, 200);
    const byHand = await timing(printReminder);
    assert.equal(byHand[1], moved);

    // A new hour on the same day moves only the automatic deadline.
    await db.query("UPDATE graduation_quotes SET event_start_time = '15:00' WHERE id = $1", [id]);
    await sync(id);
    await sync(id);
    assert.deepEqual(await timing(printReminder), byHand);
    assert.equal(await isoUtc(missingRoster.id, 'deadline'), '2099-06-10T12:00:00.000Z');
    assert.match((await row(printReminder.id)).description, /15:00/);

    await db.query("UPDATE graduation_quotes SET event_date = '2099-06-20' WHERE id = $1", [id]);
    await sync(id);
    assert.deepEqual(await timing(printReminder), ['2099-06-19', '2099-06-19T07:00:00.000Z', '2099-06-19T07:00:00.000Z']);
});

dbTest('a task from before this rule keeps following the graduation', async () => {
    const id = await quote([CAPSULE]);
    const { capsulePrep } = (await sync(id)).tasks;
    await db.query(
        `UPDATE tasks SET owner_user_id = $2, deadline = '2099-01-01', control_meta = control_meta - 'automaticAssignment' WHERE id = $1`,
        [capsulePrep.id, onShift.id]
    );
    await sync(id);
    assert.equal((await row(capsulePrep.id)).owner_user_id, manager.id);
    assert.equal(await isoUtc(capsulePrep.id, 'deadline'), '2099-06-07T09:00:00.000Z');
});

dbTest('a repeated graduation check changes nothing and never reopens closed work', async () => {
    const open = await quote([DIPLOMA, CAPSULE], { createdBy: null });
    const partial = await quote([CAPSULE]);
    const closed = await quote([DIPLOMA, CAPSULE]);
    await sync(open);
    await sync(partial);
    const { missingRoster, printReminder, capsulePrep } = (await sync(closed)).tasks;
    assert.equal((await api('PATCH', `/api/tasks/${printReminder.id}/status`, { status: 'done' })).status, 200);
    assert.equal((await api('POST', '/api/tasks/bulk', { ids: [missingRoster.id], action: 'archive' })).status, 200);
    await judge(capsulePrep.id, 'missed');
    await sync(closed);

    const snapshot = async () => Promise.all([open, partial, closed].flatMap(id => [quoteTasks(id), quoteStates(id)]));
    const before = await snapshot();
    assert.deepEqual(before[4].map(task => task.status).sort(), ['archived', 'archived', 'done']);
    for (const id of [open, partial, closed, open, partial, closed]) await sync(id);
    assert.deepEqual(await snapshot(), before);
});

dbTest('the hourly check leaves graduations that are over alone', async () => {
    const past = kyivDay(-30);
    const oldBooking = await booking('REPAIR-OLD', { date: past });
    const old = await quote([CAPSULE], { eventDate: null, bookingId: oldBooking.id });
    const nextBooking = await booking('REPAIR-NEXT');
    const next = await quote([CAPSULE], { eventDate: null, bookingId: nextBooking.id });
    await ops().syncGraduationOpsForUpcoming({ query: db, businessContext: context, limit: 500, skipHermesOutbox: true });
    assert.equal((await quoteTasks(old)).length, 0);
    assert.equal((await quoteTasks(next)).length, 1);
});

dbTest('closing the menu task with a result does not bring a copy', async () => {
    const { syncBanquetActualMenuTask } = require('../../services/banquetMenuTaskSync');
    const extra = { bookingPackage: { menuWorkflow: { mode: 'actual', status: 'awaiting_actual' } } };
    const event = await booking('REPAIR-MENU', { extra });
    const run = changes => syncBanquetActualMenuTask(db, { ...event, ...changes }, { businessContext: context, actor: { username: manager.username } });
    const tasks = () => rows('tasks', "source_module = 'banquet_menu_actual' AND source_id", event.id);
    const { task } = await run();
    // The automation closes and reopens its own work as before.
    await run({ status: 'preliminary' });
    const { task: second } = await run();
    assert.notEqual(second.id, task.id);

    await judge(second.id, 'missed');
    const closed = await row(second.id);
    await run();
    await run({ time: '16:00' });
    assert.equal((await tasks()).length, 2);
    assert.deepEqual(await row(second.id), closed);
    // Another day is new work, but a task created by mistake stays unwanted on any day.
    const { task: moved } = await run({ date: '2099-06-11' });
    assert.equal((await tasks()).length, 3);
    await judge(moved.id, 'created_by_mistake');
    await run({ date: '2099-06-12' });
    assert.equal((await tasks()).length, 3);
});

dbTest('closing the preparation of the day with a result does not bring a copy', async () => {
    const { ensureDayOfBookingPreparation } = require('../../services/bookingDayPreparation');
    const { createTask } = require('../../services/taskEngine');
    const { rows: [clock] } = await db.query("SELECT to_char(NOW() AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM-DD') AS today");
    const run = (id, operation) => ensureDayOfBookingPreparation(db, {
        businessContext: context, bookingId: id, bookingDate: clock.today, operation,
        fields: () => ({ title: `Підготовка ${id}`, created_by: 'rule_engine', owner_user_id: manager.id, assigned_to: manager.name })
    }, createTask);
    const tasks = id => rows('tasks', "source_type = 'booking' AND source_id", id);
    for (const outcome of ['missed', 'created_by_mistake']) {
        const event = await booking(`REPAIR-DAY-${outcome}`, { date: clock.today, time: '23:59' });
        const created = await run(event.id, 'day_of_preparation');
        await judge(created.id, outcome);
        const closed = await row(created.id);
        await run(event.id, 'day_of_preparation');
        await run(event.id, 'room_preparation');
        assert.equal((await tasks(event.id)).length, 1, outcome);
        assert.deepEqual(await row(created.id), closed);
    }
    // A task the automation archived itself is still replaced.
    const event = await booking('REPAIR-DAY-auto', { date: clock.today, time: '23:59' });
    const created = await run(event.id, 'day_of_preparation');
    await db.query("UPDATE tasks SET status = 'archived', archived_at = NOW(), archive_reason = 'cancelled_booking', outcome = 'excused' WHERE id = $1", [created.id]);
    await run(event.id, 'day_of_preparation');
    assert.equal((await tasks(event.id)).length, 2);
});

dbTest('a task moved to another day and then closed does not bring a copy', async () => {
    const { syncBanquetActualMenuTask } = require('../../services/banquetMenuTaskSync');
    const extra = { bookingPackage: { menuWorkflow: { mode: 'actual', status: 'awaiting_actual' } } };
    const event = await booking('REPAIR-MENU-MOVED', { extra });
    const run = changes => syncBanquetActualMenuTask(db, { ...event, ...changes }, { businessContext: context, actor: { username: manager.username } });
    const menuTasks = () => rows('tasks', "source_module = 'banquet_menu_actual' AND source_id", event.id);
    const { task } = await run();
    assert.equal((await api('POST', `/api/tasks/${task.id}/reschedule`, { deadline: '2099-06-11T12:00:00.000Z' })).status, 200);
    assert.equal((await row(task.id)).date, '2099-06-11');
    await judge(task.id, 'missed');
    await run();
    assert.equal((await menuTasks()).length, 1);
    // The day of the event decides, even when the closed task had been moved to that very day.
    await run({ date: '2099-06-11' });
    assert.equal((await menuTasks()).length, 2);

    const { ensureDayOfBookingPreparation } = require('../../services/bookingDayPreparation');
    const { createTask } = require('../../services/taskEngine');
    const today = kyivDay();
    const dayEvent = await booking('REPAIR-DAY-MOVED', { date: today, time: '23:59' });
    const prepare = () => ensureDayOfBookingPreparation(db, {
        businessContext: context, bookingId: dayEvent.id, bookingDate: today, operation: 'day_of_preparation',
        fields: () => ({ title: 'Підготовка REPAIR-DAY-MOVED', created_by: 'rule_engine', owner_user_id: manager.id, assigned_to: manager.name })
    }, createTask);
    const created = await prepare();
    assert.equal((await api('PUT', `/api/tasks/${created.id}`, { date: kyivDay(1) })).status, 200);
    assert.equal((await row(created.id)).date, kyivDay(1));
    await judge(created.id, 'missed');
    await prepare();
    assert.equal((await rows('tasks', "source_type = 'booking' AND source_id", dayEvent.id)).length, 1);
});

async function api(method, path, body) {
    const base = assertSafeIsolatedTestUrl(process.env.TEST_URL).origin;
    return fetch(base + path, { method, headers, body: JSON.stringify(body) });
}

dbTest('a new person starts without the reason and the decision of the previous one', async () => {
    const { createTask } = require('../../services/taskEngine');
    const { TASK_OUTCOME_COLUMNS } = require('../../services/taskAutomationPolicy');
    const task = () => createTask({
        title: `Fixture handover ${Math.random()}`, deadline: '2099-12-01T10:00:00.000Z', businessContext: context, created_by: 'isolated_test',
        owner_user_id: manager.id, assigned_to: manager.name
    }, { pool: db, skipNotifications: true });
    const ways = {
        reassign: (id, ownerUserId) => api('POST', `/api/tasks/${id}/reassign`, { ownerUserId }),
        edit: (id, ownerUserId) => api('PUT', `/api/tasks/${id}`, { ownerUserId }),
        bulk: (id, assignTo) => api('POST', '/api/tasks/bulk', { ids: [id], action: 'assign', assignTo })
    };
    const left = saved => TASK_OUTCOME_COLUMNS.filter(column => saved[column] !== null);
    for (const [name, move] of Object.entries(ways)) {
        const open = await task();
        await decide('requestTaskExcuse', open.id, { reason: 'Захворів' }, 'manager', manager);
        await decide('decideTaskExcuse', open.id, { decision: 'excused' }, 'director', director);
        assert.ok(left(await row(open.id)).length > 5);
        if (name === 'edit') {
            assert.equal((await api('PUT', `/api/tasks/${open.id}`, { priority: 'high' })).status, 200);
            assert.ok(left(await row(open.id)).length > 5, 'an edit without a new person keeps the reason');
        }
        assert.equal((await move(open.id, onShift.id)).status, 200, name);
        const moved = await row(open.id);
        assert.deepEqual([moved.owner_user_id, left(moved)], [onShift.id, []], name);
        await decide('requestTaskExcuse', open.id, { reason: 'Своя причина' }, 'manager', onShift);

        // Nobody receives a closed task together with its result.
        const missed = await task();
        await decide('setTaskOutcome', missed.id, { outcome: 'missed', reason: 'не встигли' }, 'manager', manager);
        const done = await task();
        assert.equal((await api('PATCH', `/api/tasks/${done.id}/status`, { status: 'done' })).status, 200);
        for (const { id } of [missed, done]) {
            const closed = await row(id);
            const refused = await move(id, onShift.id);
            const { error, code } = await refused.json();
            assert.deepEqual([refused.status, code, error], [409, 'TASK_CLOSED_HANDOVER', 'Спершу відкрий задачу знову'], name);
            assert.deepEqual(await row(id), closed, name);
        }
        assert.equal((await api('PATCH', `/api/tasks/${done.id}/status`, { status: 'todo' })).status, 200);
        assert.equal((await move(done.id, onShift.id)).status, 200, name);
        assert.equal((await row(done.id)).owner_user_id, onShift.id);
    }
});

dbTest('a bulk handover moves the open tasks and explains the closed ones', async () => {
    const { createTask } = require('../../services/taskEngine');
    const [open, closed] = await Promise.all(['open', 'closed'].map(name => createTask({
        title: `Fixture bulk ${name}`, deadline: '2099-12-01T10:00:00.000Z', businessContext: context, created_by: 'isolated_test', owner_user_id: manager.id, assigned_to: manager.name
    }, { pool: db, skipNotifications: true })));
    await judge(closed.id, 'missed');
    const response = await api('POST', '/api/tasks/bulk', { ids: [open.id, closed.id], action: 'assign', assignTo: onShift.id });
    const body = await response.json();
    assert.deepEqual([response.status, body.affected], [200, 1]);
    const refused = body.results.find(item => item.id === closed.id);
    assert.deepEqual([refused.ok, refused.code, refused.error], [false, 'TASK_CLOSED_HANDOVER', 'Спершу відкрий задачу знову']);
    assert.deepEqual([(await row(open.id)).owner_user_id, (await row(closed.id)).owner_user_id], [onShift.id, manager.id]);
});

dbTest('cancelling a substitution returns an open task and leaves a closed one alone', async () => {
    const { createTask } = require('../../services/taskEngine');
    const service = require('../../services/staffSubstitutions').createSubstitutionService({ pool: db });
    const person = async name => {
        const account = await user(name, 'manager');
        const { rows: [staff] } = await db.query(
            `INSERT INTO staff(name, role_type, department, position, is_active, hourly_rate, rate_unit, hr_pool_status, is_freelance)
             VALUES ($1, 'manager', 'admin', 'Fixture manager', true, 100, 'hour', 'core', false) RETURNING id`, [account.name]
        );
        await db.query('INSERT INTO employee_profiles(user_id, staff_id, full_name, is_active) VALUES ($1, $2, $3, true)', [account.id, staff.id, account.name]);
        return { ...account, staffId: staff.id };
    };
    const [original, replacement] = [await person('sub_original'), await person('sub_replacement')];
    const actor = { ...director, role: 'creator' };
    for (const [workDate, closes] of [['2099-03-10', false], ['2099-03-11', true]]) {
        const task = await createTask({
            title: `Fixture substitution ${workDate}`, date: workDate, businessContext: context, created_by: 'isolated_test',
            owner_user_id: original.id, assigned_to: original.name
        }, { pool: db, skipNotifications: true });
        const input = {
            sourceType: 'task', sourceId: String(task.id), workDate, originalStaffId: original.staffId, staffId: replacement.staffId,
            originalTreatment: 'retain', professionKey: 'reception', payUnit: 'fixed', payMode: 'additional', rateMode: 'individual',
            rate: '100', rateReason: 'Fixture rate', workload: 'Fixture work', reason: 'Fixture reason',
            temporaryAdmission: true, admissionReason: 'Fixture admission'
        };
        const quoted = await service.preview(context, actor, input);
        assert.deepEqual(quoted.blockers, []);
        const agreed = await service.mutate(context, actor, 'create', {
            input, previewFingerprint: quoted.fingerprint, effectsAcknowledged: true, requestKey: randomUUID()
        });
        assert.equal((await row(task.id)).owner_user_id, replacement.id);
        if (closes) await db.query("UPDATE tasks SET status = 'done', workflow_state = 'done', completed_at = NOW() WHERE id = $1", [task.id]);
        const cancelled = await service.mutate(context, actor, 'cancel', { expectedVersion: 1, reason: 'Fixture cancel', requestKey: randomUUID() }, agreed.id);
        assert.equal(cancelled.state, 'cancelled');
        assert.equal((await row(task.id)).owner_user_id, closes ? replacement.id : original.id);
    }
});

dbTest('a change made while the check is running is not overwritten', async () => {
    const id = await quote([CAPSULE], { startTime: '12:00' });
    const { capsulePrep } = (await sync(id)).tasks;
    const chosen = await user('chosen_meanwhile', 'admin');
    await db.query("UPDATE graduation_quotes SET event_start_time = '15:00', event_date = '2099-06-20' WHERE id = $1", [id]);
    let interrupted = false;
    // The person clicks right after the check has read the task.
    const query = { query: async (...args) => {
        const result = await db.query(...args);
        if (!interrupted && result.command === 'SELECT' && result.rows[0]?.id === capsulePrep.id) {
            interrupted = true;
            assert.equal((await api('POST', `/api/tasks/${capsulePrep.id}/reassign`, { ownerUserId: chosen.id })).status, 200);
        }
        return result;
    } };
    await ops().syncGraduationOpsForQuote(id, { query, skipHermesOutbox: true, businessContext: context });
    assert.equal(interrupted, true);
    assert.equal((await row(capsulePrep.id)).owner_user_id, chosen.id);
    await sync(id);
    const settled = await row(capsulePrep.id);
    assert.deepEqual([settled.owner_user_id, settled.date], [chosen.id, '2099-06-17']);
});
