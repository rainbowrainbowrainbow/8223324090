'use strict';

const { resolveCapability } = require('./accountAccessPolicy');
const { resolveBusinessScope } = require('./businessContext');
const { hasCurrentParkScheduleMembership, parkStaffScheduleRoutePath } = require('./parkStaffScheduleAccess');
const { resolveStaffOperation } = require('./staffOperationAccess');

const DETAIL_PATH = /^\/staff\/[1-9]\d*$/;
const PARK_STAFF_PROFILE_FIELD_LIMITS = Object.freeze({
    name: 100, position: 100, phone: 30, photo_url: 500,
    address: 1000, emergency_contact: 100, emergency_phone: 20, notes: 4000
});
const LIST_FIELDS = [
    'id', 'name', 'department', 'position', 'phone', 'role_type', 'secondary_professions',
    'is_active', 'is_freelance', 'hr_pool_status', 'show_in_schedule', 'termination_date', 'photo_url', 'profile_avatar_url', 'color',
    'company_structure_node_id', 'display_group', 'display_group_label', 'display_groups',
    'display_subgroup', 'display_subgroup_label',
    'has_account', 'has_face_descriptor',
    // Team list signals: nearest planned shift and expiring-document count (no document details).
    'next_shift', 'document_alert_count'
];
const DETAIL_FIELDS = [
    'id', 'name', 'given_name', 'family_name', 'department', 'position', 'phone', 'emergency_contact', 'emergency_phone',
    'role_type', 'secondary_professions', 'hire_date', 'birth_date', 'address', 'is_active',
    'company_structure_node_id', 'photo_url', 'profile_avatar_url', 'notes', 'telegram_id', 'telegram_username',
    'color', 'contract_type', 'skills', 'hr_pool_status', 'show_in_schedule', 'blacklist_reason', 'blacklisted_at',
    'termination_date', 'termination_reason', 'termination_recorded_at', 'termination_recorded_by', 'profile_revision'
];
const PAYROLL_FIELDS = ['hourly_rate', 'rate_unit', 'profession_rates'];

function pick(value, fields) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(fields.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
}

function isParkHrStaffCardRoute(req) {
    const path = parkStaffScheduleRoutePath(req);
    return req.method === 'GET' && (path === '/staff' || DETAIL_PATH.test(path));
}

function canReadParkHrStaffCard(req) {
    return isParkHrStaffCardRoute(req) && hasCurrentParkScheduleMembership(req)
        && resolveCapability(req.user, 'hr.staff.view', { type: 'action' }).allowed;
}

function parkHrStaffCardEditCapability(req) {
    const canAccess = DETAIL_PATH.test(parkStaffScheduleRoutePath(req))
        && hasCurrentParkScheduleMembership(req)
        && resolveBusinessScope(req).canWrite === true
        && resolveCapability(req.user, 'hr.staff.view', { type: 'action' }).allowed;
    return canAccess ? resolveStaffOperation(req.user, 'hr.staff.profile.edit') : null;
}

function projectParkHrStaffCardPayload(path, payload, { includePayroll = false, editCapability = null } = {}) {
    if (payload?.success !== true) return payload;
    if (path === '/staff') {
        return { success: true, data: Array.isArray(payload.data)
            ? payload.data.map(row => {
                const projected = pick(row, LIST_FIELDS);
                if (Array.isArray(row?.schedule_category_memberships)) {
                    projected.schedule_category_memberships = row.schedule_category_memberships.map(item =>
                        pick(item, ['professionKey', 'displayGroup', 'displayGroupLabel', 'subgroupKey', 'subgroupLabel', 'source']));
                }
                if (row?.training_readiness) projected.training_readiness = pick(row.training_readiness,
                    ['total', 'completed', 'percent']);
                return projected;
            }) : [] };
    }
    if (DETAIL_PATH.test(path)) {
        const fields = includePayroll ? [...DETAIL_FIELDS, ...PAYROLL_FIELDS] : DETAIL_FIELDS;
        const projected = pick(payload.data, fields);
        if (includePayroll && Object.hasOwn(projected, 'profession_rates')) {
            projected.profession_rates = Array.isArray(projected.profession_rates)
                ? projected.profession_rates.map(rate => pick(rate, ['profession_key', 'hourly_rate'])) : [];
        }
        return {
            success: true, data: projected,
            staffCardAccess: {
                editableFields: editCapability === 'hr.staff.manage' ? null
                    : editCapability === 'hr.staff.profile.edit' ? Object.keys(PARK_STAFF_PROFILE_FIELD_LIMITS) : []
            }
        };
    }
    return payload;
}

module.exports = {
    isParkHrStaffCardRoute, canReadParkHrStaffCard, parkHrStaffCardEditCapability,
    projectParkHrStaffCardPayload, PARK_STAFF_PROFILE_FIELD_LIMITS
};
