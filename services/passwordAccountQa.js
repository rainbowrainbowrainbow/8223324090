'use strict';

const { SESSION_REVOCATION_CUTOFF_SQL } = require('./sessionRevocation');
const SOURCE = 'password_account_qa';
const TYPE = 'password_qa_user';
const HEADER = 'x-password-qa-token';
const RUN_ID = /^pwaq-[a-f0-9]{24}$/;
const USERNAME = /^qa\.password\.([a-f0-9]{24})$/;
const ENDPOINTS = ['POST /api/users/qa/password-account', 'POST /api/auth/login'];
const FORM_ENDPOINTS = ['GET /api/users/creation-access', 'POST /api/users', 'POST /api/auth/login'];
const TTL_MINUTES = 10;
const OPERATOR_ID = 48;
const PARK_BUSINESS_ID = 1;
const PARK_ORGANIZATION_ID = 1;
const registry = () => require('./trustedQaRuns');

function requireQa(condition) {
    if (!condition) {
        throw new (registry().TrustedQaRunError)('Password QA scope mismatch', 'PASSWORD_QA_SCOPE_MISMATCH', {}, 409);
    }
}

function usernameFor(runId) {
    requireQa(RUN_ID.test(runId));
    return 'qa.password.' + runId.slice(5);
}

function scopeMatches(run, endpoints) {
    return run?.source === SOURCE && RUN_ID.test(run.run_id)
        && run.test_customer_marker === usernameFor(run.run_id)
        && run.business_context === 'event_genix'
        && run.operator_user_id === OPERATOR_ID && run.required_operator_user_id === OPERATOR_ID
        && Number(run.max_entity_count) === 1
        && (endpoints ? [endpoints] : [ENDPOINTS, FORM_ENDPOINTS])
            .some(scope => JSON.stringify(run.allowed_endpoints) === JSON.stringify(scope))
        && new Date(run.expires_at) - new Date(run.created_at) === TTL_MINUTES * 60_000;
}

function isFixture(username) {
    return USERNAME.test(username);
}

function isScopedOperator(user) {
    const access = user?.businessMembershipAccess;
    const membership = access?.activeMembership;
    return user?.id === OPERATOR_ID && access?.membershipEnabled === true && !access.invalid
        && membership?.businessContext === 'event_genix' && membership.businessId === PARK_BUSINESS_ID
        && membership.organizationId === PARK_ORGANIZATION_ID && membership.role === 'senior_manager'
        && access.memberships.length === 1 && !membership.actionDenylist?.some(key => ['manage_accounts', 'manage_users'].includes(key));
}

function isFormRequest(req) {
    return req.user?.id === OPERATOR_ID && Boolean(req.get(HEADER));
}

function hasScopedToken(req) {
    return /^[A-Za-z0-9_-]{43}$/.test(req.get(HEADER) || '')
        && isScopedOperator(req.user) && req.get('x-business-context') === 'event_genix';
}

async function formAccess(db, req) {
    if (!hasScopedToken(req)) return null;
    const { rows: [run] } = await db.query(`SELECT r.* FROM trusted_qa_runs r
        WHERE r.token_hash=$1 AND r.source=$2 AND r.state='active' AND r.expires_at>NOW()
        AND NOT EXISTS (SELECT 1 FROM trusted_qa_run_entities e WHERE e.run_id=r.id)`,
    [registry().sha256(req.get(HEADER)), SOURCE]);
    return scopeMatches(run, FORM_ENDPOINTS) ? { username: run.test_customer_marker } : null;
}

async function lockCreation(db, req, username, { form = false } = {}) {
    const token = req.get(HEADER);
    if (!form && !token && !USERNAME.test(username)) return null;
    const endpoints = form ? FORM_ENDPOINTS : ENDPOINTS;
    if (form) requireQa(registry().requestEndpointKey(req) === FORM_ENDPOINTS[1]);
    const body = req.body || {};
    requireQa(USERNAME.test(username) && hasScopedToken(req)
        && Object.keys(body).sort().join(',') === 'name,password,role,username'
        && body.username === username && body.name === username && body.role === 'animator'
        && typeof body.password === 'string' && /^[A-Za-z0-9]$/.test(body.password));
    const result = await db.query(`SELECT * FROM trusted_qa_runs WHERE token_hash=$1
        AND source=$2 AND state='active' AND expires_at>NOW() FOR UPDATE`, [registry().sha256(token), SOURCE]);
    const run = result.rows[0];
    requireQa(scopeMatches(run, endpoints) && run.operator_user_id === req.user.id && run.test_customer_marker === username);
    const operator = await db.query(`SELECT 1 FROM users u
        JOIN business_memberships bm ON bm.user_id=u.id AND bm.business_id=$2 AND bm.organization_id=$3
        JOIN organization_memberships om ON om.user_id=u.id AND om.organization_id=$3
        JOIN businesses b ON b.id=bm.business_id AND b.organization_id=bm.organization_id
        WHERE u.id=$1 AND u.is_active AND bm.is_active AND om.is_active
        AND b.context_key='event_genix' AND b.access_mode='membership' AND b.status='active'
        AND bm.role='senior_manager'
        AND NOT (COALESCE(bm.action_denylist,'{}') && ARRAY['manage_accounts','manage_users']::text[])
        AND NOT EXISTS (SELECT 1 FROM employee_profiles ep WHERE ep.user_id=u.id AND COALESCE(ep.is_active,true))
        AND NOT EXISTS (SELECT 1 FROM business_memberships other WHERE other.user_id=u.id AND other.is_active AND other.business_id<>$2)
        FOR SHARE OF u,bm,om,b`, [OPERATOR_ID, PARK_BUSINESS_ID, PARK_ORGANIZATION_ID]);
    requireQa(operator.rowCount === 1);
    const entities = await db.query('SELECT 1 FROM trusted_qa_run_entities WHERE run_id=$1 LIMIT 1', [run.id]);
    requireQa(entities.rowCount === 0);
    return { trusted: true, run };
}

async function loginAllowed(db, user, token) {
    if (!USERNAME.test(user.username)) return true;
    if (!/^[A-Za-z0-9_-]{43}$/.test(token || '')) return false;
    const result = await db.query(`SELECT r.* FROM trusted_qa_runs r JOIN trusted_qa_run_entities e ON e.run_id=r.id
        WHERE r.token_hash=$1 AND r.source=$2 AND r.test_customer_marker=$3 AND r.state='active'
        AND r.expires_at>NOW() AND e.entity_type=$4 AND e.entity_id=$5 AND e.cleanup_state='active'`,
    [registry().sha256(token), SOURCE, user.username, TYPE, String(user.id)]);
    return result.rowCount === 1 && scopeMatches(result.rows[0]);
}

async function cleanup(db, { run, entities }) {
    requireQa(scopeMatches(run) && entities.length <= 1);
    if (run.state === 'cleaned') {
        requireQa(entities.every(entity => entity.cleanup_state === 'cleaned'));
        return { status: 'cleaned', state: 'cleaned', entityCount: entities.length };
    }
    requireQa(['active', 'cleanup_pending'].includes(run.state));
    if (entities.length) {
        const [entity] = entities;
        requireQa(entity.entity_type === TYPE && /^[1-9]\d*$/.test(entity.entity_id)
            && entity.payload?.username === run.test_customer_marker
            && ['active', 'cleanup_pending'].includes(entity.cleanup_state));
        const account = await db.query(`SELECT id FROM users WHERE id=$1 AND username=$2 AND name=$2
            AND role='animator' AND telegram_chat_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM employee_profiles WHERE user_id=users.id)
            AND NOT EXISTS (SELECT 1 FROM business_memberships WHERE user_id=users.id)
            AND NOT EXISTS (SELECT 1 FROM organization_memberships WHERE user_id=users.id)
            AND NOT EXISTS (SELECT 1 FROM chat_channel_members WHERE user_id=users.id)
            FOR UPDATE`,[entity.entity_id, run.test_customer_marker]);
        requireQa(account.rowCount === 1);
        await db.query(`UPDATE users SET is_active=false,password_hash='DISABLED_PASSWORD_QA',
            session_revoked_at=`+SESSION_REVOCATION_CUTOFF_SQL+' WHERE id=$1',[entity.entity_id]);
        await require('../middleware/auth').revokeAllUserTokens(Number(entity.entity_id), db);
        await db.query("UPDATE trusted_qa_run_entities SET cleanup_state='cleaned',updated_at=NOW() WHERE id=$1", [entity.id]);
    }
    await db.query(`UPDATE trusted_qa_runs SET state='cleaned',cleaned_at=NOW(),cleanup_last_error=NULL,
        next_cleanup_at=NULL,updated_at=NOW() WHERE id=$1`,[run.id]);
    return { status: 'cleaned', state: 'cleaned', entityCount: entities.length };
}

module.exports = { SOURCE, TYPE, HEADER, ENDPOINTS, FORM_ENDPOINTS, TTL_MINUTES, OPERATOR_ID, usernameFor, isFixture,
    isScopedOperator, isFormRequest, formAccess, lockCreation, loginAllowed, cleanup };
