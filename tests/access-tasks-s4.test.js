'use strict';

// Access fix stream S4 (audit 2026-12-11): AC-15, AC-16, AC-18, AC-38.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

const {
    attachTaskTeamScope,
    buildTaskTeamMemberQuery,
    buildTaskTeamScopeFlag,
    canChangeTaskStatus,
    canMutateTask,
    canViewTask,
    inTaskTeamScope,
    TASK_TEAM_SCOPE
} = require('../services/taskPolicy');

const membership = { businessId: 3, organizationId: 4 };

test('AC-16: team scope never grants a blanket view or mutation without team evidence', () => {
    for (const role of ['manager', 'hr', 'art_director', 'senior_instructor', 'head_chef', 'head_pastry']) {
        const actor = { id: 10, role, activeBusinessMembership: membership };
        const foreign = { id: 1, owner_user_id: 99, visibility: 'team' };
        assert.equal(canViewTask(actor, foreign), false, `${role} must not view a non-team task`);
        assert.equal(canMutateTask(actor, foreign), false, `${role} must not mutate a non-team task`);
        assert.equal(canViewTask(actor, { ...foreign, viewer_team_scope: true }), true, `${role} views team task`);
        assert.equal(canMutateTask(actor, { ...foreign, viewer_team_scope: true }), true, `${role} mutates team task`);
        assert.equal(canMutateTask(actor, { id: 2, owner_user_id: 10 }), true, `${role} mutates own task`);
    }
});

test('AC-16: attached team member ids make object checks team-aware', async () => {
    const actor = { id: 10, role: 'head_chef' };
    const queries = [];
    await attachTaskTeamScope({ async query(sql, params) { queries.push({ sql, params }); return { rows: [{ user_id: 21 }, { user_id: '22' }] }; } }, actor);
    assert.equal(queries.length, 1);
    assert.deepEqual(actor[TASK_TEAM_SCOPE], [21, 22]);
    assert.equal(JSON.stringify(actor).includes('21'), false, 'team ids never serialize');
    assert.equal(inTaskTeamScope({ ...actor }, { owner_user_id: 22 }), true, 'spread keeps team ids');
    assert.equal(canMutateTask(actor, { owner_user_id: 21, visibility: 'team' }), true);
    assert.equal(canMutateTask(actor, { owner_user_id: 23, visibility: 'team' }), false);
    assert.equal(canMutateTask(actor, { owner_user_id: 21, visibility: 'private' }), false, 'private stays owner-only');
    await attachTaskTeamScope({ async query() { throw new Error('second load'); } }, actor);
});

test('AC-16: own scope loads no team and business scope stays unchanged', async () => {
    const animator = { id: 5, role: 'animator' };
    await attachTaskTeamScope({ async query() { throw new Error('must not query'); } }, animator);
    assert.deepEqual(animator[TASK_TEAM_SCOPE], []);
    assert.equal(buildTaskTeamScopeFlag(animator, []), 'FALSE');
    assert.equal(canMutateTask({ id: 1, role: 'director' }, { owner_user_id: 99 }), true);
});

test('AC-16: compatibility mode has a team query without membership tables', () => {
    const compatParams = [];
    const compat = buildTaskTeamMemberQuery({ id: 10, role: 'manager' }, compatParams);
    assert.match(compat, /company_structure_node_id/);
    assert.match(compat, /JOIN users target_user/);
    assert.doesNotMatch(compat, /business_memberships/);
    assert.deepEqual(compatParams, [10]);

    const memberParams = [];
    const member = buildTaskTeamMemberQuery({ id: 10, role: 'manager', activeBusinessMembership: membership }, memberParams);
    assert.match(member, /business_memberships target_member/);
    assert.match(member, /organization_memberships target_org/);
    assert.deepEqual(memberParams, [10, 3, 4]);

    const flagParams = [];
    assert.match(buildTaskTeamScopeFlag({ id: 10, role: 'manager' }, flagParams, 't'), /t\.owner_user_id IN \(SELECT target\.user_id/);
});

test('AC-15: co-assignees change status; head_chef and head_pastry mutate their tasks', () => {
    const coAssignee = { id: 31, role: 'cook' };
    const task = { id: 7, owner_user_id: 99, visibility: 'team', co_assignee_user_ids: [31] };
    assert.equal(canMutateTask(coAssignee, task), false);
    assert.equal(canChangeTaskStatus(coAssignee, task), true);
    for (const role of ['head_chef', 'head_pastry']) {
        assert.equal(canMutateTask({ id: 40, role }, { owner_user_id: 40 }), true);
    }
});

test('AC-15: task mutation routes rely on taskPolicy, not the legacy role gate', () => {
    const source = read('routes/tasks.js');
    for (const route of [
        "router.post('/:id/dependencies', ",
        "router.delete('/:id/dependencies/:dependsOnTaskId', ",
        "router.put('/:id/co-assignees', ",
        "router.put('/:id/observers', ",
        "router.patch('/:id/priority', ",
        "router.patch('/:id/commitment', ",
        "router.post('/:id/focus', ",
        "router.post('/:id/snooze', ",
        "router.put('/:id', ",
        "router.patch('/:id/status', ",
        "router.post('/bulk', "
    ]) {
        const line = source.split(/\r?\n/).find(item => item.startsWith(route));
        assert.ok(line, `${route} exists`);
        assert.doesNotMatch(line, /requireRole/, `${route} has no requireRole`);
        assert.match(line, /requireTaskMutationActor/, `${route} requires an active registry-role account`);
    }
    assert.match(source, /attachTaskTeamScope\(pool, req\.user\)/);
});

test('AC-15: the mutation actor guard admits every registry role and rejects guests', async () => {
    const { ROLE_HIERARCHY } = require('../config/permissionRegistry');
    const source = read('routes/tasks.js');
    const body = source.slice(source.indexOf('function requireTaskMutationActor'), source.indexOf('\n}', source.indexOf('function requireTaskMutationActor')) + 2);
    const { normalizeUserId } = require('../services/taskPolicy');
    const guard = new Function('ROLE_HIERARCHY', 'normalizeUserId', `${body}; return requireTaskMutationActor;`)(ROLE_HIERARCHY, normalizeUserId);
    const run = user => {
        let status = 200;
        guard({ user }, { status(code) { status = code; return { json() {} }; } }, () => {});
        return status;
    };
    for (const role of ROLE_HIERARCHY) assert.equal(run({ id: 1, role }), 200, role);
    assert.equal(run({ id: 1, role: 'guest' }), 403);
    assert.equal(run({ id: 1, role: 'head_chef', is_active: false }), 403);
    assert.equal(run({ role: 'head_chef' }), 403);
});

test('AC-18: schedule supervision uses hr.schedule.supervise, not named people', () => {
    const source = read('routes/tasks.js');
    assert.match(source, /canUseAction\(req\.user, 'hr\.schedule\.supervise'\)\s*\?\s*buildParkScheduleSupervisorMatch/);
    const migration = read('db/migrations/468_park_schedule_supervise_right.sql');
    for (const header of ['MIGRATION_KIND: mixed', 'SAFETY:', 'ROLLBACK:', 'DATA_SCOPE:', 'OPERATOR_APPROVAL: required']) {
        assert.ok(migration.includes(`-- ${header}`), header);
    }
    assert.doesNotMatch(migration, /\bDELETE\b|\bDROP\b|array_remove/i);
    assert.match(migration, /NOT \('hr\.schedule\.supervise' = ANY\(COALESCE\(bm\.action_allowlist/);
    assert.match(migration, /NOT \('hr\.schedule\.supervise' = ANY\(COALESCE\(bm\.action_denylist/);
    const fn = migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION park_schedule_task_supervisors'));
    assert.doesNotMatch(fn, /\(770|751\)|VALUES/, 'lookup has no hardcoded people');
    assert.match(fn, /'hr\.schedule\.supervise' = ANY\(COALESCE\(bm\.action_allowlist/);
});

test('AC-18: SQL supervisors match the registry because the right has no default roles', t => {
    const { ACTION_PERMISSIONS } = require('../services/accountAccessPolicy');
    if (!Object.prototype.hasOwnProperty.call(ACTION_PERMISSIONS, 'hr.schedule.supervise')) {
        t.skip('registry key arrives with stream S3 (claude/access-registry)');
        return;
    }
    assert.deepEqual([...ACTION_PERMISSIONS['hr.schedule.supervise']], []);
});

test('AC-38: config/roles.js keeps no per-role task table', () => {
    const roles = require('../config/roles');
    for (const dead of ['ROLE_PERMISSIONS', 'DEFAULT_PERMISSIONS', 'ROLE_DEPARTMENTS']) {
        assert.equal(Object.prototype.hasOwnProperty.call(roles, dead), false, dead);
    }
    const source = read('config/roles.js');
    assert.doesNotMatch(source, /taskVisibility:\s*'(all|department|own)',\s*canCreateTasks/);
    assert.equal(typeof roles.getPermissions, 'function');
    // S6a moved dashboard widget access to services/dashboardWidgetAccess.js (registry actions).
    assert.equal(typeof require('../services/dashboardWidgetAccess').canAccessDashboardWidget, 'function');
    assert.equal(roles.getPermissions('director').taskVisibility, 'all');
});

test('AC-38: quick-status uses taskPolicy and action-log uses audit.action_log.view', () => {
    const source = read('routes/auth.js');
    const quick = source.slice(source.indexOf("router.patch('/tasks/:id/quick-status'"), source.indexOf("router.get('/action-log'"));
    assert.doesNotMatch(quick, /\['creator', 'director'/);
    assert.match(quick, /buildTaskVisibilityScope\(req\.user, taskParams, 't'\)/);
    assert.match(quick, /canChangeTaskStatus\(req\.user, t\)/);
    const actionLog = source.slice(source.indexOf("router.get('/action-log'"), source.indexOf("router.put('/password'"));
    assert.doesNotMatch(actionLog, /role === 'admin'/);
    assert.match(actionLog, /canUseAction\(req\.user, 'audit\.action_log\.view'\)/);
});
