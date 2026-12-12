'use strict';

const { resolveCapability } = require('./accountAccessPolicy');
const { ACTION_PERMISSION_BY_KEY } = require('../config/permissionRegistry');

// Implications live in the registry (`impliedBy`, AC-27). The fallback keeps the
// historical hr.staff.manage implication for registries that predate the metadata.
const LEGACY_IMPLIED_BY = Object.freeze({
    'hr.staff.create': ['hr.staff.manage'],
    'hr.staff.profile.edit': ['hr.staff.manage']
});

function impliedByKeys(operation) {
    const declared = ACTION_PERMISSION_BY_KEY?.[operation]?.impliedBy;
    if (Array.isArray(declared) && declared.length) return declared;
    return LEGACY_IMPLIED_BY[operation] || [];
}

function canUse(user, key) {
    return resolveCapability(user, key, { type: 'action' }).allowed === true;
}

/**
 * Resolve which capability lets `user` perform a staff operation.
 * Returns the implying key (e.g. 'hr.staff.manage') when a broader right grants it,
 * the operation key itself for a delegated grant, or null. An explicit deny of the
 * operation always wins over implications.
 */
function resolveStaffOperation(user, operation) {
    const delegated = resolveCapability(user, operation, { type: 'action' });
    if (delegated.source === 'explicit_deny') return null;
    const implying = impliedByKeys(operation).find(key => canUse(user, key));
    if (implying) return implying;
    return delegated.allowed ? operation : null;
}

// ---- AC-27: one guard per staff resource, shared by /api/hr and /api/staff ----

// Delete / archive of a staff card.
function canDeleteStaff(user) {
    return canUse(user, 'hr.staff.manage');
}

// Excel import creates staff cards: the same right as creating one.
function canImportStaff(user) {
    return Boolean(resolveStaffOperation(user, 'hr.staff.create'));
}

// Attendance (fact) reads outside the HR "Today" screen.
function canReadAttendance(user) {
    return canUse(user, 'hr.attendance.view');
}

function requireStaffCapability(check, error) {
    return (req, res, next) => (check(req.user)
        ? next()
        : res.status(403).json({ success: false, error, code: 'HR_CAPABILITY_REQUIRED' }));
}

// ---- AC-10: nobody edits the fields of their own card that define their own scope ----

const SELF_SCOPE_FIELDS = Object.freeze([
    'role_type', 'roleType',
    'secondary_professions', 'secondaryProfessions',
    'company_structure_node_id', 'companyStructureNodeId'
]);

const SELF_SCOPE_ERROR = 'Не можна змінювати професії, вузол структури чи привʼязку акаунта у власній картці. Попросіть іншого HR або директора.';

function bodyTouchesSelfScopeFields(body) {
    if (!body || typeof body !== 'object') return false;
    return SELF_SCOPE_FIELDS.some(field => Object.prototype.hasOwnProperty.call(body, field));
}

async function isOwnStaffCard(db, user, staffId) {
    const userId = Number(user?.id);
    const id = Number(staffId);
    if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(id) || id <= 0) return false;
    const result = await db.query(
        `SELECT EXISTS (
            SELECT 1 FROM employee_profiles
             WHERE user_id = $1 AND staff_id = $2 AND is_active IS TRUE
         ) AS own_card`,
        [userId, id]
    );
    return result.rows[0]?.own_card === true;
}

function isOwnAccount(user, accountUserId) {
    const userId = Number(user?.id);
    return Number.isSafeInteger(userId) && userId > 0 && Number(accountUserId) === userId;
}

function selfScopeForbidden(res) {
    return res.status(403).json({ success: false, code: 'STAFF_SELF_SCOPE_EDIT_FORBIDDEN', error: SELF_SCOPE_ERROR });
}

module.exports = {
    resolveStaffOperation,
    impliedByKeys,
    canDeleteStaff,
    canImportStaff,
    canReadAttendance,
    requireStaffCapability,
    SELF_SCOPE_FIELDS,
    SELF_SCOPE_ERROR,
    bodyTouchesSelfScopeFields,
    isOwnStaffCard,
    isOwnAccount,
    selfScopeForbidden
};
