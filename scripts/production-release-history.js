'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { requireEvidence, recordOnce, sha256, verifyProof, corroborateDeployment } = require('./production-release-evidence');
const trustedReleaseArchives = require('./production-release-history-archives.json');

const DEPLOYMENT_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
function verifyArchivedUpload(bytes, manifest, deploymentId, version) {
    const text = bytes.toString('utf8').replace(/^\uFEFF/, '');
    const lines = text.split(/\r?\n/).map(line => line.trim());
    const exact = (key, value) => {
        const prefix = `[release:railway-up] ${key}=`;
        const entries = lines.filter(line => line.startsWith(prefix));
        return entries.length === 1 && entries[0] === prefix + value;
    };
    const { releaseSha } = manifest.runtimeState.deployment;
    requireEvidence(exact('commit', releaseSha) && exact('branch', manifest.allowedBranch)
        && exact('project', manifest.railwayProjectId) && exact('environment', manifest.railwayEnvironment)
        && exact('service', manifest.railwayServiceId) && exact('liveUrl', manifest.liveUrl),
    'Archived release helper log does not bind the exact SHA and production target');
    const deployments = lines.filter(line => line.startsWith('Deployment: '));
    const deploymentUrl = deployments.length === 1 ? URL.parse(deployments[0].slice('Deployment: '.length)) : null;
    const servicePrefix = `/project/${manifest.railwayProjectId}/service/`;
    requireEvidence(deploymentUrl?.origin === 'https://railway.com' && !deploymentUrl.username && !deploymentUrl.password
        && deploymentUrl.pathname.startsWith(servicePrefix)
        && DEPLOYMENT_ID.test(deploymentUrl.pathname.slice(servicePrefix.length))
        && deploymentUrl.searchParams.getAll('id').length === 1 && deploymentUrl.searchParams.get('id') === deploymentId,
    'Archived upload does not identify the requested Railway deployment');
    const smokePrefix = '[release:railway-up] Version smoke OK: ';
    const smoke = lines.filter(line => line.startsWith(smokePrefix));
    const start = lines.indexOf(deployments[0]);
    const end = lines.indexOf('Deploy complete');
    requireEvidence(end > start && smoke.length === 1 && lines.indexOf(smoke[0]) > end
        && smoke[0].startsWith(`${smokePrefix}${manifest.liveUrl} -> v${version} — ${manifest.releaseLabel} @ `)
        && ['manifest', 'railway'].some(source => smoke[0].endsWith(
            ` @ ${releaseSha.slice(0, 12)} (${manifest.allowedBranch}) [metadata:${source}]`)),
    'Archived upload lacks the exact live version smoke after a completed deploy');
}

function readUploadReceipt(file, manifest) {
    if (!file) return undefined;
    const bytes = fs.readFileSync(file);
    const receipt = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    requireEvidence(typeof receipt.block === 'string' && /^[A-Za-z0-9-]{1,120}$/.test(receipt.block)
        && receipt.block !== manifest.blockId && receipt.candidate === manifest.runtimeState.deployment.releaseSha
        && receipt.liveBase === manifest.baseLiveSha && Number.isSafeInteger(receipt.uploadNumber) && receipt.uploadNumber > 0
        && Number.isFinite(Date.parse(receipt.approvedAt)) && Date.parse(receipt.startedAt) >= Date.parse(receipt.approvedAt),
    'Archived upload receipt does not bind the separate authorization and exact SHA');
    return { block: receipt.block, uploadNumber: receipt.uploadNumber, sha256: sha256(bytes) };
}

function reconcileReleaseHistory(options, manifest, { readPackage, readCi, listDeployments, trustedArchives = trustedReleaseArchives, publicKey }) {
    requireEvidence(DEPLOYMENT_ID.test(options.deploymentId || '') && options.releaseLog,
        'Historical reconciliation requires --deployment-id and --release-log');
    if (options.signedProof) {
        requireEvidence(!options.uploadReceipt, 'Signed controller evidence cannot be combined with a manual upload receipt');
        const archive = fs.readFileSync(options.releaseLog);
        const proof = verifyProof(JSON.parse(fs.readFileSync(options.signedProof, 'utf8')), archive,
            manifest, options.deploymentId, publicKey);
        const pkg = readPackage(proof.releaseSha, proof.artifactBase);
        requireEvidence(/^\d+\.\d+\.\d+$/.test(pkg.version) && pkg.eventGenix?.releaseLabel === manifest.releaseLabel,
            'Exact release package does not match the approved label and version');
        const ci = readCi(proof.releaseSha, proof.artifactBase);
        corroborateDeployment(proof, listDeployments(manifest), ['SUCCESS', 'REMOVED']);
        return writeHistory(options, {
            schemaVersion: 2, outcome: 'historical-deployment-verified', version: pkg.version,
            blockId: proof.blockId, manifestHash: proof.manifestHash, releaseSha: proof.releaseSha,
            branch: proof.branch, attempt: proof.attempt, archivedReleaseLogSha256: proof.archivedReleaseLogSha256,
            railway: { project: proof.project, environment: proof.environment, service: proof.service, deploymentId: proof.deploymentId },
            ci
        }, { releaseAttempts: proof.attempt });
    }
    const { releaseSha, artifactBase, phase } = manifest.runtimeState?.deployment || {};
    requireEvidence(/^[a-f0-9]{40}$/.test(releaseSha) && /^[a-f0-9]{40}$/.test(artifactBase)
        && ['awaiting-ci', 'pre-upload-failed', 'upload-starting', 'proof-pending', 'complete'].includes(phase)
        && Number.isSafeInteger(manifest.runtimeState.releaseAttempts) && manifest.runtimeState.releaseAttempts >= 1
        && manifest.runtimeState.releaseAttempts <= manifest.maxReleaseAttempts,
    'Historical reconciliation requires a recorded ordinary release attempt');
    const trusted = trustedArchives[options.deploymentId];
    requireEvidence(trusted?.blockId === manifest.blockId && trusted.manifestHash === manifest.manifestHash
        && trusted.releaseSha === releaseSha,
    'No trusted release archive is registered for this block, SHA and Railway deployment');
    const archive = fs.readFileSync(options.releaseLog);
    const archivedReleaseLogSha256 = sha256(archive);
    requireEvidence(archivedReleaseLogSha256 === trusted.archivedReleaseLogSha256,
        'Archived release helper log SHA-256 does not match the trusted release archive');
    const pkg = readPackage(releaseSha);
    requireEvidence(/^\d+\.\d+\.\d+$/.test(pkg.version) && pkg.eventGenix?.releaseLabel === manifest.releaseLabel,
        'Exact release package does not match the approved label and version');
    verifyArchivedUpload(archive, manifest, options.deploymentId, pkg.version);
    const uploadReceipt = readUploadReceipt(options.uploadReceipt, manifest);
    const ci = readCi(releaseSha, artifactBase);
    const matches = listDeployments(manifest).filter(item => item.id === options.deploymentId);
    const [deployment] = matches;
    requireEvidence(matches.length === 1 && ['SUCCESS', 'REMOVED'].includes(deployment.status)
        && (!deployment.meta?.commitHash || deployment.meta.commitHash === releaseSha),
    'Railway history does not corroborate the deployment on the approved target');
    const evidence = {
        schemaVersion: 1, outcome: 'historical-deployment-verified', blockId: manifest.blockId,
        manifestHash: manifest.manifestHash, releaseSha, version: pkg.version, branch: manifest.allowedBranch,
        railway: { project: manifest.railwayProjectId, environment: manifest.railwayEnvironment,
            service: manifest.railwayServiceId, deploymentId: deployment.id },
        ci, archivedReleaseLogSha256, ...(uploadReceipt && { uploadReceipt })
    };
    return writeHistory(options, evidence, { controllerPhase: phase, releaseAttempts: manifest.runtimeState.releaseAttempts });
}

function writeHistory(options, evidence, details) {
    const directory = options.recordDir || path.join(path.dirname(options.blockFile), 'release-history');
    const recordFile = path.join(directory, [evidence.blockId, evidence.releaseSha, evidence.railway.deploymentId].join('-') + '.json');
    const alreadyRecorded = options.dryRun ? false : recordOnce(recordFile, evidence);
    return { success: true, action: 'reconcile-history', dryRun: options.dryRun, alreadyRecorded,
        recordFile, ...details, evidence };
}

module.exports = { reconcileReleaseHistory };
