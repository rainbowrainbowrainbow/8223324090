'use strict';

const { createHmac, randomUUID, X509Certificate } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { assertSafeTestDatabaseUrl } = require('../scripts/test-db-safety');
const RAILWAY = require('../config/frontlinePilotRailway');

const PRODUCTION_ORIGIN = 'https://8223324090-production.up.railway.app';
const PRODUCTION_BRANCH = 'codex/eventgenix-production';
const PROOF_PATH = '/api/frontline-pilot/proof';
const INSTANCE_SETTING = 'frontline_pilot_instance';
const TARGET_ID = /^[a-f0-9]{12}$/;
const INSTANCE_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

function requireTarget(value, code = 'FRONTLINE_PILOT_TARGET_MISMATCH') {
    if (!value) throw Object.assign(new Error(code), { code });
}

function validatePilotOrigin(value) {
    let origin;
    try { origin = new URL(value); } catch { requireTarget(false); }
    requireTarget(origin.origin === value && (origin.protocol === 'http:'
        && origin.hostname === '127.0.0.1' && origin.port
        || origin.protocol === 'https:' && /^frontline-pilot-[a-z0-9-]+\.up\.railway\.app$/.test(origin.host)));
    return origin.origin;
}

function resolvePilotTarget(env, { runtime = false } = {}) {
    const mode = env.FRONTLINE_PILOT_MODE;
    requireTarget(['local', 'hosted'].includes(mode));
    const origin = validatePilotOrigin(env.FRONTLINE_PILOT_ORIGIN);
    const targetId = env.FRONTLINE_PILOT_TARGET_ID;
    requireTarget(TARGET_ID.test(targetId || ''));
    if (runtime) requireTarget(typeof env.JWT_SECRET === 'string' && env.JWT_SECRET.length >= 64);
    if (mode === 'local') {
        const target = assertSafeTestDatabaseUrl(env.TEST_DATABASE_URL, env);
        requireTarget(target.isLocal && target.hostname === '127.0.0.1'
            && target.databaseName === `frontline_pilot_${targetId}_test` && origin.startsWith('http:'));
        if (runtime) {
            requireTarget(env.NODE_ENV === 'test' && !env.DATABASE_URL && env.PGHOST === target.hostname
                && env.PGPORT === (target.url.port || '5432') && env.PGDATABASE === target.databaseName
                && env.PGUSER === decodeURIComponent(target.url.username));
        }
        return { mode, origin, targetId, databaseName: target.databaseName, url: target.url };
    }

    let url;
    try { url = new URL(runtime ? env.DATABASE_URL : env.FRONTLINE_PILOT_DATABASE_URL); } catch { requireTarget(false); }
    const databaseName = `frontline_pilot_${targetId}`;
    requireTarget(origin === RAILWAY.origin && targetId === RAILWAY.targetId
        && ['postgres:', 'postgresql:'].includes(url.protocol)
        && url.pathname === '/' + databaseName && url.username === databaseName && url.password
        && url.hostname === RAILWAY.databaseHost && (!url.port || url.port === '5432')
        && url.searchParams.get('sslmode') === 'verify-full' && [...url.searchParams.keys()].length === 1);
    if (runtime) {
        requireTarget(env.RAILWAY_PROJECT_ID === RAILWAY.projectId && env.RAILWAY_ENVIRONMENT_ID === RAILWAY.environmentId
            && env.RAILWAY_SERVICE_ID === RAILWAY.serviceId
            && env.RAILWAY_ENVIRONMENT_NAME === RAILWAY.environmentName && env.TEST_MODE === 'true'
            && origin === 'https://' + env.RAILWAY_PUBLIC_DOMAIN && env.BACKUP_RECOVERY_MODE !== 'true');
    }
    return { mode, origin, targetId, databaseName, url };
}

function hostedPilotPgOptions(target) {
    requireTarget(target.mode === 'hosted' && target.url.hostname === RAILWAY.databaseHost);
    const ca = readFileSync(path.join(__dirname, '..', 'config', 'frontlinePilotPostgresCa.pem'), 'utf8');
    requireTarget(new X509Certificate(ca).fingerprint256 === RAILWAY.databaseCaFingerprint, 'FRONTLINE_PILOT_CA_DRIFT');
    // pg lets URL SSL parameters replace explicit options. Preserve hostname verification and the scoped CA.
    const connection = new URL(target.url);
    connection.searchParams.delete('sslmode');
    return { connectionString: connection.toString(), ssl: { ca, rejectUnauthorized: true } };
}

async function verifyPilotDatabase(db, target) {
    const { rows: [identity] } = await db.query(
        'SELECT current_database() AS name, session_user AS username, host(inet_server_addr()) AS address');
    requireTarget(identity?.name === target.databaseName
        && (target.mode === 'local' ? identity.address === '127.0.0.1' : identity.username === target.databaseName));
}

async function readPilotInstance(db) {
    const { rows: [row] } = await db.query('SELECT value FROM settings WHERE key=$1', [INSTANCE_SETTING]);
    requireTarget(INSTANCE_ID.test(row?.value || ''));
    return row.value;
}

async function initializePilotInstance(db) {
    await db.query('INSERT INTO settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO NOTHING',
        [INSTANCE_SETTING, randomUUID()]);
    return readPilotInstance(db);
}

function verifyPilotRelease(release, sha, { testMode = false } = {}) {
    requireTarget(/^[a-f0-9]{40}$/.test(sha || '') && release?.success === true && release.testMode === testMode && release.commitSha === sha
        && release.sourceBranch === PRODUCTION_BRANCH && release.deploymentMetadata?.complete === true,
    'FRONTLINE_PILOT_RELEASE_DRIFT');
}

function pilotJwtSecret(secret, target) {
    return createHmac('sha256', secret).update(`frontline-pilot:${target.targetId}:${target.origin}`).digest('hex');
}

module.exports = {
    PRODUCTION_ORIGIN, PRODUCTION_BRANCH, PROOF_PATH, TARGET_ID, INSTANCE_ID, requireTarget, validatePilotOrigin, resolvePilotTarget,
    verifyPilotDatabase, readPilotInstance, initializePilotInstance, verifyPilotRelease, pilotJwtSecret, hostedPilotPgOptions
};
