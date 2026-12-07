'use strict';

const { resolveCapability } = require('./accountAccessPolicy');
const { loadMembershipAccess, applyMembershipAccess } = require('./businessMembership');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { isDeepStrictEqual } = require('node:util');
const { parkScheduleResponsibility, isStaffInParkScheduleResponsibility, isMiddleCashier } = require('./parkScheduleResponsibilities');

const BUSINESS_SCHEDULE_ADMIN_ROLES = new Set(['creator', 'director', 'vice_director', 'hr']);

function hasParkScheduleMembership(user) {
    return user?.activeBusinessMembership?.businessContext === DEFAULT_BUSINESS_CONTEXT
        && !user.businessMembershipAccess?.invalid;
}

async function loadStaffScheduleScope(db, user, { attendance = false } = {}) {
    if (!resolveCapability(user, 'hr.schedule.manage').allowed) return { scope: 'read', editableStaffIds: [] };
    const businessWide = resolveCapability(user, 'hr.schedule.scope.business').allowed;
    if (businessWide && BUSINESS_SCHEDULE_ADMIN_ROLES.has(user.role)) return { scope: 'business', editableStaffIds: null };
    const park = hasParkScheduleMembership(user);
    if (park && !attendance) {
        const profile = await db.query(
            `SELECT s.role_type
             FROM employee_profiles ep LEFT JOIN staff s ON s.id = ep.staff_id AND s.is_active IS TRUE
             WHERE ep.user_id = $1 AND ep.is_active IS TRUE`, [user.id]
        );
        const responsibility = profile.rows.length === 1 ? parkScheduleResponsibility(profile.rows[0].role_type) : null;
        if (responsibility) {
            const { rows } = await db.query(
                `SELECT id, role_type, position, secondary_professions FROM staff
                 WHERE is_active IS TRUE
                   AND (role_type = ANY($1::text[]) OR (COALESCE(secondary_professions, '[]'::jsonb) ?| $1::text[])
                        OR (role_type = 'reception' AND $2::boolean))
                 ORDER BY id`,
                [responsibility.professions, Boolean(responsibility.receptionPosition)]
            );
            return parkProfessionScope(profile.rows[0].role_type, responsibility, rows);
        }
        if (profile.rows.length > 1 && profile.rows.some(row => parkScheduleResponsibility(row.role_type))) {
            return { scope: 'team', editableStaffIds: [] };
        }
    }
    if (businessWide) return { scope: 'business', editableStaffIds: null };
    if (!park) return { scope: 'team', editableStaffIds: [] };
    const result = await db.query(`SELECT target.id
        FROM staff target
        WHERE target.is_active IS TRUE AND target.company_structure_node_id IS NOT NULL
          AND target.company_structure_node_id = (
              SELECT MIN(actor_staff.company_structure_node_id)
              FROM employee_profiles ep JOIN staff actor_staff ON actor_staff.id = ep.staff_id
              WHERE ep.user_id = $1 AND ep.is_active IS TRUE AND actor_staff.is_active IS TRUE
              HAVING COUNT(*) = 1
          ) ORDER BY target.id`, [user.id]);
    return { scope: 'team', editableStaffIds: result.rows.map(row => Number(row.id)) };
}

async function loadWritableStaffScheduleScope(client, user, staffId) {
    const scope = await loadStaffScheduleScope(client, user);
    if (scope.scope === 'business' || !canWriteScheduleTargets(scope, [staffId])) return scope;
    return loadLockedTeamScheduleScope(client, user, [staffId]);
}

function parkProfessionScope(profession, responsibility, rows) {
    return {
        scope: 'team',
        editableStaffIds: rows.filter(row => isStaffInParkScheduleResponsibility(row, responsibility)).map(row => Number(row.id)),
        parkScheduleResponsibleProfession: profession,
        middleCashierStaffIds: rows.filter(row => isMiddleCashier(row, responsibility)).map(row => Number(row.id))
    };
}

function canWriteScheduleSegments(scope, staffId, segments) {
    const responsibility = parkScheduleResponsibility(scope?.parkScheduleResponsibleProfession);
    if (!responsibility) return true;
    const middleCashier = scope.middleCashierStaffIds.includes(Number(staffId));
    return segments.every(segment => [segment.professionKey, ...(segment.additionalProfessionKeys || [])]
        .every(profession => responsibility.professions.includes(profession) || (middleCashier && profession === 'reception')));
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
    return scope?.scope === 'business' || (scope?.scope === 'team' && scope.editableStaffIds.length > 0
        && staffIds.every(id => scope.editableStaffIds.includes(Number(id))));
}

async function loadLockedTeamScheduleScope(client, user, staffIds, { attendance = false } = {}) {
    const denied = { scope: 'team', editableStaffIds: [] };
    if (!hasParkScheduleMembership(user)) return denied;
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
    if (membershipLock.rows.length !== 1) return denied;
    const currentAccess = await loadMembershipAccess(client, user, DEFAULT_BUSINESS_CONTEXT);
    if (currentAccess.invalid || !currentAccess.activeMembership) return denied;
    const currentUser = applyMembershipAccess(user, currentAccess);
    if (!resolveCapability(currentUser, 'hr.schedule.manage').allowed) return denied;
    const profile = await client.query(
        `SELECT staff_id FROM employee_profiles WHERE user_id = $1 AND is_active IS TRUE
         ORDER BY id FOR SHARE`, [user.id]
    );
    const actorStaffId = Number(profile.rows[0]?.staff_id);
    if (profile.rows.length !== 1 || !Number.isSafeInteger(actorStaffId) || actorStaffId <= 0) return denied;
    const ids = [...new Set([actorStaffId, ...staffIds.map(Number)])].sort((a, b) => a - b);
    const result = await client.query(
        `SELECT id, is_active, company_structure_node_id, role_type, position, secondary_professions FROM staff
         WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [ids]
    );
    const actor = result.rows.find(row => Number(row.id) === actorStaffId);
    if (!actor?.is_active) return denied;
    const responsibility = attendance ? null : parkScheduleResponsibility(actor.role_type);
    if (responsibility) {
        return parkProfessionScope(actor.role_type, responsibility, result.rows.filter(row => row.is_active));
    }
    if (!actor.company_structure_node_id) return denied;
    return { scope: 'team', editableStaffIds: result.rows.filter(row => row.is_active
        && row.company_structure_node_id === actor.company_structure_node_id).map(row => Number(row.id)) };
}

function createStaffScheduleScopeGuard(db) {
    return async (req, res, next) => {
        const path = String(req.path || '/').replace(/\/$/, '') || '/';
        const read = ['GET', 'HEAD'].includes(req.method);
        const isSchedule = path === '/schedule' || path.startsWith('/schedule/') || /^\/\d+\/shift-preferences$/.test(path);
        if (!(isSchedule || (read && path === '/'))) return next();
        try {
            const scope = await loadStaffScheduleScope(db, req.user);
            req.staffScheduleScope = scope;
            if (path === '/schedule/export-xlsx' && scope.scope !== 'business') return res.status(403).json({ success: false,
                code: 'schedule_export_scope_required', error: 'Експорт повного графіка потребує окремого доступу до всього бізнесу.' });
            if (read || scope.scope === 'business') return next();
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

module.exports = { loadStaffScheduleScope, loadWritableStaffScheduleScope, createStaffScheduleScopeGuard,
    canWriteScheduleTargets, loadLockedTeamScheduleScope, canWriteScheduleSegments,
    preservesOtherScheduleSegments, schedulePlanWithLegacyFallback };
