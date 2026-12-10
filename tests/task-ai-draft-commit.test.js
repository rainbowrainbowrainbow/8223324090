'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const { TASK_ACTION_TYPES } = require('../services/taskActionHistory');
const preview = require('../services/taskAiDraftPreview');
const commit = require('../services/taskAiDraftCommit');
const bundleCommit = require('../services/taskAiDraftBundleCommit');

const impacts = [
    { id: 101, name: 'Work: CRM', icon: '🗂️', isActive: true },
    { id: 104, name: 'Automation / AI', icon: '🤖', isActive: true }
];

const proposal = {
    decision: 'checklist',
    action: 'apply',
    mode: 'checklist',
    title: 'Fix CRM booking form',
    description: 'Safe validation pass.',
    impactIds: [101, 104],
    priority: null,
    scheduleDate: null,
    subtasks: [
        { title: 'Reproduce invalid CRM booking submit' },
        { title: 'Patch booking validation' },
        { title: 'Verify CRM booking flow' }
    ],
    confidence: {
        overall: 0.9,
        title: 0.9,
        description: 0.86,
        impacts: 0.88,
        subtasks: 0.84,
        mode: 0.8
    },
    reason: 'Clear CRM checklist task.'
};

function makeToken(secret = 'proposal-secret') {
    const draft = { title: 'crm form', description: 'broken submit' };
    return {
        token: preview.createProposalToken({
            userId: 7,
            businessScope: { businessContext: 'event_genix' },
            fingerprint: preview.draftFingerprint(draft),
            proposal,
            catalogVersion: preview.activeImpactCatalogVersion(impacts),
            draftSnapshot: draft,
            now: 1_000,
            secret
        }),
        draftFingerprint: preview.draftFingerprint(draft),
        proposalHash: preview.proposalHash(proposal),
        proposal
    };
}

function makeScheduledToken(secret = 'proposal-secret') {
    const draft = { title: 'crm form', description: 'broken submit', scheduleDate: '2026-08-10' };
    const scheduledProposal = {
        ...proposal,
        priority: 'high',
        scheduleDate: '2026-08-10'
    };
    return {
        token: preview.createProposalToken({
            userId: 7,
            businessScope: { businessContext: 'event_genix' },
            fingerprint: preview.draftFingerprint(draft),
            proposal: scheduledProposal,
            catalogVersion: preview.activeImpactCatalogVersion(impacts),
            draftSnapshot: draft,
            now: 1_000,
            secret
        }),
        draftFingerprint: preview.draftFingerprint(draft),
        proposalHash: preview.proposalHash(scheduledProposal),
        proposal: scheduledProposal
    };
}

function makeExistingComposerFieldsToken(secret = 'proposal-secret') {
    const draft = {
        title: 'crm form',
        description: 'broken submit',
        priority: 'high',
        scheduleDate: '2026-08-10'
    };
    const composerProposal = {
        ...proposal,
        priority: null,
        scheduleDate: null
    };
    return {
        token: preview.createProposalToken({
            userId: 7,
            businessScope: { businessContext: 'event_genix' },
            fingerprint: preview.draftFingerprint(draft),
            proposal: composerProposal,
            catalogVersion: preview.activeImpactCatalogVersion(impacts),
            draftSnapshot: draft,
            now: 1_000,
            secret
        }),
        draftFingerprint: preview.draftFingerprint(draft),
        proposalHash: preview.proposalHash(composerProposal),
        proposal: composerProposal
    };
}

function createFakePool(options = {}) {
    const state = {
        calls: [],
        tasks: [],
        history: [],
        subtasks: [],
        impacts: [],
        bundles: [],
        bundleTasks: [],
        pending: {
            tasks: [],
            history: [],
            subtasks: [],
            impacts: [],
            bundles: [],
            bundleTasks: []
        },
        rolledBack: false,
        committed: false,
        nextTaskId: 501,
        failImpactWrite: options.failImpactWrite === true
    };
    const client = {
        async query(text, params = []) {
            const sql = String(text).replace(/\s+/g, ' ').trim();
            state.calls.push({ text: sql, params });
            if (sql === 'BEGIN') {
                state.pending = { tasks: [], history: [], subtasks: [], impacts: [], bundles: [], bundleTasks: [] };
                return { rows: [] };
            }
            if (sql === 'COMMIT') {
                state.committed = true;
                state.tasks.push(...state.pending.tasks);
                state.history.push(...state.pending.history);
                state.subtasks.push(...state.pending.subtasks);
                state.impacts.push(...state.pending.impacts);
                state.bundles.push(...state.pending.bundles);
                state.bundleTasks.push(...state.pending.bundleTasks);
                state.pending = { tasks: [], history: [], subtasks: [], impacts: [], bundles: [], bundleTasks: [] };
                return { rows: [] };
            }
            if (sql === 'ROLLBACK') {
                state.rolledBack = true;
                state.pending = { tasks: [], history: [], subtasks: [], impacts: [], bundles: [], bundleTasks: [] };
                return { rows: [] };
            }
            if (/pg_advisory_xact_lock\(hashtext\(\$1\)::bigint\)/i.test(sql)) return { rows: [] };
            if (/SELECT b\.\* FROM task_bundles b/i.test(sql)) {
                const existing = /b\.id = \$1/i.test(sql)
                    ? state.bundles.find(item => item.id === params[0]
                        && Number(item.created_by_user_id) === Number(params[1])
                        && item.business_context === params[2])
                    : state.bundles.find(item => Number(item.created_by_user_id) === Number(params[0])
                        && item.business_context === params[1]
                        && item.idempotency_key === params[2]);
                return { rows: existing ? [existing] : [] };
            }
            if (/INSERT INTO task_bundles/i.test(sql)) {
                const row = {
                    id: params[0],
                    business_context: params[1],
                    title: params[2],
                    status: 'committed',
                    created_by_user_id: params[3],
                    proposal_id: params[4],
                    proposal_hash: params[5],
                    draft_fingerprint: params[6],
                    catalog_version: params[7],
                    idempotency_key: params[8],
                    request_hash: params[9],
                    task_count: params[10],
                    accepted_task_mask: params[11],
                    rejected_task_mask: params[12],
                    created_at: '2026-08-09T12:00:00.000Z'
                };
                state.pending.bundles.push(row);
                return { rows: [row] };
            }
            if (/INSERT INTO task_bundle_tasks/i.test(sql)) {
                state.pending.bundleTasks.push({
                    bundle_id: params[0],
                    task_id: params[1],
                    task_index: params[2],
                    user_edited: params[3]
                });
                return { rows: [] };
            }
            if (/FROM task_bundle_tasks bt JOIN tasks t/i.test(sql)) {
                const memberships = state.bundleTasks
                    .filter(item => item.bundle_id === params[0])
                    .sort((a, b) => a.task_index - b.task_index);
                return {
                    rows: memberships.map(item => ({
                        ...state.tasks.find(task => Number(task.id) === Number(item.task_id)),
                        bundle_task_index: item.task_index,
                        bundle_user_edited: item.user_edited
                    }))
                };
            }
            if (/FROM task_action_history h JOIN tasks t/i.test(sql)) {
                const existing = state.history.find(item => item.action_type === params[0] && item.meta_json?.idempotencyKey === params[2]);
                return { rows: existing ? [{ ...state.tasks.find(task => task.id === existing.task_id), ...existing }] : [] };
            }
            if (/FROM tasks WHERE id = ANY\(\$1::int\[\]\)/i.test(sql)) {
                const ids = params[0] || [];
                return {
                    rows: ids
                        .map(id => state.tasks.find(task => Number(task.id) === Number(id)))
                        .filter(Boolean)
                };
            }
            if (/INSERT INTO task_logs/i.test(sql)) return { rows: [] };
            if (/SELECT id FROM task_subtasks WHERE task_id = \$1/i.test(sql)) return { rows: [] };
            if (/DELETE FROM task_subtasks/i.test(sql)) return { rows: [] };
            if (/INSERT INTO task_subtasks/i.test(sql)) {
                const row = {
                    id: state.subtasks.length + 1,
                    task_id: params[0],
                    title: params[1],
                    is_done: params[2],
                    sort_order: params[3],
                    source_type: params[4]
                };
                state.pending.subtasks.push(row);
                return { rows: [row] };
            }
            if (/UPDATE tasks SET task_kind/i.test(sql)) return { rows: [] };
            if (/SELECT id, is_active FROM my_day_impacts/i.test(sql)) {
                if (state.failImpactWrite) throw new Error('forced impact write failure');
                const ids = params[1] || [];
                return { rows: ids.map(id => ({ id, is_active: true })) };
            }
            if (/INSERT INTO my_day_task_metadata/i.test(sql)) return { rows: [] };
            if (/DELETE FROM my_day_task_impacts/i.test(sql)) return { rows: [] };
            if (/INSERT INTO my_day_task_impacts/i.test(sql)) {
                state.pending.impacts.push(...(params[2] || []).map(impactId => ({ user_id: params[0], task_id: params[1], impact_id: impactId })));
                return { rows: [] };
            }
            if (/FROM \(SELECT \$1::bigint AS user_id, \$2::bigint AS task_id\) base/i.test(sql)) {
                const allImpacts = [...state.impacts, ...state.pending.impacts];
                return {
                    rows: [{
                        direction_id: null,
                        impacts: allImpacts.map(item => ({
                            id: item.impact_id,
                            name: item.impact_id === 101 ? 'Work: CRM' : 'Automation / AI',
                            color: '#2563EB',
                            icon: 'x',
                            isActive: true
                        }))
                    }]
                };
            }
            if (/INSERT INTO task_action_history/i.test(sql)) {
                const row = {
                    id: state.history.length + 1,
                    task_id: params[0],
                    action_type: params[1],
                    actor_user_id: params[2],
                    actor_name_snapshot: params[3],
                    source_surface: params[4],
                    old_value_json: params[5] ? JSON.parse(params[5]) : null,
                    new_value_json: params[6] ? JSON.parse(params[6]) : null,
                    meta_json: params[7] ? JSON.parse(params[7]) : null,
                    summary: params[8],
                    created_at: '2026-08-09T12:00:00.000Z'
                };
                state.pending.history.push(row);
                return { rows: [row] };
            }
            throw new Error(`Unexpected SQL: ${sql}`);
        },
        release() {
            state.released = true;
        }
    };
    return {
        state,
        async query(text, params) {
            return client.query(text, params);
        },
        async connect() {
            return client;
        }
    };
}

function fakeCreateTaskImpl(fakePool) {
    return async data => {
        const row = {
            id: fakePool.state.nextTaskId++,
            business_context: data.businessContext,
            title: data.title,
            description: data.description,
            date: data.date,
            deadline: data.deadline,
            priority: data.priority,
            owner_user_id: data.owner_user_id,
            assigned_to: data.assigned_to,
            created_by_user_id: data.created_by_user_id,
            task_mode: data.task_mode,
            task_kind: data.task_kind,
            visibility: data.visibility,
            workflow_state: data.workflow_state,
            dependency_ids: data.dependency_ids || [],
            source_type: data.source_type,
            source_id: data.source_id,
            source_module: data.source_module,
            control_meta: data.control_meta
        };
        fakePool.state.pending.tasks.push(row);
        return row;
    };
}

function commitInput(tokenParts, overrides = {}) {
    return {
        proposalToken: tokenParts.token,
        proposalHash: tokenParts.proposalHash,
        proposal: tokenParts.proposal || proposal,
        draftFingerprint: tokenParts.draftFingerprint,
        finalDraft: {
            title: 'Fix CRM booking form',
            description: 'Make validation safe.',
            mode: 'checklist',
            taskMode: 'work',
            impactIds: [101, 104],
            subtasks: proposal.subtasks
        },
        acceptedFieldMask: ['title', 'description', 'mode', 'impactIds', 'subtasks'],
        idempotencyKey: 'ai-commit-key-1',
        activeImpacts: impacts,
        userId: 7,
        user: { id: 7, username: 'tester', name: 'Tester' },
        businessScope: { businessContext: 'event_genix' },
        ...overrides
    };
}

test('AI draft commit creates a task, impacts, and AI history while ignoring legacy checklist fields in one transaction without sensitive history text', async () => {
    const tokenParts = makeToken();
    const fakePool = createFakePool();
    const telemetryEvents = [];
    const result = await commit.commitTaskAiDraft(commitInput(tokenParts), {
        pool: fakePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(fakePool),
        telemetry: {
            logger: {
                info: (message, data) => telemetryEvents.push({ message, data })
            }
        }
    });

    assert.equal(result.ok, true);
    assert.equal(result.replayed, false);
    assert.equal(result.task.id, 501);
    assert.equal(result.subtasks, undefined);
    assert.equal(fakePool.state.subtasks.length, 0);
    assert.equal(result.classification.impacts.length, 2);
    assert.equal(result.historyEvent.actionType, TASK_ACTION_TYPES.AI_DRAFT_COMMITTED);
    assert.equal(fakePool.state.committed, true);
    assert.equal(fakePool.state.rolledBack, false);
    assert.equal(fakePool.state.tasks.length, 1);
    assert.ok(String(fakePool.state.tasks[0].source_id || '').length <= 50);
    assert.ok(String(fakePool.state.tasks[0].assigned_to || '').length <= 50);
    assert.equal(fakePool.state.impacts.length, 2);
    assert.equal(fakePool.state.history.length, 1);
    assert.ok(fakePool.state.calls.some(call => /pg_advisory_xact_lock/i.test(call.text)));

    const history = fakePool.state.history[0];
    assert.equal(history.meta_json.idempotencyKey, 'ai-commit-key-1');
    assert.equal(history.meta_json.provider, 'openai');
    assert.equal(history.meta_json.model, 'gpt-5.6-luna');
    assert.equal(history.meta_json.rawPromptStored, false);
    assert.equal(history.meta_json.rawProviderResponseStored, false);
    assert.equal(history.new_value_json.impactCount, 2);
    assert.equal(JSON.stringify(history).includes('Make validation safe'), false);
    assert.equal(JSON.stringify(history).includes('Fix CRM booking form'), false);
    assert.equal(telemetryEvents.length, 1);
    assert.equal(telemetryEvents[0].data.type, 'commit');
    assert.equal(telemetryEvents[0].data.status, 'success');
    assert.deepEqual(telemetryEvents[0].data.acceptedFieldMask, ['title', 'description', 'mode', 'impactIds', 'subtasks']);
    assert.deepEqual(telemetryEvents[0].data.changedFields, ['title', 'description', 'mode', 'impactIds', 'subtasks']);
    assert.equal(JSON.stringify(telemetryEvents[0].data).includes('Fix CRM booking form'), false);
});

test('AI draft commit filters unavailable impacts and repairs technical descriptions before writing', async () => {
    const tokenParts = makeToken();
    const fakePool = createFakePool();
    const result = await commit.commitTaskAiDraft(commitInput(tokenParts, {
        finalDraft: {
            title: 'Fix CRM booking form',
            description: '{"impactIds":[101],"proposalToken":"debug"}',
            mode: 'checklist',
            taskMode: 'work',
            impactIds: [101, 999_999, 104],
            subtasks: proposal.subtasks
        }
    }), {
        pool: fakePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(fakePool)
    });

    assert.equal(result.ok, true);
    assert.equal(fakePool.state.tasks[0].description, 'Потрібно виконати: Fix CRM booking form');
    assert.deepEqual(fakePool.state.impacts.map(item => item.impact_id), [101, 104]);
    assert.equal(result.classification.impacts.length, 2);
    assert.equal(fakePool.state.history[0].meta_json.impactFilterReason, 'filter_known_active');
    assert.equal(fakePool.state.history[0].meta_json.filteredImpactCount, 1);
});

test('AI draft commit preserves unaccepted description and impacts and ignores legacy subtasks', async () => {
    const draft = {
        title: 'crm form',
        description: 'Keep the original CRM booking note for manual review.',
        impactIds: [101],
        subtasks: [{ title: 'Original manual validation step' }]
    };
    const tokenParts = {
        token: preview.createProposalToken({
            userId: 7,
            businessScope: { businessContext: 'event_genix' },
            fingerprint: preview.draftFingerprint(draft),
            proposal,
            catalogVersion: preview.activeImpactCatalogVersion(impacts),
            draftSnapshot: draft,
            now: 1_000,
            secret: 'proposal-secret'
        }),
        draftFingerprint: preview.draftFingerprint(draft),
        proposalHash: preview.proposalHash(proposal)
    };
    const fakePool = createFakePool();
    const result = await commit.commitTaskAiDraft(commitInput(tokenParts, {
        finalDraft: {
            title: 'Fix CRM booking form',
            description: 'Rejected AI description should not be stored.',
            mode: 'checklist',
            taskMode: 'work',
            impactIds: [104],
            subtasks: [{ title: 'Rejected AI subtask' }]
        },
        acceptedFieldMask: ['title', 'mode']
    }), {
        pool: fakePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(fakePool)
    });

    assert.equal(result.ok, true);
    assert.equal(fakePool.state.tasks[0].description, 'Keep the original CRM booking note for manual review.');
    assert.deepEqual(fakePool.state.impacts.map(item => item.impact_id), [101]);
    assert.deepEqual(fakePool.state.subtasks, []);
});

test('AI draft commit accepts reviewed manual edits and filters unknown edited impacts', async () => {
    const tokenParts = makeToken();
    const fakePool = createFakePool();
    const result = await commit.commitTaskAiDraft(commitInput(tokenParts, {
        finalDraft: {
            title: 'Fix CRM booking form',
            description: 'Manual reviewer description with concrete CRM validation scope.',
            mode: 'checklist',
            taskMode: 'work',
            impactIds: [101, 999_999],
            subtasks: [{ title: 'Manual reviewer validation step' }]
        },
        acceptedFieldMask: ['title', 'description', 'mode', 'impactIds', 'subtasks'],
        editedFieldMask: ['description', 'impactIds', 'subtasks']
    }), {
        pool: fakePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(fakePool)
    });

    assert.equal(result.ok, true);
    assert.equal(fakePool.state.tasks[0].description, 'Manual reviewer description with concrete CRM validation scope.');
    assert.deepEqual(fakePool.state.impacts.map(item => item.impact_id), [101]);
    assert.deepEqual(fakePool.state.subtasks, []);
    assert.deepEqual(fakePool.state.history[0].meta_json.editedFieldMask, ['description', 'impactIds', 'subtasks']);
    assert.equal(fakePool.state.history[0].meta_json.impactFilterReason, 'filter_known_active');
    assert.equal(fakePool.state.history[0].meta_json.filteredImpactCount, 1);
});

test('AI draft commit preserves reviewed schedule and manual fields without hardcoded defaults', async () => {
    const tokenParts = makeScheduledToken();
    const fakePool = createFakePool();
    const result = await commit.commitTaskAiDraft(commitInput(tokenParts, {
        finalDraft: {
            title: 'Fix CRM booking form',
            description: 'Make validation safe.',
            mode: 'checklist',
            taskMode: 'work',
            impactIds: [101],
            subtasks: proposal.subtasks,
            scheduleConfirmed: true,
            scheduleDate: '2026-08-10',
            priority: 'high',
            ownerUserId: 9,
            visibility: 'private',
            workflowState: 'waiting'
        },
        acceptedFieldMask: ['title', 'description', 'mode', 'impactIds', 'subtasks', 'scheduleDate', 'priority', 'owner', 'visibility', 'workflow']
    }), {
        pool: fakePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(fakePool),
        getAssignableTaskOwnerImpl: async userId => ({ id: userId, label: `Owner #${userId}` })
    });

    assert.equal(result.ok, true);
    const task = fakePool.state.tasks[0];
    assert.equal(task.date, '2026-08-10');
    assert.equal(task.priority, 'high');
    assert.equal(task.owner_user_id, 9);
    assert.equal(task.assigned_to, 'Owner #9');
    assert.equal(task.visibility, 'private');
    assert.equal(task.workflow_state, 'waiting');
});

test('AI draft commit accepts unchanged composer priority and schedule when AI did not propose them', async () => {
    const tokenParts = makeExistingComposerFieldsToken();
    const fakePool = createFakePool();
    const result = await commit.commitTaskAiDraft(commitInput(tokenParts, {
        finalDraft: {
            title: 'Fix CRM booking form',
            description: 'Make validation safe.',
            mode: 'checklist',
            taskMode: 'work',
            impactIds: [101],
            subtasks: proposal.subtasks,
            scheduleConfirmed: true,
            scheduleDate: '2026-08-10',
            priority: 'high'
        },
        acceptedFieldMask: ['title', 'description', 'mode', 'impactIds', 'subtasks', 'scheduleDate', 'priority'],
        idempotencyKey: 'ai-commit-existing-composer-fields'
    }), {
        pool: fakePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(fakePool)
    });

    assert.equal(result.ok, true);
    const task = fakePool.state.tasks[0];
    assert.equal(task.date, '2026-08-10');
    assert.equal(task.priority, 'high');
});

test('AI draft commit rejects invalid single-task priority and scheduleDate', async () => {
    const tokenParts = makeScheduledToken();
    const fakePool = createFakePool();

    await assert.rejects(
        () => commit.commitTaskAiDraft(commitInput(tokenParts, {
            finalDraft: {
                title: 'Fix CRM booking form',
                description: 'Make validation safe.',
                mode: 'checklist',
                taskMode: 'work',
                impactIds: [101],
                subtasks: proposal.subtasks,
                scheduleConfirmed: true,
                scheduleDate: '2026-08-10',
                priority: 'critical'
            },
            acceptedFieldMask: ['title', 'description', 'mode', 'impactIds', 'subtasks', 'scheduleDate', 'priority']
        }), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_DRAFT_PRIORITY_INVALID'
    );

    await assert.rejects(
        () => commit.commitTaskAiDraft(commitInput(tokenParts, {
            finalDraft: {
                title: 'Fix CRM booking form',
                description: 'Make validation safe.',
                mode: 'checklist',
                taskMode: 'work',
                impactIds: [101],
                subtasks: proposal.subtasks,
                scheduleConfirmed: true,
                scheduleDate: 'tomorrow',
                priority: 'high'
            },
            acceptedFieldMask: ['title', 'description', 'mode', 'impactIds', 'subtasks', 'scheduleDate', 'priority']
        }), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_DRAFT_INVALID_SCHEDULE'
    );

    assert.equal(fakePool.state.tasks.length, 0);
});

test('AI draft commit allows reviewed edits to clear or change AI priority and scheduleDate', async () => {
    const tokenParts = makeScheduledToken();
    const fakePool = createFakePool();
    const cleared = await commit.commitTaskAiDraft(commitInput(tokenParts, {
        finalDraft: {
            title: 'Fix CRM booking form',
            description: 'Make validation safe.',
            mode: 'checklist',
            taskMode: 'work',
            impactIds: [101],
            subtasks: proposal.subtasks,
            scheduleConfirmed: false,
            scheduleDate: '',
            priority: 'normal'
        },
        acceptedFieldMask: ['title', 'description', 'mode', 'impactIds', 'subtasks', 'scheduleDate', 'priority'],
        editedFieldMask: ['scheduleDate', 'priority'],
        idempotencyKey: 'ai-commit-clear-date-priority'
    }), {
        pool: fakePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(fakePool)
    });
    assert.equal(cleared.ok, true);
    assert.equal(fakePool.state.tasks[0].date, null);
    assert.equal(fakePool.state.tasks[0].priority, 'normal');

    const changed = await commit.commitTaskAiDraft(commitInput(tokenParts, {
        finalDraft: {
            title: 'Fix CRM booking form',
            description: 'Make validation safe.',
            mode: 'checklist',
            taskMode: 'work',
            impactIds: [101],
            subtasks: proposal.subtasks,
            scheduleConfirmed: true,
            scheduleDate: '2026-08-12',
            priority: 'urgent'
        },
        acceptedFieldMask: ['title', 'description', 'mode', 'impactIds', 'subtasks', 'scheduleDate', 'priority'],
        editedFieldMask: ['scheduleDate', 'priority'],
        idempotencyKey: 'ai-commit-change-date-priority'
    }), {
        pool: fakePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(fakePool)
    });
    assert.equal(changed.ok, true);
    assert.equal(fakePool.state.tasks[1].date, '2026-08-12');
    assert.equal(fakePool.state.tasks[1].priority, 'urgent');
});

test('AI draft commit compacts legacy task text references to database-safe length', () => {
    const longValue = 'x'.repeat(120);
    assert.equal(commit.legacyTaskTextRef(longValue).length, 50);
    assert.equal(commit.legacyTaskTextRef('', 'ai-draft'), 'ai-draft');
});

test('AI draft commit rolls back completely when impact write fails', async () => {
    const tokenParts = makeToken();
    const fakePool = createFakePool({ failImpactWrite: true });
    await assert.rejects(
        () => commit.commitTaskAiDraft(commitInput(tokenParts), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        /forced impact write failure/
    );

    assert.equal(fakePool.state.rolledBack, true);
    assert.equal(fakePool.state.committed, false);
    assert.equal(fakePool.state.history.length, 0);
});

test('AI draft commit returns existing result for idempotent replay and rejects conflicting replay body', async () => {
    const tokenParts = makeToken();
    const fakePool = createFakePool();
    const first = await commit.commitTaskAiDraft(commitInput(tokenParts), {
        pool: fakePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(fakePool)
    });
    const replay = await commit.commitTaskAiDraft(commitInput(tokenParts), {
        pool: fakePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(fakePool)
    });
    assert.equal(first.replayed, false);
    assert.equal(replay.replayed, true);
    assert.equal(fakePool.state.tasks.length, 1);
    assert.equal(fakePool.state.history.length, 1);

    await assert.rejects(
        () => commit.commitTaskAiDraft(commitInput(tokenParts, {
            finalDraft: {
                title: 'Different title',
                description: 'Different',
                mode: 'simple',
                impactIds: [101],
                subtasks: []
            }
        }), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_DRAFT_IDEMPOTENCY_CONFLICT'
    );
});

test('AI draft commit validates token TTL, proposal hash, draft fingerprint, and catalog version before writes', async () => {
    const tokenParts = makeToken();
    const scheduledTokenParts = makeScheduledToken();
    const fakePool = createFakePool();

    await assert.rejects(
        () => commit.commitTaskAiDraft(commitInput(tokenParts, { proposalHash: 'bad' }), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000
        }),
        error => error.code === 'TASK_AI_DRAFT_PROPOSAL_CONFLICT'
    );
    await assert.rejects(
        () => commit.commitTaskAiDraft(commitInput(tokenParts, { draftFingerprint: 'bad' }), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000
        }),
        error => error.code === 'TASK_AI_DRAFT_FINGERPRINT_CONFLICT'
    );
    await assert.rejects(
        () => commit.commitTaskAiDraft(commitInput(tokenParts, { activeImpacts: [{ id: 101, name: 'Work: CRM', isActive: true }] }), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000
        }),
        error => error.code === 'TASK_AI_DRAFT_CATALOG_CHANGED'
    );
    await assert.rejects(
        () => commit.commitTaskAiDraft(commitInput(scheduledTokenParts, {
            finalDraft: {
                title: 'Fix CRM booking form',
                description: 'Make validation safe.',
                mode: 'checklist',
                taskMode: 'work',
                impactIds: [101],
                subtasks: proposal.subtasks,
                scheduleConfirmed: true,
                scheduleDate: '2026-08-11'
            },
            acceptedFieldMask: ['title', 'description', 'mode', 'impactIds', 'subtasks', 'scheduleDate']
        }), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000
        }),
        error => error.code === 'TASK_AI_DRAFT_SCHEDULE_CONFLICT'
    );
    await assert.rejects(
        () => commit.commitTaskAiDraft(commitInput(makeBundleToken()), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000
        }),
        error => error.code === 'TASK_AI_DRAFT_TOKEN_AUDIENCE_MISMATCH'
    );
    await assert.rejects(
        () => commit.commitTaskAiDraft(commitInput(tokenParts), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 999_999_999
        }),
        error => error.code === 'TASK_AI_DRAFT_TOKEN_EXPIRED'
    );
    assert.equal(fakePool.state.tasks.length, 0);
});

test('task AI draft commit route is explicit, atomic, idempotent, and emits side effects only after commit', () => {
    const route = fs.readFileSync(path.join(root, 'routes', 'tasks.js'), 'utf8');
    const service = fs.readFileSync(path.join(root, 'services', 'taskAiDraftCommit.js'), 'utf8');
    const kleshnya = fs.readFileSync(path.join(root, 'services', 'taskEngine.js'), 'utf8');
    const routeBlock = route.slice(route.indexOf("router.post('/ai-draft/commit'"), route.indexOf("router.post('/decompose-draft'"));
    const historyStart = service.indexOf('const historyEvent = await logTaskActionEvent');
    const historyBlock = service.slice(historyStart, service.indexOf("}, { pool: client });", historyStart));

    assert.match(routeBlock, /buildTaskAiDraftCommit/);
    assert.match(routeBlock, /if \(!result\.replayed\)/);
    assert.ok(routeBlock.indexOf('const result = await buildTaskAiDraftCommit') < routeBlock.indexOf('emitTaskCreationAssignments'));
    assert.ok(routeBlock.indexOf('const result = await buildTaskAiDraftCommit') < routeBlock.indexOf('notifyTaskAssignment'));
    assert.match(routeBlock, /notificationTiming: 'after_commit'/);
    assert.match(service, /SELECT pg_advisory_xact_lock\(hashtext\(\$1\)::bigint\)/);
    assert.match(service, /BEGIN/);
    assert.match(service, /COMMIT/);
    assert.match(service, /ROLLBACK/);
    assert.match(service, /findCommittedReplay/);
    assert.match(service, /skipNotifications: true/);
    assert.match(service, /skipHermesOutbox: true/);
    assert.doesNotMatch(service, /replaceTaskSubtasks|INSERT INTO task_subtasks/);
    assert.match(service, /replaceTaskClassification\(client/);
    assert.match(service, /TASK_ACTION_TYPES\.AI_DRAFT_COMMITTED/);
    assert.doesNotMatch(service, /dependency_ids:\s*finalDraft|directionId|rawProviderResponse:\s*|prompt:\s*finalDraft/);
    assert.doesNotMatch(historyBlock, /title|description|tags|directionId|rawProviderResponse:\s*|prompt:\s*/i);
    assert.match(kleshnya, /skipNotifications = options\.skipNotifications === true/);
    assert.match(kleshnya, /skipHermesOutbox = options\.skipHermesOutbox === true/);
});

const bundleProposal = {
    decision: 'task_bundle',
    mode: null,
    title: null,
    description: null,
    impactIds: [],
    subtasks: [],
    bundleTitle: 'CRM + automation bundle',
    tasks: [
        {
            title: 'Audit CRM booking form',
            description: 'Find broken validation path.',
            impactIds: [101],
            subtasks: [{ title: 'Check CRM validation rules' }],
            priority: 'high',
            scheduleDate: '2026-08-10',
            ownerSuggestion: { userId: null, name: 'Tester', reason: 'Current user should review.' },
            confidence: proposal.confidence
        },
        {
            title: 'Patch AI automation trigger',
            description: 'Make worker safe.',
            impactIds: [104],
            subtasks: [],
            priority: 'normal',
            scheduleDate: null,
            ownerSuggestion: { userId: null, name: 'Tester', reason: 'Current user should review.' },
            confidence: proposal.confidence
        }
    ],
    confidence: proposal.confidence,
    reason: 'Needs two real tasks.'
};

function makeBundleToken(secret = 'proposal-secret', proposalValue = bundleProposal) {
    const draft = { title: 'crm automation plan', description: 'split safely' };
    return {
        token: preview.createProposalToken({
            userId: 7,
            businessScope: { businessContext: 'event_genix' },
            fingerprint: preview.draftFingerprint(draft),
            proposal: proposalValue,
            catalogVersion: preview.activeImpactCatalogVersion(impacts),
            now: 1_000,
            secret
        }),
        draftFingerprint: preview.draftFingerprint(draft),
        proposalHash: preview.proposalHash(proposalValue),
        proposal: proposalValue
    };
}

function bundleCommitInput(tokenParts, overrides = {}) {
    const proposalValue = tokenParts.proposal || bundleProposal;
    return {
        proposalToken: tokenParts.token,
        proposalHash: tokenParts.proposalHash,
        draftFingerprint: tokenParts.draftFingerprint,
        proposal: proposalValue,
        bundleTitle: proposalValue.bundleTitle,
        tasks: proposalValue.tasks.map(task => ({
            proposalIndex: proposalValue.tasks.indexOf(task),
            title: task.title,
            description: task.description,
            impactIds: task.impactIds,
            subtasks: task.subtasks || [],
            priority: task.priority,
            scheduleDate: task.scheduleDate,
            ownerSuggestion: task.ownerSuggestion
        })),
        acceptedTaskMask: proposalValue.tasks.map((_, index) => index),
        rejectedTaskMask: [],
        acceptedFieldMasks: proposalValue.tasks.map((_, index) => ({
            proposalIndex: index,
            fields: ['title', 'description', 'impactIds', 'subtasks', 'owner', 'dueDate', 'priority']
        })),
        editedFieldMasks: proposalValue.tasks.map((_, index) => ({
            proposalIndex: index,
            fields: []
        })),
        idempotencyKey: 'ai-bundle-key-1',
        activeImpacts: impacts,
        userId: 7,
        user: { id: 7, username: 'tester', name: 'Tester' },
        businessScope: { businessContext: 'event_genix' },
        ...overrides
    };
}

test('AI draft bundle commit creates all tasks, impacts, and bundle audit in one transaction', async () => {
    const tokenParts = makeBundleToken();
    const fakePool = createFakePool();
    const result = await bundleCommit.commitTaskAiDraftBundle(bundleCommitInput(tokenParts), {
        pool: fakePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(fakePool)
    });

    assert.equal(result.ok, true);
    assert.equal(result.replayed, false);
    assert.equal(result.bundle.taskCount, 2);
    assert.deepEqual(result.bundle.taskIds, [501, 502]);
    assert.equal(fakePool.state.committed, true);
    assert.equal(fakePool.state.rolledBack, false);
    assert.equal(fakePool.state.tasks.length, 2);
    assert.equal(fakePool.state.impacts.length, 2);
    assert.equal(fakePool.state.subtasks.length, 0);
    assert.equal(fakePool.state.history.length, 3);
    assert.equal(fakePool.state.bundles.length, 1);
    assert.equal(fakePool.state.bundleTasks.length, 2);
    assert.equal(fakePool.state.bundles[0].id, result.bundle.id);
    assert.deepEqual(fakePool.state.bundleTasks.map(item => item.task_id), [501, 502]);
    assert.ok(fakePool.state.calls.some(call => /pg_advisory_xact_lock/i.test(call.text)));
    assert.equal(fakePool.state.tasks[0].source_type, 'ai_draft_bundle');
    assert.equal(fakePool.state.tasks[0].task_kind, 'action');
    assert.deepEqual(fakePool.state.tasks[0].dependency_ids, []);

    const bundleHistory = fakePool.state.history.find(item => item.action_type === TASK_ACTION_TYPES.AI_DRAFT_BUNDLE_COMMITTED);
    assert.ok(bundleHistory);
    assert.deepEqual(bundleHistory.meta_json.taskIds, [501, 502]);
    assert.equal(bundleHistory.meta_json.rawPromptStored, false);
    assert.equal(bundleHistory.meta_json.rawProviderResponseStored, false);
    assert.equal(JSON.stringify(bundleHistory).includes('Find broken validation path'), false);
    assert.equal(JSON.stringify(bundleHistory).includes('Patch AI automation trigger'), false);
    assert.deepEqual(bundleHistory.meta_json.acceptedFieldMasks[0].fields, ['title', 'description', 'impactIds', 'subtasks', 'owner', 'dueDate', 'priority']);
});

test('AI draft bundle commit rolls back every task when any write fails', async () => {
    const tokenParts = makeBundleToken();
    const fakePool = createFakePool({ failImpactWrite: true });
    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle(bundleCommitInput(tokenParts), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        /forced impact write failure/
    );

    assert.equal(fakePool.state.rolledBack, true);
    assert.equal(fakePool.state.committed, false);
    assert.equal(fakePool.state.tasks.length, 0);
    assert.equal(fakePool.state.impacts.length, 0);
    assert.equal(fakePool.state.history.length, 0);
    assert.equal(fakePool.state.bundles.length, 0);
    assert.equal(fakePool.state.bundleTasks.length, 0);
});

test('AI draft bundle commit is idempotent and rejects conflicting replay body', async () => {
    const tokenParts = makeBundleToken();
    const fakePool = createFakePool();
    const input = bundleCommitInput(tokenParts);
    const first = await bundleCommit.commitTaskAiDraftBundle(input, {
        pool: fakePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(fakePool)
    });
    const replay = await bundleCommit.commitTaskAiDraftBundle(input, {
        pool: fakePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(fakePool)
    });

    assert.equal(first.replayed, false);
    assert.equal(replay.replayed, true);
    assert.equal(fakePool.state.tasks.length, 2);
    assert.equal(fakePool.state.bundles.length, 1);
    assert.deepEqual(replay.bundle.taskIds, [501, 502]);

    const canonical = await bundleCommit.readTaskBundleForUser({
        bundleId: first.bundle.id,
        userId: 7,
        businessScope: { businessContext: 'event_genix' }
    }, { pool: fakePool });
    assert.equal(canonical.id, first.bundle.id);
    assert.equal(canonical.status, 'committed');
    assert.deepEqual(canonical.taskIds, [501, 502]);

    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle(bundleCommitInput(tokenParts, {
            tasks: [
                ...input.tasks.slice(0, 1),
                { ...input.tasks[1], title: 'Different bundle task' }
            ],
            editedFieldMasks: [
                { proposalIndex: 0, fields: [] },
                { proposalIndex: 1, fields: ['title'] }
            ]
        }), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_DRAFT_IDEMPOTENCY_CONFLICT'
    );
});

test('AI draft bundle commit filters unknown impacts and keeps catalog changes fail-closed', async () => {
    const tokenParts = makeBundleToken();
    const fakePool = createFakePool();
    const result = await bundleCommit.commitTaskAiDraftBundle(bundleCommitInput(tokenParts, {
            tasks: [
                ...bundleCommitInput(tokenParts).tasks.slice(0, 1),
                { ...bundleCommitInput(tokenParts).tasks[1], impactIds: [104, 999_999] }
            ],
            editedFieldMasks: [
                { proposalIndex: 0, fields: [] },
                { proposalIndex: 1, fields: ['impactIds'] }
            ]
        }), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        });
    assert.equal(result.ok, true);
    assert.deepEqual(fakePool.state.impacts.map(item => item.impact_id), [101, 104]);
    const taskHistory = fakePool.state.history.find(item => item.task_id === 502 && item.action_type === TASK_ACTION_TYPES.AI_DRAFT_COMMITTED);
    const bundleHistory = fakePool.state.history.find(item => item.action_type === TASK_ACTION_TYPES.AI_DRAFT_BUNDLE_COMMITTED);
    assert.equal(taskHistory.meta_json.impactFilterReason, 'filter_known_active');
    assert.equal(taskHistory.meta_json.filteredImpactCount, 1);
    assert.equal(bundleHistory.meta_json.impactFilterReason, 'filter_known_active');
    assert.equal(bundleHistory.meta_json.filteredImpactCount, 1);

    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle(bundleCommitInput(tokenParts, {
            activeImpacts: [
                { id: 101, name: 'Work: CRM', isActive: true },
                { id: 104, name: 'Automation / AI', isActive: false }
            ]
        }), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_DRAFT_CATALOG_CHANGED'
    );
});

test('AI draft single and bundle commits share description fallback and impact filtering rules', async () => {
    const singleTokenParts = makeToken();
    const singlePool = createFakePool();
    const technicalDescription = '{"impactIds":[101],"proposalToken":"debug"}';
    await commit.commitTaskAiDraft(commitInput(singleTokenParts, {
        finalDraft: {
            title: 'Fix CRM booking form',
            description: technicalDescription,
            mode: 'checklist',
            taskMode: 'work',
            impactIds: [101, 999_999, 104],
            subtasks: proposal.subtasks
        }
    }), {
        pool: singlePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(singlePool)
    });

    const bundleProposalValue = {
        ...bundleProposal,
        tasks: [
            {
                ...bundleProposal.tasks[0],
                title: 'Fix CRM booking form',
                description: technicalDescription,
                impactIds: [101, 999_999, 104],
                subtasks: proposal.subtasks,
                priority: 'normal',
                scheduleDate: null
            },
            bundleProposal.tasks[1]
        ]
    };
    const bundleTokenParts = makeBundleToken('proposal-secret', bundleProposalValue);
    const bundlePool = createFakePool();
    await bundleCommit.commitTaskAiDraftBundle(bundleCommitInput(bundleTokenParts, {
        editedFieldMasks: [
            { proposalIndex: 0, fields: ['description', 'impactIds', 'subtasks', 'priority', 'dueDate'] },
            { proposalIndex: 1, fields: [] }
        ]
    }), {
        pool: bundlePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(bundlePool)
    });

    assert.equal(singlePool.state.tasks[0].description, 'Потрібно виконати: Fix CRM booking form');
    assert.equal(bundlePool.state.tasks[0].description, singlePool.state.tasks[0].description);
    assert.deepEqual(singlePool.state.impacts.filter(item => item.task_id === 501).map(item => item.impact_id), [101, 104]);
    assert.deepEqual(bundlePool.state.impacts.filter(item => item.task_id === 501).map(item => item.impact_id), [101, 104]);
});

test('AI draft bundle commit rejects invalid task count, schedule, priority, and unavailable reviewed owner', async () => {
    const tokenParts = makeBundleToken();
    const fakePool = createFakePool();
    const base = bundleCommitInput(tokenParts);

    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle({ ...base, tasks: base.tasks.slice(0, 1) }, {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_BUNDLE_TOO_SMALL'
    );
    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle({ ...base, tasks: Array.from({ length: 7 }, (_, index) => ({ ...base.tasks[index % 2], title: `Task ${index}` })) }, {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_BUNDLE_TOO_LARGE'
    );
    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle({
            ...base,
            tasks: [{ ...base.tasks[0], priority: 'critical' }, base.tasks[1]],
            editedFieldMasks: [
                { proposalIndex: 0, fields: ['priority'] },
                { proposalIndex: 1, fields: [] }
            ]
        }, {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_BUNDLE_PRIORITY_INVALID'
    );
    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle({
            ...base,
            tasks: [{ ...base.tasks[0], scheduleDate: 'tomorrow' }, base.tasks[1]],
            editedFieldMasks: [
                { proposalIndex: 0, fields: ['dueDate'] },
                { proposalIndex: 1, fields: [] }
            ]
        }, {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_BUNDLE_SCHEDULE_DATE_INVALID'
    );
    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle({
            ...base,
            tasks: [{ ...base.tasks[0], ownerSuggestion: { userId: 999, name: 'Other', reason: 'Unsafe' } }, base.tasks[1]],
            editedFieldMasks: [
                { proposalIndex: 0, fields: ['owner'] },
                { proposalIndex: 1, fields: [] }
            ]
        }, {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool),
            getAssignableTaskOwnerImpl: async () => {
                const error = new Error('Task owner is not active or assignable');
                error.code = 'TASK_OWNER_NOT_ASSIGNABLE';
                error.statusCode = 400;
                throw error;
            }
        }),
        error => error.code === 'TASK_OWNER_NOT_ASSIGNABLE'
    );
    assert.equal(fakePool.state.tasks.length, 0);
    assert.equal(fakePool.state.bundles.length, 0);
    assert.equal(fakePool.state.rolledBack, true);
});

test('AI draft bundle commit requires reviewed field masks and rejects unaccepted or unproven fields', async () => {
    const tokenParts = makeBundleToken();
    const fakePool = createFakePool();
    const base = bundleCommitInput(tokenParts);
    const safeOnlyFields = ['title', 'description', 'impactIds', 'subtasks'];

    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle({ ...base, acceptedFieldMasks: [] }, {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_BUNDLE_FIELD_MASK_REQUIRED'
    );
    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle({
            ...base,
            acceptedFieldMasks: base.acceptedFieldMasks.map(entry => ({ ...entry, fields: safeOnlyFields }))
        }, {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_BUNDLE_FIELD_NOT_ACCEPTED'
    );
    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle({
            ...base,
            acceptedFieldMasks: base.acceptedFieldMasks.map(entry => ({ ...entry, fields: safeOnlyFields })),
            editedFieldMasks: [
                { proposalIndex: 0, fields: ['priority'] },
                { proposalIndex: 1, fields: [] }
            ]
        }, {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_BUNDLE_FIELD_MASK_INVALID'
    );
    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle({
            ...base,
            tasks: [
                { ...base.tasks[0], title: 'Changed without field provenance' },
                base.tasks[1]
            ]
        }, {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_BUNDLE_REVIEW_CONFLICT'
    );
    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle({
            ...base,
            acceptedFieldMasks: [
                { proposalIndex: 0, fields: ['title', 'unknownField'] },
                base.acceptedFieldMasks[1]
            ]
        }, {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_BUNDLE_FIELD_MASK_INVALID'
    );
    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle({
            ...base,
            tasks: [
                { ...base.tasks[0], dependencyIds: [base.tasks[1].proposalIndex] },
                base.tasks[1]
            ]
        }, {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_BUNDLE_TASK_FIELD_UNSUPPORTED'
    );

    assert.equal(fakePool.state.calls.length, 0);
});

test('AI draft bundle commit accepts reviewed user-edited field values and records edited field masks', async () => {
    const tokenParts = makeBundleToken();
    const fakePool = createFakePool();
    const base = bundleCommitInput(tokenParts);
    const input = {
        ...base,
        tasks: [
            { ...base.tasks[0], title: 'Audit CRM booking form after user review' },
            base.tasks[1]
        ],
        editedFieldMasks: [
            { proposalIndex: 0, fields: ['title'] },
            { proposalIndex: 1, fields: [] }
        ]
    };

    const result = await bundleCommit.commitTaskAiDraftBundle(input, {
        pool: fakePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(fakePool)
    });

    assert.equal(result.ok, true);
    assert.equal(fakePool.state.tasks[0].title, 'Audit CRM booking form after user review');
    const bundleHistory = fakePool.state.history.find(item => item.action_type === TASK_ACTION_TYPES.AI_DRAFT_BUNDLE_COMMITTED);
    assert.deepEqual(bundleHistory.meta_json.editedFieldMasks[0].fields, ['title']);
});

test('AI draft bundle commit uses reviewed assignable owners and preserves original accept/reject masks', async () => {
    const proposalValue = {
        ...bundleProposal,
        tasks: [
            bundleProposal.tasks[0],
            {
                ...bundleProposal.tasks[1],
                title: 'Rejected middle task'
            },
            {
                ...bundleProposal.tasks[1],
                title: 'Publish verified automation result'
            }
        ]
    };
    const tokenParts = makeBundleToken('proposal-secret', proposalValue);
    const fakePool = createFakePool();
    const base = bundleCommitInput(tokenParts);
    const input = bundleCommitInput(tokenParts, {
        tasks: [
            {
                ...base.tasks[0],
                ownerSuggestion: { userId: 9, name: 'Assignable owner', reason: 'Selected by user.' }
            },
            base.tasks[2]
        ],
        acceptedTaskMask: [0, 2],
        rejectedTaskMask: [1],
        editedFieldMasks: [
            { proposalIndex: 0, fields: ['owner'] },
            { proposalIndex: 2, fields: [] }
        ]
    });
    const result = await bundleCommit.commitTaskAiDraftBundle(input, {
        pool: fakePool,
        proposalSecret: 'proposal-secret',
        now: 2_000,
        createTaskImpl: fakeCreateTaskImpl(fakePool),
        getAssignableTaskOwnerImpl: async ownerUserId => ({ id: ownerUserId, label: 'Assignable owner' })
    });

    assert.equal(result.ok, true);
    assert.equal(result.tasks.length, 2);
    assert.equal(fakePool.state.tasks[0].owner_user_id, 9);
    assert.equal(fakePool.state.tasks[0].assigned_to, 'Assignable owner');
    assert.deepEqual(fakePool.state.bundles[0].accepted_task_mask, [0, 2]);
    assert.deepEqual(fakePool.state.bundles[0].rejected_task_mask, [1]);
});

test('AI draft bundle commit rejects incomplete or overlapping task masks before writes', async () => {
    const tokenParts = makeBundleToken();
    const base = bundleCommitInput(tokenParts);
    const fakePool = createFakePool();

    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle({ ...base, acceptedTaskMask: [0], rejectedTaskMask: [] }, {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_BUNDLE_MASK_INVALID'
    );
    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle({ ...base, acceptedTaskMask: [0, 1], rejectedTaskMask: [1] }, {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_BUNDLE_MASK_INVALID'
    );
    assert.equal(fakePool.state.calls.length, 0);
});

test('AI draft bundle commit rejects token tamper and expired token before writes', async () => {
    const tokenParts = makeBundleToken();
    const fakePool = createFakePool();
    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle(bundleCommitInput({ ...tokenParts, token: `${tokenParts.token}x` }), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_DRAFT_TOKEN_INVALID'
    );
    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle(bundleCommitInput({
            token: makeToken().token,
            proposalHash: makeToken().proposalHash,
            draftFingerprint: makeToken().draftFingerprint
        }), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 2_000,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_DRAFT_TOKEN_AUDIENCE_MISMATCH'
    );
    await assert.rejects(
        () => bundleCommit.commitTaskAiDraftBundle(bundleCommitInput(tokenParts), {
            pool: fakePool,
            proposalSecret: 'proposal-secret',
            now: 999_999_999,
            createTaskImpl: fakeCreateTaskImpl(fakePool)
        }),
        error => error.code === 'TASK_AI_DRAFT_TOKEN_EXPIRED'
    );
    assert.equal(fakePool.state.tasks.length, 0);
});

test('task AI draft bundle route uses atomic endpoint and side effects after commit only', () => {
    const route = fs.readFileSync(path.join(root, 'routes', 'tasks.js'), 'utf8');
    const service = fs.readFileSync(path.join(root, 'services', 'taskAiDraftBundleCommit.js'), 'utf8');
    const routeBlock = route.slice(route.indexOf("router.post('/ai-draft/bundle/commit'"), route.indexOf("router.post('/decompose-draft'"));
    const historyStart = service.indexOf('const historyEvent = await logTaskActionEvent');
    const historyBlock = service.slice(historyStart, service.indexOf("}, { pool: client });", historyStart));

    assert.match(routeBlock, /buildTaskAiDraftBundleCommit/);
    assert.match(routeBlock, /if \(!result\.replayed\)/);
    assert.ok(routeBlock.indexOf('const result = await buildTaskAiDraftBundleCommit') < routeBlock.indexOf('emitTaskCreationAssignments'));
    assert.ok(routeBlock.indexOf('const result = await buildTaskAiDraftBundleCommit') < routeBlock.indexOf('notifyTaskAssignment'));
    assert.match(routeBlock, /notificationTiming: 'after_commit'/);
    assert.match(service, /SELECT pg_advisory_xact_lock\(hashtext\(\$1\)::bigint\)/);
    assert.match(service, /BEGIN/);
    assert.match(service, /COMMIT/);
    assert.match(service, /ROLLBACK/);
    assert.match(service, /findBundleReplay/);
    assert.match(service, /INSERT INTO task_bundles/);
    assert.match(service, /INSERT INTO task_bundle_tasks/);
    assert.match(routeBlock, /router\.get\('\/ai-draft\/bundles\/:bundleId'/);
    assert.match(service, /skipNotifications: true/);
    assert.match(service, /skipHermesOutbox: true/);
    assert.match(service, /replaceTaskClassification\(client/);
    assert.match(service, /TASK_ACTION_TYPES\.AI_DRAFT_BUNDLE_COMMITTED/);
    assert.doesNotMatch(service, /dependencies|directionId|tags|rawProviderResponse:\s*|prompt:\s*/i);
    assert.doesNotMatch(historyBlock, /title|description|tags|directionId|rawProviderResponse:\s*|prompt:\s*/i);
});
