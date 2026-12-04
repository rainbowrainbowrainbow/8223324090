'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const test = require('node:test');
const evidence = require('../scripts/production-release-evidence');
const { reconcileReleaseHistory } = require('../scripts/production-release-history');
const { TARGET } = require('../scripts/production-block-policy');

const SHA = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const DEPLOYMENT = '55eb3474-2fc7-41ff-ac89-51fd2751de32';
const SERVICE = '3fb62d4c-2dc2-4701-8e2b-09ce16e188ee';
const manifest = {
    blockId: 'EG-TEST', manifestHash: 'c'.repeat(64), baseLiveSha: BASE,
    allowedBranch: TARGET.branch, railwayProjectId: TARGET.railwayProjectId,
    railwayEnvironment: TARGET.railwayEnvironment, railwayServiceId: TARGET.railwayServiceId,
    releaseLabel: 'Evidence test', liveUrl: TARGET.liveUrl, maxReleaseAttempts: 3
};
const deployments = [{ id: DEPLOYMENT, status: 'SUCCESS', serviceId: SERVICE, meta: { commitHash: SHA } }];

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-proof-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const blockFile = path.join(dir, 'manifest.json');
    const context = evidence.binding(manifest, SHA, BASE, 2, crypto.randomUUID());
    const files = evidence.archiveFiles(blockFile, context);
    const keys = crypto.generateKeyPairSync('ed25519');
    const deps = {
        publicKey: keys.publicKey,
        readPackage(sha, base) {
            assert.equal(sha, SHA);
            assert.equal(base, BASE);
            return { version: '0.85.23', eventGenix: { releaseLabel: manifest.releaseLabel } };
        },
        readCi: () => [{ workflow: 'CI', runId: 42 }],
        listDeployments: () => deployments
    };
    const response = { deploymentId: DEPLOYMENT,
        logsUrl: 'https://railway.com/project/' + TARGET.railwayProjectId + '/service/' + SERVICE + '?id=' + DEPLOYMENT };
    const capture = (override = {}) => evidence.captureUpload(files.log, context, keys, fd =>
        fs.writeSync(fd, JSON.stringify({ ...response, ...override }) + '\r\n'));
    const finalize = () => evidence.finalizeEvidence(blockFile, context, keys, () => deployments);
    const request = { blockFile, signedProof: files.proof, releaseLog: files.log, deploymentId: DEPLOYMENT };
    return { dir, context, files, keys, deps, capture, finalize, request };
}

test('only an authenticated, exact upload capture can be finalized repeatedly', t => {
    const f = fixture(t);
    assert.equal(f.finalize().status, 'archive-unavailable');
    f.capture();
    assert.equal(fs.existsSync(f.files.proof), false);
    assert.throws(() => evidence.finalizeEvidence(f.request.blockFile, f.context, f.keys, () => [
        { ...deployments[0], status: 'DEPLOYING' }
    ]), /Railway does not corroborate/);
    assert.throws(() => evidence.finalizeEvidence(f.request.blockFile, f.context, f.keys, () => [
        deployments[0], deployments[0]
    ]), /Railway does not corroborate/);
    assert.throws(() => evidence.finalizeEvidence(f.request.blockFile, f.context, f.keys, () => [
        { ...deployments[0], id: crypto.randomUUID(), status: 'DEPLOYING' }, deployments[0]
    ]), /current deployment is ambiguous/);
    const bytes = fs.readFileSync(f.files.log);
    fs.appendFileSync(f.files.log, '\n');
    assert.throws(f.finalize, /differs from its signed capture/);
    fs.writeFileSync(f.files.log, bytes);
    assert.equal(f.finalize().status, 'signed');
    assert.equal(f.finalize().deploymentId, DEPLOYMENT);
    const history = reconcileReleaseHistory(f.request, { ...manifest, runtimeState: { releaseAttempts: 1,
        deployment: { releaseSha: 'e'.repeat(40) } } }, f.deps);
    assert.equal(history.evidence.attempt, 2);
    assert.equal(history.evidence.releaseSha, SHA);
    assert.equal(history.evidence.archivedReleaseLogSha256, evidence.sha256(bytes));
});

test('ambiguous or substituted deployment IDs cannot be sealed', t => {
    const f = fixture(t);
    assert.throws(() => f.capture({ deploymentId: crypto.randomUUID() }), /deployment ID is unavailable or ambiguous/);
    assert.equal(fs.existsSync(f.files.seal), false);
    assert.equal(f.finalize().status, 'archive-unavailable');
});

test('signed reconciliation rejects substituted log, signature, SHA, attempt, target, deployment and signing key', t => {
    const f = fixture(t);
    f.capture();
    f.finalize();
    const envelope = JSON.parse(fs.readFileSync(f.files.proof));
    const dry = { ...f.request, dryRun: true };
    const forbidden = { ...f.deps, readPackage: () => assert.fail('not reached for untrusted evidence') };
    for (const mutate of [
        p => { p.signature = (p.signature[0] === 'A' ? 'B' : 'A') + p.signature.slice(1); },
        p => { p.payload.releaseSha = 'e'.repeat(40); },
        p => { p.payload.attempt = 3; },
        p => { p.payload.deploymentId = crypto.randomUUID(); },
        p => { p.payload.service = 'another-service'; }
    ]) {
        const changed = structuredClone(envelope);
        mutate(changed);
        const signedProof = path.join(f.dir, 'changed.proof.json');
        fs.writeFileSync(signedProof, JSON.stringify(changed));
        assert.throws(() => reconcileReleaseHistory({ ...dry, signedProof }, manifest, forbidden),
            /signature is not trusted/);
    }
    assert.throws(() => reconcileReleaseHistory(dry, manifest, {
        ...forbidden, publicKey: crypto.generateKeyPairSync('ed25519').publicKey
    }), /signature is not trusted/);
    for (const changed of [{ ...manifest, manifestHash: 'e'.repeat(64) }, { ...manifest, allowedBranch: 'elsewhere' },
        { ...manifest, maxReleaseAttempts: 1 }]) {
        assert.throws(() => reconcileReleaseHistory(dry, changed, forbidden),
            { code: 'PRODUCTION_BLOCK_HISTORY_EVIDENCE_INVALID' });
    }
    assert.throws(() => reconcileReleaseHistory({ ...dry, deploymentId: crypto.randomUUID() }, manifest, forbidden),
        /does not match the exact archive/);
    const altered = path.join(f.dir, 'changed.log');
    fs.writeFileSync(altered, Buffer.concat([fs.readFileSync(f.files.log), Buffer.from('\n')]));
    for (const originalFirst of [false, true]) {
        const recordDir = path.join(f.dir, originalFirst ? 'original-first' : 'altered-first');
        fs.mkdirSync(recordDir);
        const submitOriginal = () => reconcileReleaseHistory({ ...f.request, recordDir }, manifest, f.deps);
        const submitAltered = () => assert.throws(() =>
            reconcileReleaseHistory({ ...f.request, recordDir, releaseLog: altered }, manifest, forbidden),
        /does not match the exact archive/);
        if (originalFirst) submitOriginal(); else submitAltered();
        assert.equal(fs.readdirSync(recordDir).length, originalFirst ? 1 : 0);
        if (originalFirst) submitAltered(); else submitOriginal();
        assert.equal(fs.readdirSync(recordDir).length, 1);
    }
});

test('two independent reconciliations of the same original publish one immutable receipt', async t => {
    const f = fixture(t);
    f.capture();
    f.finalize();
    const recordDir = path.join(f.dir, 'concurrent');
    const publicKey = f.keys.publicKey.export({ type: 'spki', format: 'pem' });
    const code = [
        'const [file, raw] = process.argv.slice(1);',
        'const x = JSON.parse(raw); const { createPublicKey } = require("node:crypto");',
        'const result = require(file).reconcileReleaseHistory(x.request, x.manifest, {',
        'publicKey: createPublicKey(x.publicKey), readPackage: () => ({ version: "0.85.23",',
        'eventGenix: { releaseLabel: x.manifest.releaseLabel } }), readCi: () => [], listDeployments: () => x.deployments });',
        'console.log(JSON.stringify(result.alreadyRecorded));'
    ].join(' ');
    const run = () => new Promise((resolve, reject) => execFile(process.execPath, ['-e', code,
        require.resolve('../scripts/production-release-history'),
        JSON.stringify({ manifest, publicKey, deployments, request: { ...f.request, recordDir } })
    ], (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout))));
    assert.deepEqual((await Promise.all([run(), run()])).sort(), [false, true]);
    assert.equal(fs.readdirSync(recordDir).length, 1);
});
