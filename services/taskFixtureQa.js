'use strict';

const { createHash } = require('node:crypto');
const { getPermissions } = require('../config/roles');
const { isQaLeaseCandidate } = require('./qaCreatorLease');

const SOURCE = 'task_fixture_qa';
const TYPE = 'qa_task';
const CONTEXT = 'event_genix';
const RUN_ID = /^taskqa-[a-f0-9]{16}$/;
const DAY = /^20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const TTL_MINUTES = 15;
const ACCEPTANCE_SCENARIO = 'profile-kpi-acceptance';
const ARCHIVE_REASON = 'trusted_qa_task_fixture_closed';
const kyivDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' });

function requireCondition(condition, message) {
    if (!condition) {
        const error = new Error(message);
        error.code = 'TASK_FIXTURE_QA_GUARD_FAILED';
        throw error;
    }
}

function validDay(value) {
    if (typeof value !== 'string' || !DAY.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function validAccount(id) {
    return Number.isSafeInteger(id) && id > 0 && id <= 2147483647;
}

function describePlan(raw, { now = new Date(), creating = false } = {}) {
    const { runId, releaseSha, accountId, olderDay, newerDay, scenario, peerAccountId } = raw || {};
    const acceptance = scenario === ACCEPTANCE_SCENARIO;
    const plan = { runId, releaseSha, accountId, olderDay, newerDay,
        ...(acceptance ? { scenario, peerAccountId } : {}) };
    requireCondition(raw && Object.keys(raw).length === Object.keys(plan).length
        && Object.keys(raw).every(key => Object.hasOwn(plan, key))
        && typeof runId === 'string' && RUN_ID.test(runId)
        && typeof releaseSha === 'string' && /^[a-f0-9]{40}$/.test(releaseSha)
        && validAccount(accountId)
        && (!acceptance || (validAccount(peerAccountId) && peerAccountId !== accountId))
        && validDay(olderDay) && validDay(newerDay) && olderDay < newerDay,
    'An exact QA run, release, account and two valid Kyiv dates are required');

    const [year, month] = newerDay.split('-').map(Number);
    const previousMonth = new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
    requireCondition(olderDay.startsWith(previousMonth + '-'), 'QA dates must be in adjacent months');
    if (creating) {
        const nowDay = kyivDay.format(now);
        const earliest = new Date(now.valueOf() - 92 * 86400000).toISOString().slice(0, 10);
        requireCondition(olderDay >= earliest && newerDay < nowDay,
            'QA completion dates must be in the past and within the latest 92 days');
    }
    const fixtures = acceptance ? [
        { slot: 'shared-work', mode: 'work', visibility: 'team', created: newerDay, completed: newerDay,
            ownerId: accountId, historicalOwnerId: accountId, actorId: peerAccountId, coAssigneeId: peerAccountId, ownAlert: true },
        { slot: 'transferred-work', mode: 'work', visibility: 'team', created: newerDay, completed: newerDay,
            ownerId: peerAccountId, historicalOwnerId: accountId, actorId: peerAccountId },
        { slot: 'personal', mode: 'personal', visibility: 'me_only', created: newerDay, completed: newerDay, ownerId: accountId }
    ] : [
        { slot: 'older-work', mode: 'work', visibility: 'team', created: olderDay, completed: olderDay },
        { slot: 'cross-month-work', mode: 'work', visibility: 'team', created: olderDay, completed: newerDay },
        { slot: 'newer-personal', mode: 'personal', visibility: 'me_only', created: newerDay, completed: newerDay }
    ];
    const hash = createHash('sha256').update(JSON.stringify(plan)).digest('hex');
    return { plan, fixtures, hash, marker: `${runId}:task-fixture:${hash}` };
}

async function checkAcceptanceAccounts(client, plan, verifiedAccount, lock) {
    const peer = verifiedAccount.peer;
    requireCondition(peer?.id === plan.peerAccountId && typeof peer.username === 'string' && peer.username.length > 0
        && getPermissions(verifiedAccount).taskVisibility === 'own',
    'The profile KPI scenario requires the exact peer and an own-task-only primary account');
    const accounts = [verifiedAccount, peer];
    const ids = accounts.map(account => account.id);
    const { rows } = await client.query(`SELECT u.id, u.username, u.name, ep.staff_id
        FROM users u JOIN employee_profiles ep ON ep.user_id = u.id
        JOIN staff s ON s.id = ep.staff_id
        WHERE u.id = ANY($1::int[]) AND u.is_active IS TRUE
          AND ep.is_active IS TRUE AND s.is_active IS TRUE
          AND NOT EXISTS (SELECT 1 FROM telegram_crm_bindings b WHERE b.user_id = u.id)
        ${lock ? 'FOR UPDATE OF u, ep, s' : ''}`, [ids]);
    requireCondition(rows.length === 2 && new Set(rows.map(row => row.staff_id)).size === 2
        && accounts.every(account => rows.some(row => row.id === account.id && row.username === account.username
            && isQaLeaseCandidate(row))),
    'The exact QA identities require separate active employee links and no Telegram binding');
}

async function preflightTaskFixtureQa(client, rawPlan, verifiedAccount, { lock = false } = {}) {
    const description = describePlan(rawPlan, { creating: true });
    const { plan } = description;
    requireCondition(verifiedAccount?.id === plan.accountId && typeof verifiedAccount.username === 'string'
        && verifiedAccount.username.length > 0, 'The plan must match the signed-in test account');
    const result = await client.query(`SELECT u.id, ep.staff_id
        FROM users u JOIN employee_profiles ep ON ep.user_id = u.id
        JOIN staff s ON s.id = ep.staff_id
        WHERE u.id = $1 AND u.username = $2 AND u.is_active IS TRUE
          AND ep.is_active IS TRUE AND s.is_active IS TRUE
        ${lock ? 'FOR SHARE OF u, ep, s' : ''}`, [plan.accountId, verifiedAccount.username]);
    requireCondition(result.rowCount === 1, 'The exact active QA account needs one active employee link');
    if (plan.scenario === ACCEPTANCE_SCENARIO) await checkAcceptanceAccounts(client, plan, verifiedAccount, lock);
    const open = await client.query(`SELECT 1 FROM trusted_qa_runs r
        WHERE source = $1 AND (run_id = $2 OR (state IN ('active', 'cleanup_pending', 'blocked') AND (
            required_user_id = ANY($3::int[]) OR EXISTS (SELECT 1 FROM trusted_qa_run_entities e
                WHERE e.run_id = r.id AND e.payload->'plan'->>'peerAccountId' IN (SELECT id::text FROM unnest($3::int[]) ids(id))))))
        LIMIT 1`, [SOURCE, plan.runId, [plan.accountId, ...(plan.peerAccountId ? [plan.peerAccountId] : [])]]);
    requireCondition(open.rowCount === 0, 'An earlier task QA run exists for this account or run ID');
    return description;
}

async function createAcceptanceRelations(client, taskId, fixture, marker) {
    if (!fixture.actorId) return null;
    const history = await client.query(`INSERT INTO task_action_history
        (task_id, action_type, actor_user_id, actor_name_snapshot, new_value_json, meta_json, created_at)
        SELECT id, 'task_completed', $2, 'Тестовий виконавець',
            jsonb_build_object('status', 'done', 'ownerUserId', $3::int), $4::jsonb, completed_at AT TIME ZONE 'UTC'
        FROM tasks WHERE id = $1 RETURNING id::text`,
    [taskId, fixture.actorId, fixture.historicalOwnerId, JSON.stringify(marker)]);
    requireCondition(history.rowCount === 1, 'Task QA history was not created');

    if (fixture.coAssigneeId) {
        await client.query(`INSERT INTO task_co_assignees (task_id, user_id, added_by) VALUES ($1, $2, $3)`,
            [taskId, fixture.coAssigneeId, fixture.ownerId]);
    }
    if (fixture.ownAlert) {
        // A read row bypasses the production Telegram completion trigger, so this proves the in-app text only.
        const inbox = await client.query(`INSERT INTO task_control_completion_inbox
            (recipient_id, task_id, business_context, completed_at, read_at)
            SELECT $2, id, business_context, completed_at, completed_at AT TIME ZONE 'UTC'
            FROM tasks WHERE id = $1`, [taskId, fixture.ownerId]);
        requireCondition(inbox.rowCount === 1, 'Task QA inbox entry was not created');
    }
    return history.rows[0].id;
}

async function verifyNoTaskQaDeliveries(client, taskId) {
    const result = await client.query('SELECT 1 FROM telegram_crm_delivery_outbox WHERE task_id = $1', [taskId]);
    requireCondition(result.rowCount === 0, 'Task QA stopped because a delivery record exists');
}

async function createTaskFixtureQa(client, rawPlan, verifiedAccount, approvedHash) {
    const registry = require('./trustedQaRuns');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('task-fixture-qa-create', 0))");
    const { plan, fixtures, hash, marker } = await preflightTaskFixtureQa(client, rawPlan, verifiedAccount, { lock: true });
    requireCondition(hash === approvedHash, 'The approved task QA plan hash does not match');
    const { run } = await registry.createTrustedQaRun(client, {
        runId: plan.runId, source: SOURCE, businessContext: CONTEXT, requiredUserId: plan.accountId,
        testCustomerMarker: marker, allowedEndpoints: ['POST /internal/operator/task-fixture-qa'],
        maxEntityCount: fixtures.length, ttlMinutes: TTL_MINUTES
    });

    const entities = [];
    for (const fixture of fixtures) {
        // Insert finished fixtures without running operational task events or notifications.
        const title = `[QA ${plan.runId}] ${fixture.slot}`;
        const fixtureMarker = { runId: plan.runId, slot: fixture.slot, hash };
        const { rows: [task] } = await client.query(`INSERT INTO tasks
            (title, status, workflow_state, task_mode, visibility, owner_user_id, created_by_user_id,
             business_context, created_at, completed_at, control_meta, version)
            VALUES ($1, 'done', 'done', $2, $3, $4, $4, $5,
                    ($6::date + TIME '12:00') AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE 'UTC',
                    ($7::date + TIME '12:00') AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE 'UTC',
                    jsonb_build_object('trustedQaTaskFixture', $8::jsonb), 1)
            RETURNING id`, [title, fixture.mode, fixture.visibility, fixture.ownerId || plan.accountId, CONTEXT,
            fixture.created, fixture.completed, JSON.stringify(fixtureMarker)]);
        const payload = { plan, slot: fixture.slot };
        if (plan.scenario === ACCEPTANCE_SCENARIO) {
            payload.historyId = await createAcceptanceRelations(client, task.id, fixture, fixtureMarker);
            await verifyNoTaskQaDeliveries(client, task.id);
        }
        await registry.registerQaEntity(client, { trusted: true, run }, TYPE, task.id, payload);
        entities.push({ slot: fixture.slot, id: task.id });
    }
    return { runId: plan.runId, expiresAt: run.expires_at, entities };
}

async function cleanAcceptanceRelations(client, taskId, fixture, marker, historyId) {
    if (fixture.actorId) {
        const result = await client.query(`DELETE FROM task_action_history h USING tasks t
            WHERE t.id = $1 AND h.task_id = t.id AND h.id = $2::bigint AND h.actor_user_id = $3
              AND h.action_type = 'task_completed' AND h.meta_json = $4::jsonb
              AND h.new_value_json = jsonb_build_object('status','done','ownerUserId',$5::int)
              AND h.created_at = t.completed_at AT TIME ZONE 'UTC'`,
        [taskId, historyId, fixture.actorId, JSON.stringify(marker), fixture.historicalOwnerId]);
        requireCondition(result.rowCount === 1, 'Task QA cleanup history ownership changed');
    }
    if (fixture.ownAlert) {
        const result = await client.query(`DELETE FROM task_control_completion_inbox i USING tasks t
            WHERE t.id = $1 AND i.task_id = t.id AND i.recipient_id = $2
              AND i.business_context = t.business_context AND i.completed_at = t.completed_at
              AND i.read_at = t.completed_at AT TIME ZONE 'UTC'`, [taskId, fixture.ownerId]);
        requireCondition(result.rowCount === 1, 'Task QA cleanup inbox ownership changed');
    }
    if (fixture.coAssigneeId) {
        const result = await client.query('DELETE FROM task_co_assignees WHERE task_id = $1 AND user_id = $2 AND added_by = $3',
            [taskId, fixture.coAssigneeId, fixture.ownerId]);
        requireCondition(result.rowCount === 1, 'Task QA cleanup co-assignment ownership changed');
    }
    const remaining = await client.query(`SELECT 1 FROM task_action_history WHERE task_id = $1
        UNION ALL SELECT 1 FROM task_control_completion_inbox WHERE task_id = $1
        UNION ALL SELECT 1 FROM task_co_assignees WHERE task_id = $1
        UNION ALL SELECT 1 FROM task_observers WHERE task_id = $1 LIMIT 1`, [taskId]);
    requireCondition(remaining.rowCount === 0, 'Task QA cleanup found unregistered related records');
    await verifyNoTaskQaDeliveries(client, taskId);
}

async function cleanupTaskFixtureQa(client, inventory) {
    const { run, entities } = inventory;
    const { plan, fixtures, marker, hash } = describePlan(entities[0]?.payload?.plan);
    requireCondition(run.source === SOURCE && run.run_id === plan.runId && run.business_context === CONTEXT
        && Number(run.required_user_id) === plan.accountId && run.test_customer_marker === marker
        && Number(run.max_entity_count) === fixtures.length && entities.length === fixtures.length,
    'Task QA cleanup manifest is inconsistent');

    const seen = new Set();
    for (const entity of entities) {
        const { slot, plan: entityPlan, historyId } = entity.payload || {};
        const id = Number(entity.entity_id);
        const fixture = fixtures.find(item => item.slot === slot);
        requireCondition(entity.entity_type === TYPE && Number.isSafeInteger(id) && id > 0 && id <= 2147483647
            && !seen.has(id) && fixture && describePlan(entityPlan).hash === hash
            && (plan.scenario !== ACCEPTANCE_SCENARIO || (fixture.actorId
                ? typeof historyId === 'string' && /^[1-9]\d{0,18}$/.test(historyId) : historyId === null)),
        'Task QA cleanup encountered an unregistered or mismatched entity');
        seen.add(id);
    }
    requireCondition(new Set(entities.map(entity => entity.payload.slot)).size === fixtures.length,
        'Task QA cleanup manifest contains repeated fixture slots');
    if (run.state === 'cleaned') {
        requireCondition(entities.every(entity => entity.cleanup_state === 'cleaned'), 'Task QA cleanup state is inconsistent');
        return { status: 'cleaned', state: 'cleaned', entityCount: entities.length, idempotent: true };
    }
    requireCondition(entities.every(entity => ['active', 'cleanup_pending'].includes(entity.cleanup_state)),
        'Task QA cleanup state is inconsistent');

    for (const entity of entities) {
        const fixture = fixtures.find(item => item.slot === entity.payload.slot);
        const fixtureMarker = { runId: plan.runId, slot: fixture.slot, hash };
        const result = await client.query(`UPDATE tasks SET status = 'archived', workflow_state = 'archived',
                   archived_at = NOW() AT TIME ZONE 'UTC', archive_reason = $1, updated_at = NOW(), version = version + 1
             WHERE id = $2 AND business_context = $3 AND owner_user_id = $4 AND created_by_user_id = $4
               AND status = 'done' AND workflow_state = 'done' AND version = 1 AND archived_at IS NULL
               AND title = $5 AND task_mode = $6 AND visibility = $7
               AND control_meta->'trustedQaTaskFixture' = $8::jsonb
               AND created_at = ($9::date + TIME '12:00') AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE 'UTC'
               AND completed_at = ($10::date + TIME '12:00') AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE 'UTC'`,
        [ARCHIVE_REASON, Number(entity.entity_id), CONTEXT, fixture.ownerId || plan.accountId, `[QA ${plan.runId}] ${fixture.slot}`,
            fixture.mode, fixture.visibility, JSON.stringify(fixtureMarker),
            fixture.created, fixture.completed]);
        requireCondition(result.rowCount === 1, 'Task QA cleanup stopped because exact fixture ownership or state changed');
        if (plan.scenario === ACCEPTANCE_SCENARIO) {
            await cleanAcceptanceRelations(client, Number(entity.entity_id), fixture, fixtureMarker, entity.payload.historyId);
        }
    }
    await client.query("UPDATE trusted_qa_run_entities SET cleanup_state = 'cleaned', updated_at = NOW() WHERE run_id = $1", [run.id]);
    await client.query(`UPDATE trusted_qa_runs SET state = 'cleaned', cleaned_at = NOW(),
        blocked_reason = NULL, cleanup_last_error = NULL, next_cleanup_at = NULL, updated_at = NOW() WHERE id = $1`, [run.id]);
    return { status: 'cleaned', state: 'cleaned', entityCount: entities.length };
}

async function finishTaskFixtureQa(client, rawPlan, approvedHash) {
    const { plan, marker, hash } = describePlan(rawPlan);
    requireCondition(hash === approvedHash, 'The approved task QA cleanup hash does not match');
    const run = await client.query(`SELECT id FROM trusted_qa_runs
        WHERE run_id = $1 AND source = $2 AND test_customer_marker = $3 FOR UPDATE`, [plan.runId, SOURCE, marker]);
    requireCondition(run.rowCount === 1, 'The exact task QA run is unavailable');
    return require('./trustedQaRuns').cleanupTrustedQaRun(client, run.rows[0].id, { forUpdate: true });
}

module.exports = { SOURCE, TYPE, ACCEPTANCE_SCENARIO, ARCHIVE_REASON, describePlan, preflightTaskFixtureQa, createTaskFixtureQa,
    cleanupTaskFixtureQa, finishTaskFixtureQa };
