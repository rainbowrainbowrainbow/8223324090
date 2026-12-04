'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const { createServer } = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Client } = require('pg');
const release = require('../scripts/frontline-pilot-first-release');
const { buildManifest, confirmationValue, validateProtectedWorkflow } = require('../scripts/production-block-policy');
const { execute, liveVersion } = require('../scripts/production-block-controller');
const { frontlinePilotMigrationSql } = require('../db/frontlinePilotMigrations');

const SHA = 'a'.repeat(40);
const HASH = 'b'.repeat(64);
const branch = 'codex/eventgenix-production';
const { PILOT } = release;
const live = sha => ({ success: true, version: sha === SHA ? release.RELEASE_VERSION : release.BASE_VERSION,
    commitSha: sha, sourceBranch: branch, testMode: false, deploymentMetadata: { complete: true } });
const facts = {
    head: SHA, remoteSha: release.APPROVED_BASE, live: live(release.APPROVED_BASE), descendsFromLive: true,
    releaseVersion: release.RELEASE_VERSION, frontlineAuthBlob: release.AUTH_BLOB,
    frontlineSourceArchiveSha256: HASH, changedPaths: [...release.SOURCE_PATHS, ...release.VERSION_PATHS], migrations: []
};
const options = { protectedWorkflow: release.WORKFLOW, releaseLabel: release.RELEASE_LABEL, maxReleaseAttempts: 1 };
const build = () => buildManifest(facts, options);

function pilotStatus() {
    const service = {
        serviceId: PILOT.serviceId, environmentId: PILOT.environmentId, serviceName: PILOT.serviceName,
        source: null, latestDeployment: null, activeDeployments: [], numReplicas: 1, startCommand: null, cronSchedule: null,
        domains: { customDomains: [], serviceDomains: [{ id: PILOT.domainId, domain: new URL(PILOT.origin).host, targetPort: 3000 }] }
    };
    const environment = { id: PILOT.environmentId, name: PILOT.environmentName, canAccess: true,
        deletedAt: null, unmergedChangesCount: 0, serviceInstances: { edges: [{ node: service }] } };
    return { status: { id: PILOT.projectId, deletedAt: null, environments: { edges: [{ node: environment }] } }, environment, service };
}

function proof() {
    return { ...live(SHA), testMode: true, frontlinePilot: { targetId: PILOT.targetId, mode: 'hosted',
        instance: 'f32f7501-fca4-48d9-b386-019436c73dad', serviceId: PILOT.serviceId, environmentId: PILOT.environmentId } };
}

test('live release checks request a fresh connection for each version read', async t => {
    const requests = [];
    const expected = live(release.APPROVED_BASE);
    const server = createServer((req, res) => {
        requests.push({ path: req.url, connection: req.headers.connection, socket: req.socket });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(expected));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));

    const origin = 'http://127.0.0.1:' + server.address().port;
    assert.deepEqual(await liveVersion(origin), expected);
    assert.deepEqual(await liveVersion(origin), expected);
    assert.deepEqual(requests.map(({ path, connection }) => [path, connection]),
        [['/api/version', 'close'], ['/api/version', 'close']]);
    assert.notEqual(requests[0].socket, requests[1].socket);
});

test('exact pilot envelope permits only its reviewed protected blob, files and one attempt', () => {
    const manifest = build();
    assert.equal(manifest.preparedRelease.sourceArchiveSha256, HASH);
    assert.equal(manifest.allowedProtectedWorkflow.pilotTarget.serviceId, PILOT.serviceId);
    assert.throws(() => validateProtectedWorkflow('none', facts.changedPaths, ['routes/auth.js']), { code: 'PRODUCTION_BLOCK_RED_PATHS' });
    assert.throws(() => buildManifest({ ...facts, changedPaths: [...facts.changedPaths, 'routes/staff.js'] }, options),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => buildManifest({ ...facts, frontlineAuthBlob: SHA }, options),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => buildManifest(facts, { ...options, maxReleaseAttempts: 2 }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
});

test('first deployment requires an empty service, dedicated domain and zero staged changes', () => {
    const { status, environment, service } = pilotStatus();
    assert.doesNotThrow(() => release.assertPilotFirstTarget(status));
    service.domains.serviceDomains[0].id = 'other';
    assert.throws(() => release.assertPilotFirstTarget(status), { code: 'FRONTLINE_PILOT_FIRST_TARGET_DRIFT' });
    service.domains.serviceDomains[0].id = PILOT.domainId;
    service.latestDeployment = { id: 'previous' };
    assert.throws(() => release.assertPilotFirstTarget(status), { code: 'FRONTLINE_PILOT_FIRST_TARGET_DRIFT' });
    service.latestDeployment = null;
    environment.unmergedChangesCount = 1;
    assert.throws(() => release.assertPilotFirstTarget(status), { code: 'FRONTLINE_PILOT_FIRST_TARGET_DRIFT' });
});

test('dedicated runtime uses its pinned CA with hostname validation', () => {
    const targetName = 'frontline_pilot_' + PILOT.targetId;
    const settings = { NODE_ENV: 'production', PORT: '3000', TEST_MODE: 'true', FRONTLINE_PILOT_MODE: 'hosted',
        FRONTLINE_PILOT_ORIGIN: PILOT.origin, FRONTLINE_PILOT_TARGET_ID: PILOT.targetId, JWT_SECRET: 'a'.repeat(64),
        RAILWAY_PROJECT_ID: PILOT.projectId, RAILWAY_ENVIRONMENT_ID: PILOT.environmentId,
        RAILWAY_ENVIRONMENT_NAME: PILOT.environmentName, RAILWAY_SERVICE_ID: PILOT.serviceId,
        RAILWAY_PUBLIC_DOMAIN: new URL(PILOT.origin).host,
        DATABASE_URL: `postgres://${targetName}:synthetic@${PILOT.databaseHost}/${targetName}?sslmode=verify-full` };
    assert.doesNotThrow(() => release.assertPilotRuntimeSettings(settings));
    assert.throws(() => release.assertPilotRuntimeSettings({ ...settings, TELEGRAM_BOT_TOKEN: 'synthetic' }),
        { code: 'FRONTLINE_PILOT_RUNTIME_DRIFT' });
    assert.throws(() => release.assertPilotRuntimeSettings({ ...settings, RAILWAY_SERVICE_ID: 'other' }),
        { code: 'FRONTLINE_PILOT_TARGET_MISMATCH' });
    const { hostedPilotPgOptions, resolvePilotTarget } = require('../services/frontlinePilotTarget');
    const client = new Client(hostedPilotPgOptions(resolvePilotTarget(settings, { runtime: true })));
    assert.equal(client.ssl.rejectUnauthorized, true);
    assert.match(client.ssl.ca, /BEGIN CERTIFICATE/);
    assert.equal(client.host, PILOT.databaseHost);
});

test('pilot bootstrap preserves reviewed staff DDL and rejects edited historical seed files', () => {
    const name = '132_staff_accounts_linking';
    const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations', name + '.sql'), 'utf8');
    const isolated = frontlinePilotMigrationSql(name, sql);
    assert.match(isolated, /CREATE INDEX IF NOT EXISTS idx_employee_profiles_staff_user/);
    assert.doesNotMatch(isolated, /INSERT INTO staff|INSERT INTO employee_profiles|UPDATE staff/i);
    assert.throws(() => frontlinePilotMigrationSql(name, sql + '\n-- changed\n'), /legacy migration changed/);
});

test('dry run can read the old production SHA; upload requires exact live, remote and source proof', () => {
    const manifest = build();
    const evidence = { head: SHA, clean: true, artifactVersion: release.RELEASE_VERSION, sourceArchiveSha256: HASH,
        live: live(release.APPROVED_BASE), remoteSha: release.APPROVED_BASE };
    assert.equal(release.assertPilotReleaseSource(manifest, evidence, { dryRun: true }), 'awaiting-production');
    assert.throws(() => release.assertPilotReleaseSource(manifest, evidence), { code: 'FRONTLINE_PILOT_RELEASE_DRIFT' });
    evidence.live = live(SHA);
    assert.throws(() => release.assertPilotReleaseSource(manifest, evidence), { code: 'FRONTLINE_PILOT_PRIMARY_DRIFT' });
    evidence.remoteSha = SHA;
    assert.equal(release.assertPilotReleaseSource(manifest, evidence), 'ready');
    assert.throws(() => release.assertPilotReleaseSource(manifest, { ...evidence, sourceArchiveSha256: 'c'.repeat(64) }),
        { code: 'FRONTLINE_PILOT_ARCHIVE_DRIFT' });
});

test('post-upload proof has to come from the approved domain and report exact service and release', async () => {
    const manifest = build();
    const result = await release.readPilotProof(manifest, { fetchImpl: async (url, args) => {
        assert.equal(url, PILOT.origin + '/api/frontline-pilot/proof');
        assert.equal(args.redirect, 'error');
        return { ok: true, json: async () => proof() };
    } });
    assert.equal(result.serviceId, PILOT.serviceId);
    const mismatch = proof();
    mismatch.frontlinePilot.serviceId = 'a-foreign-service';
    assert.throws(() => release.assertPilotProof(mismatch, manifest), { code: 'FRONTLINE_PILOT_PROOF_DRIFT' });
    await assert.rejects(release.readPilotProof(manifest, { fetchImpl: async () => ({ ok: false }), attempts: 1 }),
        { code: 'FRONTLINE_PILOT_PROOF_UNAVAILABLE' });
});

test('controller dry run never uploads; uncertain first upload permits only proof on retry', async () => {
    const manifest = build();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frontline-first-test-'));
    const blockFile = path.join(dir, 'release.json');
    fs.writeFileSync(blockFile, JSON.stringify(manifest));
    let uploads = 0;
    let proofs = 0;
    const runtime = {
        preflightPilot: async (_manifest, { dryRun }) => dryRun ? 'awaiting-production' : 'ready',
        checkPilotCi: () => ({ ciUrl: 'ci', artifactCiUrl: 'artifact' }),
        uploadPilot: async (_manifest, before) => { await before(); uploads++; },
        provePilot: async () => {
            if (++proofs === 1) throw new Error('proof pending');
            return release.assertPilotProof(proof(), manifest);
        }
    };
    const action = { action: 'pilot-first-deploy', blockFile, confirmation: confirmationValue(manifest) };
    try {
        assert.equal((await execute({ ...action, dryRun: true }, runtime)).phase, 'awaiting-production');
        await assert.rejects(execute(action, runtime), { code: 'FRONTLINE_PILOT_PRIMARY_PROOF_REQUIRED' });
        assert.equal(uploads, 0);
        Object.assign(manifest.runtimeState, { releaseSha: SHA, releaseAttempts: 1, releaseCompletedAt: new Date().toISOString() });
        fs.writeFileSync(blockFile, JSON.stringify(manifest));
        await assert.rejects(execute(action, runtime), /proof pending/);
        assert.equal(JSON.parse(fs.readFileSync(blockFile)).runtimeState.pilotFirstDeployment.phase, 'upload-starting');
        assert.equal((await execute(action, runtime)).mode, 'verify-only');
        assert.equal(uploads, 1);
        assert.equal(JSON.parse(fs.readFileSync(blockFile)).runtimeState.pilotFirstDeployment.phase, 'complete');
    } finally {
        if (fs.existsSync(blockFile)) fs.unlinkSync(blockFile);
        fs.rmdirSync(dir);
    }
});
