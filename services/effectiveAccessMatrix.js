'use strict';

// Effective-access resolvers (AC-36). The registry says what a role is *declared* to
// have; these helpers run the real narrowing code (schedule scope, task policy) and
// classify what the account *effectively* gets, so tools can compare the two.
// Read-only: nothing here writes, and the synthetic profile DB never touches Postgres.

const { resolveCapability } = require('./accountAccessPolicy');
const { ACTION_PERMISSION_BY_KEY } = require('../config/permissionRegistry');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');

const SYNTHETIC_NODE_ID = 7;

function registryHas(key) {
    const entry = ACTION_PERMISSION_BY_KEY?.[key] || ACTION_PERMISSION_BY_KEY?.get?.(key);
    return Boolean(entry) && entry.deprecated !== true;
}

function allowed(user, key) {
    return resolveCapability(user, key).allowed === true;
}

// Synthetic staff used to answer the schedule/task resolvers' profile queries.
// One active staff card per known profession, all in the same structure node as the actor.
const SYNTHETIC_STAFF = Object.freeze([
    'waiter', 'dishwasher', 'cleaning', 'barista', 'wardrobe', 'maintenance', 'reception',
    'animator', 'host', 'instructor', 'trampoline_instructor', 'senior_instructor',
    'cook', 'head_chef', 'pizzaiolo', 'manager', 'senior_manager', 'admin', 'hr', 'art_director'
].map((roleType, index) => Object.freeze({ id: 1000 + index, role_type: roleType, position: null,
    secondary_professions: [], is_active: true, company_structure_node_id: SYNTHETIC_NODE_ID })));

function createSyntheticProfileDb(profiles = [], { userId = 1 } = {}) {
    const actorRows = profiles.map((profession, index) => ({ id: 500 + index, profile_id: 500 + index,
        user_id: userId, staff_id: 900 + index, role_type: profession, profession, is_active: true,
        staff_active: true, company_structure_node_id: SYNTHETIC_NODE_ID, position: null, secondary_professions: [] }));
    const all = [...actorRows.map(row => ({ id: row.staff_id, role_type: row.role_type, position: null,
        secondary_professions: [], is_active: true, company_structure_node_id: SYNTHETIC_NODE_ID })), ...SYNTHETIC_STAFF];
    return {
        async query(sql, params = []) {
            const text = String(sql);
            if (/FOR (SHARE|UPDATE)/i.test(text)) return { rows: [] };
            // Staff filtered by responsibility professions.
            if (/role_type\s*=\s*ANY\s*\(\s*\$1/i.test(text) && Array.isArray(params[0])) {
                const professions = params[0];
                const reception = params[1] === true;
                return { rows: all.filter(row => professions.includes(row.role_type)
                    || (reception && row.role_type === 'reception')) };
            }
            // Staff in the actor's structure nodes and their sub-nodes (node ids in $1).
            if (/company_structure_node_id\s*=\s*ANY\s*\(\s*\$1/i.test(text) && Array.isArray(params[0])) {
                const nodes = new Set(params[0].map(String));
                return { rows: all.filter(row => row.company_structure_node_id != null
                    && nodes.has(String(row.company_structure_node_id))) };
            }
            // Older shape: structure-node teammates (actor must resolve to exactly one active node).
            if (/company_structure_node_id/i.test(text) && /\btarget\b/i.test(text)) {
                if (actorRows.length !== 1) return { rows: [] };
                if (/business_memberships/i.test(text)) {
                    const zeroBusiness = params.some((value, index) => value === 0
                        && new RegExp(`business_id\\s*=\\s*\\$${index + 1}\\b`).test(text));
                    if (zeroBusiness) return { rows: [] };
                }
                return { rows: all.map(row => ({ id: row.id, user_id: row.id, staff_id: row.id })) };
            }
            // The actor's own active profiles.
            if (/employee_profiles/i.test(text)) return { rows: actorRows };
            return { rows: [] };
        }
    };
}

function membershipUser(role, extra = {}) {
    const membership = { businessContext: DEFAULT_BUSINESS_CONTEXT, businessId: 1, organizationId: 1 };
    return { id: 1, username: 'synthetic', role, activeBusinessMembership: membership,
        businessMembershipAccess: { membershipEnabled: true, activeMembership: membership }, ...extra };
}

function compatibilityUser(role, extra = {}) {
    return { id: 1, username: 'synthetic', role, businessMembershipAccess: { membershipEnabled: false }, ...extra };
}

function classifyScheduleScope(scope) {
    if (!scope || typeof scope !== 'object') return 'unknown';
    if (scope.scope === 'read' || scope.scope === 'business') return scope.scope;
    const listed = [scope.scheduleProfessions, scope.professions].find(list => Array.isArray(list) && list.length);
    const profession = scope.parkScheduleResponsibleProfession || scope.profession || (listed ? listed.join('+') : null);
    if (scope.scope === 'profession' || profession) return `profession:${profession || 'unknown'}`;
    if (scope.scope === 'team') {
        return Array.isArray(scope.editableStaffIds) && scope.editableStaffIds.length ? 'team:structure_node' : 'team:none';
    }
    return String(scope.scope || 'unknown');
}

function scopeLevel(value) {
    const text = String(value || '');
    if (text.startsWith('profession')) return 'profession';
    if (text.startsWith('team')) return 'team';
    return text;
}

function declaredScheduleScope(user) {
    if (!allowed(user, 'hr.schedule.manage')) return 'read';
    if (allowed(user, 'hr.schedule.scope.business')) return 'business';
    if (registryHas('hr.schedule.scope.profession') && allowed(user, 'hr.schedule.scope.profession')) return 'profession';
    return 'team';
}

function declaredScheduleExport(user) {
    return registryHas('hr.schedule.export') ? allowed(user, 'hr.schedule.export') : allowed(user, 'hr.schedule.scope.business');
}

async function effectiveScheduleScope(db, user, { attendance = false } = {}) {
    const { loadStaffScheduleScope } = require('./staffScheduleScope');
    return classifyScheduleScope(await loadStaffScheduleScope(db, user, attendance ? { attendance: true } : {}));
}

// Runs the real schedule scope guard on the export route; true when it lets the request through.
async function scheduleExportScopePasses(db, user) {
    const { createStaffScheduleScopeGuard } = require('./staffScheduleScope');
    const guard = createStaffScheduleScopeGuard(db);
    let passed = false;
    let status = null;
    const req = { method: 'POST', path: '/schedule/export-xlsx', body: {}, query: {}, user };
    const res = { status(code) { status = code; return this; }, json() { return this; } };
    await guard(req, res, error => { if (!error) passed = true; });
    return passed && status === null;
}

function declaredTaskVisibility(user) {
    if (allowed(user, 'tasks.scope.business')) return 'all';
    if (allowed(user, 'tasks.scope.team')) return 'team';
    return 'own';
}

function effectiveTaskVisibility(user) {
    const { buildTaskVisibilityScope } = require('./taskPolicy');
    const params = [];
    const sql = String(buildTaskVisibilityScope(user, params));
    if (/1\s*=\s*0/.test(sql)) return 'none';
    if (/company_structure_node_id/.test(sql)) {
        const match = sql.match(/business_id\s*=\s*\$(\d+)/);
        if (match && Number(params[Number(match[1]) - 1]) <= 0) return 'team:empty';
        return 'team';
    }
    // Business-wide visibility only applies the privacy filter on top of every task;
    // own-only visibility restricts rows to owner/observer/co-assignee matches.
    return /visibility/.test(sql) ? 'all' : 'own';
}

function taskVisibilityLevel(value) {
    return value === 'team:empty' ? 'own' : value;
}

function ownTask(user) {
    return { id: 1, owner_user_id: user.id, visibility: 'team', status: 'todo' };
}

function declaredTaskMutateOwn(user) {
    const { canMutateTask } = require('./taskPolicy');
    return resolveCapability(user, '/tasks', { type: 'page' }).allowed === true && canMutateTask(user, ownTask(user)) === true;
}

module.exports = {
    SYNTHETIC_NODE_ID,
    registryHas,
    allowed,
    createSyntheticProfileDb,
    membershipUser,
    compatibilityUser,
    classifyScheduleScope,
    scopeLevel,
    declaredScheduleScope,
    declaredScheduleExport,
    effectiveScheduleScope,
    scheduleExportScopePasses,
    declaredTaskVisibility,
    effectiveTaskVisibility,
    taskVisibilityLevel,
    declaredTaskMutateOwn,
    ownTask
};
