'use strict';

// «Відкрити період» (Г21): request → one private task per approver → first decision wins →
// a 24h grant for the requester only. Fake pg client; the real SQL runs in CI integration jobs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { settingsCache } = require('../services/cache');
const {
    SCHEDULE_UNLOCK_APPROVERS_KEY,
    SCHEDULE_UNLOCK_SOURCE_TYPE,
    ScheduleUnlockError,
    normalizeUnlockRange,
    resolveScheduleUnlockApprovers,
    saveScheduleUnlockApproverSettings,
    createScheduleUnlockRequest,
    decideScheduleUnlockRequest
} = require('../services/scheduleUnlockRequests');
const { loadActiveScheduleUnlockGrants, checkScheduleDayWritable, SCHEDULE_DAY_LOCKED } = require('../services/scheduleDayLock');

const TODAY = '2026-12-17';
const read = (...parts) => fs.readFileSync(path.join(__dirname, '..', ...parts), 'utf8');

function fakeDb({ candidates = [], approverSetting = null, request = null, askedTaskFor = [], grants = [] } = {}) {
    const calls = [];
    const state = { request, nextId: 41 };
    const db = {
        calls,
        state,
        async query(sql, params = []) {
            const text = String(sql).replace(/\s+/g, ' ').trim();
            calls.push({ text, params });
            if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(text)) return { rows: [] };
            if (/pg_advisory_xact_lock/.test(text)) return { rows: [] };
            if (/AS today$/.test(text)) return { rows: [{ today: TODAY }] };
            if (/FROM business_memberships bm/.test(text)) return { rows: candidates };
            if (/SELECT value FROM settings WHERE key = \$1/.test(text)) {
                if (params[0] === SCHEDULE_UNLOCK_APPROVERS_KEY && approverSetting) return { rows: [{ value: JSON.stringify(approverSetting) }] };
                return { rows: [] };
            }
            if (/INSERT INTO settings/.test(text)) return { rows: [] };
            if (/FROM schedule_unlock_requests WHERE requester_user_id = \$1 AND status = 'pending'/.test(text)) {
                return { rows: state.request?.status === 'pending' ? [state.request] : [] };
            }
            if (/INSERT INTO schedule_unlock_requests/.test(text)) {
                state.request = {
                    id: state.nextId++, status: 'pending', requester_user_id: params[1],
                    date_from: params[2], date_to: params[3], reason: params[4]
                };
                return { rows: [state.request] };
            }
            if (/FROM schedule_unlock_requests WHERE id = \$1 FOR UPDATE/.test(text)) {
                return { rows: state.request && state.request.id === Number(params[0]) ? [state.request] : [] };
            }
            if (/SELECT id FROM tasks WHERE source_type = \$1 AND source_id = \$2/.test(text)) {
                return { rows: askedTaskFor.includes(params[2]) ? [{ id: 900 + params[2] }] : [] };
            }
            if (/UPDATE schedule_unlock_requests/.test(text)) {
                state.request = {
                    ...state.request, status: params[1], decided_by_user_id: params[2],
                    expires_at: params[3] ? '2026-12-18T10:00:00.000Z' : null
                };
                return { rows: [state.request] };
            }
            if (/^UPDATE tasks SET status = 'done'/.test(text)) {
                return { rows: askedTaskFor.map(id => ({ id: 900 + id, status: 'done' })) };
            }
            if (/INSERT INTO task_action_history/.test(text)) return { rows: [{ id: 1, task_id: params[0], action_type: params[1] }] };
            if (/INSERT INTO hr_audit_log/.test(text)) return { rows: [] };
            if (/FROM schedule_unlock_requests WHERE requester_user_id = \$1 AND status = 'approved'/.test(text)) {
                return { rows: grants };
            }
            return { rows: [] };
        }
    };
    return db;
}

function resetApproverCache() {
    settingsCache.invalidate(SCHEDULE_UNLOCK_APPROVERS_KEY);
}

const requester = { id: 7, username: 'manager.test', name: 'ТЕСТ Менеджер' };
const candidates = [{ id: 11, name: 'ТЕСТ Наглядач 1' }, { id: 12, name: 'ТЕСТ Наглядач 2' }, { id: 7, name: 'ТЕСТ Менеджер' }];

test('the asked range is real past days, at most 31 of them, with a reason', () => {
    assert.deepEqual(normalizeUnlockRange({ dateFrom: '2026-12-10', reason: ' пізно внесли ' }, TODAY),
        { dateFrom: '2026-12-10', dateTo: '2026-12-10', reason: 'пізно внесли' });
    const code = input => { try { normalizeUnlockRange(input, TODAY); return null; } catch (error) { return error.code; } };
    assert.equal(code({ dateFrom: '2026-02-30', reason: 'x' }), 'SCHEDULE_UNLOCK_INVALID_RANGE');
    assert.equal(code({ dateFrom: '2026-12-10', dateTo: '2026-12-01', reason: 'x' }), 'SCHEDULE_UNLOCK_INVALID_RANGE');
    assert.equal(code({ dateFrom: '2026-10-01', dateTo: '2026-12-01', reason: 'x' }), 'SCHEDULE_UNLOCK_RANGE_TOO_LONG');
    assert.equal(code({ dateFrom: '2026-12-16', dateTo: TODAY, reason: 'x' }), 'SCHEDULE_UNLOCK_NOT_PAST');
    assert.equal(code({ dateFrom: '2026-12-10', reason: '   ' }), 'SCHEDULE_UNLOCK_REASON_REQUIRED');
});

test('approvers are the chosen supervisors, else every supervisor, never the requester', async () => {
    resetApproverCache();
    const all = await resolveScheduleUnlockApprovers(fakeDb({ candidates }), { excludeUserId: 7 });
    assert.deepEqual(all.map(approver => approver.id), [11, 12]);
    resetApproverCache();
    const chosen = await resolveScheduleUnlockApprovers(fakeDb({ candidates, approverSetting: { userIds: [12, 99] } }), { excludeUserId: 7 });
    assert.deepEqual(chosen.map(approver => approver.id), [12], 'a chosen person without the right is ignored');
    resetApproverCache();
    const stale = await resolveScheduleUnlockApprovers(fakeDb({ candidates, approverSetting: { userIds: [99] } }), { excludeUserId: 7 });
    assert.deepEqual(stale.map(approver => approver.id), [11, 12], 'nobody chosen still holds the right: ask all holders');
    resetApproverCache();
});

test('the approvers list accepts only holders of hr.schedule.supervise', async () => {
    resetApproverCache();
    await assert.rejects(saveScheduleUnlockApproverSettings(fakeDb({ candidates }), [11, 55], 'admin.test'),
        error => error instanceof ScheduleUnlockError && error.code === 'SCHEDULE_UNLOCK_APPROVER_NOT_SUPERVISOR');
    const saved = await saveScheduleUnlockApproverSettings(fakeDb({ candidates }), [12, 11, 12], 'admin.test');
    assert.deepEqual(saved.userIds, [11, 12]);
    resetApproverCache();
});

test('a request makes one private task per approver, without notifications, and is audited', async () => {
    resetApproverCache();
    const db = fakeDb({ candidates });
    const tasks = [];
    const result = await createScheduleUnlockRequest(db, {
        user: requester, dateFrom: '2026-12-10', dateTo: '2026-12-11', reason: 'забули внести підміну',
        createTask: async (data, options) => { tasks.push({ data, options }); return { id: tasks.length }; }
    });
    assert.equal(result.existing, false);
    assert.equal(result.request.status, 'pending');
    assert.deepEqual(tasks.map(task => task.data.owner_user_id), [11, 12]);
    for (const task of tasks) {
        assert.equal(task.data.visibility, 'private');
        assert.equal(task.data.source_type, SCHEDULE_UNLOCK_SOURCE_TYPE);
        assert.equal(task.data.source_id, `${result.request.id}:${task.data.owner_user_id}`);
        assert.equal(task.data.control_meta.scheduleUnlock.requestId, result.request.id);
        assert.equal(task.options.skipNotifications, true, 'no push');
        assert.equal(task.options.pool, db, 'inside the request transaction');
    }
    const audit = db.calls.find(call => /INSERT INTO hr_audit_log/.test(call.text));
    assert.equal(audit.params[0], 'schedule_unlock_requested');
    assert.equal(db.calls.at(-1).text, 'COMMIT');
    resetApproverCache();
});

test('a repeated request returns the pending one; no approvers is a clear refusal', async () => {
    resetApproverCache();
    const pending = { id: 5, status: 'pending', requester_user_id: 7, date_from: '2026-12-10', date_to: '2026-12-10', reason: 'x' };
    let created = 0;
    const repeat = await createScheduleUnlockRequest(fakeDb({ candidates, request: pending }), {
        user: requester, dateFrom: '2026-12-10', reason: 'ще раз', createTask: async () => { created += 1; }
    });
    assert.equal(repeat.existing, true);
    assert.equal(repeat.request.id, 5);
    assert.equal(created, 0);
    resetApproverCache();
    const lonely = fakeDb({ candidates: [{ id: 7, name: 'ТЕСТ Менеджер' }] });
    await assert.rejects(createScheduleUnlockRequest(lonely, { user: requester, dateFrom: '2026-12-10', reason: 'x', createTask: async () => {} }),
        error => error.code === 'SCHEDULE_UNLOCK_NO_APPROVERS' && error.status === 409);
    assert.equal(lonely.calls.at(-1).text, 'ROLLBACK');
    resetApproverCache();
});

test('the first decision wins, only an asked approver decides, and approval lasts 24 hours', async () => {
    const pending = () => ({ id: 5, status: 'pending', requester_user_id: 7, date_from: '2026-12-10', date_to: '2026-12-10', reason: 'x' });
    const stranger = fakeDb({ request: pending(), askedTaskFor: [11, 12] });
    await assert.rejects(decideScheduleUnlockRequest(stranger, { user: { id: 13 }, requestId: 5, decision: 'approve' }),
        error => error.code === 'SCHEDULE_UNLOCK_NOT_APPROVER' && error.status === 403);

    const db = fakeDb({ request: pending(), askedTaskFor: [11, 12] });
    const { request } = await decideScheduleUnlockRequest(db, { user: { id: 11, username: 'sup.test' }, requestId: 5, decision: 'approve' });
    assert.equal(request.status, 'approved');
    assert.ok(request.expiresAt);
    const update = db.calls.find(call => /UPDATE schedule_unlock_requests/.test(call.text));
    assert.match(update.text, /make_interval\(hours => \$5::int\)/);
    assert.equal(update.params[4], 24);
    const closed = db.calls.find(call => /^UPDATE tasks SET status = 'done'/.test(call.text));
    assert.deepEqual(closed.params, [SCHEDULE_UNLOCK_SOURCE_TYPE, '5:%'], 'every approver task of this request closes');
    assert.equal(db.calls.filter(call => /INSERT INTO task_action_history/.test(call.text)).length, 2);
    assert.equal(db.calls.find(call => /INSERT INTO hr_audit_log/.test(call.text)).params[0], 'schedule_unlock_approved');

    await assert.rejects(decideScheduleUnlockRequest(db, { user: { id: 12 }, requestId: 5, decision: 'reject' }),
        error => error.code === 'SCHEDULE_UNLOCK_ALREADY_DECIDED' && error.status === 409 && error.details.request.status === 'approved');
});

test('a grant opens past days for the requester only, until it expires', async () => {
    const grants = [{ id: 5, date_from: '2026-12-10', date_to: '2026-12-11', expires_at: '2026-12-18T10:00:00Z' }];
    const db = fakeDb({ grants });
    assert.deepEqual(await loadActiveScheduleUnlockGrants(db, { id: 7 }), grants);
    const grantQuery = db.calls.find(call => /FROM schedule_unlock_requests/.test(call.text));
    assert.match(grantQuery.text, /requester_user_id = \$1 AND status = 'approved' AND expires_at > NOW\(\)/);
    assert.deepEqual(grantQuery.params, [7]);
    assert.deepEqual(await loadActiveScheduleUnlockGrants(fakeDb({ grants }), null), [], 'no user, no grant');

    assert.equal(await checkScheduleDayWritable(fakeDb({ grants }), { date: '2026-12-10', user: { id: 7 }, lockPayroll: false }), null);
    const outside = await checkScheduleDayWritable(fakeDb({ grants }), { date: '2026-12-09', user: { id: 7 }, lockPayroll: false });
    assert.equal(outside.code, SCHEDULE_DAY_LOCKED);
});

test('routes: asking needs schedule edit, deciding needs supervise; migration is additive', () => {
    const routes = read('routes', 'schedule-unlock.js');
    assert.match(routes, /router\.post\('\/requests', createWriteRateLimiter\('schedule-unlock-request'\), requireAction\('hr\.schedule\.manage'\)/);
    assert.match(routes, /router\.post\('\/requests\/:id\/decision', requireAction\('hr\.schedule\.supervise'\)/);
    assert.match(read('server.js'), /app\.use\('\/api\/schedule-unlock', require\('\.\/routes\/schedule-unlock'\)\)/);
    const migration = read('db', 'migrations', '471_schedule_unlock_requests.sql');
    assert.match(migration, /^-- MIGRATION_KIND: schema/m);
    assert.match(migration, /^-- SAFETY: /m);
    assert.match(migration, /^-- ROLLBACK: /m);
    assert.match(migration, /CREATE TABLE IF NOT EXISTS schedule_unlock_requests/);
    assert.doesNotMatch(migration, /\b(DROP|DELETE|TRUNCATE|UPDATE)\b/);
});
