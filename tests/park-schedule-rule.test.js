'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { PARK_SCHEDULE_RESPONSIBILITIES } = require('../services/parkScheduleResponsibilities');
const { DEFAULT_PARK_SCHEDULE_RULE, DEFAULT_PARK_SCHEDULE_GROUPS, normalizeRuleInput, ownerScopes, loadParkScheduleRule,
    ensureDefaultParkScheduleRule } = require('../services/parkScheduleRule');
const { classifyMigration } = require('../scripts/production-block-policy');
const { parkScheduleDeadlineWindows, scheduleTaskDue } = require('../services/parkScheduleDeadlineTasks');

const migration = fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations', '472_park_schedule_rule.sql'), 'utf8');
const rule = (patch = {}) => ({ ...DEFAULT_PARK_SCHEDULE_RULE, ...patch,
    groups: patch.groups || DEFAULT_PARK_SCHEDULE_RULE.groups.map(group => ({ ...group })) });
const withGroup = (key, patch) => rule({
    groups: DEFAULT_PARK_SCHEDULE_RULE.groups.map(group => (group.key === key ? { ...group, ...patch } : { ...group }))
});

test('Г15: the 1–15 task is created on the 21st and is due on the last day of that month', () => {
    assert.deepEqual(parkScheduleDeadlineWindows('2026-12-20'), []);
    assert.deepEqual(parkScheduleDeadlineWindows('2026-12-21'), [{ from: '2027-01-01', through: '2027-01-15', due: '2026-12-31' }]);
    assert.deepEqual(parkScheduleDeadlineWindows('2026-12-31'), [{ from: '2027-01-01', through: '2027-01-15', due: '2026-12-31' }]);
    assert.deepEqual(parkScheduleDeadlineWindows('2027-02-28'), [{ from: '2027-03-01', through: '2027-03-15', due: '2027-02-28' }]);
    assert.deepEqual(parkScheduleDeadlineWindows('2028-02-29'), [{ from: '2028-03-01', through: '2028-03-15', due: '2028-02-29' }]);
    // The year rolls over for the January period.
    assert.equal(scheduleTaskDue('2027-01-01'), '2026-12-31');
    assert.equal(scheduleTaskDue('2027-03-01'), '2027-02-28');
});

test('Г15: the 16–end task is created on the 4th and is due on the 15th', () => {
    assert.deepEqual(parkScheduleDeadlineWindows('2027-01-03'), []);
    assert.deepEqual(parkScheduleDeadlineWindows('2027-01-04'), [{ from: '2027-01-16', through: '2027-01-31', due: '2027-01-15' }]);
    assert.deepEqual(parkScheduleDeadlineWindows('2027-02-15'), [{ from: '2027-02-16', through: '2027-02-28', due: '2027-02-15' }]);
    assert.deepEqual(parkScheduleDeadlineWindows('2027-01-16'), []);
    assert.equal(scheduleTaskDue('2027-01-16'), '2027-01-15');
});

test('Г15: stored creation and deadline days drive the windows; a disabled rule creates nothing', () => {
    const custom = rule({ firstHalf: { createDay: 18, dueDay: 25 }, secondHalf: { createDay: 2, dueDay: 7 }, dueTime: '18:00' });
    assert.deepEqual(parkScheduleDeadlineWindows('2027-03-17', custom), []);
    assert.deepEqual(parkScheduleDeadlineWindows('2027-03-18', custom), [{ from: '2027-04-01', through: '2027-04-15', due: '2027-03-25' }]);
    assert.deepEqual(parkScheduleDeadlineWindows('2027-03-26', custom), []);
    assert.deepEqual(parkScheduleDeadlineWindows('2027-03-02', custom), [{ from: '2027-03-16', through: '2027-03-31', due: '2027-03-07' }]);
    assert.equal(scheduleTaskDue('2027-04-01', custom), '2027-03-25');
    assert.equal(scheduleTaskDue('2027-04-16', custom), '2027-04-07');
    // A deadline day past the month end falls on the last day.
    const late = rule({ firstHalf: { createDay: 25, dueDay: 31 } });
    assert.deepEqual(parkScheduleDeadlineWindows('2027-02-25', late), [{ from: '2027-03-01', through: '2027-03-15', due: '2027-02-28' }]);
    assert.deepEqual(parkScheduleDeadlineWindows('2026-12-21', rule({ enabled: false })), []);
});

test('Г15: optional and disabled groups never count towards completion', () => {
    const defaults = ownerScopes(DEFAULT_PARK_SCHEDULE_RULE);
    assert.deepEqual(defaults.get('admin').optionalLabels, []);
    assert.ok(defaults.get('admin').professions.includes('waiter'));
    assert.equal(defaults.get('admin').receptionPosition, 'середня каса');

    const optionalWaiters = ownerScopes(withGroup('waiters', { required: false })).get('admin');
    assert.equal(optionalWaiters.professions.includes('waiter'), false);
    assert.deepEqual(optionalWaiters.optionalLabels, ['офіціанти']);
    assert.match(optionalWaiters.label, /офіціанти/);

    const noCash = ownerScopes(withGroup('middle_cash', { enabled: false })).get('admin');
    assert.equal(noCash.receptionPosition, null);
    assert.doesNotMatch(noCash.label, /середня каса/);

    const noChef = ownerScopes(withGroup('kitchen', { enabled: false }));
    assert.equal(noChef.has('head_chef'), false, 'an owner without enabled groups gets no task');

    const moved = ownerScopes(withGroup('bar', { ownerProfession: 'senior_manager' }));
    assert.ok(moved.get('senior_manager').professions.includes('barista'));
    assert.equal(moved.get('admin').professions.includes('barista'), false);
});

test('Г15: the default groups match the responsibility map they replace', () => {
    const scopes = ownerScopes(DEFAULT_PARK_SCHEDULE_RULE);
    assert.deepEqual([...scopes.keys()].sort(), Object.keys(PARK_SCHEDULE_RESPONSIBILITIES).sort());
    for (const [owner, responsibility] of Object.entries(PARK_SCHEDULE_RESPONSIBILITIES)) {
        assert.deepEqual([...scopes.get(owner).professions].sort(), [...responsibility.professions].sort(), owner);
        assert.equal(scopes.get(owner).receptionPosition, responsibility.receptionPosition || null, owner);
    }
});

test('Г15: without a stored rule the code default is read and nothing is written', async () => {
    const queries = [];
    const db = { async query(sql, params) { queries.push({ sql, params }); return { rows: [], rowCount: 0 }; } };
    const loaded = await loadParkScheduleRule(db, 'event_genix');
    assert.equal(loaded.updatedAt, null);
    assert.equal(loaded.firstHalf.createDay, 21);
    assert.equal(loaded.secondHalf.createDay, 4);
    assert.deepEqual(loaded.groups.map(group => group.key), DEFAULT_PARK_SCHEDULE_GROUPS.map(group => group.key));
    assert.ok(loaded.groups.every(group => group.required && group.enabled));
    assert.equal(queries.length, 1);
    assert.doesNotMatch(queries[0].sql, /INSERT|UPDATE|DELETE/i);
    assert.equal(await loadParkScheduleRule(db, 'other_business'), null);
});

test('Г15: the first save stores the default rule once with ON CONFLICT DO NOTHING', async () => {
    const queries = [];
    let ruleInserted = false;
    const db = { async query(sql, params) {
        queries.push({ sql, params });
        if (/INSERT INTO park_schedule_task_rule\s/.test(sql)) {
            const rowCount = ruleInserted ? 0 : 1;
            ruleInserted = true;
            return { rows: [], rowCount };
        }
        return { rows: [], rowCount: DEFAULT_PARK_SCHEDULE_GROUPS.length };
    } };
    assert.equal(await ensureDefaultParkScheduleRule(db, 'event_genix'), true);
    assert.equal(await ensureDefaultParkScheduleRule(db, 'event_genix'), false);
    assert.equal(await ensureDefaultParkScheduleRule(db, 'other_business'), false);
    assert.equal(queries.length, 3);
    assert.ok(queries.every(query => /ON CONFLICT \([^)]*\) DO NOTHING/.test(query.sql)));
    const groups = JSON.parse(queries[1].params[1]);
    assert.deepEqual(groups.map(group => [group.group_key, group.owner_profession, group.professions, group.reception_position]),
        DEFAULT_PARK_SCHEDULE_GROUPS.map(group => [group.key, group.ownerProfession, [...group.professions], group.receptionPosition]));
    assert.deepEqual(queries[0].params, ['event_genix', true, 21, null, 4, 15, '23:59']);
});

test('Г15: migration is schema-only and keeps optional groups out of the deadline evidence', () => {
    assert.match(migration, /^-- MIGRATION_KIND: schema/m);
    assert.match(migration, /^-- SAFETY: /m);
    assert.match(migration, /^-- ROLLBACK: /m);
    assert.doesNotMatch(migration, /^\s*(DROP|DELETE FROM|TRUNCATE|UPDATE)\b/im);
    assert.doesNotMatch(migration.replace(/--.*$/gm, ''), /\b(INSERT\s+INTO|DELETE\s+FROM|MERGE\s+INTO)\b/i);
    const classified = classifyMigration('db/migrations/472_park_schedule_rule.sql', migration);
    assert.equal(classified.kind, 'schema');
    assert.equal(classified.red, false);
    assert.match(migration, /CREATE OR REPLACE FUNCTION park_schedule_filled/);
    assert.match(migration, /g\.enabled AND g\.required/);
    assert.match(migration, /ON park_schedule_task_rule_groups\s+FOR EACH STATEMENT EXECUTE FUNCTION seal_park_schedule_deadlines/);
    assert.match(migration, /first_half_create_day smallint NOT NULL DEFAULT 21/);
    assert.match(migration, /second_half_create_day smallint NOT NULL DEFAULT 4/);
    assert.match(migration, /second_half_due_day smallint NOT NULL DEFAULT 15/);
});

test('Г15: rule input is validated and only known groups can change', () => {
    const current = { groups: DEFAULT_PARK_SCHEDULE_RULE.groups };
    const input = {
        enabled: true, firstHalf: { createDay: 21, dueDay: '' }, secondHalf: { createDay: 4, dueDay: 15 }, dueTime: '23:59',
        groups: DEFAULT_PARK_SCHEDULE_RULE.groups.map(group => ({ key: group.key, ownerProfession: group.ownerProfession,
            required: group.key !== 'waiters', enabled: true }))
    };
    const normalized = normalizeRuleInput(input, current);
    assert.equal(normalized.firstHalf.dueDay, null);
    assert.equal(normalized.groups.find(group => group.key === 'waiters').required, false);
    const bad = patch => assert.throws(() => normalizeRuleInput({ ...input, ...patch }, current), { code: 'PARK_SCHEDULE_RULE_INVALID' });
    bad({ firstHalf: { createDay: 29, dueDay: null } });
    bad({ firstHalf: { createDay: 21, dueDay: 20 } });
    bad({ secondHalf: { createDay: 10, dueDay: 5 } });
    bad({ secondHalf: { createDay: 4, dueDay: 16 } });
    bad({ dueTime: '24:00' });
    bad({ groups: input.groups.slice(1) });
    bad({ groups: [...input.groups.slice(1), { ...input.groups[0], key: 'unknown' }] });
    bad({ groups: input.groups.map((group, index) => (index ? group : { ...group, ownerProfession: 'director' })) });
});

test('Г15: the rule is edited only with the schedule supervise right, without a new permission or page', () => {
    const routes = fs.readFileSync(path.join(__dirname, '..', 'routes', 'tasks.js'), 'utf8');
    const guard = routes.slice(routes.indexOf('function requireParkScheduleRuleEditor'), routes.indexOf('async function parkScheduleRulePayload'));
    assert.match(guard, /canUseAction\(req\.user, 'hr\.schedule\.supervise'\)/);
    assert.ok(routes.indexOf("router.get('/park-schedule/rule'") < routes.indexOf("router.get('/:id'"));
    assert.ok(routes.indexOf("router.put('/park-schedule/rule'") < routes.indexOf("router.get('/:id'"));
    const page = fs.readFileSync(path.join(__dirname, '..', 'js', 'tasks-page.js'), 'utf8');
    assert.match(page, /window\.canUseAction\('hr\.schedule\.supervise'\)/);
});
