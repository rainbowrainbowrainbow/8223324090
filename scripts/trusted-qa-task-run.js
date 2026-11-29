#!/usr/bin/env node
'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { Client } = require('pg');
const { assertSafeIsolatedTestUrl, assertSafeTestDatabaseUrl } = require('./test-db-safety');
const { describePlan, preflightTaskFixtureQa, createTaskFixtureQa, finishTaskFixtureQa } = require('../services/taskFixtureQa');

const LIVE_ORIGIN = 'https://8223324090-production.up.railway.app';
const DB_TARGET_HASH = '6fb86cf6959f026d7c55b6c65edffc3499e5bb581d51840a730f915fef0e9cfd';

function targetFor(local, mode, env) {
    if (local) {
        const db = assertSafeTestDatabaseUrl(env.TEST_DATABASE_URL, env);
        if (!db.isLocal || [...db.url.searchParams.keys()].length) throw new Error('Only the disposable loopback database is allowed');
        return { origin: assertSafeIsolatedTestUrl(env.TEST_URL).origin, url: db.url.toString(), ssl: false };
    }
    const url = mode === 'plan'
        ? env.PRODUCTION_READONLY_DATABASE_URL || env.TRUSTED_QA_OPERATOR_DATABASE_URL
        : env.TRUSTED_QA_OPERATOR_DATABASE_URL;
    if (!url) throw new Error('A process-local trusted QA database credential is required');
    const parsed = new URL(url);
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)
        || ![...parsed.searchParams.keys()].every(key => ['sslmode', 'channel_binding'].includes(key))
        || createHash('sha256').update(`${parsed.hostname}:${parsed.port}${parsed.pathname}`).digest('hex') !== DB_TARGET_HASH) {
        throw new Error('Task QA database target does not match the approved production target');
    }
    return { origin: LIVE_ORIGIN, url };
}

async function liveJson(origin, endpoint, { token, body } = {}) {
    const response = await fetch(origin + endpoint, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        headers: { 'X-Business-Context': 'event_genix',
            ...(token && { Authorization: 'Bearer ' + token }),
            ...(body && { 'Content-Type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) })
    });
    if (!response.ok) throw new Error(`Task QA request failed (HTTP ${response.status})`);
    return response.json();
}

async function verifyAccount(target, plan, local, env) {
    if (!local) {
        const release = await liveJson(target.origin, '/api/version');
        if (release.commitSha !== plan.releaseSha || release.sourceBranch !== 'codex/eventgenix-production'
            || release.deploymentMetadata?.complete !== true) throw new Error('Production release does not match the task QA plan');
    }
    const username = local ? env.TEST_USER : env.LIVE_PARK_EMPLOYEE_USER;
    const password = local ? env.TEST_PASS : env.LIVE_PARK_EMPLOYEE_PASS;
    if (!username || !password) throw new Error('The designated Park test account credentials are required');
    const session = await liveJson(target.origin, '/api/auth/login', { body: { username, password } });
    const token = session.accessToken || session.token;
    if (!token || session.user?.id !== plan.accountId) throw new Error('Signed-in test account does not match the exact task QA plan');
    const results = await liveJson(target.origin, '/api/auth/profile/me/results?month=' + plan.newerDay.slice(0, 7), { token });
    if (results.state !== 'ready') throw new Error('The signed-in test account cannot read linked employee results');
    return { id: plan.accountId, username };
}

async function main(argv = process.argv.slice(2), env = process.env) {
    const { values } = parseArgs({ args: argv, options: {
        mode: { type: 'string' }, 'plan-file': { type: 'string' }, local: { type: 'boolean' },
        'approved-hash': { type: 'string' }, confirm: { type: 'string' }
    } });
    const mode = values.mode;
    if (!['plan', 'create', 'finish'].includes(mode) || !path.isAbsolute(values['plan-file'] || '')) {
        throw new Error('An exact mode and absolute plan file are required');
    }
    const { plan, hash } = describePlan(JSON.parse(fs.readFileSync(values['plan-file'], 'utf8')));
    if (mode !== 'plan' && (hash !== values['approved-hash'] || values.confirm !== 'EXECUTE_EXACT_TASK_FIXTURE_QA')) {
        throw new Error('Task QA requires the exact reviewed plan hash and confirmation');
    }
    const target = targetFor(values.local, mode, env);
    const account = mode === 'finish' ? null : await verifyAccount(target, plan, values.local, env);
    const db = new Client({ connectionString: target.url, connectionTimeoutMillis: 8000, statement_timeout: 12000,
        lock_timeout: 3000, ...(values.local && { ssl: target.ssl }) });
    await db.connect();
    try {
        await db.query(mode === 'plan' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
        let result;
        if (mode === 'plan') {
            await preflightTaskFixtureQa(db, plan, account);
            result = { runId: plan.runId, hash, ready: true };
        } else if (mode === 'create') {
            result = await createTaskFixtureQa(db, plan, account, hash);
        } else {
            result = await finishTaskFixtureQa(db, plan, hash);
        }
        await db.query(mode === 'plan' ? 'ROLLBACK' : 'COMMIT');
        return result;
    } catch (error) {
        await db.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        await db.end();
    }
}

if (require.main === module) main().then(result => console.log(JSON.stringify(result))).catch(error => {
    // Keep database connection details and record contents out of operator logs.
    console.error(error.code || (error instanceof TypeError ? 'TASK_FIXTURE_QA_REQUEST_FAILED' : error.message));
    process.exitCode = 1;
});

module.exports = { main };
