'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { createTask } = require('../../services/taskEngine');
const { closeRoundItem, followRepair, roundView, runLocationRounds, scanLocation } = require('../../services/locationRounds');
const rules = require('../../services/locationRoundRules');
const chatRepairs = require('../../services/chatRepairs');
const { REPAIR_COLUMNS } = require('../../services/repairs');
const { loadParkWorkParticipants } = require('../../services/parkWorkModuleAccess');
const { loadZones, zoneAssignee, zoneResponsible } = require('../../services/workZones');
const { runLocationRoundReminders } = require('../../services/locationRoundReminders');
const { explainRound, roundJournal } = require('../../services/locationRoundJournal');
const { companyDay, loadCompanyWorkingHours } = require('../../services/companyWorkingHours');
const { reportSettings, runRepairReports, saveReport } = require('../../services/repairReports');
const { runTaskKpiReminders } = require('../../services/taskKpiReminder');
const { checkRecurringTasks } = require('../../services/recurringTaskWorker');

const config = require('../../config/locationRounds');
const { provisionRounds, removeProvisionedRounds } = require('./location-rounds-provision');

const PARK = { lat: 10, lng: 20 };
const HOME_IP = '203.0.113.7';
const OTHER_IP = '198.51.100.9';
const businessContext = 'event_genix';
const scope = { businessContext, activeContext: businessContext, requestedContext: businessContext };

// Real-PostgreSQL behaviour of the daily round once the team is switched on. Every record it needs is its own, dated 2099.
async function runLocationRoundScenario(pool) {
    const suffix = randomBytes(4).toString('hex');
    let year = 2100 + (randomBytes(1)[0] % 200);
    const day = number => `${year}-03-${String(number).padStart(2, '0')}`;
    // Weekday and weekend deadlines differ, so 2 March is always a Monday. Shifts of an earlier run would pick another person.
    const taken = async () => (await pool.query('SELECT 1 FROM staff_schedule WHERE date BETWEEN $1 AND $2 LIMIT 1', [day(1), day(31)])).rowCount > 0;
    while (new Date(day(2)).getUTCDay() !== 1 || await taken()) year++;
    const at = (date, time) => new Date(`${date}T${time}:00+02:00`);
    const person = async (label, { account = true } = {}) => {
        const staff = (await pool.query(
            `INSERT INTO staff (name, department, role_type, position) VALUES ($1, 'qa-rounds', 'admin', 'QA') RETURNING id`,
            [`${label} ${suffix}`])).rows[0];
        if (!account) return { staffId: staff.id, name: `${label} ${suffix}` };
        const user = (await pool.query(
            `INSERT INTO users (username, name, password_hash, role, business_contexts)
             VALUES ($1, $2, 'unused-fixture', 'admin', ARRAY['event_genix']) RETURNING id, username, name, role`,
            [`round_${label}_${suffix}`, `${label} ${suffix}`])).rows[0];
        await pool.query('INSERT INTO employee_profiles (user_id, staff_id, full_name) VALUES ($1, $2, $3)', [user.id, staff.id, user.name]);
        await join(user);
        return { ...user, staffId: staff.id };
    };
    const join = async user => {
        await pool.query(
            `INSERT INTO organization_memberships (organization_id, user_id)
             SELECT organization_id, $1 FROM businesses WHERE context_key = 'event_genix' ON CONFLICT DO NOTHING`, [user.id]);
        await pool.query(
            `INSERT INTO business_memberships (business_id, organization_id, user_id, role)
             SELECT id, organization_id, $1, 'admin' FROM businesses WHERE context_key = 'event_genix' ON CONFLICT DO NOTHING`, [user.id]);
    };
    const shift = (who, date) => pool.query(
        `INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status, profession_key)
         VALUES ($1, $2, '09:00', '21:00', 'working', 'admin')`, [who.staffId, date]);
    const errors = [];
    const tick = (date, time) => runLocationRounds(pool, createTask, { now: at(date, time), onError: error => errors.push(error) });
    const roundOf = async (ruleId, date) => (await pool.query(
        `SELECT task_id, fallback_user_id, fallback_reason FROM location_round_tasks WHERE rule_id = $1 AND round_date = $2`,
        [ruleId, date])).rows[0];
    const rejects = (promise, code) => assert.rejects(promise, error => error.code === code || assert.fail(`${error.code}: ${error.message}`));

    // One message, two people at the same moment, one repair that the whole channel sees.
    const chatRepairsScenario = async () => {
        // The chat works only inside a business with memberships; an empty test database gets one for this part.
        const { rows: [found] } = await pool.query('SELECT 1 FROM businesses WHERE context_key = $1', [businessContext]);
        if (found) return oneRepairPerMessage();
        const { rows: [organization] } = await pool.query("INSERT INTO organizations (slug, name) VALUES ($1, 'QA') RETURNING id", [`qa-${suffix}`]);
        try {
            await pool.query(
                `INSERT INTO businesses (organization_id, context_key, label, short_label, access_mode, modules)
                 VALUES ($1, $2, 'QA', 'QA', 'membership', '["dashboard","tasks","chat","settings"]'::jsonb)`, [organization.id, businessContext]);
            await oneRepairPerMessage();
        } finally {
            for (const table of ['business_memberships', 'organization_memberships', 'businesses']) {
                await pool.query(`DELETE FROM ${table} WHERE organization_id = $1`, [organization.id]);
            }
            await pool.query('DELETE FROM organizations WHERE id = $1', [organization.id]);
        }
    };
    const oneRepairPerMessage = async () => {
        await join(master);
        // The chat needs the person as the request sees them, with their memberships.
        const chatter = async label => {
            const made = await person(label);
            return { ...made, ...(await loadParkWorkParticipants(pool, 'chat', [made.id])).get(made.id) };
        };
        const [first, second, reader] = [await chatter('chat-a'), await chatter('chat-b'), await chatter('chat-c')];
        const channel = (await pool.query(
            "INSERT INTO chat_channels (slug, name, description, is_default, type) VALUES ($1, $1, '', false, 'general') RETURNING id", [`qa-repairs-${suffix}`])).rows[0];
        for (const member of [first, second, reader]) {
            await pool.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [channel.id, member.id]);
        }
        const say = async text => (await pool.query(
            `INSERT INTO chat_messages (channel_id, user_id, content, seq)
             VALUES ($1, $2, $3, (SELECT COALESCE(MAX(seq), 0) + 1 FROM chat_messages WHERE channel_id = $1)) RETURNING id`, [channel.id, first.id, text])).rows[0].id;
        const messageId = await say('Не працює кавомашина');
        const cards = user => chatRepairs.channelRepairs(pool, { channelId: channel.id, messageIds: String(messageId), user });
        const message = await chatRepairs.readableMessage(pool, first, messageId);
        const create = (user, body) => chatRepairs.createMessageRepair(pool, createTask, { message, user, body });
        assert.equal((await cards(reader)).isRepairChannel, false);
        // The whole team sees the task, so a message of an ordinary chat never becomes one.
        const aside = await chatRepairs.readableMessage(pool, first, await say('Приватні слова зі звичайного чату'));
        await rejects(chatRepairs.createMessageRepair(pool, createTask, { message: aside, user: first, body: { title: 'Лампа' } }), 'REPAIR_CHANNEL_REQUIRED');
        await rejects(chatRepairs.repairDraft(pool, { message: aside, user: first }), 'REPAIR_CHANNEL_REQUIRED');
        const descriptionOf = async id => (await pool.query('SELECT description FROM tasks WHERE id = $1', [id])).rows[0].description;
        await rules.saveRepairChannel(pool, { body: { channelId: channel.id }, user: first, businessContext });
        assert.deepEqual(await cards(reader), { isRepairChannel: true, canCreate: true, repairs: [] });
        // A person may be chosen freely only within the usual task rules; the zone adds its own people.
        await rejects(create(first, { title: 'Кавомашина', ownerUserId: master.id }), 'REPAIR_OWNER_INVALID');
        await pool.query('INSERT INTO chat_mentions (message_id, user_id) VALUES ($1, $2)', [messageId, master.id]);
        const { draft } = await chatRepairs.repairDraft(pool, { message, user: first });
        assert.deepEqual([draft.title, draft.ownerUserId, draft.repairZoneId, draft.unavailable], ['Не працює кавомашина', master.id, tech.id, []]);
        const made = await Promise.all([
            create(first, { title: 'Кавомашина', ownerUserId: master.id, repairZoneId: tech.id, deadline: `${year}-03-02T15:00` }), create(second, { title: 'Кавомашина в барі', ownerUserId: master.id, repairZoneId: tech.id })]);
        assert.deepEqual(made.map(result => result.created).sort(), [false, true]);
        assert.equal(made[0].repair.taskId, made[1].repair.taskId);
        const saved = (await pool.query("SELECT id, category, visibility FROM tasks WHERE source_type = 'chat_message' AND source_id::text = $1", [String(messageId)])).rows;
        assert.deepEqual(saved, [{ id: made[0].repair.taskId, category: 'repair', visibility: 'team' }]);
        assert.match(await descriptionOf(saved[0].id), /Не працює кавомашина/);
        const [shared] = (await cards(reader)).repairs;
        assert.deepEqual([shared.state, shared.owner, shared.canOpen], ['new', master.name, false]);
        await pool.query("UPDATE tasks SET status = 'done' WHERE id = $1", [saved[0].id]);
        assert.equal((await cards(reader)).repairs[0].state, 'done');
        const linked = async () => (await pool.query(`SELECT ${REPAIR_COLUMNS} FROM tasks t WHERE t.id = $1`, [saved[0].id])).rows[0];
        assert.equal((await linked()).chat_channel_id, channel.id);
        for (const [until, onHold] of [["'1 day'", true], ["'-1 day'", false]]) {
            await pool.query(`UPDATE tasks SET snoozed_until = NOW() AT TIME ZONE 'UTC' + INTERVAL ${until} WHERE id = $1`, [saved[0].id]);
            assert.equal((await linked()).repair_on_hold, onHold);
        }
        assert.equal((await create(reader, { title: 'Ще раз' })).created, false);
        await pool.query("UPDATE tasks SET status = 'cancelled' WHERE id = $1", [saved[0].id]);
        // Both chosen observers join the repair; a page that does not know the field keeps them.
        const observers = [await person('watch-a'), await person('watch-b')];
        for (const observer of observers) await join(observer);
        const observerIds = observers.map(observer => observer.id).sort((a, b) => a - b);
        const chosen = async () => (await pool.query('SELECT observer_user_ids AS ids FROM location_round_settings WHERE business_context = $1', [businessContext])).rows[0].ids.sort((a, b) => a - b);
        await rules.savePeople(pool, { body: { observerUserIds: observerIds }, user: first, businessContext });
        await rules.savePeople(pool, { body: {}, user: first, businessContext });
        assert.deepEqual(await chosen(), observerIds);
        await rejects(rules.savePeople(pool, { body: { observerUserIds: [2147483000] }, user: first, businessContext }), 'TASK_CHECKLIST_INVALID');
        const again = await create(second, { title: 'Кавомашина знову', ownerUserId: second.id, deadline: `${year}-03-02T15:00` });
        assert.equal(again.created, true);
        assert.deepEqual((await pool.query('SELECT user_id FROM task_observers WHERE task_id = $1 AND user_id = ANY($2::int[]) ORDER BY user_id',
            [again.repair.taskId, observerIds])).rows.map(row => row.user_id), observerIds);
        await rules.savePeople(pool, { body: { observerUserIds: [] }, user: first, businessContext });
        assert.deepEqual(await chosen(), []);
        assert.equal(new Date(again.repair.deadline).toISOString(), `${year}-03-02T13:00:00.000Z`);
        // An outsider gets nothing, and a deleted message can no longer become a repair.
        assert.equal(await chatRepairs.readableMessage(pool, await chatter('chat-d'), messageId), null);
        await pool.query('UPDATE chat_messages SET deleted_at = NOW() WHERE id = $1', [messageId]);
        assert.equal(await chatRepairs.readableMessage(pool, first, messageId), null);
        assert.deepEqual((await cards(reader)).repairs, []);
        await rejects(rules.saveRepairChannel(pool, { body: { channelId: 2147483000 }, user: first, businessContext }), 'TASK_CHECKLIST_INVALID');
    };

    // 9 March is a Monday and 10 March a Tuesday. Reports go to a fake inbox, never to real people.
    const repairReportsScenario = async () => {
        const [first, second] = [await person('report-a'), await person('report-b')];
        const save = (kind, body) => saveReport(pool, { kind, body: { enabled: true, channelMode: 'crm', recipientIds: [first.id, second.id], ...body },
            user: reserve, businessContext });
        await pool.query('DELETE FROM repair_report_settings WHERE business_context = $1', [businessContext]);
        const defaults = await reportSettings(pool, businessContext);
        assert.deepEqual([defaults.daily.enabled, defaults.daily.sendMinutes, defaults.weekly.enabled, defaults.weekly.sendMinutes], [false, 30, false, 750]);
        await rejects(save('daily', { sendMinutes: 30, recipientIds: [] }), 'TASK_CHECKLIST_INVALID');
        await rejects(save('weekly', { sendMinutes: 1440 }), 'TASK_CHECKLIST_INVALID');
        await rejects(save('daily', { sendMinutes: 30, recipientIds: [2147483647] }), 'TASK_CHECKLIST_INVALID');

        const hours = await loadCompanyWorkingHours(pool);
        const after = (date, minutes) => new Date(companyDay(hours, date).opensAt.getTime() + minutes * 60000);
        const send = async (now, extra = {}) => {
            const inbox = [];
            await runRepairReports(pool, { now, deliverers: { crm: async message => { inbox.push(message); }, telegram: async () => assert.fail('telegram') }, ...extra });
            return inbox;
        };
        assert.deepEqual(await send(after(day(9), 300)), [], 'both reports are off until enabled');
        await save('daily', { sendMinutes: 30 });
        await save('weekly', { sendMinutes: 750, channelMode: 'telegram' });

        const mark = `Звітний ремонт ${suffix}`;
        const repair = async (title, extra = {}) => (await pool.query(
            `INSERT INTO tasks (title, category, task_type, status, business_context, owner_user_id, created_by, completed_at, deadline)
             VALUES ($1, 'repair', 'human', $2, $3, $4, 'qa', $5, $6) RETURNING id`,
            [title, extra.status || 'todo', businessContext, olia.id, extra.completedAt || null, extra.dueAt || null])).rows[0].id;
        const utc = date => date.toISOString().slice(0, 19);
        await repair(`${mark} відкритий`);
        await repair(`${mark} прострочений`, { dueAt: '2020-01-01T09:00:00' });
        await repair(`${mark} готовий`, { status: 'done', completedAt: utc(at(day(5), '12:00')) });
        await repair(`${mark} давній`, { status: 'done', completedAt: utc(at(day(1), '12:00')) });

        assert.deepEqual(await send(after(day(10), 29)), []);
        const runs = await Promise.all([send(after(day(10), 30)), send(after(day(10), 30))]);
        const daily = runs.flat();
        assert.deepEqual(daily.map(message => message.userId).sort((a, b) => a - b), [first.id, second.id]);
        assert.ok(daily[0].text.indexOf('Прострочені') < daily[0].text.indexOf('Ще не полагоджено'));
        assert.match(daily[0].text, new RegExp(olia.name));
        assert.deepEqual(await send(after(day(10), 90)), [], 'a restart repeats nothing');

        const monday = await send(at(day(9), '12:30'));
        const weekly = monday.filter(message => message.metadata.repairReport.kind === 'weekly');
        assert.deepEqual(weekly.map(message => message.userId).sort((a, b) => a - b), [first.id, second.id]);
        assert.match(weekly[0].text, new RegExp(`${mark} готовий`));
        assert.doesNotMatch(weekly[0].text, new RegExp(`${mark} давній`));
        assert.match(weekly[0].text, /Прострочені: \d+/);
        assert.deepEqual(await send(at(day(9), '13:30')), []);

        // Saved after today's time: the first report comes the next day.
        await pool.query(`UPDATE repair_report_settings SET updated_at = $2 WHERE business_context = $1 AND kind = 'daily'`, [businessContext, after(day(12), 60)]);
        assert.deepEqual(await send(after(day(12), 61)), []);
        const failing = { log: { warn() {} }, deliverers: { crm: async () => { throw new Error('offline'); } } };
        await send(after(day(13), 30), failing);
        assert.deepEqual(await send(after(day(13), 40)), [], 'a failed report is not repeated');

        // The report follows the schedule: whoever is on shift that day, together with the chosen people and only once.
        await shift(ira, day(18));
        await shift(olia, day(19));
        await save('daily', { sendMinutes: 30, recipientIds: [], toShift: true });
        assert.deepEqual([(await reportSettings(pool, businessContext)).daily.toShift, (await send(after(day(18), 30))).map(message => message.userId)], [true, [ira.id]]);
        await save('daily', { sendMinutes: 30, recipientIds: [olia.id, first.id], toShift: true });
        assert.deepEqual((await send(after(day(19), 30))).map(message => message.userId).sort((a, b) => a - b), [olia.id, first.id].sort((a, b) => a - b));
        await save('daily', { sendMinutes: 30 });

        // No open repairs, no daily message. The change stays inside a transaction.
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(`UPDATE tasks SET status = 'archived' WHERE COALESCE(status, 'todo') NOT IN ('done', 'archived', 'cancelled')`);
            assert.equal((await runRepairReports(client, { now: after(day(17), 45), deliverers: { crm: () => assert.fail('empty report') } })).empty, 2);
        } finally {
            await client.query('ROLLBACK');
            client.release();
        }
    };

    const [ira, olia, reserve] = [await person('ira'), await person('olia'), await person('reserve')];
    const noAccount = await person('paper', { account: false });
    const before = (await pool.query('SELECT * FROM location_round_settings WHERE business_context = $1', [businessContext])).rows[0];
    assert.ok(before, 'the script creates the settings row');
    const seeded = (await pool.query(
        `SELECT rule.enabled, count(item.id)::int AS items FROM location_round_rules rule
         JOIN location_round_items item ON item.rule_id = rule.id WHERE rule.title = 'Ранковий обхід' GROUP BY rule.id ORDER BY rule.id LIMIT 1`)).rows[0];
    assert.deepEqual(seeded, { enabled: false, items: 14 });

    const reportsBefore = (await pool.query('SELECT * FROM repair_report_settings WHERE business_context = $1', [businessContext])).rows;

    // The start zones follow the owner's list, and a zone needs either people or a group.
    const start = await loadZones(pool, businessContext);
    assert.deepEqual(start.filter(zone => zone.code).map(zone => [zone.code, zone.group_keys.join()]), [
        ['games', ''], ['tech', ''], ['cleaning', 'cleaners'], ['kitchen', 'kitchen'],
        ['party_rooms', 'cleaners,waiters'], ['bar', 'barista'], ['shift', '']]);
    const [master, deputy, cleaner, resting] = [await person('master'), await person('deputy'), await person('cleaner'), await person('resting')];
    await pool.query(`UPDATE staff SET role_type = 'cleaner' WHERE id = ANY($1::int[])`, [[cleaner.staffId, resting.staffId]]);
    await pool.query(`UPDATE staff SET role_type = 'technician' WHERE id = ANY($1::int[])`, [[master.staffId, deputy.staffId]]);
    const zone = async (name, body) => {
        await rules.saveZone(pool, { body: { name: `${name} ${suffix}`, ...body }, user: reserve, businessContext });
        return (await loadZones(pool, businessContext)).find(item => item.name === `${name} ${suffix}`);
    };
    const wrong = (body) => assert.rejects(zone('Помилка', body), error => error.statusCode === 400);
    await wrong({ ownerUserId: master.id, groupKeys: ['cleaners'] });
    await wrong({ groupKeys: ['nobody'] });
    await wrong({ ownerUserId: master.id, deputyUserId: master.id });
    const tech = await zone('Техніка', { ownerUserId: master.id, deputyUserId: deputy.id });
    const clean = await zone('Чистота', { groupKeys: ['cleaners'] });
    const nobody = await zone('Нічия', {});

    const form = {
        title: `QA обхід ${suffix}`, enabled: true, weekdays: [1, 2, 3, 4, 5, 6, 7],
        createTime: '08:00', weekdayDeadline: '12:00', weekendDeadline: '10:00',
        items: [
            { section: 'manual', title: 'Батутна зона', checks: ['Відкрито'], zoneId: tech.id },
            { section: 'scan', title: `Гардероб ${suffix}`, checks: ['Чистота'], zoneId: clean.id },
            { section: 'scan', title: `Кафе ${suffix}`, checks: ['Столи'], zoneId: nobody.id },
            { section: 'final', title: 'Підсумок', checks: [] }
        ]
    };
    const ruleId = await rules.saveRule(pool, { body: form, user: reserve, businessContext });
    const locations = (await pool.query(
        `SELECT location.id, location.code, location.name FROM location_round_items item
         JOIN location_round_locations location ON location.id = item.location_id WHERE item.rule_id = $1 ORDER BY item.sort_order`, [ruleId])).rows;
    assert.equal(locations.length, 2);
    assert.notEqual(locations[0].code, locations[1].code);
    const setting = values => pool.query(
        `UPDATE location_round_settings SET ${Object.keys(values).map((key, index) => `${key} = $${index + 2}`).join(', ')}
         WHERE business_context = $1`, [businessContext, ...Object.values(values)]);

    try {
        await setting({ reserve_user_id: reserve.id, qr_owner_user_id: reserve.id, geo_enabled: false, wifi_enabled: false });

        // One task per day, even when two workers tick together; nothing before the creation time.
        await shift(ira, day(2));
        assert.equal(await tick(day(2), '07:59'), 0);
        await Promise.all([tick(day(2), '08:00'), tick(day(2), '08:00')]);
        assert.deepEqual(errors, []);
        const first = await roundOf(ruleId, day(2));
        const task = (await pool.query('SELECT * FROM tasks WHERE id = $1', [first.task_id])).rows[0];
        assert.equal(task.owner_user_id, ira.id);
        assert.equal(first.fallback_user_id, null);
        assert.equal((await pool.query(
            `SELECT count(*)::int AS n FROM tasks WHERE source_module = 'location_rounds' AND source_id = $1`, [`${ruleId}:${day(2)}`])).rows[0].n, 1);
        const view = user => roundView(pool, { taskId: first.task_id, user, scope, now: at(day(2), '09:00') });
        assert.deepEqual((await view(ira)).items.map(item => item.section), ['manual', 'scan', 'scan', 'final']);

        assert.equal((await view(ira)).deadline.toISOString().slice(0, 16), `${day(2)}T10:00`);
        // The minute scheduler calls the round with its own clock value.
        await checkRecurringTasks({ db: pool, now: at(day(2), '08:30').getTime() });

        // A schedule change adds the new person without removing anybody.
        await rejects(scanLocation(pool, { code: locations[0].code, user: olia, businessContext, now: at(day(2), '09:00') }), 'ROUND_NOT_ON_SHIFT');
        await shift(olia, day(2));
        await tick(day(2), '09:01');
        assert.deepEqual((await view(olia)).people.map(item => item.onShift), [true, true]);

        // Two people scan the same code at once: one closes, the other sees who did it.
        const scan = (user, code, extra = {}) => scanLocation(pool, { code, user, businessContext, now: at(day(2), '09:05'), ip: OTHER_IP, ...extra });
        const both = await Promise.all([scan(ira, locations[0].code), scan(olia, locations[0].code)]);
        assert.deepEqual(both.map(result => result.repeat).sort(), [false, true]);
        assert.deepEqual(both[0].items[0].closedBy, both[1].items[0].closedBy);
        await rejects(scan(ira, 'f'.repeat(64)), 'ROUND_CODE_UNKNOWN');
        await rejects(scan(ira, "' OR 1=1"), 'ROUND_CODE_UNKNOWN');

        const items = (await view(ira)).items;
        const close = (user, item, action, extra = {}) => closeRoundItem(pool, createTask, {
            taskId: first.task_id, itemId: item.id, action, user, scope, ip: OTHER_IP, now: at(day(2), '09:10'), ...extra });
        const manual = await Promise.all([close(ira, items[0], 'ok'), close(olia, items[0], 'ok')]);
        assert.deepEqual(manual.map(result => result.already).sort(), [false, true]);
        await rejects(close(ira, items[2], 'ok'), 'ROUND_SCAN_REQUIRED');
        await assert.rejects(close(ira, items[2], 'qr_damaged'), error => error.statusCode === 400);
        await rejects(close(reserve, items[3], 'ok'), 'ROUND_NOT_ON_SHIFT');
        await rejects(close(ira, items[3], 'ok', { now: at(day(3), '09:10') }), 'ROUND_NOT_TODAY');

        // The zone of the item decides who may get the task; the title "Батутна зона" does not.
        const subtasks = (await pool.query('SELECT id, title, zone_id FROM task_subtasks WHERE task_id = $1 ORDER BY sort_order', [first.task_id])).rows;
        const about = (item, now = at(day(2), '09:10')) => ({ task, item, user: ira, businessScope: scope, businessContext, now });
        const responsible = async (item, now) => {
            const found = await zoneResponsible(pool, about(item, now));
            return { ...found, ids: found.people.map(one => one.id) };
        };
        const byPerson = await responsible(subtasks[0]);
        assert.deepEqual([byPerson.ids, byPerson.defaultOwnerId], [[master.id, deputy.id], master.id]);
        await shift(deputy, day(2));
        assert.equal((await responsible(subtasks[0])).defaultOwnerId, deputy.id);
        await pool.query('UPDATE users SET is_active = false WHERE id = $1', [master.id]);
        assert.deepEqual((await responsible(subtasks[0], at(day(9), '09:00'))).ids, [deputy.id]);
        await pool.query('UPDATE users SET is_active = true WHERE id = $1', [master.id]);

        await pool.query(
            `INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status, profession_key)
             VALUES ($1, $2, '09:00', '21:00', 'working', 'cleaner')`, [cleaner.staffId, day(2)]);
        const byGroup = await responsible(subtasks[1]);
        assert.equal(byGroup.defaultOwnerId, null);
        assert.deepEqual([byGroup.ids[0], byGroup.people[0].onShift], [cleaner.id, true]);
        assert.ok(byGroup.ids.includes(resting.id));
        assert.ok(await zoneAssignee(pool, about(subtasks[1]), resting.id));
        assert.equal(await zoneAssignee(pool, about(subtasks[1]), master.id), null);
        assert.equal(await zoneAssignee(pool, about(subtasks[0]), cleaner.id), null);
        const unassigned = await responsible(subtasks[2]);
        assert.deepEqual([unassigned.ids, unassigned.zone.assigned], [[], false]);
        assert.deepEqual((await zoneResponsible(pool, { ...about(subtasks[1]), task: { ...task, visibility: 'private' } })).people, []);
        await rejects(rules.archiveZone(pool, { zoneId: clean.id, user: reserve, businessContext }), 'WORK_ZONE_IN_USE');

        // The administrators of the round see the reported task, remind its executor and confirm the result.
        const repair = (await pool.query(
            `INSERT INTO tasks (title, status, owner_user_id, source_type, business_context, visibility, task_mode, date)
             VALUES ($1, 'todo', $2, 'checklist_repair', $3, 'team', 'work', $4) RETURNING id`,
            [`Поломка · QA ${suffix}`, cleaner.id, businessContext, day(2)])).rows[0];
        await pool.query('INSERT INTO task_checklist_repairs (subtask_id, repair_task_id) VALUES ($1, $2)', [subtasks[1].id, repair.id]);
        const sent = [];
        const follow = (user, action, time = '10:00') => followRepair(pool, { taskId: first.task_id, repairId: repair.id, action, user, scope,
            now: at(day(2), time), deliver: async message => sent.push(message) });
        const shown = async user => (await view(user)).items[1].repairs[0];
        assert.deepEqual([(await shown(olia)).owner, (await shown(olia)).canRemind], [cleaner.name, true]);
        await rejects(follow(olia, 'check'), 'ROUND_REPAIR_OPEN');
        await follow(olia, 'remind');
        await rejects(follow(ira, 'remind', '10:29'), 'ROUND_REMINDER_NOT_NOW');
        await follow(ira, 'remind', '10:30');
        assert.deepEqual(sent.map(message => message.userId), [cleaner.id, cleaner.id]);
        await assert.rejects(follow(cleaner, 'remind', '12:00'), error => [403, 404].includes(error.statusCode));
        await pool.query(`UPDATE tasks SET status = 'done' WHERE id = $1`, [repair.id]);
        await follow(olia, 'check');
        assert.equal((await shown(ira)).checkedBy, olia.name);

        // The place check: refused, then outside the park. The admin answer never carries the mark.
        await setting({ geo_enabled: true, wifi_enabled: true, ...PARK, radius_m: 150, wifi_network: HOME_IP });
        await rejects(scan(ira, locations[1].code, { geo: { status: 'denied' } }), 'ROUND_GEO_DENIED');
        const away = await scan(ira, locations[1].code, { geo: { status: 'ok', lat: 10.05, lng: 20, accuracy: 15 } });
        assert.equal(away.repeat, false);
        assert.doesNotMatch(JSON.stringify([away, await view(ira)]), /"mark"|"red"|поза парком|"point"/);
        const marks = async () => (await rules.roundMarks(pool, { taskId: first.task_id, user: { ...ira, role: 'creator' }, scope })).scans.at(-1);
        assert.equal((await marks()).mark, 'red');
        assert.match((await marks()).reason, /поза парком/i);
        assert.equal((await marks()).point.lat, 10.05);
        await pool.query(`UPDATE location_round_scans SET created_at = NOW() - interval '8 days' WHERE task_id = $1`, [first.task_id]);
        await runLocationRounds(pool, createTask, { now: new Date(), onError: error => errors.push(error) });
        assert.equal((await marks()).point, null);
        assert.equal((await marks()).mark, 'red');
        await setting({ geo_enabled: false, wifi_enabled: false });

        // Editing the rule changes tomorrow's round, never the one that is already open.
        const saved = (await rules.settingsView(pool, { businessContext, ip: HOME_IP })).rules.find(rule => rule.id === ruleId);
        assert.ok(saved, 'the rule is listed in the settings');
        await rules.saveRule(pool, { ruleId, user: reserve, businessContext,
            body: { ...form, items: form.items.slice(0, 3).map((item, index) => ({ ...item, locationId: locations[index - 1]?.id })) } });
        assert.equal((await view(ira)).items.length, 4);

        // Nobody with an account on shift: the reserve person gets it and sees why. A damaged code makes one repair task.
        await shift(noAccount, day(3));
        await tick(day(3), '08:30');
        const second = await roundOf(ruleId, day(3));
        assert.equal(second.fallback_user_id, reserve.id);
        assert.ok(second.fallback_reason.includes(noAccount.name));
        const next = await roundView(pool, { taskId: second.task_id, user: reserve, scope, now: at(day(3), '09:00') });
        assert.equal(next.items.length, 3);
        const damaged = (item, taskId, date) => closeRoundItem(pool, createTask, {
            taskId, itemId: item.id, action: 'qr_damaged', note: 'Наліпка подерта', user: reserve, scope, now: at(date, '09:00') });
        const one = await damaged(next.items[1], second.task_id, day(3));
        assert.equal(one.item.method, 'qr_damaged');
        await tick(day(4), '08:30');
        const third = await roundOf(ruleId, day(4));
        assert.match(third.fallback_reason, /немає адміністраторів/);
        const thirdItems = (await roundView(pool, { taskId: third.task_id, user: reserve, scope, now: at(day(4), '09:00') })).items;
        assert.equal((await damaged(thirdItems[1], third.task_id, day(4))).qrTaskId, one.qrTaskId);

        // A replaced code stops at once.
        await rules.rotateCode(pool, { locationId: locations[0].id, user: reserve, businessContext });
        await rejects(scan(ira, locations[0].code), 'ROUND_CODE_UNKNOWN');
        // After the deadline no late round appears.
        await tick(day(5), '12:30');
        assert.equal(await roundOf(ruleId, day(5)), undefined);

        // Reminders: an hour before to everybody on shift, then steps after the opening, each only once.
        const [senior, director, watcher] = [await person('senior'), await person('director'), await person('watcher')];
        const steps = { seniorUserId: senior.id, seniorAfterMinutes: 15, directorUserId: director.id, directorAfterMinutes: 30, copyUserId: watcher.id };
        await assert.rejects(rules.saveReminders(pool, { body: { ...steps, directorAfterMinutes: 15 }, user: reserve, businessContext }),
            error => error.statusCode === 400);
        await assert.rejects(rules.saveReminders(pool, { body: { ...steps, chatChannelId: 2147483647 }, user: reserve, businessContext }),
            error => error.statusCode === 400);
        await rules.saveReminders(pool, { body: steps, user: reserve, businessContext });
        const channel = (await pool.query(
            `INSERT INTO chat_channels (slug, name, type) VALUES ($1, $2, 'general') RETURNING id, slug`, [`qa-${suffix}`, `QA ${suffix}`])).rows[0];
        await setting({ chat_channel_id: channel.id });

        const nightly = day(10);
        await shift(ira, nightly);
        await shift(olia, nightly);
        await tick(nightly, '08:00');
        const late = await roundOf(ruleId, nightly);
        const board = await roundView(pool, { taskId: late.task_id, user: ira, scope, now: at(nightly, '09:00') });
        const minutes = (date, count) => new Date(date.getTime() + count * 60000);
        const hours = companyDay(await loadCompanyWorkingHours(pool), nightly);
        const start = new Date(Math.max(hours.opensAt, board.deadline));
        let inbox = [];
        const deliverers = {
            crm: async message => { inbox.push(message); return 1; },
            general: async message => { inbox.push({ ...message, userId: message.slug }); return 1; }
        };
        const remind = async now => {
            inbox = [];
            await runLocationRoundReminders(pool, { now, deliverers, channelMode: 'crm' });
            return inbox.map(message => message.userId).sort();
        };
        const ids = (...people) => people.map(one => one.id ?? one).sort();
        await pool.query('UPDATE tasks SET created_at = $2 WHERE id = $1', [late.task_id, minutes(board.deadline, -240)]);
        await runTaskKpiReminders(pool, { now: minutes(board.deadline, -30), deliverers, channelMode: 'crm' });
        assert.deepEqual(inbox.filter(message => message.metadata.taskReminder.taskId === late.task_id).map(message => message.userId).sort(),
            ids(ira, olia, watcher));

        const fault = (await pool.query(
            `INSERT INTO tasks (title, status, owner_user_id, source_type, business_context, visibility, task_mode, date)
             VALUES ($1, 'todo', $2, 'checklist_repair', $3, 'team', 'work', $4) RETURNING id`,
            [`Сміття · QA ${suffix}`, cleaner.id, businessContext, nightly])).rows[0];
        await pool.query('INSERT INTO task_checklist_repairs (subtask_id, repair_task_id) VALUES ($1, $2)', [board.items[0].id, fault.id]);
        const zoneState = async now => (await roundView(pool, { taskId: late.task_id, user: ira, scope, now })).items[0].repairs[0].notReady;
        assert.deepEqual([await zoneState(minutes(hours.opensAt, -1)), await zoneState(hours.opensAt)], [false, true]);
        assert.deepEqual(await remind(minutes(new Date(Math.min(hours.opensAt, board.deadline)), -1)), []);

        // The late round goes to the shift and the department chat; its open task goes to the executor, the shift and the copy.
        const atStart = await remind(minutes(start, 1));
        assert.deepEqual(atStart, [ira.id, olia.id, watcher.id, channel.slug, cleaner.id, ira.id, olia.id, watcher.id].sort());
        assert.match(inbox.find(message => message.userId === channel.slug).metadata.taskReminder.url, /^\/profile\?/);
        assert.deepEqual(await remind(minutes(start, 2)), []);
        assert.deepEqual(await remind(minutes(start, 15)), ids(ira, olia, senior, watcher));
        const parallel = await Promise.all([1, 2].map(() => runLocationRoundReminders(pool,
            { now: minutes(start, 30), deliverers, channelMode: 'crm' })));
        assert.equal(parallel[0].sent + parallel[1].sent, 4);

        // Same-day replacement: the miss stays with the people who really worked, and the shift list is frozen after midnight.
        await pool.query('DELETE FROM staff_schedule WHERE staff_id = $1 AND date = $2', [olia.staffId, nightly]);
        await tick(nightly, '18:00');
        await shift(olia, day(11));
        await tick(day(11), '08:00');
        const journal = async (user, canSeeAll = false) => (await roundJournal(pool,
            { user, businessContext, canSeeAll, now: at(day(11), '12:00') })).rounds.filter(round => round.title === form.title);
        const missed = (await journal(ira)).find(round => round.date === nightly);
        assert.deepEqual([missed.outcome, missed.people.map(one => one.id)], ['missed', [ira.id]]);
        assert.equal((await journal(olia)).some(round => round.date === nightly), false);
        assert.equal('fast' in missed, false);

        // A finished round stops the reminders; its result depends on the time of the last item.
        const current = await roundOf(ruleId, day(11));
        const finish = async time => {
            await pool.query(
                `UPDATE task_subtasks SET inspection_status = 'ok', is_done = true, completion_method = 'manual', completed_by_user_id = $2,
                        completed_at = $3 WHERE task_id = $1`, [current.task_id, olia.id, time.toISOString().slice(0, 19)]);
            return (await journal(director, true)).find(round => round.date === day(11));
        };
        const due = (await roundView(pool, { taskId: current.task_id, user: olia, scope, now: at(day(11), '09:00') })).deadline;
        // Nobody is chosen for the steps: the administrators on shift still get each of them.
        await rules.saveReminders(pool, { body: { ...steps, seniorUserId: null, directorUserId: null }, user: reserve, businessContext });
        const opened = new Date(Math.max(companyDay(await loadCompanyWorkingHours(pool), day(11)).opensAt, due));
        assert.deepEqual(await remind(minutes(opened, 15)), ids(olia, watcher));
        assert.deepEqual(await remind(minutes(opened, 30)), ids(olia, watcher));
        assert.equal((await finish(minutes(due, 5))).outcome, 'late');
        const good = await finish(minutes(due, -5));
        assert.deepEqual([good.outcome, good.closed, good.scanned, good.people[0].items], ['on_time', good.total, 0, good.total]);
        assert.deepEqual(await remind(minutes(due, 60)), []);
        await explainRound(pool, { taskId: late.task_id, body: { explanation: 'Не було світла' }, user: director, businessContext });
        assert.equal((await journal(ira)).find(round => round.date === nightly).explanation, 'Не було світла');
        await repairReportsScenario();
        await chatRepairsScenario();
        assert.deepEqual(errors, []);
    } finally {
        await pool.query('DELETE FROM repair_report_settings WHERE business_context = $1', [businessContext]);
        for (const row of reportsBefore) {
            await pool.query(
                `INSERT INTO repair_report_settings (business_context, kind, enabled, send_minutes, recipient_user_ids, channel_mode, updated_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [row.business_context, row.kind, row.enabled, row.send_minutes, row.recipient_user_ids, row.channel_mode, row.updated_at]);
        }
        await rules.archiveRule(pool, { ruleId, user: reserve, businessContext });
        for (const item of [tech, clean, nobody]) await rules.archiveZone(pool, { zoneId: item.id, user: reserve, businessContext });
        const { business_context: ignored, ...original } = before;
        await setting(original);
    }
}

module.exports = {
    runLocationRoundScenario: async pool => {
        const owner = (await pool.query(
            `INSERT INTO users (username, password_hash, name, role) VALUES ($1, 'test-only', 'QA власник обходів', 'creator') RETURNING id, username`,
            [`qa_rounds_owner_${randomBytes(4).toString('hex')}`])).rows[0];
        assert.equal((await provisionRounds(pool, owner)).rowCount, 1);
        const access = config.TEAM_ACCESS;
        config.TEAM_ACCESS = true;
        try {
            await runLocationRoundScenario(pool);
        } finally {
            await removeProvisionedRounds(pool);
            config.TEAM_ACCESS = access;
        }
    }
};
