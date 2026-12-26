'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { listRepairs, parseRepairZone, holdReason } = require('../services/repairs');
const { pushTaskCategoryFilter, isRepairTask, normalizeTaskCategory } = require('../services/taskTaxonomy');
const { normalizeTaskPayload } = require('../services/taskContract');

const zones = [{ id: 3, name: 'Кухня', people: [] }];
const zoneDb = { query: async () => ({ rows: zones }) };

test('repairs from every source share one category filter', () => {
    const params = ['before'];
    const conditions = [];
    pushTaskCategoryFilter(conditions, params, 'repair');
    assert.deepEqual(params, ['before'], 'the repair filter needs no parameter');
    assert.match(conditions[0], /'repair'.*'checklist_repair'/);
    pushTaskCategoryFilter(conditions, params, 'admin');
    assert.equal(params[1], 'admin');
    assert.match(conditions[1], /\$2/);
    assert.match(conditions[2], /^NOT /, 'an old checklist fault is not listed twice');
    assert.equal(normalizeTaskCategory('repair'), 'repair');
});

test('an old checklist fault is presented as a repair without touching its row', () => {
    const row = { id: 1, title: 'Лампа', category: 'admin', subcategory: null, source_type: 'checklist_repair', status: 'todo' };
    assert.equal(isRepairTask(row), true);
    assert.equal(normalizeTaskPayload(row).category, 'repair');
    assert.equal(row.category, 'admin');
    assert.equal(normalizeTaskPayload({ ...row, source_type: 'manual' }).category, 'admin');
});

test('held repairs keep their state and reason apart from the open list', async () => {
    const replies = [
        [{ id: 1, title: 'Кран', status: 'todo', open_days: 4, source_type: 'chat', repair_zone_name: 'Кухня', is_overdue: true, held: false, total: 1, overdue_total: 1 }],
        [
            { id: 2, title: 'Двері', status: 'cancelled', open_days: 2, source_type: 'manual', held: true, held_until: null, hold_reason: 'Купуємо нові', total: 2 },
            { id: 3, title: 'Стіл', status: 'todo', open_days: 1, source_type: 'checklist_repair', held: true, held_until: 'later', hold_reason: null, total: 2 }
        ]
    ];
    const seen = [];
    const result = await listRepairs({ query: async (sql, params) => { seen.push({ sql, params }); return { rows: replies.shift() }; } },
        params => { params.push('scope'); return 'AND t.owner = $1'; });
    assert.ok(seen.every(call => call.sql.includes('AND t.owner = $1') && call.params[0] === 'scope'));
    assert.deepEqual(result.summary, { open: 1, overdue: 1, held: 2, oldestDays: 4 });
    assert.equal(result.open[0].origin, 'chat');
    assert.deepEqual(result.held.map(row => [row.state, row.until, row.reason, row.origin]),
        [['cancelled', null, 'Купуємо нові', 'manual'], ['postponed', 'later', null, 'checklist']]);
});

test('a repair zone is optional, checked, and cleared for other categories', async () => {
    const scope = { category: 'repair', businessContext: 'event_genix' };
    assert.equal(await parseRepairZone(zoneDb, {}, scope), undefined);
    assert.equal(await parseRepairZone(zoneDb, { repairZoneId: '' }, scope), null);
    assert.equal(await parseRepairZone(zoneDb, { repairZoneId: 3 }, { ...scope, category: 'admin' }), null);
    assert.equal(await parseRepairZone(zoneDb, { repairZoneId: '3' }, scope), 3);
    await assert.rejects(parseRepairZone(zoneDb, { repairZoneId: 9 }, scope), { code: 'REPAIR_ZONE_INVALID', statusCode: 400 });
    assert.equal(holdReason('   '), null);
});
