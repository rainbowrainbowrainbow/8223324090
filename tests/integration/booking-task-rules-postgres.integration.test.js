'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl, assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

test('booking rules create one task per occurrence, preserve manual ownership and archive outcomes', { skip: !enabled }, async t => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString() });
    t.after(() => db.end());
    const { saveBookingTaskRule } = require('../../services/bookingTaskRuleStore');
    const { checkBookingTaskRules } = require('../../services/bookingTaskRuleWorker');
    const { completeTask, updateTaskStatus, reviewBookingTaskOutcome } = require('../../services/taskExecution');
    const context = 'event_genix';
    const date = '2099-11-29';
    const clock = time => Date.parse(`${date}T${time}:00+02:00`);
    const run = time => checkBookingTaskRules({ db, now: clock(time) });
    const { rows: [creator] } = await db.query('SELECT id, role, username, name FROM users WHERE username = $1', [process.env.TEST_USER]);
    assert.ok(creator);
    async function seedWaiter(suffix) {
        const { rows: [waiter] } = await db.query(
            "INSERT INTO users(username, password_hash, name, role) VALUES ($1, 'test-only', $2, 'waiter') RETURNING id, username, name, role",
            [`booking_rules_waiter_${suffix}`, `Fixture waiter ${suffix}`]
        );
        const { rows: [staff] } = await db.query(
            "INSERT INTO staff(name, department, position) VALUES ($1, 'service', 'waiter') RETURNING id", [waiter.name]
        );
        await db.query('INSERT INTO employee_profiles(user_id, staff_id, full_name) VALUES ($1, $2, $3)', [waiter.id, staff.id, waiter.name]);
        await db.query(`INSERT INTO staff_schedule(staff_id,date,shift_start,shift_end,status,profession_key)
                        VALUES ($1,$2,'12:00','21:00','working','waiter')`, [staff.id, date]);
        return waiter;
    }
    const waiter = await seedWaiter('A');
    await seedWaiter('B');

    async function booking(id, { time = '17:00', program = 'pinata', category = 'pinata', mode = null, tables = null } = {}) {
        await db.query(
            `INSERT INTO bookings(id,business_context,date,time,line_id,program_id,program_code,label,program_name,category,
                                  duration,price,hosts,room,room_resource_id,status,created_by,pinata_mode,pinata_number,banquet_tables)
             VALUES ($1,$2,$3,$4,$1,$5,'TEST',$1,$1,$6,60,0,1,$1,'fixture-room','confirmed','isolated_test',$7,'12',$8)`,
            [id, context, date, time, program, category, mode, tables]
        );
    }
    await booking('rule-pinata', { mode: 'park' });
    await booking('rule-client-pinata', { mode: 'client' });
    await booking('rule-table-primary', { program: 'custom', category: 'banquet' });
    await booking('rule-table-kitchen', { program: 'custom', category: 'banquet', tables: 3 });
    await db.query("UPDATE bookings SET extra_data = jsonb_build_object('waiterResponsible', $1::text) WHERE id = 'rule-table-kitchen'", [waiter.name]);
    const { rows: [model] } = await db.query(
        `INSERT INTO catalog_items(catalog_id,name,image_url,extra_data)
         VALUES ('pinyata','Fixture pinata','/images/icon-pinata.png','{"catalog_number":"598"}') RETURNING id`
    );
    await db.query(`UPDATE bookings SET pinata_number = '598',
                    extra_data = jsonb_build_object('pinataCatalogQuote', jsonb_build_object('modelId', $1::int))
                    WHERE id = 'rule-pinata'`, [model.id]);
    await db.query(
        `WITH group_fixture AS (
            INSERT INTO banquet_groups(id,business_context,primary_booking_id,date,guest_arrival_time,room,room_resource_id)
            VALUES ('rule-banquet',$1,'rule-table-primary',$2,'16:30','rule-table-primary','fixture-room')
            RETURNING id
         )
         INSERT INTO banquet_group_bookings(group_id,business_context,booking_id,role)
         SELECT group_fixture.id,$1,m.booking_id,m.role FROM group_fixture
         CROSS JOIN (VALUES ('rule-table-primary','primary'),('rule-table-kitchen','kitchen')) m(booking_id,role)`, [context, date]
    );
    let revision = 0;
    async function activate(operation, assignment) {
        const input = { name: operation, operation, availableMinutesBefore: 120, dueMinutesBefore: 30, assignment,
            ...(operation === 'banquet_tables' && { productIds: ['custom'] }) };
        const draft = await saveBookingTaskRule(db, { businessContext: context, expectedRevision: revision, input, actorUserId: creator.id });
        const enable = () => saveBookingTaskRule(db, { businessContext: context, expectedRevision: draft.revision, id: draft.rule.id,
            input: { ...input, state: 'enabled' }, actorUserId: creator.id });
        if (operation === 'banquet_tables') {
            const { rows: [legacy] } = await db.query(
                `INSERT INTO automation_rules (name, trigger_type, trigger_condition, actions)
                 VALUES ('Fixture table rule', 'booking_confirm', '{"categories":["banquet"]}', '[{"type":"create_task","title":"Підготувати столи до банкету"}]')
                 RETURNING id`
            );
            await assert.rejects(enable, { code: 'BOOKING_TASK_RULE_LEGACY_TABLES_ACTIVE' });
            await db.query('UPDATE automation_rules SET is_active = false WHERE id = $1', [legacy.id]);
        }
        const active = await enable();
        revision = active.revision;
    }
    await activate('pinata_print', { mode: 'person', userId: creator.id });
    await activate('banquet_tables', { mode: 'shift', professionKey: 'waiter' });

    const base = assertSafeIsolatedTestUrl(process.env.TEST_URL).origin;
    const login = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: process.env.TEST_USER, password: process.env.TEST_PASS })
    });
    assert.equal(login.status, 200);
    const loginBody = await login.json();
    const authorization = 'Bearer ' + (loginBody.accessToken || loginBody.token);
    async function readAlerts() {
        const response = await fetch(base + '/api/dashboard/alerts?businessContext=event_genix', { headers: { authorization } });
        assert.equal(response.status, 200);
        return (await response.json()).alerts;
    }
    const ruleListResponse = await fetch(base + '/api/booking-task-rules?businessContext=event_genix', { headers: { authorization } });
    assert.equal(ruleListResponse.status, 200);
    const ruleList = await ruleListResponse.json();
    assert.equal(ruleList.rules.length, 2);
    assert.ok(ruleList.sources.some(entry => entry.source === 'booking_settings'));
    const preview = await fetch(base + '/api/booking-task-rules/preview?businessContext=event_genix', {
        method: 'POST', headers: { authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: ruleList.rules[1].id, rule: ruleList.rules[1], bookingId: 'rule-table-primary' })
    });
    assert.equal(preview.status, 200);
    assert.equal((await preview.json()).decision.assignment.owner.id, waiter.id);

    const readTasks = async () => (await db.query(
        "SELECT *, deadline AT TIME ZONE 'UTC' AS deadline FROM tasks WHERE source_module = 'booking_task_rules' ORDER BY source_id, id"
    )).rows;
    await Promise.all([run('15:30'), run('15:30')]);
    const first = await readTasks();
    assert.deepEqual(first.map(row => row.source_id), ['rule-pinata', 'rule-table-primary']);
    const [print, tables] = first;
    assert.equal(print.owner_user_id, creator.id);
    assert.equal(print.control_meta.bookingRule.artworkUrl, '/images/icon-pinata.png');
    assert.equal(tables.owner_user_id, waiter.id);
    assert.equal(tables.control_meta.bookingRule.occurrenceId, 'rule-banquet');
    assert.match(tables.description, /Столів — 3/);

    const ordered = await updateTaskStatus(print.id, 'in_progress', creator, { pool: db, businessContext: context, markPrintOrdered: true });
    assert.ok(ordered.task.control_meta.bookingRule.orderedAt);
    await completeTask(print.id, creator, { pool: db, businessContext: context });
    await db.query('UPDATE tasks SET owner_user_id = $1 WHERE id = $2', [creator.id, tables.id]);
    await db.query("UPDATE banquet_groups SET guest_arrival_time = '17:00' WHERE id = 'rule-banquet'");
    await run('16:05');
    const [, moved] = await readTasks();
    assert.equal(moved.owner_user_id, creator.id);
    assert.equal(moved.deadline.toISOString(), new Date(clock('16:30')).toISOString());

    await booking('rule-table-late', { program: 'custom', category: 'banquet', tables: 2 });
    await run('16:25');
    const unassigned = (await readTasks()).find(row => row.source_id === 'rule-table-late');
    assert.equal(unassigned.owner_user_id, null);
    const unassignedAlertId = `booking_task_review_${unassigned.id}`;
    assert.equal((await readAlerts()).filter(alert => alert.id === unassignedAlertId).length, 1);
    await db.query("UPDATE bookings SET extra_data = jsonb_build_object('waiterResponsible', $1::text) WHERE id = 'rule-table-late'", [waiter.name]);
    await run('16:35');
    const late = (await readTasks()).find(row => row.source_id === 'rule-table-late');
    assert.equal(late.owner_user_id, waiter.id);
    assert.equal(late.id, unassigned.id);
    assert.equal((await readAlerts()).some(alert => alert.id === unassignedAlertId), false);
    const ready = await completeTask(late.id, waiter, { pool: db, businessContext: context });
    assert.equal(ready.task.status, 'done');
    assert.equal(ready.historyEvent.actor.userId, waiter.id);

    await run('19:00');
    const final = await readTasks();
    const expired = final.find(row => row.id === tables.id);
    for (const id of [print.id, late.id]) {
        const completed = final.find(row => row.id === id);
        assert.equal(completed.status, 'done');
        assert.equal(completed.archive_reason, 'booking_rule_completed');
    }
    assert.equal(expired.status, 'archived');
    assert.equal(expired.archive_reason, 'booking_rule_expired');
    assert.ok(final.every(row => row.archived_at));
    const review = await reviewBookingTaskOutcome(tables.id, 'completed_in_fact', creator, { pool: db });
    assert.equal(review.task.archive_reason, 'booking_rule_expired');
    assert.equal(review.task.control_meta.bookingRule.review.outcome, 'completed_in_fact');

    const request = (url, method, body) => fetch(base + url, {
        method, headers: { authorization, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const matchingTableRule = {
        name: 'Other table rule', trigger_type: 'booking_confirm', trigger_condition: { categories: ['banquet'] },
        actions: [{ type: 'create_task', title: 'Столи: підготувати', bookingOperation: 'banquet_tables' }]
    };
    const unrelatedLegacy = await request('/api/automation-rules', 'POST', {
        ...matchingTableRule, trigger_condition: { product_ids: ['not_this_product'] }, actions: [matchingTableRule.actions[0]]
    });
    assert.equal(unrelatedLegacy.status, 200);
    const overlapCandidate = ruleList.rules.find(rule => rule.operation === 'banquet_tables');
    const conflictPreview = async bookingId => {
        const response = await request('/api/booking-task-rules/preview?businessContext=event_genix', 'POST', {
            id: overlapCandidate.id, rule: { ...overlapCandidate, productIds: ['custom', 'not_this_product'] }, bookingId
        });
        assert.equal(response.status, 200);
        return (await response.json()).conflict;
    };
    const potentialConflict = await conflictPreview('rule-table-primary');
    assert.equal(potentialConflict.source, 'booking_settings');
    assert.equal(potentialConflict.bookingId, null);
    await booking('rule-table-overlap-example', { program: 'not_this_product', category: 'banquet', tables: 2 });
    assert.deepEqual(await conflictPreview('rule-table-overlap-example'), { ...potentialConflict, bookingId: 'rule-table-overlap-example' });
    const blockedLegacy = await request('/api/automation-rules', 'POST', matchingTableRule);
    assert.equal(blockedLegacy.status, 409);
    assert.equal((await blockedLegacy.json()).code, 'BOOKING_TASK_RULE_OVERLAP');

    await db.query("UPDATE bookings SET program_id = 'different-kitchen-product' WHERE id = 'rule-table-kitchen'");
    const kitchenPreview = await request('/api/booking-task-rules/preview?businessContext=event_genix', 'POST', {
        id: ruleList.rules[1].id, rule: { ...ruleList.rules[1], productIds: ['custom'] }, bookingId: 'rule-table-kitchen'
    });
    assert.equal(kitchenPreview.status, 200);
    const previewBody = await kitchenPreview.json();
    assert.equal(previewBody.plan.bookingId, 'rule-table-primary');
    assert.equal(previewBody.decision.sourceId, 'rule-banquet');

    await booking('rule-manual-pinata', { mode: 'park' });
    const manual = await request('/api/tasks?businessContext=event_genix', 'POST', {
        title: 'Ручне замовлення макета', sourceType: 'booking', sourceId: 'rule-manual-pinata', bookingOperation: 'pinata_print'
    });
    assert.equal(manual.status, 200);
    const manualTask = (await manual.json()).task;
    const manualBefore = (await db.query('SELECT * FROM tasks WHERE id = $1', [manualTask.id])).rows[0];
    await Promise.all([run('15:30'), run('15:30')]);
    const manualRows = (await db.query("SELECT * FROM tasks WHERE source_id = 'rule-manual-pinata'")).rows;
    assert.equal(manualRows.length, 1);
    assert.deepEqual(manualRows[0], manualBefore);

    await booking('rule-pinata-missed', { mode: 'park', time: '13:00' });
    await db.query("UPDATE bookings SET confirmed_at = $1 WHERE id = 'rule-pinata-missed'", [new Date(clock('11:00'))]);
    await run('19:00');
    await run('19:00');
    const missedRows = (await readTasks()).filter(task => task.source_id === 'rule-pinata-missed');
    assert.equal(missedRows.length, 1);
    assert.equal(missedRows[0].archive_reason, 'booking_rule_missed');
    assert.equal(missedRows[0].completed_at, null);
    const missedAlertId = `booking_task_review_${missedRows[0].id}`;
    assert.equal((await readAlerts()).filter(alert => alert.id === missedAlertId).length, 1);
    const reviewed = await reviewBookingTaskOutcome(missedRows[0].id, 'completed_in_fact', creator, { pool: db });
    assert.equal(reviewed.task.status, 'archived');
    assert.equal((await readAlerts()).some(alert => alert.id === missedAlertId), false);

    await booking('rule-manual-merge', { mode: 'park' });
    const { createTask } = require('../../services/taskEngine');
    const retained = await createTask({
        businessContext: context, title: 'Піньята: замовити друк', created_by: creator.username, created_by_user_id: creator.id,
        owner_user_id: waiter.id, deadline: new Date(clock('16:30')).toISOString(),
        source_type: 'booking', source_id: 'rule-manual-merge'
    }, { skipNotifications: true });
    const duplicate = await createTask({
        businessContext: context, title: 'Друк піньяти: старий канал', created_by: 'rule_engine',
        source_type: 'booking', source_id: 'rule-manual-merge'
    }, { skipNotifications: true });
    const link = (keepVersion) => request('/api/booking-task-rules/link?businessContext=event_genix', 'POST', {
        operation: 'pinata_print', bookingId: 'rule-manual-merge',
        keep: { id: retained.id, version: keepVersion, ownerUserId: retained.owner_user_id || null, status: retained.status },
        merge: [{ id: duplicate.id, version: duplicate.version, ownerUserId: duplicate.owner_user_id || null, status: duplicate.status }]
    });
    const queueBefore = (await db.query('SELECT count(*)::int AS n FROM notification_outbox')).rows[0].n;
    assert.equal((await link(retained.version + 1)).status, 409);
    const linked = await link(retained.version);
    assert.equal(linked.status, 200, await linked.text());
    const kept = (await db.query('SELECT * FROM tasks WHERE id = $1', [retained.id])).rows[0];
    const merged = (await db.query('SELECT * FROM tasks WHERE id = $1', [duplicate.id])).rows[0];
    assert.equal(kept.owner_user_id, retained.owner_user_id);
    assert.equal(kept.status, retained.status);
    assert.deepEqual(kept.deadline, retained.deadline);
    assert.equal(kept.control_meta.bookingAction.objectId, 'rule-manual-merge');
    assert.equal(merged.duplicate_of_task_id, retained.id);
    assert.equal(merged.archive_reason, 'booking_rule_merged');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM notification_outbox')).rows[0].n, queueBefore);

    const mergeBookingIds = ['rule-merge-tables-primary', 'rule-merge-tables-kitchen'];
    for (const id of mergeBookingIds) await booking(id, { program: 'custom', category: 'banquet', tables: 2 });
    await run('15:30');
    const mergeTasks = await readTasks();
    const [mergePrimary, mergeKitchen] = mergeBookingIds.map(id => mergeTasks.find(task => task.source_id === id));
    assert.ok(mergePrimary && mergeKitchen && mergePrimary.id !== mergeKitchen.id);
    await db.query(
        `WITH group_fixture AS (
            INSERT INTO banquet_groups(id,business_context,primary_booking_id,date,guest_arrival_time,room,room_resource_id)
            VALUES ('rule-merge-open-group',$1,$2,$4::text,'17:00',$2,'fixture-room') RETURNING id
         )
         INSERT INTO banquet_group_bookings(group_id,business_context,booking_id,role)
         SELECT group_fixture.id,$1,m.booking_id,m.role FROM group_fixture
         CROSS JOIN (VALUES ($2::text,'primary'),($3::text,'kitchen')) m(booking_id,role)`,
        [context, ...mergeBookingIds, date]
    );
    await run('15:30');
    const beforeMerge = (await readTasks()).filter(task => [mergePrimary.id, mergeKitchen.id].includes(task.id));
    assert.deepEqual(beforeMerge, [mergeKitchen, mergePrimary]);
    const selection = task => ({ id: task.id, version: task.version, status: task.status, ownerUserId: task.owner_user_id || null });
    const groupLink = await request('/api/booking-task-rules/link?businessContext=event_genix', 'POST', {
        operation: 'banquet_tables', bookingId: mergeBookingIds[1], keep: selection(mergePrimary), merge: [selection(mergeKitchen)]
    });
    assert.equal(groupLink.status, 200, await groupLink.text());
    await Promise.all([run('15:30'), run('15:30')]);
    const afterMerge = (await readTasks()).filter(task => [mergePrimary.id, mergeKitchen.id].includes(task.id));
    assert.equal(afterMerge.length, 2);
    const [archivedKitchen, keptPrimary] = afterMerge;
    assert.equal(archivedKitchen.duplicate_of_task_id, mergePrimary.id);
    assert.equal(archivedKitchen.archive_reason, 'booking_rule_merged');
    assert.equal(keptPrimary.id, mergePrimary.id);
    assert.equal(keptPrimary.status, mergePrimary.status);
    assert.equal(keptPrimary.owner_user_id, mergePrimary.owner_user_id);
    assert.deepEqual(keptPrimary.deadline, mergePrimary.deadline);
    assert.equal(keptPrimary.control_meta.bookingAction.objectId, 'rule-merge-open-group');

    // The seeded booking_create rules also run on confirm and would create the print
    // task first; this part checks the notifications of the fixture rule only.
    const seededRules = (await db.query('SELECT id FROM automation_rules WHERE is_active')).rows.map(row => row.id);
    await db.query('UPDATE automation_rules SET is_active = false');
    await booking('rule-legacy-print', { mode: 'park' });
    await db.query(
        `INSERT INTO automation_rules(name, trigger_type, trigger_condition, actions)
         VALUES('Legacy print notifications', 'booking_confirm', '{"product_ids":["pinata"]}', $1)`,
        [JSON.stringify([
            { type: 'create_task', title: 'Піньята: віддати макет у друк' },
            { type: 'telegram_group', template: 'Замовити друк піньяти' },
            { type: 'telegram_group', template: 'Окреме повідомлення для зміни' }
        ])]
    );
    const telegram = require('../../services/telegram');
    const { sendTelegramMessage, getConfiguredChatId } = telegram;
    const groupDeliveries = [];
    telegram.sendTelegramMessage = async (_chat, message) => { groupDeliveries.push(message); return { ok: true }; };
    telegram.getConfiguredChatId = async () => 'audit-test-only';
    const { processBookingAutomation } = require('../../services/bookingAutomation');
    telegram.sendTelegramMessage = sendTelegramMessage;
    telegram.getConfiguredChatId = getConfiguredChatId;
    const printed = (await db.query("SELECT * FROM bookings WHERE id = 'rule-legacy-print'")).rows[0];
    await processBookingAutomation({ ...printed, _event: 'confirm' });
    await processBookingAutomation({ ...printed, _event: 'confirm' });
    await run('15:30');
    const printedTasks = (await db.query("SELECT * FROM tasks WHERE source_id = 'rule-legacy-print'")).rows;
    assert.equal(printedTasks.length, 1);
    assert.equal(printedTasks[0].source_module, 'booking_task_rules');
    assert.deepEqual(groupDeliveries, ['Окреме повідомлення для зміни', 'Окреме повідомлення для зміни']);
    await db.query('UPDATE automation_rules SET is_active = true WHERE id = ANY($1)', [seededRules]);

    await booking('rule-tshirt-sizes', { program: 'mk_tshirt', category: 'masterclass' });
    await processBookingAutomation((await db.query("SELECT * FROM bookings WHERE id = 'rule-tshirt-sizes'")).rows[0]);
    const { createBookingActionOnce } = require('../../services/bookingTaskOccurrence');
    const repeatSizes = await createBookingActionOnce(db, {
        operation: 'tshirt_sizes', businessContext: context, bookingId: 'rule-tshirt-sizes',
        fields: { title: 'Ще раз уточнити розміри футболок' }
    }, createTask);
    assert.equal(repeatSizes.disposition, 'existing');
    const { syncBookingTshirtSizesTask } = require('../../services/bookingTshirtTaskSync');
    const tshirtOrder = await createTask({
        title: 'Замовити футболки у підрядника', source_type: 'booking', source_id: 'rule-tshirt-sizes'
    }, { skipNotifications: true });
    const transaction = await db.connect();
    try {
        await transaction.query('BEGIN');
        const { rows: [sized] } = await transaction.query(
            `UPDATE bookings SET kids_count = 2, extra_data = '{"tshirtSizes":{"M":2}}'
             WHERE id = 'rule-tshirt-sizes' RETURNING *`
        );
        assert.equal(await syncBookingTshirtSizesTask(transaction, sized, { businessContext: context, actor: creator }), repeatSizes.task.id);
        await transaction.query('COMMIT');
    } finally {
        transaction.release();
    }
    assert.equal((await db.query('SELECT status FROM tasks WHERE id = $1', [repeatSizes.task.id])).rows[0].status, 'done');
    assert.equal((await db.query('SELECT status FROM tasks WHERE id = $1', [tshirtOrder.id])).rows[0].status, 'todo');

    // The alert covers bookings of yesterday and today, so the fixtures use yesterday in Kyiv.
    const { getKyivDateStr } = require('../../services/booking');
    const previousDay = new Date(Date.parse(`${getKyivDateStr()}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const { bookingInstant } = require('../../services/bookingTaskRuleDecision');
    await booking('rule-cleaning');
    await db.query("UPDATE bookings SET date = $1 WHERE id = 'rule-cleaning'", [previousDay]);
    const { ensureBookingCleaningTask } = require('../../services/bookingCleaningTask');
    const cleaning = await Promise.all(['Черга', 'Планувальник'].map(source => ensureBookingCleaningTask(db, {
        bookingId: 'rule-cleaning', businessContext: context, fields: { title: `Прибирання: ${source}` }
    }, createTask)));
    assert.deepEqual(new Set(cleaning.map(item => item.disposition)), new Set(['created', 'existing']));
    assert.equal(cleaning[0].task.id, cleaning[1].task.id);
    assert.equal(cleaning[0].task.sla_minutes, 15);
    const cleaningId = cleaning[0].task.id;
    await db.query(`INSERT INTO cleaning_tasks(booking_id, room, scheduled_at)
        VALUES ('rule-cleaning', 'rule-cleaning', $1)`, [`${previousDay} 18:00:00`]);
    const cleaningAlerts = async () => {
        const response = await fetch(base + '/api/dashboard/widgets/exceptions?businessContext=event_genix', { headers: { authorization } });
        assert.equal(response.status, 200);
        return (await response.json()).data.exceptions.filter(alert => alert.type === 'cleaning_sla');
    };
    // The endpoint caches its answer for a minute, so reads after a change skip that cache.
    const { buildExceptions } = require('../../services/dashboardSignals');
    const freshCleaningAlerts = async () => {
        const { exceptions } = await buildExceptions(creator, { activeContext: context, selectedContexts: [context] }, { cache: false });
        return exceptions.filter(alert => alert.type === 'cleaning_sla');
    };
    const cleaningBefore = await cleaningAlerts();
    assert.deepEqual(cleaningBefore.map(alert => alert.taskId), [cleaningId]);
    assert.match(cleaningBefore[0].link, new RegExp(`[?&]open=${cleaningId}(?:&|$)`));
    const cleaned = await completeTask(cleaningId, creator, { pool: db, businessContext: context });
    assert.equal(cleaned.task.status, 'done');
    assert.deepEqual(await freshCleaningAlerts(), []);

    const cleaningGroupIds = ['rule-cleaning-primary', 'rule-cleaning-kitchen', 'rule-cleaning-other-room'];
    await booking(cleaningGroupIds[0]);
    await booking(cleaningGroupIds[1], { time: '18:30' });
    await booking(cleaningGroupIds[2]);
    await db.query(`
        UPDATE bookings SET date = $3, room = 'Shared label',
            room_resource_id = CASE WHEN id = $2 THEN 'other-cleaning-room' ELSE 'shared-cleaning-room' END
        WHERE id = ANY($1::text[])`, [cleaningGroupIds, cleaningGroupIds[2], previousDay]);
    await db.query(`
        WITH group_fixture AS (
            INSERT INTO banquet_groups(id,business_context,primary_booking_id,date,guest_arrival_time,room,room_resource_id)
            VALUES ('rule-cleaning-group',$1,$2,$5,'17:00','Shared label','shared-cleaning-room') RETURNING id
        )
        INSERT INTO banquet_group_bookings(group_id,business_context,booking_id,role)
        SELECT group_fixture.id,$1,m.booking_id,m.role FROM group_fixture
        CROSS JOIN (VALUES ($2::text,'primary'),($3::text,'kitchen'),($4::text,'activity')) m(booking_id,role)`,
    [context, ...cleaningGroupIds, previousDay]);
    const cleanRoom = (bookingId, time) => ensureBookingCleaningTask(db, {
        bookingId, businessContext: context, now: bookingInstant(previousDay, time),
        fields: { title: 'Прибирання: Shared label' }
    }, createTask);
    assert.equal((await cleanRoom(cleaningGroupIds[0], '18:05')).task, undefined);
    await db.query("UPDATE banquet_groups SET status = 'closed' WHERE id = 'rule-cleaning-group'");
    const [firstRoom, itsOtherBooking, otherRoom] = await Promise.all(
        cleaningGroupIds.map(id => cleanRoom(id, '19:30'))
    );
    assert.equal(firstRoom.task.id, itsOtherBooking.task.id);
    assert.notEqual(firstRoom.task.id, otherRoom.task.id);
    const sharedRoomDeadline = await db.query("SELECT deadline AT TIME ZONE 'UTC' AS deadline FROM tasks WHERE id = $1",
        [firstRoom.task.id]);
    assert.equal(sharedRoomDeadline.rows[0].deadline.getTime(), bookingInstant(previousDay, '19:45'));

    await db.query(`INSERT INTO cleaning_tasks(booking_id, room, scheduled_at)
        VALUES ($1, 'Shared label', $2)`, [cleaningGroupIds[1], `${previousDay} 19:30:00`]);
    assert.deepEqual(new Set((await freshCleaningAlerts()).map(alert => alert.taskId)), new Set([firstRoom.task.id, otherRoom.task.id]));
    assert.equal((await freshCleaningAlerts()).length, 2);
    await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [cleaningGroupIds[0]]);
    assert.equal((await cleanRoom(cleaningGroupIds[1], '19:35')).task.id, firstRoom.task.id);
    assert.equal((await freshCleaningAlerts()).filter(alert => alert.taskId === firstRoom.task.id).length, 1);
    await completeTask(firstRoom.task.id, creator, { pool: db, businessContext: context });
    assert.deepEqual((await freshCleaningAlerts()).map(alert => alert.taskId), [otherRoom.task.id]);

    const { checkCleaningTasks } = require('../../services/scheduler');
    await booking('rule-cleaning-scheduler-previous-day');
    await db.query("UPDATE bookings SET date = $1 WHERE id = 'rule-cleaning-scheduler-previous-day'", [previousDay]);
    await checkCleaningTasks();
    await checkCleaningTasks();
    const scheduledCleaning = await db.query(
        "SELECT id, control_meta FROM tasks WHERE source_id = 'rule-cleaning-scheduler-previous-day'"
    );
    assert.equal(scheduledCleaning.rows.length, 1);
    assert.equal(scheduledCleaning.rows[0].control_meta.bookingAction.operation, 'cleaning');

    const { buildBookingPilotPlan } = require('../../scripts/booking-task-pilot-plan');
    const pilotRuleId = ruleList.rules.find(rule => rule.operation === 'pinata_print').id;
    const tablePilotRuleId = ruleList.rules.find(rule => rule.operation === 'banquet_tables').id;
    const pilotKey = `booking_task_pilot:${context}`;
    const pilot = {
        state: 'enabled',
        ruleIds: [pilotRuleId, tablePilotRuleId],
        bookingIds: ['rule-pilot-in', 'rule-pilot-pause', 'rule-pilot-table-kitchen', 'rule-table-overlap-example',
            'rule-pilot-before-window', 'rule-pilot-missed-in-window'], groupIds: [],
        startsAt: new Date(clock('14:30')).toISOString(), endsAt: new Date(clock('16:00')).toISOString()
    };
    const setPilot = (state, window = {}) => db.query(
        'INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value',
        [pilotKey, JSON.stringify({ ...pilot, ...window, state })]
    );
    await booking('rule-pilot-in', { mode: 'park' });
    await booking('rule-pilot-out', { mode: 'park' });
    await booking('rule-pilot-before-window', { mode: 'park', time: '12:30' });
    await booking('rule-pilot-missed-in-window', { mode: 'park', time: '14:00' });
    await db.query("UPDATE bookings SET confirmed_at = $1 WHERE id IN ('rule-pilot-before-window','rule-pilot-missed-in-window')",
        [new Date(clock('11:30'))]);
    await booking('rule-pilot-table-outside', { program: 'custom', category: 'banquet', tables: 2 });
    await booking('rule-pilot-table-primary', { program: 'custom', category: 'banquet' });
    await booking('rule-pilot-table-kitchen', { program: 'custom', category: 'banquet', tables: 2 });
    await db.query(`
        WITH group_fixture AS (
            INSERT INTO banquet_groups(id,business_context,primary_booking_id,date,guest_arrival_time,room,room_resource_id)
            VALUES ('rule-pilot-table',$1,'rule-pilot-table-primary',$2,'17:00','fixture-room','fixture-room') RETURNING id
        )
        INSERT INTO banquet_group_bookings(group_id,business_context,booking_id,role)
        SELECT group_fixture.id,$1,m.booking_id,m.role FROM group_fixture
        CROSS JOIN (VALUES ('rule-pilot-table-primary','primary'),('rule-pilot-table-kitchen','kitchen')) m(booking_id,role)`,
        [context, date]
    );
    await db.query("INSERT INTO telegram_crm_settings(singleton,mode,bot_username) VALUES(true,'read','audit_fixture_bot') ON CONFLICT(singleton) DO UPDATE SET mode='read'");
    await db.query(
        'INSERT INTO telegram_crm_bindings(user_id,telegram_user_id,pilot_enabled,verified_at) VALUES($1,9100000001,true,NOW())',
        [creator.id]
    );
    await setPilot('enabled');
    const { rows: [pilotLegacyTable] } = await db.query(`
        INSERT INTO automation_rules(name,trigger_type,trigger_condition,actions) VALUES
        ('Pilot legacy table source','booking_confirm','{"product_ids":["custom"]}',
         '[{"type":"create_task","title":"Стара підготовка столів","bookingOperation":"banquet_tables"}]')
        RETURNING id`
    );
    const stagedTable = ruleList.rules.find(rule => rule.id === tablePilotRuleId);
    const stagedTableRule = await saveBookingTaskRule(db, {
        businessContext: context, expectedRevision: revision, id: tablePilotRuleId,
        input: stagedTable, actorUserId: creator.id
    });
    assert.equal(stagedTableRule.rule.requiresScopedPilot, true);
    const stagedPrint = ruleList.rules.find(rule => rule.id === pilotRuleId);
    const stagedPrintRule = await saveBookingTaskRule(db, {
        businessContext: context, expectedRevision: stagedTableRule.revision, id: pilotRuleId,
        input: stagedPrint, actorUserId: creator.id
    });
    assert.equal(stagedPrintRule.rule.requiresScopedPilot, true);
    revision = stagedPrintRule.revision;
    const pilotBookingIds = ['rule-pilot-in', 'rule-pilot-out', 'rule-pilot-pause', 'rule-manual-pinata'];
    const countState = async () => (await db.query(
        `SELECT (SELECT count(*) FROM tasks) AS tasks,
                (SELECT count(*) FROM notification_outbox) AS notifications,
                (SELECT count(*) FROM task_action_history) AS history,
                (SELECT jsonb_object_agg(key,value) FROM settings WHERE key LIKE 'booking_task_%') AS settings`
    )).rows[0];
    const beforePlan = await countState();
    const plan = await buildBookingPilotPlan(db, {
        businessContext: context, bookingIds: [...pilotBookingIds, 'rule-pilot-table-primary', 'rule-pilot-table-kitchen']
    });
    assert.equal(plan.readOnly, true);
    assert.deepEqual(plan.pilot.tableGroupIds, ['rule-pilot-table']);
    const pilotTablePlan = plan.entries.find(entry => entry.operation === 'banquet_tables' && entry.bookingId === 'rule-pilot-table-kitchen');
    assert.equal(pilotTablePlan.primaryBookingId, 'rule-pilot-table-primary');
    assert.equal(pilotTablePlan.pilot.includesBooking, true);
    const pilotPrintPlan = plan.entries.find(entry => entry.operation === 'pinata_print' && entry.bookingId === 'rule-pilot-table-primary');
    assert.equal(pilotPrintPlan.pilot.includesBooking, false);
    assert.equal(plan.entries.find(entry => entry.operation === 'pinata_print' && entry.bookingId === 'rule-manual-pinata').existing.id,
        manualTask.id);
    assert.deepEqual(await countState(), beforePlan);
    await run('15:15');
    const findPilotTasks = async () => (await readTasks()).filter(task => pilotBookingIds.includes(task.source_id));
    const [pilotTask] = await findPilotTasks();
    assert.equal(pilotTask.source_id, 'rule-pilot-in');
    assert.deepEqual((await findPilotTasks()).map(task => task.id), [pilotTask.id]);
    const pilotMissedTasks = (await readTasks()).filter(task =>
        ['rule-pilot-before-window', 'rule-pilot-missed-in-window'].includes(task.source_id)
    );
    assert.deepEqual(pilotMissedTasks.map(task => [task.source_id, task.archive_reason]), [
        ['rule-pilot-missed-in-window', 'booking_rule_missed']
    ]);
    const tablePilotTasks = (await readTasks()).filter(task => task.source_id.startsWith('rule-pilot-table-'));
    assert.deepEqual(tablePilotTasks.map(task => task.source_id), ['rule-pilot-table-primary']);
    assert.equal(tablePilotTasks[0].control_meta.bookingAction.objectId, 'rule-pilot-table');
    await booking('rule-pilot-pause', { mode: 'park' });
    await setPilot('paused');
    await run('15:35');
    assert.deepEqual((await findPilotTasks()).map(task => task.id), [pilotTask.id]);
    await setPilot('enabled');
    await run('16:05');
    const [afterPause] = await findPilotTasks();
    assert.equal(afterPause.id, pilotTask.id);
    assert.equal(afterPause.status, pilotTask.status);
    assert.equal(afterPause.owner_user_id, pilotTask.owner_user_id);
    assert.equal((await findPilotTasks()).length, 1);

    const rehearsalNow = Date.now();
    const rehearsalWindow = {
        startsAt: new Date(rehearsalNow - 60_000).toISOString(),
        endsAt: new Date(rehearsalNow + 60_000).toISOString()
    };
    const replayLegacy = async (id) => {
        const { rows: [source] } = await db.query('SELECT * FROM bookings WHERE id = $1', [id]);
        await processBookingAutomation({ ...source, _event: 'confirm' });
    };
    const assignmentCount = async () => (await db.query(
        "SELECT count(*)::int AS n FROM telegram_crm_delivery_outbox WHERE task_id = $1 AND event_kind = 'assignment'", [pilotTask.id]
    )).rows[0].n;
    assert.equal(await assignmentCount(), 1);
    const pilotTaskBeforeRollback = (await db.query('SELECT * FROM tasks WHERE id = $1', [pilotTask.id])).rows[0];
    const trackedMessagesBeforeRollback = groupDeliveries.filter(message => message === 'Замовити друк піньяти').length;
    await setPilot('enabled', rehearsalWindow);
    await replayLegacy('rule-pilot-table-kitchen');
    const tableDuringPilot = await db.query("SELECT id FROM tasks WHERE source_id IN ('rule-pilot-table-primary','rule-pilot-table-kitchen')");
    assert.deepEqual(tableDuringPilot.rows.map(task => task.id), [tablePilotTasks[0].id]);
    await setPilot('paused', rehearsalWindow);
    await replayLegacy('rule-pilot-pause');
    assert.equal((await db.query("SELECT id FROM tasks WHERE source_id = 'rule-pilot-pause'")).rows.length, 0);
    await replayLegacy('rule-table-overlap-example');
    assert.equal((await db.query("SELECT id FROM tasks WHERE source_id = 'rule-table-overlap-example'")).rows.length, 0);
    await replayLegacy('rule-pilot-table-outside');
    const outsideTask = await db.query("SELECT source_module, control_meta FROM tasks WHERE source_id = 'rule-pilot-table-outside'");
    assert.equal(outsideTask.rows.length, 1);
    assert.equal(outsideTask.rows[0].control_meta.automationProvenance.source, 'booking_automation');
    await setPilot('legacy', rehearsalWindow);
    await replayLegacy('rule-pilot-in');
    await replayLegacy('rule-pilot-in');
    assert.deepEqual((await db.query("SELECT * FROM tasks WHERE source_id = 'rule-pilot-in'")).rows, [pilotTaskBeforeRollback]);
    assert.equal(await assignmentCount(), 1);
    assert.equal(groupDeliveries.filter(message => message === 'Замовити друк піньяти').length, trackedMessagesBeforeRollback);
    await replayLegacy('rule-pilot-pause');
    await replayLegacy('rule-pilot-pause');
    const afterLegacy = await db.query("SELECT control_meta FROM tasks WHERE source_id = 'rule-pilot-pause'");
    assert.equal(afterLegacy.rows.length, 1);
    assert.equal(afterLegacy.rows[0].control_meta.automationProvenance.source, 'booking_automation');
    assert.equal(groupDeliveries.filter(message => message === 'Замовити друк піньяти').length, trackedMessagesBeforeRollback + 1);
    await replayLegacy('rule-table-overlap-example');
    const legacyTableTask = await db.query("SELECT control_meta FROM tasks WHERE source_id = 'rule-table-overlap-example'");
    assert.equal(legacyTableTask.rows.length, 1);
    assert.equal(legacyTableTask.rows[0].control_meta.bookingAction.operation, 'banquet_tables');

    const outsidePilotIds = ['rule-pilot-table-unscoped-check', 'rule-pilot-print-unscoped-check'];
    await booking(outsidePilotIds[0], { program: 'custom', category: 'banquet', tables: 2 });
    await booking(outsidePilotIds[1], { mode: 'park' });
    await db.query('DELETE FROM settings WHERE key = $1', [pilotKey]);
    await run('15:40');
    assert.equal((await readTasks()).some(task => outsidePilotIds.includes(task.source_id)), false);
    for (const id of outsidePilotIds) await replayLegacy(id);
    const afterMissingScope = await db.query('SELECT source_id, control_meta FROM tasks WHERE source_id = ANY($1::text[])', [outsidePilotIds]);
    assert.equal(afterMissingScope.rows.length, 2);
    assert.deepEqual(new Set(afterMissingScope.rows.map(task => task.source_id)), new Set(outsidePilotIds));
    assert.ok(afterMissingScope.rows.every(task => task.control_meta.automationProvenance.source === 'booking_automation'));
    await setPilot('legacy', rehearsalWindow);
    await db.query('UPDATE automation_rules SET is_active = false WHERE id = $1', [pilotLegacyTable.id]);

    const { processEventRules } = require('../../services/eventBus');
    const { buildMachineTaskControlMetaPatch } = require('../../services/taskAutomationPolicy');
    const preparationIds = ['rule-prep-fresh', 'rule-prep-existing', 'rule-prep-partial', 'rule-prep-cancelled', 'rule-prep-moved',
        'rule-prep-existing-pair'];
    for (const id of preparationIds) await booking(id, { time: '23:59', program: 'party', category: 'event' });
    await db.query('UPDATE bookings SET date = $1 WHERE id = ANY($2::text[])', [getKyivDateStr(), preparationIds]);
    let eventNumber = 0;
    async function preparationEvent(type, id) {
        const payload = {
            booking_id: id, business_context: context, status: 'confirmed', label: id, room: id,
            programName: 'Fixture program', time: '23:59', telegramChatId: '9100000022', bookingDate: getKyivDateStr()
        };
        const { rows: [event] } = await db.query(
            'INSERT INTO event_queue(event_type,payload,idempotency_key) VALUES ($1,$2,$3) RETURNING *',
            [type, JSON.stringify(payload), `preparation-fixture-${++eventNumber}`]
        );
        return processEventRules(event);
    }
    const prepRows = async id => (await db.query('SELECT * FROM tasks WHERE source_id = $1 ORDER BY id', [id])).rows;
    await db.query(`INSERT INTO rule_definitions(code,name,trigger_event,conditions,actions)
        VALUES ('fixture_independent_reminder_action','Independent T24 action','booking.t24',
        '{"label":"rule-prep-fresh"}','[{"type":"create_task","title":"Перевірити замовлення торта"}]')`);
    const reminderCalls = [];
    telegram.sendTelegramMessage = async (chat, message) => { reminderCalls.push({ chat, message }); return { ok: true }; };
    try {
        await preparationEvent('booking.created', preparationIds[0]);
        assert.deepEqual(await prepRows(preparationIds[0]), []);
        await preparationEvent('booking.t24', preparationIds[0]);
        assert.deepEqual((await prepRows(preparationIds[0])).map(task => task.title), ['Перевірити замовлення торта']);
        assert.equal(reminderCalls.length, 1);
        assert.equal(String(reminderCalls[0].chat), '9100000022');
        assert.match(reminderCalls[0].message, /Нагадування/);
    } finally {
        telegram.sendTelegramMessage = sendTelegramMessage;
    }
    async function oldPreparation(id, title, ruleCode) {
        const task = await createTask({
            title, source_type: 'booking', source_id: id, businessContext: context,
            created_by: 'rule_engine', owner_user_id: waiter.id, deadline: new Date(clock('16:45')).toISOString(),
            control_meta: buildMachineTaskControlMetaPatch('event_rule_engine', { ruleCode })
        }, { skipNotifications: true });
        assert.ok(task.id);
    }
    await oldPreparation(preparationIds[1], 'Підготовка до свята: rule-prep-existing', 'booking.t24');
    await oldPreparation(preparationIds[2], 'Перевірити реквізит', 'booking.created');
    await oldPreparation(preparationIds[5], 'Підготувати зал rule-prep-existing-pair', 'booking.created');
    await oldPreparation(preparationIds[5], 'Перевірити реквізит', 'booking.created');
    const oldCombined = await prepRows(preparationIds[1]);
    const [oldEquipment] = await prepRows(preparationIds[2]);
    const oldPair = await prepRows(preparationIds[5]);
    await db.query("UPDATE bookings SET room = 'Оновлена зала', program_name = 'Оновлена програма' WHERE id = $1", [preparationIds[0]]);
    await Promise.all([preparationEvent('booking.day_of', preparationIds[0]), preparationEvent('booking.day_of', preparationIds[0])]);
    await preparationEvent('booking.day_of', preparationIds[1]);
    await preparationEvent('booking.day_of', preparationIds[2]);
    await preparationEvent('booking.day_of', preparationIds[2]);
    await preparationEvent('booking.day_of', preparationIds[5]);
    const freshPreparation = (await prepRows(preparationIds[0])).filter(task => task.control_meta.bookingAction?.operation === 'day_of_preparation');
    assert.equal(freshPreparation.length, 1);
    assert.equal(freshPreparation[0].date, getKyivDateStr());
    assert.match(freshPreparation[0].title, /Оновлена зала/);
    assert.match(freshPreparation[0].description, /Оновлена програма/);
    assert.match(freshPreparation[0].description, /реквізит/iu);
    assert.match(freshPreparation[0].description, /звук/iu);
    await completeTask(freshPreparation[0].id, creator, { pool: db, businessContext: context });
    await preparationEvent('booking.day_of', preparationIds[0]);
    assert.equal((await prepRows(preparationIds[0])).length, 2);
    assert.deepEqual(await prepRows(preparationIds[1]), oldCombined);
    assert.deepEqual(await prepRows(preparationIds[5]), oldPair);
    const partialPreparation = await prepRows(preparationIds[2]);
    assert.equal(partialPreparation.length, 2);
    assert.deepEqual(partialPreparation[0], oldEquipment);
    assert.equal(partialPreparation[1].control_meta.bookingAction.operation, 'room_preparation');

    await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [preparationIds[3]]);
    await db.query("UPDATE bookings SET date = '2099-11-30' WHERE id = $1", [preparationIds[4]]);
    for (const id of preparationIds.slice(3, 5)) {
        await preparationEvent('booking.day_of', id);
        assert.deepEqual(await prepRows(id), []);
    }
    const movedPreparation = preparationIds[4];
    const today = getKyivDateStr();
    await db.query('UPDATE bookings SET date = $1 WHERE id = $2', [today, movedPreparation]);
    await db.query(`INSERT INTO booking_pipeline(booking_id,stage,metadata)
        VALUES ($1,'day_of_prep','{"bookingDate":"2020-01-01"}')`, [movedPreparation]);
    const { checkEventPipeline } = require('../../services/scheduler');
    await checkEventPipeline();
    await checkEventPipeline();
    const movedEvents = await db.query('SELECT * FROM event_queue WHERE idempotency_key = $1', [`dayof_${movedPreparation}_${today}`]);
    assert.equal(movedEvents.rows.length, 1);
    assert.equal(movedEvents.rows[0].payload.bookingDate, today);
    await processEventRules(movedEvents.rows[0]);
    assert.deepEqual((await prepRows(movedPreparation)).map(task => task.control_meta.bookingAction.operation), ['day_of_preparation']);

    await booking('91077', { time: '23:59', program: 'party', category: 'event' });
    await db.query("UPDATE bookings SET date = $1 WHERE id = '91077'", [today]);
    const afishaPrep = await createTask({
        title: '📋 Підготовка кімнати 91077: 91077', source_type: 'afisha', source_id: '91077', afisha_id: 91077,
        businessContext: context, date: today, created_by: creator.username
    }, { skipNotifications: true });
    const afishaBefore = (await db.query('SELECT * FROM tasks WHERE id=$1', [afishaPrep.id])).rows[0];
    await preparationEvent('booking.day_of', '91077');
    const distinctSources = await prepRows('91077');
    assert.deepEqual(distinctSources.map(task => task.source_type), ['afisha', 'booking']);
    assert.deepEqual(distinctSources[0], afishaBefore);

    const separateCategory = {
        name: 'Rule for another category', operation: 'banquet_tables', categories: ['another_category'],
        availableMinutesBefore: 120, dueMinutesBefore: 30, assignment: { mode: 'person', userId: creator.id }
    };
    const categoryDraft = await saveBookingTaskRule(db, {
        businessContext: context, expectedRevision: revision, input: separateCategory, actorUserId: creator.id
    });
    const categoryActive = await saveBookingTaskRule(db, {
        businessContext: context, expectedRevision: categoryDraft.revision, id: categoryDraft.rule.id,
        input: { ...separateCategory, state: 'enabled' }, actorUserId: creator.id
    });
    assert.equal(categoryActive.rule.state, 'enabled');
    await assert.rejects(saveBookingTaskRule(db, {
        businessContext: context, expectedRevision: categoryActive.revision, id: categoryDraft.rule.id,
        input: { ...separateCategory, categories: ['banquet'], state: 'enabled' }, actorUserId: creator.id
    }), { code: 'BOOKING_TASK_RULE_OVERLAP' });
});
