'use strict';

// Print memory of the auto catalogs against real PostgreSQL. Spec: docs/specs/auto-catalogs-print.md
// Used by tests/integration/catalog-print-postgres.integration.test.js. Every change is undone at the end.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { confirmPrint, describeCatalog, describeShelf, prepareSheets, setHidden, syncCatalog } = require('../../services/catalogPrint');
const { updateTaskStatus } = require('../../services/taskEngine');
const { buildTaskCabinetBucketPage } = require('../../services/taskCabinetProjection');

const TYPE = 'programs';
const PLACE = 'Рецепція';
const DAY = '2099-12-07';
const NEXT_DAY = '2099-12-08';
const MINUTE = 60 * 1000;
const at = (time, date = DAY) => Date.parse(`${date}T${time}:00+02:00`);

async function runCatalogPrintScenario(db) {
    const suffix = randomBytes(4).toString('hex');
    const query = async (sql, params) => (await db.query(sql, params)).rows;
    const staffIds = [];
    async function person(label, profession) {
        const [user] = await query(
            "INSERT INTO users(username, password_hash, name, role) VALUES ($1, 'test-only', $2, 'admin') RETURNING id, username, name, role",
            [`print_${label}_${suffix}`, `Друк ${label} ${suffix}`]
        );
        const [staff] = await query("INSERT INTO staff(name, department, position) VALUES ($1, 'admin', 'QA') RETURNING id", [user.name]);
        staffIds.push(staff.id);
        await query('INSERT INTO employee_profiles(user_id, staff_id, full_name) VALUES ($1, $2, $3)', [user.id, staff.id, user.name]);
        for (const date of [DAY, NEXT_DAY]) {
            await query(`INSERT INTO staff_schedule(staff_id, date, shift_start, shift_end, status, profession_key)
                         VALUES ($1, $2, '09:00', '21:00', 'working', $3)`, [staff.id, date, profession]);
        }
        return user;
    }
    const admin = await person('admin', 'admin');
    const manager = await person('manager', 'manager');
    const people = [admin.id, manager.id];
    const view = now => describeCatalog(TYPE, { now });
    const tasks = () => query(
        `SELECT *, deadline AT TIME ZONE 'UTC' AS deadline_at FROM tasks
         WHERE source_type = 'catalog_print' AND source_id = $1 AND COALESCE(owner_user_id, 0) = ANY($2::int[]) ORDER BY id`, [TYPE, people]
    );
    const myDay = async (user, time, date) => (await buildTaskCabinetBucketPage({
        pool: db, user, bucket: 'today', excludeControlFromPlanning: true, now: new Date(at(time, date)),
        businessScope: { mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'] }
    })).tasks.map(row => row.id);
    const pages = sheets => sheets.map(sheet => sheet.no);
    const ids = sheets => sheets.map(sheet => sheet.sheetId);
    let original;
    const rename = name => query('UPDATE products SET name = $2 WHERE id = $1', [original.id, name]);

    try {
        // Never printed: nothing is asked for, even when data change.
        const first = await view(at('12:00'));
        assert.equal(first.print.status, 'never');
        await syncCatalog(TYPE, { now: at('12:00') });
        assert.equal((await tasks()).length, 0);

        const priced = first.sheets.find(sheet => sheet.kind !== 'cover');
        const item = priced.blocks[0].items[0];
        [original] = await query('SELECT id, name FROM products WHERE id = $1', [item.id]);
        assert.ok(original, 'a program from the catalog is a product');

        // A prepared file is not a printed one.
        const file = await prepareSheets(TYPE, pages(first.sheets), { user: admin, now: at('12:05') });
        assert.ok(file.every(sheet => sheet.version === file[0].version && sheet.priceDate === DAY));
        assert.equal((await view(at('12:06'))).print.status, 'never');
        assert.deepEqual(ids(await prepareSheets(TYPE, pages(first.sheets), { user: admin, now: at('12:07') })), ids(file), 'the same pages keep their version');
        await assert.rejects(confirmPrint(TYPE, { places: [PLACE], sheetIds: ids(file).slice(1) }, { user: admin, now: at('12:10') }),
            error => error.status === 409 && error.pages.length === 1);
        await assert.rejects(confirmPrint(TYPE, { places: ['Кафе'], sheetIds: ids(file) }, { user: admin }), { status: 400 });
        await confirmPrint(TYPE, { places: [PLACE], sheetIds: ids(file) }, { user: admin, now: at('12:10') });
        const printed = await view(at('12:11'));
        assert.equal(printed.print.status, 'current');
        assert.equal(printed.print.places[0].confirmedBy, admin.name);
        assert.ok(printed.sheets.every(sheet => sheet.version === file[0].version));
        assert.equal((await describeShelf({ now: at('12:11') })).find(entry => entry.id === TYPE).status, 'current');

        // Several edits become one task after half an hour of quiet.
        await rename(`${original.name} А`);
        const stale = await view(at('13:00'));
        assert.deepEqual([stale.print.status, stale.print.print], ['stale', [priced.no]]);
        assert.match(stale.print.changes[0].changes[0].text, / А/);
        await syncCatalog(TYPE, { now: at('13:00') });
        await rename(`${original.name} Б`);
        await syncCatalog(TYPE, { now: at('13:25') });
        await syncCatalog(TYPE, { now: at('13:40') });
        assert.equal((await tasks()).length, 0, 'the second edit starts the quiet time again');
        await syncCatalog(TYPE, { now: at('13:56') });
        await syncCatalog(TYPE, { now: at('14:06') });
        let [task, ...more] = await tasks();
        assert.equal(more.length, 0);
        assert.match(task.title, new RegExp(`^Передрукувати сторінку ${priced.no}:`));
        assert.match(task.description, / Б/);
        assert.equal(task.owner_user_id, admin.id);
        assert.equal(task.deadline_at.toISOString(), new Date(at('20:00')).toISOString());

        assert.equal((await view(at('14:07'))).task.owner, admin.name);
        // The page "My Day" hides automatic tasks, but this one is work for its owner.
        assert.deepEqual(await myDay(admin, '14:10'), [task.id]);
        assert.deepEqual(await myDay(manager, '14:10'), []);

        // The old text comes back before printing: the task leaves by itself.
        await rename(original.name);
        await syncCatalog(TYPE, { now: at('14:30') });
        [task] = await tasks();
        assert.equal(task.status, 'cancelled');
        assert.equal((await view(at('14:31'))).print.status, 'current');

        // One more edit, a file prepared too early, then the real print.
        await rename(`${original.name} В`);
        await syncCatalog(TYPE, { now: at('15:00') });
        await syncCatalog(TYPE, { now: at('15:31') });
        const early = await prepareSheets(TYPE, [priced.no], { user: admin, now: at('15:32') });
        assert.ok(early[0].version > file[0].version);
        await rename(`${original.name} Г`);
        await assert.rejects(confirmPrint(TYPE, { places: [PLACE], sheetIds: ids(early) }, { user: admin, now: at('15:40') }), { status: 409 });
        assert.equal((await tasks()).length, 2);

        // Nobody confirmed until closing: the next day it is the manager's task, once.
        await syncCatalog(TYPE, { now: at('21:00') });
        assert.equal((await tasks())[1].owner_user_id, admin.id, 'nothing moves at night');
        await syncCatalog(TYPE, { now: at('10:30', NEXT_DAY) });
        await syncCatalog(TYPE, { now: at('10:40', NEXT_DAY) });
        task = (await tasks())[1];
        assert.equal(task.owner_user_id, manager.id);
        assert.equal(task.date, NEXT_DAY);
        assert.equal(task.deadline_at.toISOString(), new Date(at('20:00', NEXT_DAY)).toISOString());
        assert.match(task.description, / Г/);

        // Closed by hand without the confirmation: not at once, but it comes back.
        await updateTaskStatus(task.id, 'done', 'test');
        await query("UPDATE tasks SET updated_at = $2::timestamptz AT TIME ZONE current_setting('TimeZone') WHERE id = $1",
            [task.id, new Date(at('11:00', NEXT_DAY))]);
        await syncCatalog(TYPE, { now: at('12:00', NEXT_DAY) });
        assert.equal((await tasks()).length, 2);
        await query("UPDATE tasks SET updated_at = $2::timestamptz AT TIME ZONE current_setting('TimeZone') WHERE id = $1",
            [task.id, new Date(at('11:00', NEXT_DAY) - 24 * 60 * MINUTE)]);
        await syncCatalog(TYPE, { now: at('12:10', NEXT_DAY) });
        assert.equal((await tasks()).length, 3);

        // The confirmation closes the task in the name of the person who printed.
        const right = await prepareSheets(TYPE, [priced.no], { user: manager, now: at('12:20', NEXT_DAY) });
        await confirmPrint(TYPE, { places: [PLACE], sheetIds: ids(right) }, { user: manager, now: at('12:30', NEXT_DAY) });
        const closed = (await tasks())[2];
        assert.equal(closed.status, 'done');
        const done = await view(at('12:31', NEXT_DAY));
        assert.deepEqual([done.print.status, done.task], ['current', null]);

        // A position the park hides leaves the paper, and the list survives a repeated save.
        assert.deepEqual(await setHidden(TYPE, [item.id, item.id], {}), [item.id]);
        const without = await view(at('12:40', NEXT_DAY));
        assert.ok(!without.sheets.some(sheet => sheet.blocks.some(block => block.items.some(entry => entry.id === item.id))));
        assert.equal(without.print.status, 'stale');
        await assert.rejects(setHidden(TYPE, [5], {}), { status: 400 });
        await assert.rejects(describeCatalog('other'), { status: 404 });
    } finally {
        if (original) await rename(original.name);
        const owned = (await query("SELECT id FROM tasks WHERE source_type = 'catalog_print' AND source_id = $1", [TYPE])).map(row => row.id);
        await query('DELETE FROM catalog_print_state WHERE catalog_type = $1', [TYPE]);
        await query('DELETE FROM catalog_print_folders WHERE catalog_type = $1', [TYPE]);
        await query('DELETE FROM catalog_print_sheets WHERE catalog_type = $1', [TYPE]);
        await query("UPDATE tasks SET status = 'cancelled' WHERE id = ANY($1::int[]) AND status NOT IN ('done', 'cancelled')", [owned]);
        await query('DELETE FROM staff_schedule WHERE staff_id = ANY($1::int[])', [staffIds]);
        await query('UPDATE users SET is_active = false WHERE id = ANY($1::int[])', [people]);
    }
}

module.exports = { runCatalogPrintScenario };
