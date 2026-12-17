'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
    ShiftTemplateError,
    normalizeTemplateTime,
    normalizeTemplateWeekdays,
    normalizeShiftTemplatePayload,
    loadActiveShiftTemplatesByProfession,
    listProfessionShiftTemplates,
    createProfessionShiftTemplate,
    updateProfessionShiftTemplate
} = require('../services/professionShiftTemplates');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function fakeDb(handler) {
    const calls = [];
    return {
        calls,
        async query(sql, params = []) {
            calls.push({ sql, params });
            return handler(sql, params, calls.length);
        }
    };
}

const row = (overrides = {}) => ({
    id: 7, profession_key: 'waiter', name: 'Вечірня', start_time: '15:30:00', end_time: '20:00:00',
    weekdays: [1, 2, 3, 4, 5, 6, 7], sort_order: 100, is_active: true, ...overrides
});

test('Г13: template times and weekdays normalize to HH:MM and sorted ISO days', () => {
    assert.equal(normalizeTemplateTime('9:05'), '09:05');
    assert.equal(normalizeTemplateTime('15:30:00'), '15:30');
    assert.equal(normalizeTemplateTime('24:00'), null);
    assert.equal(normalizeTemplateTime('noon'), null);
    assert.deepEqual(normalizeTemplateWeekdays([7, 1, 1, 0, 8, '3']), [1, 3, 7]);
    assert.deepEqual(normalizeTemplateWeekdays('6,7'), [6, 7]);
});

test('Г13: payload validation rejects empty names, equal times and no days', () => {
    assert.throws(() => normalizeShiftTemplatePayload({ name: ' ', start: '10:00', end: '18:00' }), ShiftTemplateError);
    assert.throws(() => normalizeShiftTemplatePayload({ name: 'A', start: '10:00', end: '10:00' }), /відрізнятися/);
    assert.throws(() => normalizeShiftTemplatePayload({ name: 'A', start: '10:00', end: '18:00', weekdays: [] }), /день тижня/);
    const data = normalizeShiftTemplatePayload({ name: '  Вечірня   зміна ', start: '15:30', end: '20:00' });
    assert.equal(data.name, 'Вечірня зміна');
    assert.deepEqual(data.weekdays, [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(data.isActive, true);
    // Partial update keeps the current values.
    const current = { name: 'Вечірня', start: '15:30', end: '20:00', weekdays: [6, 7], sortOrder: 5, isActive: true };
    assert.deepEqual(normalizeShiftTemplatePayload({ isActive: false }, current),
        { name: 'Вечірня', start: '15:30', end: '20:00', weekdays: [6, 7], sortOrder: 5, isActive: false,
            payMode: 'hourly', payShare: null });
});

test('Г13: active templates are grouped by profession and filtered by key', async () => {
    const db = fakeDb(() => ({ rows: [row(), row({ id: 8, profession_key: 'wardrobe', weekdays: [6, 7] })] }));
    const byProfession = await loadActiveShiftTemplatesByProfession(db, ['waiter', 'wardrobe', 'waiter', '']);
    assert.deepEqual(db.calls[0].params, [['waiter', 'wardrobe']]);
    assert.match(db.calls[0].sql, /profession_key = ANY/);
    assert.deepEqual(Object.keys(byProfession).sort(), ['waiter', 'wardrobe']);
    assert.deepEqual(byProfession.waiter[0], {
        id: 7, professionKey: 'waiter', name: 'Вечірня', start: '15:30', end: '20:00',
        weekdays: [1, 2, 3, 4, 5, 6, 7], sortOrder: 100, isActive: true, payMode: 'hourly', payShare: null
    });
    assert.deepEqual(await loadActiveShiftTemplatesByProfession(fakeDb(() => { throw new Error('no query'); }), []), {});
});

test('Г13: wardrobe and waiter get the built-in «Вечірня» until the profession has any saved row', async () => {
    const evening = professionKey => ({
        id: null, professionKey, name: 'Вечірня', start: '15:30', end: '20:00',
        weekdays: [1, 2, 3, 4, 5, 6, 7], sortOrder: 10, isActive: true,
        payMode: 'fixed_share', payShare: 0.5, isDefault: true
    });
    const empty = await loadActiveShiftTemplatesByProfession(fakeDb(() => ({ rows: [] })));
    assert.deepEqual(empty, { wardrobe: [evening('wardrobe')], waiter: [evening('waiter')] });
    // A switched-off row still replaces the default; an active row of another profession does not.
    const saved = await loadActiveShiftTemplatesByProfession(fakeDb(() => ({ rows: [
        row({ is_active: false }), row({ id: 9, profession_key: 'animator', name: 'Ранкова' })
    ] })));
    assert.deepEqual(Object.keys(saved).sort(), ['animator', 'wardrobe']);
    assert.deepEqual(saved.wardrobe, [evening('wardrobe')]);
    assert.deepEqual(await loadActiveShiftTemplatesByProfession(fakeDb(() => ({ rows: [] })), ['animator']), {});

    assert.deepEqual(await listProfessionShiftTemplates(fakeDb(() => ({ rows: [] })), 'waiter', { includeInactive: true }),
        [evening('waiter')]);
    assert.deepEqual(await listProfessionShiftTemplates(fakeDb(() => ({ rows: [] })), 'waiter'), [evening('waiter')]);
    const onlyInactive = fakeDb((sql, params, call) => ({ rows: call === 1 ? [] : [{ '?column?': 1 }] }));
    assert.deepEqual(await listProfessionShiftTemplates(onlyInactive, 'waiter'), []);
    assert.deepEqual(await listProfessionShiftTemplates(fakeDb(() => ({ rows: [] })), 'animator'), []);
});

test('Г13: create checks the profession, the limit and maps duplicates to 409', async () => {
    const missing = fakeDb(() => ({ rows: [] }));
    await assert.rejects(createProfessionShiftTemplate(missing, 'waiter', { name: 'A', start: '10:00', end: '12:00' }),
        err => err instanceof ShiftTemplateError && err.statusCode === 404);

    const full = fakeDb((sql) => (/COUNT/.test(sql) ? { rows: [{ total: 12 }] } : { rows: [{ '?column?': 1 }] }));
    await assert.rejects(createProfessionShiftTemplate(full, 'waiter', { name: 'A', start: '10:00', end: '12:00' }), /до 12/);

    const duplicate = fakeDb((sql) => {
        if (/INSERT/.test(sql)) throw Object.assign(new Error('dup'), { code: '23505' });
        if (/COUNT/.test(sql)) return { rows: [{ total: 1 }] };
        return { rows: [{ '?column?': 1 }] };
    });
    await assert.rejects(createProfessionShiftTemplate(duplicate, 'waiter', { name: 'Вечірня', start: '15:30', end: '20:00' }),
        err => err.statusCode === 409);

    const ok = fakeDb((sql) => {
        if (/INSERT/.test(sql)) return { rows: [row({ id: 9, name: 'Ранкова', start_time: '09:00', end_time: '13:00', weekdays: [6, 7] })] };
        if (/COUNT/.test(sql)) return { rows: [{ total: 1 }] };
        return { rows: [{ '?column?': 1 }] };
    });
    const created = await createProfessionShiftTemplate(ok, 'waiter', { name: 'Ранкова', start: '9:00', end: '13:00', weekdays: [7, 6] }, 'tester');
    const insert = ok.calls.find(call => /INSERT/.test(call.sql));
    assert.deepEqual(insert.params, ['waiter', 'Ранкова', '09:00', '13:00', [6, 7], 100, true, 'hourly', null, 'tester']);
    assert.equal(created.id, 9);
});

test('Г13: update deactivates a template of the same profession only', async () => {
    const db = fakeDb((sql, params) => {
        if (/^\s*SELECT/.test(sql)) return { rows: params[1] === 'waiter' ? [row()] : [] };
        return { rows: [row({ is_active: false })] };
    });
    const updated = await updateProfessionShiftTemplate(db, 'waiter', 7, { isActive: false }, 'tester');
    assert.equal(updated.isActive, false);
    assert.equal(db.calls[1].params[5], false);
    await assert.rejects(updateProfessionShiftTemplate(db, 'wardrobe', 7, { isActive: false }), err => err.statusCode === 404);
    await assert.rejects(updateProfessionShiftTemplate(db, 'waiter', 'x', {}), err => err.statusCode === 404);
});

test('Г13: migration 473 is schema-only with governance headers and writes no rows', () => {
    const sql = read('db/migrations/473_profession_shift_templates.sql');
    assert.match(sql, /MIGRATION_KIND: schema/);
    assert.match(sql, /SAFETY:/);
    assert.match(sql, /ROLLBACK:/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS profession_shift_templates/);
    assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_profession_shift_templates_active/);
    const body = sql.replace(/^--.*$/gm, '');
    assert.doesNotMatch(body, /\b(INSERT|UPDATE|DROP|DELETE|TRUNCATE)\b/i);
});

test('Г13: routes, schedule payload and UI are wired', () => {
    const hrRoutes = read('routes/hr.js');
    assert.match(hrRoutes, /router\.post\('\/professions\/:professionKey\/shift-templates', requireHrManage/);
    assert.match(hrRoutes, /router\.put\('\/professions\/:professionKey\/shift-templates\/:templateId', requireHrManage/);
    const staffRoutes = read('routes/staff.js');
    assert.match(staffRoutes, /shiftTemplates/);
    const page = read('js/staff-page.js');
    assert.match(page, /function scheduleShiftTemplatesForCell\(/);
    assert.match(page, /Кастомна зміна/);
    assert.match(page, /function openScheduleTemplateMenu\(/);
    const hrHtml = read('hr.html');
    assert.match(hrHtml, /data-profession-workspace-tab="shifts"/);
    assert.match(hrHtml, /data-profession-workspace-panel="shifts"/);
    const hrPage = read('js/hr-page.js');
    assert.match(hrPage, /'shifts'/);
    assert.match(hrPage, /function loadProfessionShiftTemplates\(/);
});
