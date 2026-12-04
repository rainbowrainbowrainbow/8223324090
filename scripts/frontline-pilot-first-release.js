'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const PILOT = require('../config/frontlinePilotRailway');
const { PROOF_PATH, INSTANCE_ID, verifyPilotRelease, resolvePilotTarget, hostedPilotPgOptions } =
    require('../services/frontlinePilotTarget');
const { createCleanExport, uploadCleanExport, cleanupExport } = require('./railway-release-up');

const WORKFLOW = 'frontline-pilot-first-release';
const APPROVED_BASE = 'cb465ab92e05fa85f8a22552e091cca85714df3d';
const AUTH_BLOB = '627078ebbb96ae044da2a8f61dde97f33fda5671';
const RELEASE_VERSION = '0.85.17';
const BASE_VERSION = '0.85.16';
const RELEASE_LABEL = 'Ізольований пілот лінійного штату';
const HASH = /^[a-f0-9]{64}$/;
const ROOT = path.resolve(__dirname, '..');
const SOURCE_PATHS = Object.freeze([
    'config/frontlinePilotPostgresCa.pem', 'config/frontlinePilotRailway.js', 'db/index.js',
    'db/migrate.js', 'db/frontlinePilotMigrations.js',
    'docs/FRONTLINE_PILOT_RUNTIME.md', 'docs/CODEX_PRODUCTION_AUTONOMY.md', 'docs/frontline-pilot-release-notes.json',
    'middleware/frontlinePilot.js',
    'routes/auth.js', 'routes/kitchen-queue.js', 'routes/tasks.js', 'server.js', 'services/baselineAccessQa.js',
    'services/frontlinePilotQa.js', 'services/frontlinePilotTarget.js', 'services/trustedQaRuns.js',
    'scripts/frontline-pilot-first-release.js', 'scripts/production-block-controller.js',
    'scripts/production-block-policy.js', 'scripts/railway-release-up.js', 'scripts/run-isolated-postgres-tests.js',
    'scripts/trusted-qa-frontline-pilot.js', 'tests/frontline-pilot-first-release.test.js',
    'tests/integration/frontline-pilot-isolation.integration.test.js', 'tests/integration/frontline-pilot-qa.integration.test.js'
]);
const VERSION_PATHS = Object.freeze([
    'accounting-deposits.html', 'afisha.html', 'art-director.html', 'attendance-upload.html',
    'booking-summary.html', 'cashier-payments.html', 'center.html', 'certificates.html', 'chat-settings.html',
    'chat.html', 'checkin.html', 'content.html', 'css/assistant-rail.css', 'css/pages-shell.css', 'css/pages.css',
    'css/sidebar-aurora.css', 'customers.html', 'dashboard.html', 'data-deletion.html', 'demo.html', 'designer.html',
    'designs.html', 'docs/integrations/checkbox/IMPLEMENTATION_STATUS.md', 'finance.html', 'game.html',
    'graduation.html', 'guardian-ops.html', 'hermes-studio.html',
    'hr.html', 'index.html', 'invite.html', 'js/designs-page.js', 'kitchen-queue.html', 'landing/index.html',
    'leads.html', 'omni.html', 'package-lock.json', 'package.json', 'privacy-policy.html', 'profile.html',
    'programs.html', 'quiz.html', 'report-agent.html', 'reports.html', 'room.html', 'shop.html', 'sound.html',
    'staff.html', 'status.html', 'sw.js', 'tasks.html', 'terms-of-service.html', 'tests/ui-check.js', 'timeline-settings.html',
    'training.html', 'warehouse.html'
]);

function requirePilot(condition, code, message) {
    if (!condition) throw Object.assign(new Error(message), { code });
}

function sourceArchiveHash(sha) {
    requirePilot(/^[a-f0-9]{40}$/.test(sha || ''), 'FRONTLINE_PILOT_SHA_DRIFT', 'Exact candidate SHA is required');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frontline-release-archive-'));
    const file = path.join(dir, 'source.tar');
    try {
        const result = spawnSync('git', ['archive', '--format=tar', '--output', file, sha], { cwd: ROOT, windowsHide: true });
        requirePilot(result.status === 0, 'FRONTLINE_PILOT_ARCHIVE_FAILED', 'Could not archive the exact release commit');
        return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    } finally {
        fs.rmSync(file, { force: true });
        fs.rmdirSync(dir);
    }
}

function assertPilotFirstTarget(status) {
    const environment = status?.environments?.edges?.find(({ node }) => node.id === PILOT.environmentId)?.node;
    const service = environment?.serviceInstances?.edges?.find(({ node }) => node.serviceId === PILOT.serviceId)?.node;
    const domains = service?.domains;
    const domain = domains?.serviceDomains?.[0];
    requirePilot(status?.id === PILOT.projectId && status?.deletedAt === null
        && environment?.name === PILOT.environmentName && environment?.deletedAt === null && environment.canAccess === true
        && [0, null].includes(environment.unmergedChangesCount) && service?.environmentId === PILOT.environmentId
        && service.serviceName === PILOT.serviceName && service.source === null && service.latestDeployment === null
        && Array.isArray(service.activeDeployments) && service.activeDeployments.length === 0
        && [1, null].includes(service.numReplicas) && !service.startCommand && !service.cronSchedule
        && domains?.serviceDomains?.length === 1 && domains?.customDomains?.length === 0
        && domain.id === PILOT.domainId && `https://${domain.domain}` === PILOT.origin && domain.targetPort === 3000,
    'FRONTLINE_PILOT_FIRST_TARGET_DRIFT', 'Railway pilot target is different, has staged changes, or is no longer empty');
}

function assertPilotRuntimeSettings(env) {
    const allowed = new Set(['DATABASE_URL', 'JWT_SECRET', 'FRONTLINE_PILOT_MODE', 'FRONTLINE_PILOT_TARGET_ID',
        'FRONTLINE_PILOT_ORIGIN', 'TEST_MODE', 'NODE_ENV', 'PORT']);
    requirePilot(Object.keys(env || {}).every(key => allowed.has(key) || /^RAILWAY_[A-Z0-9_]+$/.test(key))
        && env.FRONTLINE_PILOT_MODE === 'hosted' && env.NODE_ENV === 'production' && env.PORT === '3000',
    'FRONTLINE_PILOT_RUNTIME_DRIFT', 'Pilot environment includes unexpected variables or is not configured');
    hostedPilotPgOptions(resolvePilotTarget(env, { runtime: true }));
}

function assertPilotReleaseSource(manifest, evidence, { dryRun = false } = {}) {
    const { sha, version, baseVersion, sourceArchiveSha256 } = manifest.preparedRelease;
    requirePilot(evidence.head === sha && evidence.clean && evidence.sourceArchiveSha256 === sourceArchiveSha256
        && evidence.artifactVersion === version,
    'FRONTLINE_PILOT_ARCHIVE_DRIFT', 'The clean checkout or its source archive differs from the production manifest');
    if (dryRun && evidence.live.commitSha === manifest.baseLiveSha) {
        verifyPilotRelease(evidence.live, manifest.baseLiveSha);
        requirePilot(evidence.live.version === baseVersion && evidence.remoteSha === manifest.baseLiveSha,
            'FRONTLINE_PILOT_PRIMARY_DRIFT', 'Live and remote production differ from the approved base');
        return 'awaiting-production';
    }
    verifyPilotRelease(evidence.live, sha);
    requirePilot(evidence.live.version === version && evidence.remoteSha === sha,
        'FRONTLINE_PILOT_PRIMARY_DRIFT', 'The same release must be live and on the production ref before pilot upload');
    return 'ready';
}

function assertPilotProof(proof, manifest) {
    verifyPilotRelease(proof, manifest.preparedRelease.sha, { testMode: true });
    const pilot = proof.frontlinePilot;
    requirePilot(proof.version === manifest.preparedRelease.version && pilot?.mode === 'hosted'
        && pilot.targetId === PILOT.targetId && pilot.environmentId === PILOT.environmentId
        && pilot.serviceId === PILOT.serviceId && INSTANCE_ID.test(pilot.instance || ''),
    'FRONTLINE_PILOT_PROOF_DRIFT', 'Pilot proof does not match the approved Railway target or release');
    return { version: proof.version, sha: proof.commitSha, environmentId: pilot.environmentId,
        serviceId: pilot.serviceId, targetId: pilot.targetId, instance: pilot.instance };
}

async function readPilotProof(manifest, { fetchImpl = fetch, attempts = 18, intervalMs = 5000 } = {}) {
    for (let attempt = 0; attempt < attempts; attempt++) {
        let value;
        try {
            const response = await fetchImpl(PILOT.origin + PROOF_PATH,
                { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000) });
            if (response.ok) value = await response.json();
        } catch {}
        if (value) return assertPilotProof(value, manifest);
        if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, intervalMs));
    }
    throw Object.assign(new Error('Pilot upload was not confirmed by its private-runtime proof'),
        { code: 'FRONTLINE_PILOT_PROOF_UNAVAILABLE' });
}

async function uploadPilotArchive(manifest, beforeUpload) {
    const options = { project: PILOT.projectId, environment: PILOT.environmentId, service: PILOT.serviceId,
        sourceArchiveSha256: manifest.preparedRelease.sourceArchiveSha256 };
    const { sha, version } = manifest.preparedRelease;
    const archive = createCleanExport(sha, manifest.allowedBranch, options);
    try {
        await beforeUpload();
        uploadCleanExport(archive, options, `EventGenix frontline pilot v${version} (${sha})`);
    } finally {
        cleanupExport(archive, options);
    }
}

module.exports = {
    WORKFLOW, APPROVED_BASE, AUTH_BLOB, RELEASE_VERSION, BASE_VERSION, RELEASE_LABEL, HASH, SOURCE_PATHS, VERSION_PATHS, PILOT,
    sourceArchiveHash, assertPilotFirstTarget, assertPilotRuntimeSettings, assertPilotReleaseSource, assertPilotProof,
    readPilotProof, uploadPilotArchive
};
