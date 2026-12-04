#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { Client } = require('pg');
const { assertSafeTestDatabaseUrl } = require('./test-db-safety');
const { describePlan, preflight, createRun, status, finishRun } = require('../services/frontlinePilotQa');
const { PRODUCTION_ORIGIN, PROOF_PATH, requireTarget, resolvePilotTarget,
    verifyPilotDatabase, readPilotInstance, verifyPilotRelease, hostedPilotPgOptions } = require('../services/frontlinePilotTarget');

const ROOT = path.resolve(__dirname, '..');
const ROLES = ['instructor', 'waiter', 'cleaning', 'cook'];

async function proof(origin, endpoint) {
    const response = await fetch(origin + endpoint, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000) });
    requireTarget(response.ok && /^application\/json\b/i.test(response.headers.get('content-type') || ''));
    return response.json();
}

async function verifyStartingRelease(target, plan) {
    if (target.mode === 'hosted') {
        verifyPilotRelease(await proof(PRODUCTION_ORIGIN, '/api/version'), plan.releaseSha);
    }
    const result = await proof(target.origin, PROOF_PATH);
    requireTarget(result.success === true && result.frontlinePilot?.mode === target.mode
        && result.frontlinePilot.targetId === plan.targetId && result.frontlinePilot.instance === plan.targetInstance);
    if (target.mode === 'hosted') verifyPilotRelease(result, plan.releaseSha, { testMode: true });
}

async function main(argv = process.argv.slice(2), env = process.env) {
    const { values } = parseArgs({ args: argv, options: {
        mode: { type: 'string', default: 'plan' }, 'plan-file': { type: 'string' }, 'approved-hash': { type: 'string' },
        confirm: { type: 'string' }
    } });
    if (!['plan', 'apply', 'status', 'finish'].includes(values.mode) || !path.isAbsolute(values['plan-file'] || '')) {
        throw new Error('Use --mode plan|apply|status|finish with an absolute --plan-file');
    }
    const { plan, planHash } = describePlan(JSON.parse(fs.readFileSync(values['plan-file'], 'utf8').replace(/^\uFEFF/, '')));
    const boundTarget = env.FRONTLINE_PILOT_MODE ? resolvePilotTarget(env) : null;
    const target = boundTarget || assertSafeTestDatabaseUrl(env.TEST_DATABASE_URL, env);
    if (!boundTarget && !target.isLocal) throw new Error('Frontline pilot requires a loopback disposable test database');
    requireTarget(boundTarget ? plan.targetId === target.targetId && plan.pilotOrigin === target.origin : !plan.targetId);
    if (values.mode !== 'plan' && values['approved-hash'] !== planHash) {
        throw new Error('Use the exact --approved-hash returned by plan');
    }
    if (boundTarget?.mode === 'hosted' && ['apply', 'finish'].includes(values.mode)) {
        requireTarget(values.confirm === 'EXECUTE_EXACT_FRONTLINE_PILOT', 'FRONTLINE_PILOT_CONFIRMATION_REQUIRED');
    }
    if (['plan', 'apply'].includes(values.mode)) {
        const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
        if (head !== plan.releaseSha) throw new Error('The pilot plan SHA differs from the local checkout');
        if (boundTarget) await verifyStartingRelease(target, plan);
    }
    const connection = boundTarget?.mode === 'hosted' ? hostedPilotPgOptions(target)
        : { connectionString: target.url.toString(), ssl: false };
    const db = new Client({ ...connection, connectionTimeoutMillis: 8000 });
    await db.connect();
    try {
        const readOnly = ['plan', 'status'].includes(values.mode);
        await db.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
        await db.query("SET LOCAL lock_timeout='5s'");
        await db.query("SET LOCAL statement_timeout='20s'");
        if (boundTarget) {
            await verifyPilotDatabase(db, target);
            requireTarget(await readPilotInstance(db) === plan.targetInstance);
        } else {
            const { rows: [identity] } = await db.query('SELECT current_database() AS name, host(inet_server_addr()) AS address');
            requireTarget(identity.name === target.databaseName && ['127.0.0.1', '::1'].includes(identity.address));
        }
        let result;
        if (values.mode === 'plan') result = await preflight(db, plan, { target: boundTarget });
        if (values.mode === 'status') result = await status(db, plan, planHash);
        if (values.mode === 'finish') result = await finishRun(db, plan, planHash);
        if (values.mode === 'apply') {
            const passwords = Object.fromEntries(ROLES.map(role => [role, env[`FRONTLINE_QA_${role.toUpperCase()}_PASSWORD`]]));
            result = await createRun(db, plan, planHash, passwords, { target: boundTarget });
        }
        await db.query(readOnly ? 'ROLLBACK' : 'COMMIT');
        return result;
    } catch (error) {
        await db.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        await db.end();
    }
}

if (require.main === module) {
    main().then(result => process.stdout.write(JSON.stringify(result, null, 2) + '\n')).catch(error => {
        process.stderr.write(`Frontline pilot stopped: ${error.code || 'INVALID_OPERATION'}\n`);
        process.exitCode = 1;
    });
}

module.exports = { main };
