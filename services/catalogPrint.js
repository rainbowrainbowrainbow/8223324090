'use strict';

// Print memory of the auto catalogs: which version of every page lies in which folder, who
// confirmed it and what has to be printed again. Opening or printing a file is not a proof;
// only the confirmation button changes a folder.
const crypto = require('node:crypto');
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { DUTY_PROFESSIONS } = require('../config/shiftTaskOwners');
const { AUTO_CATALOGS, buildAutoCatalog, isAutoCatalogType, loadAbsentIds } = require('./autoCatalog');
const {
    changeText, planCatalog, sheetSignature, statusText, taskDescription, taskTitle
} = require('./catalogSheets');
const { bookingWorkingHoursForDate, timeToMinutes } = require('./booking');
const { kyivWallTimeToUtc } = require('./kyivWallTime');
const { pickShiftTaskOwner, shiftOwnerFields, workdayMoments } = require('./shiftTaskOwner');
const { buildMachineTaskControlMetaPatch, isTerminalOrArchived, taskOutcomeOwnerChangeSql } = require('./taskAutomationPolicy');

const log = createLogger('CatalogPrint');
const BUSINESS_CONTEXT = 'event_genix';
const ACTOR = 'catalog_print';
const PLACES = Object.freeze({
    programs: ['Рецепція'], pinata: ['Рецепція'], costumes: ['Рецепція'],
    cakes: ['Рецепція', 'Кафе'], menu: ['Рецепція', 'Кафе']
});
const MINUTE = 60 * 1000;
// Several edits in a row become one task: wait for quiet, but not longer than two hours.
const QUIET_MS = 30 * MINUTE;
const LONGEST_WAIT_MS = 120 * MINUTE;
// A task that somebody closed without confirming the print comes back the next day, not at once.
const REOPEN_AFTER_MS = 20 * 60 * MINUTE;
const TASKS_FROM_MINUTE = 10 * 60;
const TIME_TO_PRINT_MINUTES = 60;
const HIDDEN_LIMIT = 500;

class CatalogPrintError extends Error {
    constructor(message, { status = 400, code = 'catalog_print_invalid', pages } = {}) {
        super(message);
        Object.assign(this, { status, code, pages });
    }
}

const kyivParts = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'short' });
function kyivNow(now) {
    const [date, time] = kyivParts.format(now).split(' ');
    return { date, minutes: timeToMinutes(time) };
}

function assertType(type) {
    if (!isAutoCatalogType(type)) throw new CatalogPrintError('Такого каталогу немає', { status: 404, code: 'catalog_not_found' });
}

async function inTransaction(type, work) {
    const client = await pool.connect();
    const afterCommit = [];
    let result;
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`catalog_print:${type}`]);
        result = await work(client, afterCommit);
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    for (const run of afterCommit) await run();
    return result;
}

async function readMemory(db, type) {
    const { rows: [state] } = await db.query('SELECT * FROM catalog_print_state WHERE catalog_type = $1', [type]);
    const { rows: folderRows } = await db.query(
        `SELECT f.place, f.confirmed_at, COALESCE(NULLIF(u.name, ''), u.username) AS confirmed_by,
                s.id, s.page_no, s.version, s.content, s.price_date::text AS price_date
         FROM catalog_print_folders f
         JOIN catalog_print_sheets s ON s.id = f.sheet_id
         LEFT JOIN users u ON u.id = f.confirmed_by
         WHERE f.catalog_type = $1`, [type]
    );
    const { rows: newest } = await db.query(
        `SELECT DISTINCT ON (page_no) id, page_no, version, content, price_date::text AS price_date
         FROM catalog_print_sheets WHERE catalog_type = $1
         ORDER BY page_no, version DESC`, [type]
    );
    const folders = Object.fromEntries(PLACES[type].map(place => [place, folderRows
        .filter(row => row.place === place)
        .map(row => ({ no: row.page_no, signature: sheetSignature(row.content), content: row.content, confirmedAt: row.confirmed_at }))]));
    return { state: state || {}, folderRows, folders, newest };
}

/** The stored sheet that is word for word the planned one: first from a folder, then the latest prepared file. */
function storedSheet(memory, sheet) {
    const signature = sheetSignature(sheet);
    return [...memory.folderRows, ...memory.newest]
        .find(row => row.page_no === sheet.no && sheetSignature(row.content) === signature) || null;
}

async function readCatalog(db, type, memory, now) {
    const catalog = await buildAutoCatalog(db, type);
    const hidden = new Set(memory.state.hidden_ids || []);
    const groups = catalog.groups
        .map(group => ({ ...group, items: group.items.filter(item => !hidden.has(item.id)) }))
        .filter(group => group.items.length);
    const absentIds = (await loadAbsentIds(db, type)).filter(id => !hidden.has(id));
    const known = memory.state.missing_since || {};
    const absentSince = Object.fromEntries(absentIds.map(id => [id, known[id] || new Date(now).toISOString()]));
    const plan = groups.length ? planCatalog({ ...catalog, groups, absentIds }, memory.folders, { absentSince, now }) : null;
    return { catalog, absentSince, plan };
}

function describePlan(type, memory, plan) {
    if (!plan) return { sheets: [], print: { status: 'empty', statusText: 'Немає позицій для друку', print: [], remove: [], changes: [], places: [] } };
    return {
        sheets: plan.sheets.map(sheet => {
            const stored = storedSheet(memory, sheet);
            return { ...sheet, ...(stored && { sheetId: Number(stored.id), version: stored.version, priceDate: stored.price_date }) };
        }),
        print: {
            status: plan.status,
            statusText: statusText(plan),
            print: plan.print,
            remove: plan.remove,
            changes: plan.changes.map(entry => ({ no: entry.no, title: entry.title,
                changes: entry.changes.map(change => ({ ...change, text: changeText(change) })) })),
            places: plan.places.map(entry => {
                const rows = memory.folderRows.filter(row => row.place === entry.place);
                const last = rows.sort((a, b) => b.confirmed_at - a.confirmed_at)[0];
                return { ...entry, confirmedAt: last?.confirmed_at || null, confirmedBy: last?.confirmed_by || null };
            })
        }
    };
}

async function openTask(db, memory) {
    if (!memory.state.task_id) return null;
    const { rows: [task] } = await db.query(
        'SELECT t.*, u.name AS owner_name FROM tasks t LEFT JOIN users u ON u.id = t.owner_user_id WHERE t.id = $1', [memory.state.task_id]
    );
    return task || null;
}

function taskView(task) {
    return task && !isTerminalOrArchived(task)
        ? { id: task.id, title: task.title, owner: task.owner_name || task.owner || null, deadline: task.deadline }
        : null;
}

async function describeCatalog(type, { db = pool, now = Date.now() } = {}) {
    assertType(type);
    const memory = await readMemory(db, type);
    const { catalog, plan } = await readCatalog(db, type, memory, now);
    return { catalog, hiddenIds: memory.state.hidden_ids || [], ...describePlan(type, memory, plan),
        task: taskView(await openTask(db, memory)) };
}

async function describeShelf({ db = pool, now = Date.now() } = {}) {
    const shelf = [];
    for (const type of Object.keys(AUTO_CATALOGS)) {
        const { catalog, sheets, print, task } = await describeCatalog(type, { db, now });
        shelf.push({ id: type, title: catalog.title, subtitle: catalog.subtitle, pages: sheets.length, task,
            status: print.status, statusText: print.statusText,
            places: print.places.map(({ place, never, confirmedAt }) => ({ place, never, confirmedAt })) });
    }
    return shelf;
}

async function setHidden(type, ids, { db = pool } = {}) {
    assertType(type);
    if (!Array.isArray(ids) || ids.length > HIDDEN_LIMIT || ids.some(id => typeof id !== 'string' || !id || id.length > 100)) {
        throw new CatalogPrintError('Некоректний список позицій');
    }
    const hidden = [...new Set(ids)];
    await db.query(
        `INSERT INTO catalog_print_state (catalog_type, hidden_ids) VALUES ($1, $2::jsonb)
         ON CONFLICT (catalog_type) DO UPDATE SET hidden_ids = EXCLUDED.hidden_ids`, [type, JSON.stringify(hidden)]
    );
    return hidden;
}

/** Fixes the requested pages as numbered versions, so the file and the later confirmation mean the same sheets. */
async function prepareSheets(type, pages, { user, now = Date.now() } = {}) {
    assertType(type);
    if (!Array.isArray(pages) || !pages.length || pages.some(no => typeof no !== 'string')) {
        throw new CatalogPrintError('Оберіть сторінки для друку');
    }
    return inTransaction(type, async client => {
        const memory = await readMemory(client, type);
        const { plan } = await readCatalog(client, type, memory, now);
        const wanted = new Set(pages);
        const sheets = (plan?.sheets || []).filter(sheet => wanted.has(sheet.no));
        if (sheets.length !== wanted.size) {
            throw new CatalogPrintError('Каталог щойно змінився. Оновіть його і спробуйте ще раз', { status: 409, code: 'catalog_changed' });
        }
        const version = Math.max(0, ...memory.newest.map(row => row.version)) + 1;
        const priceDate = kyivNow(now).date;
        const prepared = [];
        for (const sheet of sheets) {
            let stored = storedSheet(memory, sheet);
            if (!stored) {
                const { rows } = await client.query(
                    `INSERT INTO catalog_print_sheets (catalog_type, page_no, version, content, price_date, prepared_by)
                     VALUES ($1, $2, $3, $4::jsonb, $5::date, $6)
                     RETURNING id, version, price_date::text AS price_date`,
                    [type, sheet.no, version, JSON.stringify(sheet), priceDate, user?.id || null]
                );
                [stored] = rows;
            }
            prepared.push({ ...sheet, sheetId: Number(stored.id), version: stored.version, priceDate: stored.price_date });
        }
        return prepared;
    });
}

/** A person says that the sheets are printed and lie in these folders. */
async function confirmPrint(type, { places, sheetIds }, { user, now = Date.now() } = {}) {
    assertType(type);
    const chosen = [...new Set(Array.isArray(places) ? places : [])];
    if (!chosen.length || chosen.some(place => !PLACES[type].includes(place))) {
        throw new CatalogPrintError('Оберіть папку, куди вклали сторінки');
    }
    const ids = new Set((Array.isArray(sheetIds) ? sheetIds : []).map(Number));
    await inTransaction(type, async client => {
        const memory = await readMemory(client, type);
        const { plan } = await readCatalog(client, type, memory, now);
        if (!plan) throw new CatalogPrintError('У каталозі немає позицій для друку', { status: 409, code: 'catalog_changed' });
        for (const place of chosen) {
            const { print, remove } = plan.places.find(entry => entry.place === place);
            const stored = print.map(no => storedSheet(memory, plan.sheets.find(sheet => sheet.no === no)));
            const missing = print.filter((no, index) => !stored[index] || !ids.has(Number(stored[index].id)));
            if (missing.length) {
                throw new CatalogPrintError(
                    `Поки ви друкували, дані змінилися. Надрукуйте ще раз: стор. ${missing.join(', ')}. Решта сторінок підходить`,
                    { status: 409, code: 'catalog_changed', pages: missing }
                );
            }
            for (const sheet of stored) {
                await client.query(
                    `INSERT INTO catalog_print_folders (catalog_type, place, page_no, sheet_id, confirmed_by)
                     VALUES ($1, $2, $3, $4, $5)
                     ON CONFLICT (catalog_type, place, page_no) DO UPDATE
                     SET sheet_id = EXCLUDED.sheet_id, confirmed_by = EXCLUDED.confirmed_by, confirmed_at = NOW()`,
                    [type, place, sheet.page_no, sheet.id, user?.id || null]
                );
            }
            if (remove.length) {
                await client.query(
                    'DELETE FROM catalog_print_folders WHERE catalog_type = $1 AND place = $2 AND page_no = ANY($3::text[])',
                    [type, place, remove]
                );
            }
        }
    });
    // The folder is already right, so a task that could not be closed must not undo the confirmation.
    await syncCatalog(type, { now, closedBy: user }).catch(error => log.error(`Task of ${type} was not refreshed: ${error.message}`));
}

function planHash(plan) {
    if (plan.status === 'current') return null;
    const sheets = plan.sheets.filter(sheet => plan.print.includes(sheet.no)).map(sheet => [sheet.no, sheetSignature(sheet)]);
    const places = plan.places.filter(entry => !entry.never).map(entry => [entry.place, entry.print, entry.remove]);
    return crypto.createHash('sha256').update(JSON.stringify([plan.status, sheets, places])).digest('hex');
}

async function saveState(client, type, changes) {
    const columns = Object.keys(changes);
    const values = columns.map(column => (column === 'missing_since' ? JSON.stringify(changes[column]) : changes[column]));
    await client.query(
        `INSERT INTO catalog_print_state (catalog_type, ${columns.join(', ')})
         VALUES ($1, ${columns.map((_, index) => `$${index + 2}`).join(', ')})
         ON CONFLICT (catalog_type) DO UPDATE SET ${columns.map(column => `${column} = EXCLUDED.${column}`).join(', ')}`,
        [type, ...values]
    );
}

async function closeTask(task, status, closedBy) {
    const { updateTaskStatus } = require('./taskEngine');
    try {
        await updateTaskStatus(task.id, status, closedBy?.username || ACTOR, { actor: closedBy || undefined, sourceSurface: ACTOR });
    } catch (error) {
        log.warn(`Print task #${task.id} was not closed: ${error.message}`);
    }
}

/** Tasks appear only while somebody can still print today. Outside these hours the job waits for the morning. */
function printDeadline(now) {
    const { date, minutes } = kyivNow(now);
    const closing = timeToMinutes(bookingWorkingHoursForDate(date).end);
    return minutes >= TASKS_FROM_MINUTE && minutes <= closing - TIME_TO_PRINT_MINUTES
        // Text, not a Date: the column has no zone and the driver would write a Date in the server's local time.
        ? { date, deadline: kyivWallTimeToUtc(date, closing).toISOString() }
        : null;
}

async function findOwner(client, { date, now, professions }) {
    const picked = await pickShiftTaskOwner(client, {
        transaction: true, businessContext: BUSINESS_CONTEXT, now, at: workdayMoments(date, now), professions
    });
    return { owner: picked.owner, marker: {
        operation: 'catalog_print', automaticOwnerId: picked.owner?.id || null, reason: picked.reason, professionKey: picked.professionKey
    } };
}

async function createPrintTask(client, type, text, { date, deadline, now }, afterCommit) {
    const { createTask } = require('./taskEngine');
    const { owner, marker } = await findOwner(client, { date, now, professions: DUTY_PROFESSIONS });
    return createTask({
        ...text, date, deadline, category: 'admin', source_type: 'catalog_print', source_id: type, source_module: 'catalogs',
        owner_role: 'admin', created_by: 'system', businessContext: BUSINESS_CONTEXT, ...shiftOwnerFields(owner),
        control_meta: { ...buildMachineTaskControlMetaPatch('catalog_print', { ruleId: type, ruleCode: 'catalog_print' }), shiftAssignment: marker }
    }, { pool: client, afterCommit });
}

/** Nobody confirmed the print before closing time, so the next day it belongs to the manager on shift. */
async function handToManager(client, task, { date, deadline, now }, afterCommit) {
    const { owner, marker } = await findOwner(client, { date, now, professions: ['manager'] });
    if (!owner) return;
    const ownerChanged = task.owner_user_id !== owner.id;
    const { rows: [updated] } = await client.query(
        `UPDATE tasks SET date = $2, deadline = $3::timestamptz AT TIME ZONE 'UTC', owner_user_id = $4, owner = $5, assigned_to = $5,
                ${taskOutcomeOwnerChangeSql('$4')},
                control_meta = COALESCE(control_meta, '{}'::jsonb) || $6::jsonb,
                updated_at = NOW(), version = COALESCE(version, 1) + 1
         WHERE id = $1 RETURNING *`,
        [task.id, date, deadline, owner.id, owner.label, JSON.stringify({ shiftAssignment: marker, catalogPrint: { handedToManager: true } })]
    );
    if (!ownerChanged) return;
    const { logTaskAction } = require('./taskEngine');
    await logTaskAction(task.id, 'owner_changed', String(task.owner_user_id || ''), String(owner.id), ACTOR, { pool: client });
    afterCommit.push(() => {
        const { emitTaskAssignedToOwner } = require('./taskNotifications');
        emitTaskAssignedToOwner(updated, { username: ACTOR }, { assignmentEvent: 'reassigned', source: ACTOR });
    });
}

const time = value => (value ? new Date(value).getTime() : 0);
// Task times are stored as UTC without a zone; the driver reads them through the session zone, so SQL converts them.
async function taskTimes(client, task) {
    const { rows: [times] } = await client.query(
        `SELECT created_at::timestamptz AS created, updated_at::timestamptz AS updated, deadline AT TIME ZONE 'UTC' AS deadline
         FROM tasks WHERE id = $1`, [task.id]
    );
    return { created: time(times.created), updated: time(times.updated), deadline: time(times.deadline) };
}

/** Keeps exactly one task that says what to print. Runs by schedule and right after a confirmation. */
async function syncCatalog(type, { now = Date.now(), closedBy = null } = {}) {
    return inTransaction(type, async (client, afterCommit) => {
        const memory = await readMemory(client, type);
        // A catalog that the park never printed asks for nothing.
        if (!memory.folderRows.length) return;
        const { plan, absentSince } = await readCatalog(client, type, memory, now);
        if (!plan) return;
        const { state } = memory;
        const task = await openTask(client, memory);
        const open = task && !isTerminalOrArchived(task);
        const times = task && await taskTimes(client, task);
        const hash = planHash(plan);

        if (!hash) {
            await saveState(client, type, { missing_since: absentSince, pending_hash: null, task_hash: null, first_changed_at: null, changed_at: null });
            if (open) {
                const confirmed = Math.max(...memory.folderRows.map(row => time(row.confirmed_at))) > times.created;
                afterCommit.push(() => closeTask(task, confirmed ? 'done' : 'cancelled', closedBy));
            }
            return;
        }

        const fresh = hash !== state.pending_hash;
        const changedAt = fresh ? now : time(state.changed_at);
        const firstChangedAt = time(state.first_changed_at) || now;
        const changes = { missing_since: absentSince, pending_hash: hash, changed_at: new Date(changedAt), first_changed_at: new Date(firstChangedAt) };
        // Somebody has just replaced a part of the pages: the rest is described at once.
        const settled = Boolean(closedBy) || now - changedAt >= QUIET_MS || now - firstChangedAt >= LONGEST_WAIT_MS;
        const text = () => ({ title: taskTitle(AUTO_CATALOGS[type].title, plan), description: taskDescription(plan) });
        const today = printDeadline(now);

        if (open) {
            if (settled && hash !== state.task_hash) {
                const { title, description } = text();
                await client.query(
                    `UPDATE tasks SET title = $2, description = $3, updated_at = NOW(), version = COALESCE(version, 1) + 1 WHERE id = $1`,
                    [task.id, title, description]
                );
                Object.assign(changes, { task_hash: hash, first_changed_at: null });
            }
            if (today && times.deadline && times.deadline < now && !task.control_meta?.catalogPrint?.handedToManager) {
                await handToManager(client, task, { ...today, now }, afterCommit);
            }
        } else if (settled && today && !(task && hash === state.task_hash && now - times.updated < REOPEN_AFTER_MS)) {
            const created = await createPrintTask(client, type, text(), { ...today, now }, afterCommit);
            Object.assign(changes, { task_id: created.id, task_hash: hash, first_changed_at: null });
        }
        await saveState(client, type, changes);
    });
}

async function checkCatalogPrints({ now = Date.now() } = {}) {
    let failed = 0;
    for (const type of Object.keys(AUTO_CATALOGS)) {
        try {
            await syncCatalog(type, { now });
        } catch (error) {
            failed += 1;
            log.error(`Print check of ${type} failed: ${error.message}`);
        }
    }
    if (failed) throw new Error(`checkCatalogPrints failed for ${failed} catalog(s)`);
}

module.exports = {
    CatalogPrintError, checkCatalogPrints, confirmPrint, describeCatalog, describeShelf,
    prepareSheets, setHidden, syncCatalog
};
