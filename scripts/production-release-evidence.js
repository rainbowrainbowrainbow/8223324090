'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ProductionBlockError, stableJson } = require('./production-block-policy');

const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const archiveHeader = context => '[release:railway-up] controlledUpload=' + JSON.stringify(JSON.parse(stableJson(context)));
const PUBLIC_KEY_FILE = 'EVENTGENIX_RELEASE_EVIDENCE_PUBLIC_KEY_FILE';
const PRIVATE_KEY_FILE = 'EVENTGENIX_RELEASE_EVIDENCE_PRIVATE_KEY_FILE';

function requireEvidence(condition, message) {
    if (!condition) throw new ProductionBlockError(message, 'PRODUCTION_BLOCK_HISTORY_EVIDENCE_INVALID');
}

function readKeys(signing = false, env = process.env) {
    if (!env[PUBLIC_KEY_FILE] && (!signing || !env[PRIVATE_KEY_FILE])) return null;
    try {
        if (!path.isAbsolute(env[PUBLIC_KEY_FILE])) throw new Error();
        const publicKey = crypto.createPublicKey(fs.readFileSync(env[PUBLIC_KEY_FILE]));
        if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error();
        if (!signing) return { publicKey };
        if (!path.isAbsolute(env[PRIVATE_KEY_FILE])) throw new Error();
        const privateKey = crypto.createPrivateKey(fs.readFileSync(env[PRIVATE_KEY_FILE]));
        if (privateKey.asymmetricKeyType !== 'ed25519'
            || !crypto.createPublicKey(privateKey).equals(publicKey)) throw new Error();
        return { publicKey, privateKey };
    } catch {
        throw new ProductionBlockError('Release evidence signing key configuration is unavailable or invalid',
            'PRODUCTION_BLOCK_EVIDENCE_KEY_INVALID');
    }
}

function publishExclusive(pending, file) {
    try {
        fs.linkSync(pending, file);
    } catch (error) {
        if (process.platform !== 'win32' || !['EPERM', 'ENOTSUP'].includes(error.code)) throw error;
        // Same directory, fully flushed source. File.Move without overwrite
        // preserves the create-once contract on Windows without hard links.
        // The Windows PowerShell 5 runtime cannot move long evidence paths.
        const shell = path.resolve(pending).length >= 260 ? 'pwsh.exe' : 'powershell.exe';
        const result = require('node:child_process').spawnSync(shell, [
            '-NoProfile', '-NonInteractive', '-Command', `
                $ErrorActionPreference = 'Stop'
                try { [IO.File]::Move($env:EG_RECORD_PENDING, $env:EG_RECORD_FINAL) }
                catch {
                    if ($_.Exception.GetBaseException() -is [IO.IOException] -and
                        [IO.File]::Exists($env:EG_RECORD_FINAL)) { exit 17 }
                    exit 1
                }
            `
        ], { windowsHide: true, timeout: 20000, env: {
            ...process.env, EG_RECORD_PENDING: path.resolve(pending), EG_RECORD_FINAL: path.resolve(file)
        } });
        if (result.status === 17) throw Object.assign(new Error('Evidence exists'), { code: 'EEXIST' });
        if (result.error || result.status !== 0) throw error;
    }
}

function recordOnce(file, evidence) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const pending = file + '.' + crypto.randomUUID() + '.tmp';
    try {
        fs.writeFileSync(pending, stableJson(evidence), { flag: 'wx', mode: 0o600, flush: true });
        publishExclusive(pending, file);
        return false;
    } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        requireEvidence(stableJson(JSON.parse(fs.readFileSync(file, 'utf8'))) === stableJson(evidence),
            'Immutable release record already exists with different evidence');
        return true;
    } finally {
        fs.rmSync(pending, { force: true });
    }
}

function binding(manifest, releaseSha, artifactBase, attempt, uploadId) {
    return {
        blockId: manifest.blockId, manifestHash: manifest.manifestHash, releaseSha, artifactBase, attempt, uploadId,
        branch: manifest.allowedBranch, liveUrl: manifest.liveUrl,
        project: manifest.railwayProjectId, environment: manifest.railwayEnvironment, service: manifest.railwayServiceId
    };
}

function contextIsValid(value) {
    return /^[A-Za-z0-9-]{1,120}$/.test(value?.blockId || '') && DIGEST.test(value.manifestHash)
        && SHA.test(value.releaseSha) && SHA.test(value.artifactBase)
        && Number.isSafeInteger(value.attempt) && value.attempt > 0 && ID.test(value.uploadId);
}

function archiveDeployment(bytes, context) {
    const headerEnd = bytes.indexOf(10);
    requireEvidence(headerEnd >= 0 && bytes.subarray(0, headerEnd).toString('utf8') === archiveHeader(context),
        'Original upload transcript does not match the exact attempt');
    let response;
    try { response = JSON.parse(bytes.subarray(headerEnd + 1).toString('utf8')); } catch { /* ambiguous */ }
    const url = typeof response?.logsUrl === 'string' ? URL.parse(response.logsUrl) : null;
    const servicePath = '/project/' + context.project + '/service/';
    const ids = url?.searchParams.getAll('id') || [];
    requireEvidence(url?.origin === 'https://railway.com' && !url.username && !url.password
        && url.pathname.startsWith(servicePath) && ID.test(url.pathname.slice(servicePath.length))
        && ids.length === 1 && ID.test(ids[0]) && response.deploymentId === ids[0], 'Exact Railway deployment ID is unavailable or ambiguous in the original transcript');
    return { deploymentId: ids[0], railwayServiceUuid: url.pathname.slice(servicePath.length) };
}

function payloadFor(bytes, context) {
    requireEvidence(contextIsValid(context), 'Release attempt binding is invalid');
    return { ...context, ...archiveDeployment(bytes, context), archivedReleaseLogSha256: sha256(bytes) };
}

function signEnvelope(kind, payload, privateKey) {
    const body = { schemaVersion: 1, kind, payload };
    return { ...body, signature: crypto.sign(null, Buffer.from(stableJson(body)), privateKey).toString('base64url') };
}

function verifyEnvelope(envelope, kind, publicKey) {
    const { schemaVersion, kind: actualKind, payload, signature } = envelope || {};
    requireEvidence(publicKey?.asymmetricKeyType === 'ed25519' && schemaVersion === 1 && actualKind === kind
        && typeof signature === 'string' && /^[A-Za-z0-9_-]{86}$/.test(signature)
        && Buffer.from(signature, 'base64url').toString('base64url') === signature
        && crypto.verify(null, Buffer.from(stableJson({ schemaVersion, kind, payload })), publicKey,
            Buffer.from(signature, 'base64url')), 'Release evidence signature is not trusted');
    return payload;
}

function archiveFiles(blockFile, context) {
    requireEvidence(contextIsValid(context), 'Release attempt binding is invalid');
    const dir = path.join(path.dirname(blockFile), 'release-evidence', context.blockId);
    const stem = path.join(dir, String(context.attempt) + '-' + context.uploadId);
    return { log: stem + '.log', seal: stem + '.capture.json', proof: stem + '.proof.json' };
}

function captureUpload(file, context, keys, runUpload) {
    requireEvidence(contextIsValid(context), 'Release attempt binding is invalid');
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
        fs.writeSync(fd, archiveHeader(context) + '\n');
        runUpload(fd);
        fs.fsyncSync(fd);
    } finally {
        fs.closeSync(fd);
    }
    const payload = payloadFor(fs.readFileSync(file), context);
    if (keys) recordOnce(file.slice(0, -4) + '.capture.json', signEnvelope('railway-upload-capture', payload, keys.privateKey));
    return payload;
}

function verifyProof(envelope, bytes, manifest, deploymentId, publicKey) {
    const payload = verifyEnvelope(envelope, 'railway-live-release-proof', publicKey);
    requireEvidence(contextIsValid(payload) && payload.attempt <= manifest.maxReleaseAttempts,
        'Signed release proof does not identify an approved attempt');
    const context = binding(manifest, payload.releaseSha, payload.artifactBase, payload.attempt, payload.uploadId);
    requireEvidence(payload.artifactBase === (manifest.baseGitSha || manifest.baseLiveSha)
        && payload.deploymentId === deploymentId && stableJson(payload) === stableJson(payloadFor(bytes, context)),
    'Signed release proof does not match the exact archive, manifest, attempt and Railway deployment');
    return payload;
}

function corroborateDeployment(payload, deployments, allowedStatuses) {
    const matches = deployments.filter(item => item.id === payload.deploymentId);
    const [item] = matches;
    requireEvidence(matches.length === 1 && allowedStatuses.includes(item.status)
        && (!item.meta?.commitHash || item.meta.commitHash === payload.releaseSha)
        && (!item.serviceId || item.serviceId === payload.railwayServiceUuid),
    'Railway does not corroborate the exact upload on the approved target');
    return item;
}

function corroborateCurrentDeployment(payload, deployments) {
    const deployment = corroborateDeployment(payload, deployments, ['SUCCESS']);
    requireEvidence(deployments[0]?.id === payload.deploymentId
        && deployments.filter(item => item.status === 'SUCCESS').length === 1,
    'Railway current deployment is ambiguous; trusted live evidence was not written');
    return deployment;
}

function finalizeEvidence(blockFile, context, keys, listDeployments) {
    if (!keys) return { status: 'signing-not-configured' };
    const files = archiveFiles(blockFile, context);
    if (!fs.existsSync(files.log) || !fs.existsSync(files.seal)) return { status: 'archive-unavailable' };
    const bytes = fs.readFileSync(files.log);
    const sealed = verifyEnvelope(JSON.parse(fs.readFileSync(files.seal, 'utf8')), 'railway-upload-capture', keys.publicKey);
    const payload = payloadFor(bytes, context);
    requireEvidence(stableJson(payload) === stableJson(sealed), 'Original upload transcript differs from its signed capture');
    corroborateCurrentDeployment(payload, listDeployments(payload.deploymentId));
    recordOnce(files.proof, signEnvelope('railway-live-release-proof', payload, keys.privateKey));
    return { status: 'signed', deploymentId: payload.deploymentId, ...files };
}

module.exports = {
    readKeys, PUBLIC_KEY_FILE, PRIVATE_KEY_FILE, requireEvidence, recordOnce, sha256, binding, archiveFiles,
    captureUpload, verifyProof, corroborateDeployment, corroborateCurrentDeployment, finalizeEvidence
};
