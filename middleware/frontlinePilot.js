'use strict';

const { createHash } = require('node:crypto');
const { PROOF_PATH } = require('../services/frontlinePilotTarget');
const { getReleaseMetadata } = require('../services/release');
const { SOURCE } = require('../services/frontlinePilotQa');
const { normalizeLoginCredentialPayload } = require('../services/credentialInput');
const { normalizeLoginIdentifier } = require('../services/authIdentity');
const { resolveBusinessScope } = require('../services/businessContext');
const RAILWAY = require('../config/frontlinePilotRailway');

const BUSINESS_PROFILE = '/api/auth/business-profile';
const reads = new Set([
    '/api/auth/verify', '/api/auth/permissions', '/api/auth/contexts', BUSINESS_PROFILE,
    '/api/dashboard/config', '/api/dashboard/widgets/my_schedule', '/api/dashboard/today',
    '/api/staff', '/api/staff/display-groups', '/api/staff/departments', '/api/staff/schedule',
    '/api/tasks', '/api/tasks/permissions', '/api/tasks/my-cabinet', '/api/tasks/my-cabinet/completions', '/api/tasks/my-counters',
    '/api/my-day/impacts', '/api/my-day/taxonomy',
    '/api/kitchen-queue', '/api/timeline/resources', '/api/decisions/pending'
]);
const publicReads = new Set([PROOF_PATH, '/api/health', '/api/ready', '/api/version']);
const sessionWrites = new Set(['/api/auth/login', '/api/auth/refresh', '/api/auth/logout']);
const taskRoute = /^\/api\/tasks\/([1-9]\d{0,9})(\/complete)?$/;
const bookingRoute = /^\/api\/bookings\/detail\/([a-z0-9-]+)$/;
const dayRoute = /^\/api\/(?:bookings|lines|afisha)\/(20\d\d-\d\d-\d\d)$/;

function deny(res, status = 403) {
    return res.status(status).json({ error: 'Frontline pilot scope denied', code: 'FRONTLINE_PILOT_SCOPE_DENIED' });
}

function classify(req) {
    const path = req.path.replace(/^\/api\/v1\//, '/api/');
    const get = ['GET', 'HEAD'].includes(req.method);
    if (get && publicReads.has(path)) return { path, public: true };
    if (req.method === 'POST' && sessionWrites.has(path)) return { path, session: true };
    const task = taskRoute.exec(path);
    if (task && (task[2] ? req.method === 'POST' : get)) return { path, task: task[1] };
    if (!get) return null;
    if (reads.has(path)) return { path };
    const booking = bookingRoute.exec(path);
    if (booking) return { path, booking: booking[1] };
    const day = dayRoute.exec(path);
    return day ? { path, date: day[1] } : null;
}

function restrictPilotRoutes(req, res, next) {
    // Reject provider hooks and case/encoding aliases before route-specific parsers.
    if (!/^\/api(?:\/|$)/i.test(req.path)) {
        return ['GET', 'HEAD'].includes(req.method) ? next() : deny(res);
    }
    res.set('Cache-Control', 'no-store');
    req.frontlinePilotRoute = classify(req);
    return req.frontlinePilotRoute ? next() : deny(res);
}

async function findPilotActor(db, { userId = null, username = null, refreshHash = null, onlyPilotOrganization = false }) {
    const { rows } = await db.query(`SELECT u.id, u.role, r.run_id,
        a.payload->'plan'->>'date' AS date, bm.business_id,
        (SELECT e.entity_id FROM trusted_qa_run_entities e
            WHERE e.run_id=r.id AND e.entity_type='pilot_task' AND e.cleanup_state='active'
              AND e.payload->>'slot'=u.role AND e.payload->'match'->>'owner_user_id'=u.id::text) AS task_id,
        ARRAY(SELECT e.entity_id FROM trusted_qa_run_entities e
            WHERE e.run_id=r.id AND e.entity_type='pilot_booking' AND e.cleanup_state='active'
              AND e.payload->>'slot'='instructor') AS bookings
        FROM users u
        JOIN trusted_qa_run_entities a ON a.entity_type='pilot_account' AND a.entity_id=u.id::text
        JOIN trusted_qa_runs r ON r.id=a.run_id
        JOIN business_memberships bm ON bm.user_id=u.id AND bm.business_id::text=a.payload->'plan'->>'businessId'
        JOIN businesses b ON b.id=bm.business_id AND b.organization_id=bm.organization_id
        JOIN organization_memberships om ON om.user_id=u.id AND om.organization_id=bm.organization_id
        WHERE r.source=$1 AND r.state='active' AND r.expires_at>clock_timestamp()
            AND r.business_context='event_genix' AND a.cleanup_state='active'
            AND u.is_active AND bm.is_active AND om.is_active AND b.status='active'
            AND b.context_key='event_genix' AND u.role=bm.role AND u.role=a.payload->>'slot'
            AND u.username=r.run_id || '-' || u.role AND u.username=a.payload->'match'->>'username'
            AND ($2::int IS NULL OR u.id=$2) AND ($3::text IS NULL OR u.username=$3)
            AND ($4::text IS NULL OR EXISTS(SELECT 1 FROM refresh_tokens t WHERE t.user_id=u.id
                AND t.token_hash=$4 AND t.revoked_at IS NULL AND t.expires_at>NOW()))
            AND (NOT $5::boolean OR NOT EXISTS (
                SELECT 1 FROM organization_memberships other
                JOIN organizations org ON org.id=other.organization_id AND org.status='active'
                WHERE other.user_id=u.id AND other.is_active AND other.organization_id<>om.organization_id))
        LIMIT 2`, [SOURCE, userId, username, refreshHash, onlyPilotOrganization]);
    return rows.length === 1 && rows[0].task_id ? rows[0] : null;
}

function createPilotAccess({ db, authenticate, target, instance }) {
    return async (req, res, next) => {
        const route = req.frontlinePilotRoute;
        if (!route) return next();
        if (route.public) {
            if (route.path === PROOF_PATH) return res.json({
                ...getReleaseMetadata(), frontlinePilot: {
                    targetId: target.targetId, instance: instance(), mode: target.mode,
                    ...(target.mode === 'hosted' ? { environmentId: RAILWAY.environmentId, serviceId: RAILWAY.serviceId } : {})
                }
            });
            return next();
        }
        try {
            if (route.session) {
                if (route.path === '/api/auth/login') {
                    const credentials = normalizeLoginCredentialPayload(req.body || {});
                    const username = normalizeLoginIdentifier(credentials.username);
                    const actor = username ? await findPilotActor(db, { username }) : null;
                    if (!actor) return deny(res, 401);
                    req.frontlinePilot = actor;
                } else {
                    const token = req.body?.refreshToken;
                    if (typeof token !== 'string' || !/^[a-f0-9]{96}$/.test(token) || req.body?.allDevices) return deny(res, 401);
                    const refreshHash = createHash('sha256').update(token).digest('hex');
                    if (!await findPilotActor(db, { refreshHash })) return deny(res, 401);
                }
                return next();
            }
            return authenticate(req, res, async () => {
                try {
                    const userId = Number(req.user?.id);
                    if (!Number.isInteger(userId) || userId <= 0 || req.user.imp) return deny(res);
                    const isBusinessProfile = route.path === BUSINESS_PROFILE;
                    const actor = await findPilotActor(db, { userId, onlyPilotOrganization: isBusinessProfile });
                    const scope = resolveBusinessScope(req);
                    if (!actor || req.user.role !== actor.role || scope.invalid || scope.mode !== 'single'
                        || scope.activeContext !== 'event_genix'
                        || Number(req.user.businessMembershipAccess?.activeMembership?.businessId) !== Number(actor.business_id)) return deny(res);
                    if (isBusinessProfile && scope.allowedContexts.length !== 1) return deny(res);
                    if (route.task && route.task !== actor.task_id) return deny(res, 404);
                    if (route.booking && (actor.role !== 'instructor' || !actor.bookings.includes(route.booking))) return deny(res, 404);
                    if (route.date && (actor.role !== 'instructor' || route.date !== actor.date)) return deny(res);
                    if (route.path === '/api/kitchen-queue' && (actor.role !== 'cook' || req.query.date !== actor.date)) return deny(res);
                    if (req.method === 'POST' && Object.keys(req.body || {}).some(
                        key => !['sourceSurface', 'myDayOperationId', 'version'].includes(key))) return deny(res);
                    req.frontlinePilot = actor;
                    res.set('Cache-Control', 'no-store');
                    return next();
                } catch (error) { return next(error); }
            });
        } catch (error) { return next(error); }
    };
}

module.exports = { restrictPilotRoutes, createPilotAccess };
