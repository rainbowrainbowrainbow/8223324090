'use strict';

const { BUSINESS_SCOPE_SINGLE, DEFAULT_BUSINESS_CONTEXT, resolveBusinessScope } = require('./businessContext');
const { userBusinessModuleState } = require('./businessModuleRegistry');
const { recordCompatibilityTelemetrySafe } = require('./businessCutover');
const { canCreateParkStaff, canUseParkStaffSchedule, hasCurrentParkScheduleMembership, parkStaffScheduleRoutePath } = require('./parkStaffScheduleAccess');
const { projectParkStaffSchedulePayload } = require('./parkStaffScheduleProjection');
const { isParkHrStaffCardRoute, canReadParkHrStaffCard, parkHrStaffCardEditCapability,
    projectParkHrStaffCardPayload } = require('./parkHrStaffCardRead');
const { isParkHrMonthlyReportRoute, canReadParkHrMonthlyReport, projectParkHrMonthlyReport } = require('./parkHrMonthlyReportRead');
const { canReadParkCheckinJournal, projectParkCheckinJournal } = require('./parkStaffCheckinJournalRead');
const { isParkHrOnboardingRoute, canReadParkHrOnboarding, projectParkHrOnboardingPayload } = require('./parkHrOnboardingRead');
const { isParkHrCompanyStructureRoute, canReadParkHrCompanyStructure,
    projectParkHrCompanyStructurePayload } = require('./parkHrCompanyStructureRead');
const { canUseParkLegacySurface } = require('./parkLegacyModuleAccess');
const { resolveCapability } = require('./accountAccessPolicy');
const { canDeleteParkHrStaff } = require('./parkHrStaffDeletionAccess');
const { canUseParkHrStaffWorkflow, staffWorkflowAvailability } = require('./parkHrStaffWorkflowAccess');
const { onlyCompanyOfSeparateCopy, opensFullProfessions, separateCopySectionAccess } = require('./separateCopySections');

const SURFACES = Object.freeze({
    catalogs: { code: 'catalogs_not_migrated', label: 'Спільні каталоги' },
    booking_templates: { code: 'booking_templates_not_migrated', label: 'Шаблони бронювань' },
    recurring: { code: 'recurring_not_migrated', label: 'Повторювані бронювання' },
    finance_salary: { code: 'finance_salary_not_migrated', label: 'Спільні звіти зарплат' },
    payroll: { code: 'payroll_not_migrated', label: 'Розрахунки зарплат' },
    staff: { code: 'staff_not_migrated', label: 'Спільні дані працівників' },
    certificates: { code: 'certificates_not_migrated', label: 'Спільний реєстр сертифікатів' },
    art: { code: 'art_not_migrated', label: 'Спільні Art-матеріали' },
    contractors_procurement: { code: 'contractors_procurement_not_migrated', label: 'Спільні підрядники та закупівлі' },
    warehouse_photo_intake: { code: 'warehouse_photo_intake_not_migrated', label: 'Спільні чернетки фото складу' },
    chat: { code: 'chat_not_migrated', label: 'Спільний чат' },
    kleshnya: { code: 'kleshnya_not_migrated', label: 'Спільний AI-помічник' },
    finance_notifications: { code: 'finance_notifications_not_migrated', label: 'Спільні сповіщення про дохід' }
});

function unavailable(surface) {
    const descriptor = SURFACES[surface];
    if (!descriptor) throw new TypeError('Unknown legacy business surface');
    return { available: false, status: 403, code: descriptor.code,
        message: `${descriptor.label} тимчасово недоступні в цьому кабінеті до розмежування даних за бізнесами.` };
}

function available() {
    return { available: true, status: 200, code: null, message: null };
}

function parkScheduleAccessMetadata(req) {
    const { buildScheduleAccess } = require('./staffScheduleScope');
    return {
        ...buildScheduleAccess(req.user, req.staffScheduleScope),
        readOnly: false,
        editable: resolveCapability(req.user, 'hr.schedule.manage', { type: 'action' }).allowed,
        businessContext: DEFAULT_BUSINESS_CONTEXT,
        owner: 'park',
        source: 'park_staff_schedule_ownership',
        ...(canCreateParkStaff(req) ? { canCreateStaff: true } : {})
    };
}

function legacyTelemetry(db, businessContext, authoritySource, outcome) {
    recordCompatibilityTelemetrySafe(db, {
        businessContext: typeof businessContext === 'string' && businessContext.trim() ? businessContext.trim().toLowerCase() : 'unknown',
        entryFamily: 'service',
        decisionStage: 'domain',
        authoritySource,
        outcome
    });
}

function legacyBusinessSurfaceAccess(req, surface = 'catalogs') {
    const denied = unavailable(surface);
    if (!req?.user) return { available: false, status: 401, code: 'auth_required', message: 'Потрібна авторизація.' };
    const scope = resolveBusinessScope(req);
    if (scope.invalid) return { available: false, status: 403, code: scope.reason || 'business_scope_unavailable',
        message: 'Вибраний бізнес недоступний для цього облікового запису.' };
    const access = req.user.businessMembershipAccess;
    const business = access?.registry?.find(item => item.businessContext === DEFAULT_BUSINESS_CONTEXT);
    // Only a server-resolved pre-cutover Park request may keep legacy behavior.
    // A different compatible context or revoked membership cannot restore this namespace.
    if (scope.mode !== BUSINESS_SCOPE_SINGLE || scope.activeContext !== DEFAULT_BUSINESS_CONTEXT
        || !access || access.invalid) return denied;
    if (surface === 'catalogs' && access.membershipEnabled === true) {
        const moduleState = userBusinessModuleState(req.user, DEFAULT_BUSINESS_CONTEXT, 'catalogs');
        return moduleState.available ? available() : denied;
    }
    if (surface === 'chat') return access.membershipEnabled === true
        && canUseParkLegacySurface(req, surface, scope) ? available() : denied;
    if (access.membershipEnabled === true && canUseParkLegacySurface(req, surface, scope)) return available();
    if (access.membershipEnabled !== false
        || (business && (business.accessMode !== 'compatibility' || business.active !== true))) return denied;
    return available();
}

function canAccessParkStaffAccounts(req, { write = false } = {}) {
    return (!write || resolveBusinessScope(req).canWrite === true)
        && (hasCurrentParkScheduleMembership(req) || legacyBusinessSurfaceAccess(req, 'staff').available);
}

function requireParkStaffAccounts(req, res, next) {
    if (canAccessParkStaffAccounts(req, { write: !['GET', 'HEAD'].includes(req.method) })) return next();
    return res.status(403).json({ success: false, code: 'park_staff_context_required',
        error: 'Дія з картками співробітників доступна лише в ПАРК.' });
}

function requireLegacyBusinessSurface(surface, { parkScheduleRouter = null, parkHrStaffCardRead = false,
    parkHrMonthlyReportRead = false, parkCheckinJournalRead = false, parkHrOnboardingRead = false,
    parkHrCompanyStructureRead = false } = {}) {
    unavailable(surface); // Reject a programming error when mounting, not during a request.
    if (parkScheduleRouter && (surface !== 'staff' || !['staff', 'hr'].includes(parkScheduleRouter))) {
        throw new TypeError('Park schedule recovery must be mounted on a staff or HR surface');
    }
    if (parkHrStaffCardRead && (surface !== 'staff' || parkScheduleRouter !== 'hr')) {
        throw new TypeError('Park HR staff card recovery must be mounted on the HR staff surface');
    }
    if (parkHrMonthlyReportRead && (surface !== 'staff' || parkScheduleRouter !== 'hr')) {
        throw new TypeError('Park HR monthly report recovery must be mounted on the HR staff surface');
    }
    if (parkCheckinJournalRead && (surface !== 'staff' || parkScheduleRouter !== 'staff')) {
        throw new TypeError('Park check-in journal must be mounted on the staff surface');
    }
    if (parkHrOnboardingRead && (surface !== 'staff' || parkScheduleRouter !== 'hr')) {
        throw new TypeError('Park HR onboarding recovery must be mounted on the HR staff surface');
    }
    if (parkHrCompanyStructureRead && (surface !== 'staff' || parkScheduleRouter !== 'hr')) {
        throw new TypeError('Park HR company structure read must be mounted on the HR staff surface');
    }
    return (req, res, next) => {
        if (surface === 'staff' && parkScheduleRouter === 'hr' && req.parkHrHiringAccess === true) return next();
        const access = legacyBusinessSurfaceAccess(req, surface);
        const journalPath = parkCheckinJournalRead && parkStaffScheduleRoutePath(req) === '/checkins';
        const enableJournalRead = () => {
            const sendJson = res.json.bind(res);
            res.json = payload => sendJson(projectParkCheckinJournal(payload));
            return next();
        };
        const enableCompanyStructureRead = () => {
            const sendJson = res.json.bind(res);
            const canWrite = canUseParkHrStaffWorkflow({ user: req.user, method: 'PUT', path: req.path,
                query: req.query, headers: req.headers });
            res.json = payload => sendJson(projectParkHrCompanyStructurePayload(payload, canWrite || (
                access.available && resolveBusinessScope(req).canWrite === true
                && resolveCapability(req.user, 'hr.staff.manage', { type: 'action' }).allowed)));
            return next();
        };
        const enableOnboardingRead = () => {
            const routePath = parkStaffScheduleRoutePath(req);
            const sendJson = res.json.bind(res);
            req.parkHrOnboardingRead = true;
            const canWrite = resolveBusinessScope(req).canWrite === true
                && resolveCapability(req.user, 'hr.staff.manage', { type: 'action' }).allowed;
            req.parkHrOnboardingManage = canWrite;
            res.json = payload => sendJson(projectParkHrOnboardingPayload(routePath, payload, canWrite));
            return next();
        };
        if (access.available) {
            if (parkHrStaffCardRead && req.method === 'GET' && parkStaffScheduleRoutePath(req) === '/staff') {
                const sendJson = res.json.bind(res);
                res.json = payload => sendJson(payload?.success
                    ? { ...payload, staffCardAccess: { ...payload.staffCardAccess, workflows: staffWorkflowAvailability(req) } }
                    : payload);
            }
            if (parkHrCompanyStructureRead && isParkHrCompanyStructureRoute(req)) {
                if (canReadParkHrCompanyStructure(req)) return enableCompanyStructureRead();
                const denied = unavailable(surface);
                return res.status(denied.status).json({ success: false, code: denied.code, error: denied.message });
            }
            if (journalPath) {
                if (canReadParkCheckinJournal(req)) return enableJournalRead();
                const denied = unavailable(surface);
                return res.status(denied.status).json({ success: false, code: denied.code, error: denied.message });
            }
            if (parkHrOnboardingRead && isParkHrOnboardingRoute(req) && !canReadParkHrOnboarding(req)) {
                const denied = unavailable(surface);
                return res.status(denied.status).json({ success: false, code: denied.code, error: denied.message });
            }
            if (parkHrOnboardingRead && isParkHrOnboardingRoute(req)) {
                return enableOnboardingRead();
            }
            if (parkHrMonthlyReportRead && isParkHrMonthlyReportRoute(req) && !canReadParkHrMonthlyReport(req)) {
                const denied = unavailable(surface);
                return res.status(denied.status).json({ success: false, code: denied.code, error: denied.message });
            }
            if (parkHrMonthlyReportRead && isParkHrMonthlyReportRoute(req)) {
                const sendJson = res.json.bind(res);
                req.parkHrMonthlyReportRead = true;
                res.json = payload => sendJson(projectParkHrMonthlyReport(payload));
            }
            if (parkHrStaffCardRead && isParkHrStaffCardRoute(req) && !canReadParkHrStaffCard(req)) {
                const denied = unavailable(surface);
                return res.status(denied.status).json({ success: false, code: denied.code, error: denied.message });
            }
            return next();
        }
        if (access.code === 'staff_not_migrated' && parkScheduleRouter === 'hr' && opensFullProfessions(req)) return next();
        // Both import endpoints apply the same creator/director guard in the staff router.
        if (access.code === 'staff_not_migrated' && parkScheduleRouter === 'staff'
            && ((req.method === 'GET' && parkStaffScheduleRoutePath(req) === '/import-excel/access')
                || (req.method === 'POST' && parkStaffScheduleRoutePath(req) === '/import-excel'))
            && hasCurrentParkScheduleMembership(req) && resolveBusinessScope(req).canWrite === true) return next();
        if (access.code === 'staff_not_migrated' && journalPath && canReadParkCheckinJournal(req)) {
            return enableJournalRead();
        }
        if (access.code === 'staff_not_migrated' && parkHrCompanyStructureRead
            && canReadParkHrCompanyStructure(req)) {
            return enableCompanyStructureRead();
        }
        if (access.code === 'staff_not_migrated' && parkHrMonthlyReportRead && canReadParkHrMonthlyReport(req)) {
            const sendJson = res.json.bind(res);
            req.parkHrMonthlyReportRead = true;
            res.json = payload => sendJson(projectParkHrMonthlyReport(payload));
            return next();
        }
        if (access.code === 'staff_not_migrated' && parkHrOnboardingRead && canReadParkHrOnboarding(req)) {
            return enableOnboardingRead();
        }
        if (access.code === 'staff_not_migrated' && parkScheduleRouter === 'staff'
            && req.method === 'POST' && /^\/[1-9]\d*\/link$/.test(parkStaffScheduleRoutePath(req))
            && canAccessParkStaffAccounts(req, { write: true })
            && resolveCapability(req.user, 'manage_accounts', { type: 'action' }).allowed) return next();
        if (access.code === 'staff_not_migrated' && parkScheduleRouter === 'staff'
            && hasCurrentParkScheduleMembership(req)
            && resolveCapability(req.user, 'manage_accounts', { type: 'action' }).allowed
            && resolveCapability(req.user, 'hr.staff.manage', { type: 'action' }).allowed
            && ((req.method === 'GET' && parkStaffScheduleRoutePath(req) === '/link-status')
                || (req.method === 'POST' && parkStaffScheduleRoutePath(req) === '/bulk-create-accounts'
                    && canAccessParkStaffAccounts(req, { write: true })))) return next();
        if (access.code === 'staff_not_migrated' && canUseParkStaffSchedule(req, parkScheduleRouter)) {
            const routePath = parkStaffScheduleRoutePath(req);
            const sendJson = res.json.bind(res);
            res.json = payload => {
                const projected = projectParkStaffSchedulePayload(parkScheduleRouter, routePath, payload, {
                    method: req.method,
                    separateCopy: onlyCompanyOfSeparateCopy(req.user),
                    includePayroll: resolveCapability(req.user, 'hr.payroll.view', { type: 'action' }).allowed
                });
                if (projected?.success === true && req.method === 'GET' && parkScheduleRouter === 'staff' && ['/', '/schedule'].includes(routePath)) {
                    return sendJson({ ...projected, scheduleAccess: parkScheduleAccessMetadata(req) });
                }
                if (projected?.success === true && parkScheduleRouter === 'hr' && routePath === '/today') {
                    return sendJson({ ...projected, todayAccess: { readOnly: true, businessContext: DEFAULT_BUSINESS_CONTEXT } });
                }
                return sendJson(projected);
            };
            return next();
        }
        if (access.code === 'staff_not_migrated' && parkHrStaffCardRead && canDeleteParkHrStaff(req)) return next();
        if (access.code === 'staff_not_migrated' && parkHrStaffCardRead && canUseParkHrStaffWorkflow(req)) return next();
        if (access.code === 'staff_not_migrated' && parkHrStaffCardRead
            && (canReadParkHrStaffCard(req) || (req.method === 'PUT' && parkHrStaffCardEditCapability(req)))) {
            const routePath = parkStaffScheduleRoutePath(req);
            const sendJson = res.json.bind(res);
            res.json = payload => {
                const projected = projectParkHrStaffCardPayload(routePath, payload, {
                    includePayroll: req.method === 'GET' && resolveCapability(req.user, 'hr.payroll.view', { type: 'action' }).allowed,
                    editCapability: parkHrStaffCardEditCapability(req)
                });
                if (routePath === '/staff' && projected?.success) {
                    projected.staffCardAccess = { canCreate: canCreateParkStaff(req), workflows: staffWorkflowAvailability(req) };
                }
                return sendJson(projected);
            };
            return next();
        }
        // Last, so that the narrower Park lanes above keep their own projections.
        const copyAccess = access.code === 'staff_not_migrated' ? separateCopySectionAccess(req, parkScheduleRouter) : null;
        if (copyAccess === 'open') return next();
        if (copyAccess === 'no_right') {
            return res.status(403).json({ success: false, code: 'STAFF_RIGHT_REQUIRED', error: 'Немає права на цю дію.' });
        }
        return res.status(access.status).json({ success: false, code: access.code, error: access.message });
    };
}

// Internal callers must supply an already-authorized stored/request context.
// Missing context never manufactures Park, and the registry is read on each call.
async function loadLegacyBusinessSurfaceAccess(db, businessContext, surface = 'catalogs') {
    const denied = unavailable(surface);
    if (typeof businessContext !== 'string' || businessContext.trim().toLowerCase() !== DEFAULT_BUSINESS_CONTEXT) return denied;
    try {
        const result = await db.query(
            `SELECT b.access_mode, b.status AS business_status, o.status AS organization_status
             FROM businesses b LEFT JOIN organizations o ON o.id = b.organization_id
             WHERE b.context_key = $1`, [DEFAULT_BUSINESS_CONTEXT]
        );
        if (result.rows.length === 0) {
            legacyTelemetry(db, businessContext, 'compatibility', 'allowed');
            return available();
        }
        if (result.rows.length !== 1) {
            legacyTelemetry(db, businessContext, 'unknown', 'denied');
            return denied;
        }
        const row = result.rows[0];
        const allowed = row.access_mode === 'compatibility' && row.business_status === 'active' && row.organization_status === 'active';
        legacyTelemetry(db, businessContext, allowed ? 'compatibility' : 'membership', allowed ? 'allowed' : 'denied');
        return allowed ? available() : denied;
    } catch {
        legacyTelemetry(db, businessContext, 'unknown', 'unavailable');
        return { available: false, status: 503, code: 'legacy_business_scope_unavailable',
            message: 'Не вдалося перевірити доступ до спільних даних. Оновіть сторінку та повторіть спробу.' };
    }
}

module.exports = {
    legacyBusinessSurfaceAccess, requireLegacyBusinessSurface, loadLegacyBusinessSurfaceAccess,
    canAccessParkStaffAccounts, requireParkStaffAccounts
};
