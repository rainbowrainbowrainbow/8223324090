'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const test = require('node:test');

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function clearRouteModules() {
    [
        '../db',
        '../middleware/auth',
        '../services/taskEngine',
        '../services/taskActionHistory',
        '../services/taskExecution',
        '../services/taskAiDraftPreview',
        '../services/taskAiDraftCommit',
        '../services/taskAiDraftBundleCommit',
        '../services/taskAiDraftFeatureGate',
        '../services/taskAiDraftLimiter',
        '../services/taskAiDraftTelemetry',
        '../services/taskDuplicatePolicy',
        '../services/myDayAiImpactCatalog',
        '../services/myDayTaxonomy',
        '../services/taskPolicy',
        '../services/taskBusinessScope',
        '../services/taskNotifications',
        '../services/telegram',
        '../routes/dashboard',
        '../routes/tasks'
    ].forEach(modulePath => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

function listen(app) {
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => {
            resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
        });
    });
}

function close(server) {
    return new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
}

function installBaseRouteMocks({
    activeImpacts = [],
    taskAiDraftPreview = null,
    taskAiDraftCommit = null,
    telemetryEvents = []
} = {}) {
    installMock('../db', {
        pool: {
            async query() {
                return { rows: [] };
            }
        }
    });
    installMock('../middleware/auth', {
        JWT_SECRET: 'route-contract-secret',
        authenticateToken: (req, res, next) => {
            req.user = { id: 7, username: 'route-user', name: 'Route User', role: 'admin' };
            next();
        },
        requireAction: () => (req, res, next) => next(),
        canUseAction: () => true
    });
    installMock('../services/taskPolicy', {
        buildTaskOwnerMatch: () => 'TRUE',
        buildTaskVisibilityScope: () => '',
        canManageTaskObservers: () => true,
        canBulkManageTasks: () => true,
        canMutateTask: () => true,
        canReassignTask: () => true,
        canRescheduleTask: () => true,
        normalizeUserId: user => Number(user?.id || user?.userId || 0),
        taskOwnerState: () => ({ kind: 'assigned', label: 'Route User' }),
        taskRouteCapabilityDecision: () => ({ allowed: true })
    });
    installMock('../services/taskBusinessScope', {
        activeTaskBusinessContext: scope => scope?.businessContext || scope?.business_context || 'event_genix',
        appendTaskBusinessScopeSql: () => '',
        ensureTaskBusinessScope: () => ({ businessContext: 'event_genix' }),
        ensureWritableTaskBusinessScope: () => ({ businessContext: 'event_genix' }),
        pushTaskBusinessScopeCondition: () => '',
        taskBusinessScopeMeta: scope => ({ businessContext: scope?.businessContext || 'event_genix' })
    });
    installMock('../services/taskAiDraftFeatureGate', {
        assertTaskAiDraftBundleFeatureEnabled: () => true,
        assertTaskAiDraftFeatureEnabled: () => true,
        publicTaskAiDraftBundleFeatureStatus: () => ({ enabled: true }),
        publicTaskAiDraftFeatureStatus: () => ({ enabled: true })
    });
    installMock('../services/taskAiDraftLimiter', {
        checkTaskAiDraftRateLimit: async () => ({ allowed: true })
    });
    installMock('../services/taskAiDraftTelemetry', {
        recordTaskAiDraftTelemetry: event => {
            telemetryEvents.push(event);
            return event;
        }
    });
    installMock('../services/myDayAiImpactCatalog', {
        loadMyDayAiImpactCatalog: async () => ({ impacts: activeImpacts })
    });
    installMock('../services/myDayTaxonomy', {
        listTaxonomy: async () => activeImpacts
    });
    installMock('../services/taskAiDraftPreview', {
        TASK_AI_DRAFT_CONTRACT_VERSION: 'my_day_ai_composer_proposal_v2',
        TASK_AI_DRAFT_PROMPT_VERSION: '2026-08-13.6',
        TASK_AI_DRAFT_REASONING_EFFORT: 'low',
        TASK_AI_DRAFT_SCHEMA_NAME: 'my_day_task_draft_preview',
        TASK_AI_DRAFT_SINGLE_COMMIT_AUDIENCE: 'task_ai_draft_commit',
        TASK_AI_DRAFT_BUNDLE_COMMIT_AUDIENCE: 'task_ai_draft_bundle_commit',
        stableStringify,
        generateTaskAiDraftPreview: async () => {
            throw new Error('taskAiDraftPreview should not be called by this test');
        },
        ...(taskAiDraftPreview || {})
    });
    installMock('../services/taskAiDraftCommit', taskAiDraftCommit || {
        commitTaskAiDraft: async () => {
            throw new Error('commit route is not part of this test');
        }
    });
    installMock('../services/taskAiDraftBundleCommit', {
        commitTaskAiDraftBundle: async () => {
            throw new Error('bundle route is not part of this test');
        },
        readTaskBundleForUser: async () => null
    });
    installMock('../services/taskNotifications', {
        emitTaskAssignedToOwner: () => null
    });
    installMock('../services/telegram', {
        getConfiguredChatId: async () => null,
        sendTelegramMessage: async () => ({ ok: true })
    });
}

function createDirectCreateReplayPool(state) {
    const makeClient = () => ({
        async query(sql, params = []) {
            if (/^BEGIN$/i.test(sql)) return { rows: [] };
            if (/^COMMIT$/i.test(sql)) {
                if (state.lockHeld) {
                    state.lockHeld = false;
                    const waiters = state.lockWaiters.splice(0);
                    waiters.forEach(resolve => resolve());
                }
                return { rows: [] };
            }
            if (/^ROLLBACK$/i.test(sql)) {
                if (state.lockHeld) {
                    state.lockHeld = false;
                    const waiters = state.lockWaiters.splice(0);
                    waiters.forEach(resolve => resolve());
                }
                return { rows: [] };
            }
            if (/pg_advisory_xact_lock\(hashtext\(\$1\)::bigint\)/i.test(sql)) {
                if (state.lockHeld) {
                    await new Promise(resolve => state.lockWaiters.push(resolve));
                }
                state.lockHeld = true;
                state.lockKeys.push(params[0]);
                return { rows: [] };
            }
            if (/FROM task_action_history h\s+JOIN tasks t ON t\.id = h\.task_id/i.test(sql)) {
                const idempotencyKey = params[2];
                const history = state.history.find(item => item.meta_json?.idempotencyKey === idempotencyKey);
                if (!history) return { rows: [] };
                const task = state.tasks.find(item => Number(item.id) === Number(history.task_id));
                return {
                    rows: task ? [{
                        ...task,
                        idempotency_history_id: history.id,
                        idempotency_history_task_id: history.task_id,
                        idempotency_action_type: history.action_type,
                        idempotency_meta_json: history.meta_json,
                        idempotency_created_at: history.created_at
                    }] : []
                };
            }
            if (/FROM task_subtasks\s+WHERE task_id = \$1/i.test(sql)) {
                return { rows: [{ total: 0, done: 0 }] };
            }
            return { rows: [] };
        },
        release() {}
    });
    return {
        async connect() {
            return makeClient();
        },
        async query() {
            return { rows: [] };
        }
    };
}

test('direct creation records history with and without an idempotency key', async () => {
    clearRouteModules();
    const state = {
        tasks: [],
        history: [],
        lockHeld: false,
        lockWaiters: [],
        lockKeys: [],
        createCalls: 0
    };
    const pool = createDirectCreateReplayPool(state);
    installBaseRouteMocks({
        taskAiDraftPreview: {
            TASK_AI_DRAFT_SINGLE_COMMIT_AUDIENCE: 'task_ai_draft_commit',
            TASK_AI_DRAFT_BUNDLE_COMMIT_AUDIENCE: 'task_ai_draft_bundle_commit',
            stableStringify,
            generateTaskAiDraftPreview: async () => {
                throw new Error('AI preview is not part of direct create idempotency');
            },
        }
    });
    installMock('../db', { pool });
    installMock('../services/taskDuplicatePolicy', {
        TaskDuplicateError: class TaskDuplicateError extends Error {},
        activeDuplicateCanonicalFilterSql: () => '',
        canForceTaskDuplicate: () => false,
        duplicateSignatureSql: () => '',
        findActiveDuplicateTask: async () => null
    });
    installMock('../services/taskEngine', {
        createTask: async (payload) => {
            state.createCalls += 1;
            await new Promise(resolve => setTimeout(resolve, 20));
            const task = {
                id: 700 + state.createCalls,
                title: payload.title,
                description: payload.description || null,
                date: payload.date || null,
                status: 'todo',
                priority: payload.priority || 'normal',
                task_mode: payload.task_mode || 'work',
                task_kind: payload.task_kind || 'action',
                visibility: payload.visibility || 'team',
                workflow_state: payload.workflow_state || 'todo',
                business_context: payload.businessContext || 'event_genix',
                created_by_user_id: payload.created_by_user_id
            };
            state.tasks.push(task);
            return { ...task, subtask_count: 0, subtask_done_count: 0 };
        }
    });
    installMock('../services/taskActionHistory', {
        TASK_ACTION_TYPES: { CREATED: 'created' },
        listTaskActionHistory: async () => [],
        logTaskActionEvent: async event => {
            const row = {
                id: state.history.length + 1,
                task_id: Number(event.taskId),
                action_type: event.actionType,
                actor_user_id: Number(event.actor?.id || 0),
                meta_json: event.meta || {},
                created_at: '2026-08-21T10:00:00.000Z'
            };
            state.history.push(row);
            return row;
        }
    });

    const router = require('../routes/tasks');
    const app = express();
    app.use(express.json());
    app.use('/api/tasks', router);
    const { server, baseUrl } = await listen(app);
    try {
        const body = JSON.stringify({
            title: 'Direct idempotency route smoke',
            priority: 'normal',
            task_mode: 'private',
            visibility: 'me_only',
            sourceSurface: 'profile_my_cabinet'
        });
        const headers = {
            'Content-Type': 'application/json',
            'Idempotency-Key': 'direct_route_same_key_20260821'
        };
        const [first, second] = await Promise.all([
            fetch(`${baseUrl}/api/tasks`, { method: 'POST', headers, body }),
            fetch(`${baseUrl}/api/tasks`, { method: 'POST', headers, body })
        ]);
        const firstPayload = await first.json();
        const secondPayload = await second.json();

        assert.equal(first.status, 200, JSON.stringify(firstPayload));
        assert.equal(second.status, 200, JSON.stringify(secondPayload));
        assert.equal(state.createCalls, 1, 'server-side idempotency must create only one task');
        assert.equal(state.tasks.length, 1, 'fake store must contain one task');
        assert.equal(state.history.length, 1, 'idempotency history is written once');
        assert.deepEqual(state.lockKeys, [
            'task_create_idempotency:7:event_genix:direct_route_same_key_20260821',
            'task_create_idempotency:7:event_genix:direct_route_same_key_20260821'
        ]);
        assert.equal(firstPayload.task.id, state.tasks[0].id);
        assert.equal(secondPayload.task.id, state.tasks[0].id);
        assert.equal([firstPayload.replayed, secondPayload.replayed].filter(Boolean).length, 1);
        assert.equal(state.history[0].meta_json.idempotencyKey, 'direct_route_same_key_20260821');
        assert.equal((firstPayload.replayed ? firstPayload : secondPayload).historyEvent.meta.idempotencyKey, 'direct_route_same_key_20260821');

        const ordinary = await fetch(`${baseUrl}/api/tasks`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...JSON.parse(body), title: 'Задача без ключа повтору' })
        });
        const ordinaryPayload = await ordinary.json();
        assert.equal(ordinary.status, 200, JSON.stringify(ordinaryPayload));
        assert.equal(state.createCalls, 2);
        assert.equal(state.history.length, 2);
        assert.equal(state.history[1].task_id, ordinaryPayload.task.id);
        assert.equal(Object.hasOwn(state.history[1].meta_json, 'idempotencyKey'), false);
        assert.equal(ordinaryPayload.historyEvent.id, state.history[1].id);
        assert.equal(state.lockKeys.length, 2);
    } finally {
        await close(server);
        clearRouteModules();
    }
});

test('task content edits and all bulk operations write history before committing', async () => {
    clearRouteModules();
    installBaseRouteMocks();
    installMock('../services/taskEngine', { logTaskAction: async () => {} });
    const original = [
        { id: 7, title: 'Стара назва', description: 'Попередній опис', status: 'todo', priority: 'normal', owner_user_id: 7, assigned_to: 'Віра', business_context: 'event_genix' },
        { id: 8, title: 'Інша задача', status: 'todo', priority: 'normal', owner_user_id: 7, assigned_to: 'Віра', business_context: 'event_genix' }
    ];
    let tasks = structuredClone(original);
    let history = [];
    let failHistory = false;
    const transactions = [];
    const pool = {
        async connect() {
            let pendingTasks = structuredClone(tasks);
            const pendingHistory = [];
            const steps = [];
            transactions.push(steps);
            return {
                async query(sql, params = []) {
                    if (sql === 'BEGIN' || sql === 'ROLLBACK') {
                        steps.push(sql);
                        return { rows: [] };
                    }
                    if (sql === 'COMMIT') {
                        steps.push(sql);
                        tasks = pendingTasks;
                        history.push(...pendingHistory);
                        return { rows: [] };
                    }
                    if (/^SELECT t\.\* FROM tasks/.test(sql)) {
                        assert.match(sql, /FOR UPDATE OF t/);
                        const ids = Array.isArray(params[0]) ? params[0] : [Number(params[0])];
                        return { rows: structuredClone(pendingTasks.filter(task => ids.includes(task.id))) };
                    }
                    if (/^UPDATE tasks SET/.test(sql)) {
                        const [title, description] = params;
                        const task = pendingTasks[0];
                        task.title = title ?? task.title;
                        if (sql.includes('description=$2')) task.description = description;
                        return { rows: [task], rowCount: 1 };
                    }
                    if (/^UPDATE tasks t/.test(sql)) {
                        assert.match(sql, /RETURNING t\.\*/);
                        const excludesMerged = sql.includes("t.archive_reason IS DISTINCT FROM 'booking_rule_merged'");
                        const rows = pendingTasks.filter(task => params[0].includes(task.id)
                            && (!excludesMerged || task.archive_reason !== 'booking_rule_merged'));
                        const status = /SET status = '(\w+)'/.exec(sql)?.[1];
                        for (const task of rows) {
                            if (status) task.status = status;
                            else if (sql.includes('SET priority')) task.priority = params[1];
                            else [task.owner_user_id, task.assigned_to] = params.slice(1);
                        }
                        return { rows, rowCount: rows.length };
                    }
                    if (/^INSERT INTO task_action_history/.test(sql)) {
                        steps.push('HISTORY');
                        if (failHistory) throw new Error('Fixture history write failed');
                        if (sql.includes('jsonb_to_recordset')) {
                            assert.deepEqual(JSON.parse(params[3]), { route: 'tasks_bulk', bulk: true });
                            pendingHistory.push(...JSON.parse(params[0]));
                            return { rows: [] };
                        }
                        const [task_id, action_type, , , , before, after, meta] = params;
                        const row = { task_id, action_type, old_value_json: JSON.parse(before), new_value_json: JSON.parse(after), meta_json: JSON.parse(meta) };
                        pendingHistory.push(row);
                        return { rows: [row] };
                    }
                    throw new Error(`Unexpected transaction query: ${sql}`);
                },
                release() { steps.push('RELEASE'); }
            };
        },
        async query(sql, params = []) {
            // Bulk done pre-reads its targets outside a transaction.
            if (/^SELECT t\.\* FROM tasks/.test(sql)) return { rows: structuredClone(tasks.filter(task => params[0].includes(task.id))) };
            return { rows: [] };
        }
    };
    installMock('../db', { pool });
    installMock('../services/taskExecution', {
        ...require('../services/taskExecution'),
        getAssignableTaskOwner: async () => ({ id: 19, label: 'Іван' }),
        // completeTask has its own tests; here it only has to stay one atomic update + history per task.
        completeTask: async (id, actor, options) => {
            const client = await pool.connect();
            await client.query('BEGIN');
            const rows = await client.query("UPDATE tasks t SET status = 'done' WHERE t.id = ANY($1) RETURNING t.*", [[id]]);
            const task = rows.rows[0];
            const snapshot = status => ({ status, ownerUserId: task.owner_user_id });
            const events = [{ task_id: id, action_type: 'task_completed', old_value: snapshot('todo'), new_value: snapshot('done') }];
            await client.query('INSERT INTO task_action_history SELECT FROM jsonb_to_recordset',
                [JSON.stringify(events), null, null, JSON.stringify({ route: 'tasks_bulk', ...options.historyMeta })]);
            await client.query('COMMIT');
            client.release();
            return { task };
        }
    });
    const app = express();
    app.use(express.json());
    app.use('/api/tasks', require('../routes/tasks'));
    const { server, baseUrl } = await listen(app);
    const request = (method, path, body) => fetch(`${baseUrl}/api/tasks/${path}`, {
        method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    try {
        const edit = await request('PUT', '7', { title: ' Нова назва ', description: '' });
        const edited = await edit.json();
        assert.equal(edit.status, 200, JSON.stringify(edited));
        assert.equal(edited.historyEvents[0].actionType, 'task_content_updated');
        assert.deepEqual(edited.historyEvents[0].oldValue, { title: 'Стара назва', description: 'Попередній опис' });
        assert.deepEqual(edited.historyEvents[0].newValue, { title: 'Нова назва', description: null });
        assert.deepEqual(transactions.at(-1), ['BEGIN', 'HISTORY', 'COMMIT', 'RELEASE']);
        assert.equal((await request('PUT', '7', { title: 'Нова назва' })).status, 200);
        assert.equal(history.length, 1);

        const actions = [
            ['archive', {}, 'task_status_changed', 'status', 'todo', 'archived'],
            ['restore', {}, 'task_status_changed', 'status', 'archived', 'todo'],
            ['assign', { assignTo: 19 }, 'task_owner_reassigned', 'assignedTo', 'Віра', 'Іван'],
            ['done', {}, 'task_completed', 'status', 'todo', 'done'],
            ['priority', { priority: 'high' }, 'task_priority_changed', 'priority', 'normal', 'high']
        ];
        for (const [action, input, type, field, before, after] of actions) {
            const response = await request('POST', 'bulk', { ids: [7, 7, 8], action, ...input });
            const payload = await response.json();
            assert.deepEqual([payload.success, payload.affected], [true, 2], action);
            const events = history.slice(-2);
            assert.deepEqual(events.map(event => event.task_id), [7, 8]);
            assert.ok(events.every(event => event.action_type === type && event.old_value[field] === before && event.new_value[field] === after), action);
            if (action === 'done') assert.ok(events.every(event => event.new_value.ownerUserId === 19));
            assert.deepEqual(transactions.at(-1), ['BEGIN', 'HISTORY', 'COMMIT', 'RELEASE']);
        }
        assert.equal((await request('POST', 'bulk', { ids: [7, 8], action: 'priority', priority: 'high' })).status, 200);
        assert.deepEqual(transactions.at(-1), ['BEGIN', 'COMMIT', 'RELEASE']);
        failHistory = true;
        assert.equal((await request('POST', 'bulk', { ids: [7, 8], action: 'priority', priority: 'low' })).status, 500);
        assert.ok(tasks.every(task => task.priority === 'high'));
        assert.deepEqual(transactions.at(-1), ['BEGIN', 'HISTORY', 'ROLLBACK', 'RELEASE']);
        assert.equal((await request('PUT', '7', { title: 'Не збережено' })).status, 500);
        assert.equal(tasks[0].title, 'Нова назва');
        assert.deepEqual(transactions.at(-1), ['BEGIN', 'HISTORY', 'ROLLBACK', 'RELEASE']);

        failHistory = false;
        Object.assign(tasks[0], { status: 'archived', archive_reason: 'manual_bulk' });
        Object.assign(tasks[1], { status: 'archived', archive_reason: 'booking_rule_merged', duplicate_of_task_id: 7 });
        const restore = await request('POST', 'bulk', { ids: [7, 8], action: 'restore' });
        const restored = await restore.json();
        assert.deepEqual([restored.success, restored.affected], [true, 1]);
        assert.equal(restored.results.find(item => item.id === 8).code, 'TASK_NOT_ARCHIVED');
        assert.equal(tasks[0].status, 'todo');
        assert.equal(tasks[1].status, 'archived');
        assert.equal(tasks[1].duplicate_of_task_id, 7);
        assert.equal(history.at(-1).task_id, 7);
        assert.deepEqual(transactions.at(-1), ['BEGIN', 'HISTORY', 'COMMIT', 'RELEASE']);
    } finally {
        await close(server);
        clearRouteModules();
    }
});

test('AI draft commit route forwards edited field mask aliases to the canonical service', async () => {
    clearRouteModules();
    const activeImpacts = [
        { id: 101, name: 'Work: CRM', icon: 'crm', color: '#2563eb', isActive: true }
    ];
    const capturedInputs = [];
    installBaseRouteMocks({
        activeImpacts,
        taskAiDraftCommit: {
            commitTaskAiDraft: async input => {
                capturedInputs.push(input);
                return {
                    ok: true,
                    replayed: false,
                    task: {
                        id: 900 + capturedInputs.length,
                        title: input.finalDraft?.title || 'Edited AI draft route task',
                        description: input.finalDraft?.description || null,
                        priority: input.finalDraft?.priority || 'normal',
                        date: input.finalDraft?.scheduleDate || null,
                        status: 'todo',
                        workflow_state: 'todo',
                        business_context: input.businessScope?.businessContext || 'event_genix'
                    },
                    subtasks: [],
                    classification: null,
                    historyEvent: null
                };
            }
        }
    });

    const router = require('../routes/tasks');
    const app = express();
    app.use(express.json());
    app.use('/api/tasks', router);
    const { server, baseUrl } = await listen(app);
    const aliases = ['editedFieldMask', 'edited_field_mask', 'editedFields', 'edited_fields'];
    try {
        for (const alias of aliases) {
            const response = await fetch(`${baseUrl}/api/tasks/ai-draft/commit`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Idempotency-Key': `ai-route-edited-mask-${alias}`
                },
                body: JSON.stringify({
                    proposalToken: 'signed-proposal-token',
                    proposalHash: 'proposal-hash',
                    draftFingerprint: 'draft-fingerprint',
                    proposal: {
                        decision: 'single_task',
                        mode: 'simple',
                        title: 'AI proposed task',
                        description: 'AI proposed details',
                        priority: 'high',
                        scheduleDate: '2026-08-10',
                        impactIds: [101],
                        subtasks: []
                    },
                    finalDraft: {
                        title: 'User edited AI route task',
                        description: 'User edited details',
                        mode: 'simple',
                        taskMode: 'work',
                        impactIds: [101],
                        subtasks: [],
                        priority: 'urgent',
                        scheduleDate: '2026-08-12',
                        scheduleConfirmed: true
                    },
                    acceptedFieldMask: ['title', 'description', 'priority', 'scheduleDate'],
                    [alias]: ['priority', 'scheduleDate'],
                    sourceSurface: 'profile_my_cabinet'
                })
            });
            const payload = await response.json();
            assert.equal(response.status, 200, `${alias}: ${JSON.stringify(payload)}`);
            assert.equal(payload.success, true, `${alias}: route returns success`);
        }

        assert.equal(capturedInputs.length, aliases.length);
        assert.deepEqual(
            capturedInputs.map(input => input.editedFieldMask),
            aliases.map(() => ['priority', 'scheduleDate'])
        );
        assert.ok(capturedInputs.every(input => input.acceptedFieldMask.includes('priority')));
        assert.ok(capturedInputs.every(input => input.acceptedFieldMask.includes('scheduleDate')));
    } finally {
        await close(server);
        clearRouteModules();
    }
});

test('AI draft preview route uses the canonical preview handler and active impact catalog', async () => {
    clearRouteModules();
    const activeImpacts = [
        { id: 101, name: 'Work: CRM', icon: 'crm', color: '#2563eb', isActive: true },
        { id: 102, name: 'Automation / AI', icon: 'ai', color: '#16a34a', isActive: true }
    ];
    let capturedInput = null;
    let capturedOptions = null;

    installMock('../db', {
        pool: {
            async query() {
                return { rows: [] };
            }
        }
    });
    installMock('../middleware/auth', {
        JWT_SECRET: 'route-contract-secret',
        authenticateToken: (req, res, next) => {
            req.user = { id: 7, username: 'route-user', name: 'Route User', role: 'admin' };
            next();
        },
        requireAction: () => (req, res, next) => next(),
        canUseAction: () => true
    });
    installMock('../services/taskPolicy', {
        buildTaskOwnerMatch: () => 'TRUE',
        buildTaskVisibilityScope: () => '',
        canManageTaskObservers: () => true,
        canBulkManageTasks: () => true,
        canMutateTask: () => true,
        canReassignTask: () => true,
        normalizeUserId: user => Number(user?.id || user?.userId || 0),
        taskRouteCapabilityDecision: () => ({ allowed: true })
    });
    installMock('../services/taskBusinessScope', {
        activeTaskBusinessContext: scope => scope?.businessContext || scope?.business_context || 'event_genix',
        appendTaskBusinessScopeSql: () => '',
        ensureTaskBusinessScope: () => ({ businessContext: 'event_genix' }),
        ensureWritableTaskBusinessScope: () => ({ businessContext: 'event_genix' }),
        pushTaskBusinessScopeCondition: () => '',
        taskBusinessScopeMeta: scope => ({ businessContext: scope?.businessContext || 'event_genix' })
    });
    installMock('../services/taskAiDraftFeatureGate', {
        assertTaskAiDraftBundleFeatureEnabled: () => true,
        assertTaskAiDraftFeatureEnabled: () => true,
        publicTaskAiDraftBundleFeatureStatus: () => ({ enabled: true }),
        publicTaskAiDraftFeatureStatus: () => ({ enabled: true })
    });
    installMock('../services/taskAiDraftLimiter', {
        checkTaskAiDraftRateLimit: async () => ({ allowed: true })
    });
    installMock('../services/taskAiDraftTelemetry', {
        recordTaskAiDraftTelemetry: () => null
    });
    installMock('../services/myDayAiImpactCatalog', {
        loadMyDayAiImpactCatalog: async () => ({ impacts: activeImpacts })
    });
    installMock('../services/myDayTaxonomy', {
        listTaxonomy: async () => activeImpacts
    });
    installMock('../services/taskAiDraftPreview', {
        TASK_AI_DRAFT_SINGLE_COMMIT_AUDIENCE: 'task_ai_draft_commit',
        TASK_AI_DRAFT_BUNDLE_COMMIT_AUDIENCE: 'task_ai_draft_bundle_commit',
        generateTaskAiDraftPreview: async (input, options) => {
            capturedInput = input;
            capturedOptions = options;
            return {
                ok: true,
                provider: 'openai',
                model: 'gpt-5.6-luna',
                contractVersion: 'my_day_ai_composer_proposal_v2',
                proposal: {
                    decision: 'single_task',
                    action: 'apply',
                    mode: 'simple',
                    title: 'Fix CRM lead handoff',
                    description: 'Prepare a readable CRM lead handoff with owner risks and next actions.',
                    impactIds: [101],
                    subtasks: [],
                    confidence: { overall: 0.9 },
                    reason: 'Route contract fixture.'
                },
                impactCatalog: activeImpacts,
                proposalToken: 'token.signature',
                proposalHash: 'proposal-hash',
                draftFingerprint: 'draft-fingerprint',
                catalogVersion: 'catalog-version',
                diff: {
                    changedFields: ['title', 'description', 'impactIds'],
                    fields: {
                        title: { changed: true },
                        description: { changed: true },
                        impactIds: { changed: true }
                    }
                }
            };
        },
    });
    installMock('../services/taskAiDraftCommit', {
        commitTaskAiDraft: async () => {
            throw new Error('commit route is not part of this preview test');
        }
    });
    installMock('../services/taskAiDraftBundleCommit', {
        commitTaskAiDraftBundle: async () => {
            throw new Error('bundle route is not part of this preview test');
        },
        readTaskBundleForUser: async () => null
    });
    installMock('../services/taskNotifications', {
        emitTaskAssignedToOwner: () => null
    });
    installMock('../services/telegram', {
        getConfiguredChatId: async () => null,
        sendTelegramMessage: async () => ({ ok: true })
    });

    const router = require('../routes/tasks');
    const app = express();
    app.use(express.json());
    app.use('/api/tasks', router);
    const { server, baseUrl } = await listen(app);
    try {
        const response = await fetch(`${baseUrl}/api/tasks/ai-draft/preview`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                currentDraft: {
                    title: 'crm handoff',
                    description: 'need owner risks and next actions',
                    impactIds: [101, 999_999]
                },
                structurePreference: 'simple',
                sourceSurface: 'profile_my_day'
            })
        });
        const payload = await response.json();

        assert.equal(response.status, 200, JSON.stringify(payload));
        assert.equal(payload.success, true);
        assert.equal(payload.proposal.description, 'Prepare a readable CRM lead handoff with owner risks and next actions.');
        assert.deepEqual(payload.proposal.impactIds, [101]);
        assert.deepEqual(payload.impactCatalog, activeImpacts);
        assert.equal(capturedInput.userId, 7);
        assert.equal(capturedInput.businessScope.businessContext, 'event_genix');
        assert.deepEqual(capturedInput.impacts, activeImpacts);
        assert.deepEqual(capturedInput.draft.impactIds, [101, 999999]);
        assert.equal(capturedInput.draft.title, 'crm handoff');
        assert.equal(capturedInput.draft.description, 'need owner risks and next actions');
        assert.equal(typeof capturedOptions.safetyIdentifier, 'string');
        assert.ok(capturedOptions.safetyIdentifier.length > 20);
    } finally {
        await close(server);
        clearRouteModules();
    }
});

test('legacy decomposition endpoints return gone without running AI or checklist generation', async () => {
    clearRouteModules();
    installBaseRouteMocks();
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use('/api/tasks', require('../routes/tasks'));
    const { server, baseUrl } = await listen(app);
    try {
        for (const endpoint of ['decompose-draft', 'decomposition-draft']) {
            for (const mode of ['ai', 'template']) {
                const response = await fetch(`${baseUrl}/api/tasks/${endpoint}`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ title: 'Previously proposed checklist', mode })
                });
                assert.equal(response.status, 410);
                assert.equal((await response.json()).code, 'TASK_CHECKLIST_RETIRED');
            }
        }
    } finally {
        await close(server);
        clearRouteModules();
    }
});
