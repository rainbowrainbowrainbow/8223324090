#!/usr/bin/env node
'use strict';

const { createHash, randomBytes, randomInt, randomUUID } = require('node:crypto');
const { parseArgs } = require('node:util');
const { isAbsolute } = require('node:path');
const { Client } = require('pg');
const qa = require('../services/passwordAccountQa');
const registry = require('../services/trustedQaRuns');
const { isQaLeaseCandidate } = require('../services/qaCreatorLease');
const { loadMembershipAccess, applyMembershipAccess } = require('../services/businessMembership');
const { resolveCapability } = require('../services/accountAccessPolicy');

const ORIGIN = 'https://8223324090-production.up.railway.app';
const BRANCH = 'codex/eventgenix-production';
const TARGET_HASH = '6fb86cf6959f026d7c55b6c65edffc3499e5bb581d51840a730f915fef0e9cfd';
const fail = (condition, code) => { if (!condition) throw Object.assign(new Error(code), { safeCode: code }); };

async function http(path, { body, headers = {} } = {}) {
    const result = await fetch(ORIGIN + path, {
        method: body ? 'POST' : 'GET', redirect: 'error', cache: 'no-store',
        signal: AbortSignal.timeout(25000),
        headers: { accept: 'application/json', 'content-type': 'application/json', 'x-business-context': 'event_genix', ...headers },
        body: body ? JSON.stringify(body) : undefined
    });
    if (!result.ok) {
        await result.body?.cancel();
        fail(false, 'PASSWORD_QA_HTTP_' + result.status);
    }
    return { status: result.status, data: await result.json() };
}

async function transaction(db, fn) {
    await db.query('BEGIN');
    try {
        await db.query("SET LOCAL lock_timeout='5s'");
        const value = await fn();
        await db.query('COMMIT');
        return value;
    } catch (error) {
        await db.query('ROLLBACK');
        throw error;
    }
}

async function main(args = process.argv.slice(2), env = process.env) {
    const { values } = parseArgs({ args, options: {
        mode: { type: 'string', default: 'preflight' }, sha: { type: 'string' }, confirm: { type: 'string' }, 'block-file': { type: 'string' }
    } });
    const run = values.mode === 'run';
    fail(run || values.mode === 'preflight', 'PASSWORD_QA_MODE_INVALID');
    fail(/^[a-f0-9]{40}$/.test(values.sha || ''), 'PASSWORD_QA_SHA_INVALID');
    if (run) {
        fail(values.confirm === 'PASSWORD_QA_ONE_ACCOUNT_' + values.sha && isAbsolute(values['block-file'] || ''),
            'PASSWORD_QA_EXACT_APPROVAL_REQUIRED');
        const block = require('./production-block-controller').readBlockFile(values['block-file']);
        fail(['password-rules-release', 'password-rules-ci-recovery'].includes(block.allowedProtectedWorkflow?.kind)
            && block.runtimeState.releaseSha === values.sha && block.runtimeState.releaseCompletedAt,
            'PASSWORD_QA_RELEASE_PROOF_MISSING');
    }
    fail(env.LIVE_CREATOR_USER && env.LIVE_CREATOR_PASS && env.TRUSTED_QA_OPERATOR_DATABASE_URL, 'PASSWORD_QA_CREDENTIALS_MISSING');
    const target = new URL(env.TRUSTED_QA_OPERATOR_DATABASE_URL);
    fail(['postgres:', 'postgresql:'].includes(target.protocol)
        && [...target.searchParams.keys()].every(key => ['sslmode','channel_binding'].includes(key))
        && createHash('sha256').update(target.hostname + ':' + target.port + target.pathname).digest('hex') === TARGET_HASH,
    'PASSWORD_QA_DATABASE_TARGET_MISMATCH');
    const live = (await http('/api/version')).data;
    fail(live.commitSha === values.sha && live.sourceBranch === BRANCH && live.deploymentMetadata?.complete === true
        && live.testMode === false, 'PASSWORD_QA_LIVE_SHA_MISMATCH');
    const db = new Client({ connectionString: target.toString(), connectionTimeoutMillis: 8000, statement_timeout: 15000 });
    await db.connect();
    try {
        const result = await db.query(
            "SELECT u.id,u.username,u.name,u.role,u.is_active,u.extra_roles,u.action_allowlist,u.action_denylist,u.page_allowlist,u.page_denylist,u.business_contexts,u.default_business_context, EXISTS(SELECT 1 FROM employee_profiles ep WHERE ep.user_id=u.id AND COALESCE(ep.is_active,true)) AS has_staff FROM users u WHERE LOWER(u.username)=LOWER($1)",
            [env.LIVE_CREATOR_USER]);
        const operator = result.rows[0];
        fail(result.rowCount === 1 && operator.is_active && !operator.has_staff && isQaLeaseCandidate(operator),
            'PASSWORD_QA_OPERATOR_NOT_ISOLATED');
        const effectiveOperator = applyMembershipAccess(operator, await loadMembershipAccess(db, operator, 'event_genix'));
        fail(qa.isScopedOperator(effectiveOperator)
            && !resolveCapability(effectiveOperator, 'manage_accounts', { type: 'action' }).allowed,
        'PASSWORD_QA_OPERATOR_SCOPE_MISMATCH');
        const pending = await db.query("SELECT 1 FROM trusted_qa_runs WHERE source=$1 AND state IN ('active','cleanup_pending','blocked') LIMIT 1",
            [qa.SOURCE]);
        fail(pending.rowCount === 0, 'PASSWORD_QA_UNFINISHED_RUN');
        if (!run) return { status: 'preflight-passed', operatorId: operator.id, liveSha: values.sha };

        const login = await http('/api/auth/login', { body: { username: env.LIVE_CREATOR_USER, password: env.LIVE_CREATOR_PASS } });
        fail(login.data.user?.id === operator.id && login.data.token, 'PASSWORD_QA_OPERATOR_LOGIN_MISMATCH');
        const runId = 'pwaq-' + randomBytes(12).toString('hex');
        const username = qa.usernameFor(runId);
        const password = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'[randomInt(62)];
        const { run: registered, token } = await transaction(db, async () => {
            await db.query("SELECT pg_advisory_xact_lock(hashtextextended('password-account-qa-create',0))");
            const open = await db.query("SELECT 1 FROM trusted_qa_runs WHERE source=$1 AND state IN ('active','cleanup_pending','blocked') LIMIT 1",
                [qa.SOURCE]);
            fail(open.rowCount === 0, 'PASSWORD_QA_UNFINISHED_RUN');
            return registry.createTrustedQaRun(db, { runId, source: qa.SOURCE, ttlMinutes: qa.TTL_MINUTES,
                businessContext: 'event_genix', operatorUserId: operator.id, maxEntityCount: 1,
                testCustomerMarker: username, allowedEndpoints: qa.ENDPOINTS });
        });
        let accountId, createStatus, loginStatus;
        try {
            const created = await http('/api/users/qa/password-account', {
                body: { username, name: username, role: 'animator', password },
                headers: { authorization: 'Bearer ' + login.data.token, [qa.HEADER]: token, 'Idempotency-Key': randomUUID() }
            });
            createStatus = created.status;
            accountId = created.data.user?.id;
            fail(created.data.success && created.data.loginReady && created.data.user?.username === username
                && Number.isInteger(accountId), 'PASSWORD_QA_CREATE_UNVERIFIED');
            const signedIn = await http('/api/auth/login', { body: { username, password }, headers: { [qa.HEADER]: token } });
            loginStatus = signedIn.status;
            fail(signedIn.data.user?.id === accountId && signedIn.data.user?.username === username && signedIn.data.token,
                'PASSWORD_QA_LOGIN_UNVERIFIED');
        } finally {
            try {
                const cleaned = await transaction(db, () => registry.cleanupTrustedQaRun(db, registered.id, { forUpdate: true }));
                fail(cleaned.state === 'cleaned' && (!accountId || cleaned.entityCount === 1), 'PASSWORD_QA_CLEANUP_UNVERIFIED');
            } catch {
                console.error(JSON.stringify({ runId, status: 'cleanup-pending-watchdog' }));
                fail(false, 'PASSWORD_QA_CLEANUP_UNVERIFIED');
            }
        }
        const verification = await db.query('SELECT state FROM trusted_qa_runs WHERE id=$1 AND source=$2', [registered.id, qa.SOURCE]);
        fail(verification.rowCount === 1 && verification.rows[0].state === 'cleaned', 'PASSWORD_QA_GRANT_NOT_CLOSED');
        return { status: 'passed', runId, accountId, createStatus, loginStatus, cleanup: 'cleaned', operatorGrant: 'closed' };
    } finally {
        await db.end();
    }
}

if (require.main === module) {
    main().then(result => console.log(JSON.stringify(result))).catch(error => {
        console.error(error.safeCode || 'PASSWORD_QA_FAILED');
        process.exitCode = 1;
    });
}
module.exports = { main };
