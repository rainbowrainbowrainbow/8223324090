'use strict';

// One shared staff schedule scope resolver (access audit 2026-12-11, AC-02..AC-09).
//
// Scope comes only from registry rights, checked in this order:
//   1. hr.schedule.scope.business   -> every staff member;
//   2. hr.schedule.scope.profession -> staff in the professions of the Park responsibility map,
//                                      for all of the account's active profiles (union);
//   3. team (hr.schedule.manage alone) -> staff in the account's structure nodes and all their sub-nodes.
// HR data (profiles, profession, structure node) decides only "who" inside a profession or team scope.
// Plan, attendance, shifts and leave all use this resolver.

const { resolveCapability } = require('./accountAccessPolicy');
const { loadMembershipAccess, applyMembershipAccess } = require('./businessMembership');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { isDeepStrictEqual } = require('node:util');
const { combineParkScheduleResponsibilities, isStaffInParkScheduleResponsibility,
    isMiddleCashier } = require('./parkScheduleResponsibilities');
const { normalizeStaffCompanyStructurePayload } = require('./staffDisplayGroups');
const { loadScheduleDayLockState, kyivDateString } = require('./scheduleDayLock');

const SCHEDULE_SCOPES = Object.freeze(['business', 'profession', 'team']);
const WRITABLE_SCOPES = new Set(SCHEDULE_SCOPES);

function can(user, key) {
    return resolveCapability(user, key, { type: 'action' }).allowed === true;
}

function hasParkScheduleMembership(user) {
    return user?.activeBusinessMembership?.businessContext === DEFAULT_BUSINESS_CONTEXT
        && !user.businessMembershipAccess?.invalid;
}

// Which scope the registry grants; no HR data is read here.
function resolveScheduleScopeRight(user) {
    if (!can(user, 'hr.schedule.manage')) return 'read';
    if (can(user, 'hr.schedule.scope.business')) return 'business';
    if (can(user, 'hr.schedule.scope.profession')) return 'profession';
    return 'team';
}

function canExportStaffSchedule(user) {
    return can(user, 'hr.schedule.view') && can(user, 'hr.schedule.export');
}

function readScope() {
    return { scope: 'read', editableStaffIds: [] };
}

function businessScope() {
    return { scope: 'business', editableStaffIds: null };
}

function structureNodeWithDescendants(structureValue, rootIds) {
    const roots = [...new Set(rootIds.filter(Boolean).map(String))];
    if (!roots.length) return [];
    const { nodes } = normalizeStaffCompanyStructurePayload(structureValue);
    const children = new Map();
    for (const node of nodes) {
        if (!node.parentId) continue;
        if (!children.has(node.parentId)) children.set(node.parentId, []);
        children.get(node.parentId).push(node.id);
    }
    const seen = new Set(roots);
    const queue = [...roots];
    while (queue.length) {
        for (const child of children.get(queue.shift()) || []) {
            if (seen.has(child)) continue;
            seen.add(child);
            queue.push(child);
        }
    }
    return [...seen].sort();
}

function professionScope(responsibility, rows) {
    return {
        scope: 'profession',
        editableStaffIds: rows.filter(row => row.is_active !== false && isStaffInParkScheduleResponsibility(row, responsibility))
            .map(row => Number(row.id)),
        scheduleProfessions: [...responsibility.professions],
        scheduleResponsibilities: [...responsibility.owners],
        middleCashierStaffIds: rows.filter(row => row.is_active !== false && isMiddleCashier(row, responsibility))
            .map(row => Number(row.id))
    };
}

function teamScope(nodeIds, rows) {
    const nodes = new Set(nodeIds);
    return {
        scope: 'team',
        editableStaffIds: rows.filter(row => row.is_active !== false && row.company_structure_node_id
            && nodes.has(String(row.company_structure_node_id))).map(row => Number(row.id))
    };
}

async function loadStructureValue(db) {
    const result = await db.query("SELECT value FROM settings WHERE key = 'hr_company_structure'");
    return result.rows[0]?.value || {};
}

// `options.attendance` is accepted for older callers and ignored: attendance uses the same scope (AC-05).
async function loadStaffScheduleScope(db, user, _options = {}) {
    const right = resolveScheduleScopeRight(user);
    if (right === 'read') return readScope();
    if (right === 'business') return businessScope();
    const actor = await db.query(
        `SELECT s.id, s.role_type, s.company_structure_node_id
         FROM employee_profiles ep JOIN staff s ON s.id = ep.staff_id AND s.is_active IS TRUE
         WHERE ep.user_id = $1 AND ep.is_active IS TRUE ORDER BY s.id`, [user.id]
    );
    if (right === 'profession') {
        const responsibility = combineParkScheduleResponsibilities(actor.rows.map(row => row.role_type));
        if (responsibility) {
            const { rows } = await db.query(
                `SELECT id, role_type, position, secondary_professions FROM staff
                 WHERE is_active IS TRUE
                   AND (role_type = ANY($1::text[]) OR (COALESCE(secondary_professions, '[]'::jsonb) ?| $1::text[])
                        OR (role_type = 'reception' AND $2::boolean))
                 ORDER BY id`,
                [responsibility.professions, Boolean(responsibility.receptionPosition)]
            );
            return professionScope(responsibility, rows);
        }
        // No responsibility profession on any profile: the profession right falls back to the team scope.
    }
    const roots = actor.rows.map(row => row.company_structure_node_id);
    if (!roots.some(Boolean)) return teamScope([], []);
    const nodeIds = structureNodeWithDescendants(await loadStructureValue(db), roots);
    const { rows } = await db.query(
        `SELECT id, company_structure_node_id FROM staff
         WHERE is_active IS TRUE AND company_structure_node_id = ANY($1::text[]) ORDER BY id`, [nodeIds]
    );
    return teamScope(nodeIds, rows);
}

async function loadWritableStaffScheduleScope(client, user, staffId) {
    const scope = await loadStaffScheduleScope(client, user);
    if (scope.scope === 'business' || !canWriteScheduleTargets(scope, [staffId])) return scope;
    return loadLockedStaffScheduleScope(client, user, [staffId]);
}

async function lockCurrentScheduleUser(client, user) {
    if (!hasParkScheduleMembership(user)) return user;
    // Keep the membership, profile linkage and staff professions stable until this transaction commits.
    const membershipLock = await client.query(
        `SELECT bm.user_id FROM business_memberships bm
          JOIN businesses b ON b.id = bm.business_id AND b.organization_id = bm.organization_id
          JOIN organization_memberships om ON om.user_id = bm.user_id AND om.organization_id = b.organization_id
          JOIN organizations o ON o.id = b.organization_id
         WHERE bm.user_id = $1 AND b.context_key = $2 AND bm.is_active IS TRUE AND om.is_active IS TRUE
           AND b.status = 'active' AND o.status = 'active'
         FOR SHARE OF bm, b, om, o`,
        [user.id, DEFAULT_BUSINESS_CONTEXT]
    );
    if (membershipLock.rows.length !== 1) return null;
    const currentAccess = await loadMembershipAccess(client, user, DEFAULT_BUSINESS_CONTEXT);
    if (currentAccess.invalid || !currentAccess.activeMembership) return null;
    return applyMembershipAccess(user, currentAccess);
}

// Re-resolves the scope inside the caller's transaction and locks the actor's and targets' staff rows.
// editableStaffIds is limited to the requested targets.
async function loadLockedStaffScheduleScope(client, user, staffIds, _options = {}) {
    const currentUser = await lockCurrentScheduleUser(client, user);
    if (!currentUser) return readScope();
    const right = resolveScheduleScopeRight(currentUser);
    if (right === 'read') return readScope();
    const targets = [...new Set(staffIds.map(Number))].filter(id => Number.isSafeInteger(id) && id > 0);
    if (right === 'business') {
        if (targets.length) {
            await client.query('SELECT id FROM staff WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [targets]);
        }
        return businessScope();
    }
    const profile = await client.query(
        `SELECT staff_id FROM employee_profiles WHERE user_id = $1 AND is_active IS TRUE
         ORDER BY id FOR SHARE`, [user.id]
    );
    const actorStaffIds = profile.rows.map(row => Number(row.staff_id)).filter(id => Number.isSafeInteger(id) && id > 0);
    if (!actorStaffIds.length) return right === 'profession' ? professionScope({ owners: [], professions: [] }, []) : teamScope([], []);
    const ids = [...new Set([...actorStaffIds, ...targets])].sort((a, b) => a - b);
    const result = await client.query(
        `SELECT id, is_active, company_structure_node_id, role_type, position, secondary_professions FROM staff
         WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [ids]
    );
    const actorRows = result.rows.filter(row => row.is_active && actorStaffIds.includes(Number(row.id)));
    const targetRows = result.rows.filter(row => row.is_active && targets.includes(Number(row.id)));
    if (right === 'profession') {
        const responsibility = combineParkScheduleResponsibilities(actorRows.map(row => row.role_type));
        if (responsibility) return professionScope(responsibility, targetRows);
    }
    const roots = actorRows.map(row => row.company_structure_node_id);
    if (!roots.some(Boolean)) return teamScope([], []);
    const nodeIds = structureNodeWithDescendants(await loadStructureValue(client), roots);
    return teamScope(nodeIds, targetRows);
}

function canWriteScheduleSegments(scope, staffId, segments) {
    if (scope?.scope !== 'profession') return true;
    const professions = scope.scheduleProfessions || [];
    const middleCashier = (scope.middleCashierStaffIds || []).includes(Number(staffId));
    return segments.every(segment => [segment.professionKey, ...(segment.additionalProfessionKeys || [])]
        .every(profession => professions.includes(profession) || (middleCashier && profession === 'reception')));
}

function schedulePlanWithLegacyFallback(loaded, mirror, fallbackProfession) {
    if (loaded) return loaded.plan;
    if (!['working', 'remote'].includes(mirror?.status)) return null;
    return { status: mirror.status, segments: [{ professionKey: mirror.profession_key || fallbackProfession }] };
}

function preservesOtherScheduleSegments(scope, staffId, before, after) {
    const outside = plan => (plan?.segments || []).filter(segment => !canWriteScheduleSegments(scope, staffId, [segment]))
        .map(segment => {
            const { id, segmentIndex, ...schedule } = segment;
            return schedule;
        });
    const previous = outside(before);
    const next = outside(after);
    return isDeepStrictEqual(previous, next) && (!previous.length || before.status === after.status);
}

function canWriteScheduleTargets(scope, staffIds) {
    if (scope?.scope === 'business') return true;
    if (!WRITABLE_SCOPES.has(scope?.scope) || !Array.isArray(scope.editableStaffIds) || !scope.editableStaffIds.length) return false;
    return staffIds.every(id => scope.editableStaffIds.includes(Number(id)));
}

// The schedule access contract every schedule read returns (AC-07). The UI builds editing,
// copy/fill week and export only from it. With dayLock it also carries the past-day lock (Г21):
// the server's today, whether past days are closed and the caller's open grants.
function buildScheduleAccess(user, scope, dayLock = null) {
    const resolved = scope || readScope();
    const writable = WRITABLE_SCOPES.has(resolved.scope);
    return {
        scope: resolved.scope,
        editableStaffIds: resolved.scope === 'business' ? null
            : (Array.isArray(resolved.editableStaffIds) ? resolved.editableStaffIds.map(Number) : []),
        canExport: canExportStaffSchedule(user),
        canCopyAll: writable && resolved.scope === 'business',
        ...(resolved.scope === 'profession' ? { scheduleProfessions: resolved.scheduleProfessions || [] } : {}),
        ...(dayLock ? { dayLock } : {})
    };
}

// When the lock state cannot be read, the page shows past days as closed: the server refuses them anyway.
function failSafeScheduleDayLock() {
    return { enabled: true, today: kyivDateString(), grants: [] };
}

async function loadScheduleDayLockOrFailSafe(db, user) {
    if (!db) return failSafeScheduleDayLock();
    try {
        return await loadScheduleDayLockState(db, user);
    } catch {
        return failSafeScheduleDayLock();
    }
}

// The lock state is read only for a successful schedule answer, so refused reads still make no query.
function scheduleAccessResponse(req, res, db = null) {
    const sendJson = res.json.bind(res);
    res.json = payload => {
        if (payload && typeof payload === 'object' && payload.success === true && req.staffScheduleScope) {
            loadScheduleDayLockOrFailSafe(db, req.user).then(dayLock => {
                const access = buildScheduleAccess(req.user, req.staffScheduleScope, dayLock);
                const previous = payload.scheduleAccess && typeof payload.scheduleAccess === 'object' ? payload.scheduleAccess : {};
                sendJson({ ...payload, scheduleAccess: { ...previous, ...access,
                    ...(previous.readOnly === true ? { canExport: false, canCopyAll: false } : {}) } });
            }).catch(() => {});
            return res;
        }
        return sendJson(payload);
    };
}

function createStaffScheduleScopeGuard(db) {
    return async (req, res, next) => {
        const path = String(req.path || '/').replace(/\/$/, '') || '/';
        const read = ['GET', 'HEAD'].includes(req.method);
        const isSchedule = path === '/schedule' || path.startsWith('/schedule/') || /^\/\d+\/shift-preferences$/.test(path);
        if (!(isSchedule || (read && path === '/'))) return next();
        try {
            if (path === '/schedule/export-xlsx') {
                if (!canExportStaffSchedule(req.user)) return res.status(403).json({ success: false,
                    code: 'schedule_export_forbidden', error: 'Експорт графіка потребує окремого права на експорт графіка.' });
                return next();
            }
            const scope = await loadStaffScheduleScope(db, req.user);
            req.staffScheduleScope = scope;
            if (read) {
                if (path === '/' || path === '/schedule') scheduleAccessResponse(req, res, db);
                return next();
            }
            if (scope.scope === 'business') return next();
            if (scope.scope === 'read') return res.status(403).json({ success: false, code: 'schedule_write_forbidden' });
            let ids = [];
            if (path === '/schedule') ids = [req.body?.staffId ?? req.body?.staff_id];
            else if (path === '/schedule/bulk') ids = (req.body?.entries || []).map(row => row.staffId ?? row.staff_id);
            else if (path === '/schedule/copy-week') {
                // The route resolves and authorizes the actual raw department targets.
                const department = String(req.body?.department || '').trim();
                if (department && department !== 'all' && !(req.body?.staffIds ?? req.body?.staff_ids)) return next();
                ids = req.body?.staffIds || req.body?.staff_ids || [];
            }
            else if (/^\/\d+\/shift-preferences$/.test(path)) ids = [path.split('/')[1]];
            else {
                const match = path.match(/^\/schedule\/(\d+)\/(replace|replacement-clear)$/);
                if (match) {
                    const result = await db.query(`SELECT ss.staff_id, hs.original_staff_id
                        FROM staff_schedule ss LEFT JOIN hr_shifts hs
                          ON hs.staff_id = ss.staff_id AND hs.shift_date::text = LEFT(ss.date::text, 10)
                        WHERE ss.id = $1`, [match[1]]);
                    ids = result.rows.flatMap(row => [row.staff_id, row.original_staff_id].filter(Boolean));
                    if (match[2] === 'replace') {
                        if (req.body?.preview === true && Array.isArray(req.body.staff)) ids.push(...req.body.staff);
                        else ids.push(req.body?.replacement_staff_id ?? req.body?.replacementStaffId);
                    }
                }
            }
            if (!Array.isArray(ids) || !ids.length || ids.some(id => !scope.editableStaffIds.includes(Number(id)))) {
                return res.status(403).json({ success: false, code: 'schedule_team_scope_required',
                    error: 'Цей працівник поза вашою зоною відповідальності за графік.' });
            }
            return next();
        } catch (error) { return next(error); }
    };
}

module.exports = { SCHEDULE_SCOPES, resolveScheduleScopeRight, canExportStaffSchedule, buildScheduleAccess,
    loadStaffScheduleScope, loadWritableStaffScheduleScope, createStaffScheduleScopeGuard,
    canWriteScheduleTargets, loadLockedStaffScheduleScope, scheduleAccessResponse,
    // Older name kept for callers that are wired by other streams (routes/hr.js).
    loadLockedTeamScheduleScope: loadLockedStaffScheduleScope,
    canWriteScheduleSegments, preservesOtherScheduleSegments, schedulePlanWithLegacyFallback,
    structureNodeWithDescendants };
