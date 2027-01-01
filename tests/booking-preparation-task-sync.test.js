'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { bookingActionHint } = require('../services/bookingTaskOccurrence');
const { syncBookingPreparationTasks } = require('../services/bookingPreparationTaskSync');

function fixture(programId, operation, template, daysBefore) {
    const updates = [];
    const history = [];
    const withdrawnMarks = [];
    const previous = {
        id: 'B-1', business_context: 'event_genix', program_id: programId, date: '2099-02-20',
        time: '11:00', status: 'confirmed', duration: 60
    };
    const task = {
        id: 1, source_id: previous.id, status: 'todo', date: '2099-02-15', days_before: daysBefore,
        title: template.replace('{date}', previous.date),
        rule_actions: [{ type: 'create_task', title: template }],
        trigger_condition: { product_ids: [programId] },
        control_meta: { bookingAction: { operation } }
    };
    const client = {
        async query(sql, params) {
            if (/pg_advisory_xact_lock/.test(sql)) return { rows: [] };
            if (/SELECT t\.\*, r\.actions/.test(sql)) {
                assert.match(sql, /t\.archived_at IS NULL/);
                assert.match(sql, /t\.created_by_user_id IS NULL/);
                assert.deepEqual(params, [previous.business_context, previous.id]);
                return { rows: [task] };
            }
            if (/FROM graduation_quotes/.test(sql)) return { rows: [] };
            if (/UPDATE tasks/.test(sql)) updates.push(params);
            else if (/UPDATE kitchen_ready_marks/.test(sql)) withdrawnMarks.push(...params);
            else if (/INSERT INTO task_action_history/.test(sql)) history.push(params);
            else throw new Error('Unexpected SQL ' + sql);
            return { rows: [{}] };
        }
    };
    return {
        updates, history, task, withdrawnMarks,
        sync: patch => syncBookingPreparationTasks(client, { ...previous, ...patch }, {
            previous, businessContext: previous.business_context, actor: { id: 5 }
        })
    };
}

test('rescheduling preserves preparation lead times, changes generated titles and records the move', async () => {
    for (const [program, operation, title, daysBefore, target] of [
        ['pinata', 'pinata_print', 'Замовити друк піньяти на {date}', 3, '2099-02-26'],
        ['mk_tshirt', 'tshirt_sizes', 'Уточнити розміри футболок на {date}', 5, '2099-02-24'],
        ['mk_tshirt', 'tshirt_order', 'Замовити 3 футболок на {date}', 5, '2099-02-24']
    ]) {
        assert.equal(bookingActionHint(title), operation);
        const { updates, history, sync } = fixture(program, operation, title, daysBefore);
        await sync({ date: '2099-03-01' });
        assert.deepEqual(updates, [[1, target, title.replace('{date}', '2099-03-01')]]);
        assert.equal(history.length, 1);
        assert.equal(history[0][2], 5);
    }
});

test('withdrawal cancels open preparation tasks without affecting unrelated automation', async () => {
    for (const status of ['preliminary', 'cancelled']) {
        const { updates, history, withdrawnMarks, sync } = fixture('pinata', 'pinata_print', 'Друк піньяти', 3);
        await sync({ status });
        assert.deepEqual(withdrawnMarks, status === 'cancelled' ? ['B-1'] : [], 'only a cancelled event loses «Готово» of the kitchen');
        assert.equal(history.length, 1);
        assert.equal(updates[0][1], status === 'cancelled' ? 'booking_rule_cancelled' : 'booking_rule_no_longer_applies');
    }
    const unrelated = fixture('mk_tshirt', null, 'Other task', 1);
    await unrelated.sync({ status: 'cancelled' });
    assert.deepEqual(unrelated.updates, []);
});
