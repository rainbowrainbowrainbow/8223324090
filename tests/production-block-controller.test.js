'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {
    buildManifest,
    BOOKING_PROFILE_08655,
    TASK_KPI_CI_BASE,
    SCHEDULE_CI_RECOVERY,
    classifyMigration,
    confirmationValue,
    manifestHash,
    migrationSqlHash,
    FREELANCE_PATHS,
    FREELANCE_SQL_HASHES,
    FREELANCE_RECOVERY_PARENT,
    FREELANCE_RECOVERY_PATHS,
    FREELANCE_ATTENDANCE_RECOVERY_PATHS,
    PROFILE_EMPLOYEE_RELEASE_PATHS,
    PROFILE_EMPLOYEE_AUTH_BLOB,
    MY_DAY_PROFILE_RELEASE,
    TASK_KPI_08421,
    TASK_CENTER_CI_BASE,
    KPI_PROFILE_08432,
    taskKpiReleaseFor,
    EVENTGENIX_REMEDIATION,
    EVENTGENIX_REMEDIATION_RETRY,
    EVENTGENIX_REMEDIATION_HR_RETRY,
    eventGenixRemediationFor,
    FREELANCE_SCHEDULE_RELEASE,
    FREELANCE_SCHEDULE_CI_RECOVERY,
    STAFF_DELETION_PATHS,
    STAFF_DELETION_CI_HASH,
    PERFORMANCE_CI_CHANGED_PATHS,
    PERFORMANCE_CI_WORKFLOW_HASHES,
    PERFORMANCE_CI_FAILED_SHA,
    PERFORMANCE_CI_FAILED_RUN,
    PERFORMANCE_CI_RECOVERY_PATHS,
    sanitize,
    validateManifest,
    validateQaScope,
    warningText
} = require('../scripts/production-block-policy');
const {
    assertExecuteDrift,
    taskKpiCiGitBase,
    assertHrPayrollProductionBase,
    assertPreparedProductionBase,
    assertRuntimeArtifactPushPaths,
    assertHrPayrollCiResult,
    assertPerformanceCiResult,
    assertFailedPerformanceCiRun,
    selectHrPayrollCiRun,
    execute,
    executeAction,
    findUnexpiredQaBlocker,
    financeQaPreflight,
    parseOptions,
    isReleaseArtifact,
    prepareAction,
    preflightReleaseResume,
    releaseResumeAction,
    qaResumeAction,
    qaRunArgs,
    readBlockFile,
    runAuthorizedReleaseStage,
    releaseCommandPlan,
    resolveSpawnCommand,
    waitForProductionCi,
    withoutReleaseOverrides,
    resumeAuthorizedQa,
    writeBlockFile
} = require('../scripts/production-block-controller');
const { inputs: artifactInputs, requiresBuild } = require('../scripts/runtime-artifact-inputs');
const { PRE_UPLOAD_FAILURE_EXIT_CODE } = require('../scripts/railway-release-up');

const LIVE_SHA = '1'.repeat(40);
const HEAD_SHA = '2'.repeat(40);
const RELEASE_SHA = '3'.repeat(40);
const FREELANCE_BASE = '46df02047c196dfa5159e27f6cfb09fe6e907b11';

function payrollSchemaFacts() {
    const changedPaths = [
        'db/migrations/425_payroll_commission_basis_keys.sql',
        'db/migrations/426_payroll_monthly_reviews.sql'
    ];
    return {
        live: { commitSha: LIVE_SHA, sourceBranch: 'codex/eventgenix-production',
            version: '0.84.17', deploymentMetadata: { complete: true } },
        remoteSha: LIVE_SHA,
        releaseVersion: '0.84.18',
        changedPaths,
        migrations: changedPaths.map(file => ({ file, sql: fs.readFileSync(path.join(__dirname, '..', file), 'utf8') }))
    };
}

const PAYROLL_SCHEMA_OPTIONS = { protectedWorkflow: 'payroll-425-426', maxReleaseAttempts: 1 };

const TASK_KPI_OPTIONS = { protectedWorkflow: 'task-kpi-release-08421', maxReleaseAttempts: 1 };

function taskKpiReleaseFacts() {
    const reviewed = TASK_KPI_08421;
    const files = Object.keys(reviewed.migrationHashes);
    return {
        live: { commitSha: reviewed.baseSha, version: reviewed.baseVersion,
            sourceBranch: 'codex/eventgenix-production', deploymentMetadata: { complete: true } },
        remoteSha: reviewed.baseSha,
        releaseVersion: reviewed.version,
        taskKpi08421PayloadSha: reviewed.payloadSha,
        changedPaths: ['routes/auth.js', ...reviewed.controllerPaths, ...files],
        migrations: files.map(file => ({ file, sql: fs.readFileSync(path.join(__dirname, '..', file), 'utf8') }))
    };
}

test('task KPI release permits only the reviewed production base, payload and three schema migrations', () => {
    const scope = taskKpiReleaseFacts();
    const value = manifest(TASK_KPI_OPTIONS, scope);
    assert.doesNotThrow(() => validateManifest(value));
    assert.deepEqual(value.allowedProtectedWorkflow.protectedChangedPaths, ['routes/auth.js']);
    assert.deepEqual(value.allowedMigrationFiles, Object.keys(TASK_KPI_08421.migrationHashes));
    assert.throws(() => manifest({}, scope), { code: 'PRODUCTION_BLOCK_RED_PATHS' });
    assert.throws(() => manifest(TASK_KPI_OPTIONS, { ...scope, remoteSha: RELEASE_SHA }),
        { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest(TASK_KPI_OPTIONS, { ...scope, taskKpi08421PayloadSha: HEAD_SHA }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => manifest({ ...TASK_KPI_OPTIONS, maxReleaseAttempts: 2 }, scope),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => manifest(TASK_KPI_OPTIONS, { ...scope, changedPaths: [...scope.changedPaths, 'middleware/auth.js'] }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    for (const changed of scope.migrations) {
        const migrations = scope.migrations.map(item => item === changed ? { ...item, sql: item.sql + '\nSELECT 1;' } : item);
        assert.throws(() => manifest(TASK_KPI_OPTIONS, { ...scope, migrations }),
            { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    }
});

test('task KPI execution rejects drift in the prepared SHA, reviewed payload or migration SQL', async t => {
    const value = manifest(TASK_KPI_OPTIONS, taskKpiReleaseFacts());
    const options = { blockFile: blockFile(t, value), confirmation: confirmationValue(value), dryRun: true };
    const drift = { ...(await dryRuntime().drift(value)), taskKpi08421PayloadSha: TASK_KPI_08421.payloadSha };
    assert.equal((await executeAction(options, dryRuntime({ async drift() { return drift; } }))).success, true);
    for (const [change, code] of [
        [{ head: RELEASE_SHA }, 'PRODUCTION_BLOCK_SHA_DRIFT'],
        [{ taskKpi08421PayloadSha: RELEASE_SHA }, 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT'],
        [{ migrationHashes: {} }, 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT']
    ]) {
        await assert.rejects(executeAction(options, dryRuntime({ async drift() { return { ...drift, ...change }; } })), { code });
    }
});

test('task KPI recovery requires the exact failed push and preserves protected scope', async t => {
    const workflow = 'task-kpi-recovery-08424';
    const reviewed = taskKpiReleaseFor(workflow);
    const options = { protectedWorkflow: workflow, maxReleaseAttempts: 1 };
    const failedRun = {
        databaseId: Number(reviewed.failedCiRunId), headSha: reviewed.failedPredecessorSha,
        headBranch: 'codex/eventgenix-production', workflowName: 'CI', event: 'push',
        status: 'completed', conclusion: 'failure',
        jobs: reviewed.failedJobs.map(name => ({ name, conclusion: 'failure' }))
    };
    const scope = { ...taskKpiReleaseFacts(), remoteSha: reviewed.failedPredecessorSha, releaseVersion: reviewed.version,
        taskKpi08421PayloadSha: reviewed.payloadSha, taskKpi08421FailedCi: failedRun };
    const value = manifest(options, scope);
    assert.doesNotThrow(() => validateManifest(value));
    assert.equal(value.preparedRelease.version, '0.84.24');
    assert.throws(() => manifest(options, { ...scope, releaseVersion: '0.84.23' }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.equal(value.preparedRelease.failedPredecessorSha, reviewed.failedPredecessorSha);
    assert.equal(value.preparedRelease.failedCiRunId, reviewed.failedCiRunId);
    assert.throws(() => manifest(options, { ...scope, remoteSha: reviewed.baseSha }),
        { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest(options, { ...scope, taskKpi08421FailedCi: { ...failedRun, jobs: [] } }),
        { code: 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID' });

    const execution = { blockFile: blockFile(t, value), confirmation: confirmationValue(value), dryRun: true };
    const drift = { ...(await dryRuntime().drift(value)), taskKpi08421PayloadSha: reviewed.payloadSha, taskKpi08421FailedCi: failedRun };
    assert.equal((await executeAction(execution, dryRuntime({ async drift() { return drift; } }))).success, true);
    await assert.rejects(executeAction(execution, dryRuntime({
        async drift() { return { ...drift, taskKpi08421FailedCi: { ...failedRun, databaseId: 1 } }; }
    })), { code: 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID' });
});

test('booking profile 0.86.55 accepts only the reviewed aggregates, Undo payload and SQL', async t => {
    const reviewed = BOOKING_PROFILE_08655;
    const options = { protectedWorkflow: 'booking-profile-08655', maxReleaseAttempts: 1 };
    const migrations = Object.keys(reviewed.migrationHashes).map(file => ({
        file, sql: fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
    }));
    const candidate = {
        live: { commitSha: reviewed.baseSha, sourceBranch: 'codex/eventgenix-production',
            version: '0.86.54', deploymentMetadata: { complete: true }, testMode: false },
        remoteSha: reviewed.baseSha, releaseVersion: '0.86.55',
        bookingProfileTree: reviewed.payloadTree, bookingProfileAuthBlob: reviewed.authBlob,
        changedPaths: ['routes/auth.js', ...reviewed.controllerPaths, ...migrations.map(row => row.file)],
        migrations
    };
    const value = manifest(options, candidate);
    assert.deepEqual(value.migrationClassifications.map(m => m.kind), ['schema', 'schema', 'schema', 'seed']);
    assert.deepEqual(value.allowedProtectedWorkflow.protectedChangedPaths, ['routes/auth.js']);
    assert.equal(value.allowedQaScope.enabled, false);
    assert.ok(releaseCommandPlan(value).some(line => line.includes('<exact-sha-runtime-artifact-run>')));
    assert.throws(() => manifest({}, candidate), { code: 'PRODUCTION_BLOCK_RED_PATHS' });
    for (const updates of [
        { live: { ...candidate.live, version: '0.86.53' } },
        { live: { ...candidate.live, testMode: true } },
        { live: { ...candidate.live, commitSha: LIVE_SHA }, remoteSha: LIVE_SHA },
        { remoteSha: HEAD_SHA }, { releaseVersion: '0.86.56' },
        { bookingProfileTree: HEAD_SHA }, { bookingProfileAuthBlob: HEAD_SHA },
        { changedPaths: [...candidate.changedPaths, 'middleware/auth.js'] },
        { changedPaths: [...candidate.changedPaths, 'db/migrations/504_location_rounds.sql'] },
        { migrations: migrations.slice(0, 3) },
        ...migrations.map((_, index) => ({ migrations: migrations.map((row, i) =>
            i === index ? { ...row, sql: row.sql + '\n-- changed' } : row) }))
    ]) assert.throws(() => manifest(options, { ...candidate, ...updates }), /[Bb]ooking profile/);
    assert.throws(() => manifest({ ...options, maxReleaseAttempts: 2 }, candidate), /[Bb]ooking profile/);
    const tampered = structuredClone(value);
    tampered.preparedRelease.authBlob = HEAD_SHA;
    tampered.manifestHash = manifestHash(tampered);
    assert.throws(() => validateManifest(tampered), /[Bb]ooking profile/);
    const file = blockFile(t, value);
    const snapshot = { ...await dryRuntime().drift(value), bookingProfileTree: reviewed.payloadTree,
        bookingProfileAuthBlob: reviewed.authBlob };
    const dry = changes => executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: true },
        dryRuntime({ async drift() { return { ...snapshot, ...changes }; } }));
    await assert.doesNotReject(dry({}));
    await assert.rejects(dry({ head: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_SHA_DRIFT' });
    await assert.rejects(dry({ bookingProfileTree: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT' });
    await assert.rejects(dry({ bookingProfileAuthBlob: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT' });
    await assert.rejects(dry({ migrationHashes: {} }), { code: 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT' });
    await assert.rejects(dry({ changedPaths: [...snapshot.changedPaths, 'services/unreviewed.js'] }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT' });
    assert.equal(readBlockFile(file).runtimeState.releaseAttempts, 0);
});

test('a live release lock and a failed owner lookup both prevent takeover', t => {
    const lock = require('../scripts/production-block-lock');
    const owner = lock.lockIdentity();
    const file = blockFile(t) + '.owner';
    lock.takeLock(file, owner);
    assert.throws(() => lock.checkOwner(file), { code: 'PRODUCTION_BLOCK_EXECUTION_IN_PROGRESS' });
    assert.throws(() => lock.checkOwner(file, { processStart() { throw Error('access denied'); } }), /access denied/);
    if (process.platform === 'win32') {
        const legacy = owner.started.slice(0, -1) + '0';
        assert.throws(() => lock.checkOwner(file, { processStart: () => legacy }),
            { code: 'PRODUCTION_BLOCK_EXECUTION_IN_PROGRESS' });
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), owner);
});

test('exclusive evidence publication is idempotent but never overwrites an existing record', t => {
    const evidence = require('../scripts/production-release-evidence');
    const file = blockFile(t) + '.immutable';
    assert.equal(evidence.recordOnce(file, { release: HEAD_SHA }), false);
    const original = fs.readFileSync(file);
    assert.equal(evidence.recordOnce(file, { release: HEAD_SHA }), true);
    assert.throws(() => evidence.recordOnce(file, { release: RELEASE_SHA }),
        { code: 'PRODUCTION_BLOCK_HISTORY_EVIDENCE_INVALID' });
    assert.deepEqual(fs.readFileSync(file), original);
});

test('profile KPI 0.84.32 binds its protected route and exact read-only release', async t => {
    const reviewed = KPI_PROFILE_08432;
    const options = { protectedWorkflow: 'kpi-profile-08432', maxReleaseAttempts: 1 };
    const candidate = {
        live: { commitSha: reviewed.baseSha, version: reviewed.baseVersion,
            sourceBranch: 'codex/eventgenix-production', deploymentMetadata: { complete: true } },
        remoteSha: reviewed.baseSha,
        releaseVersion: reviewed.version,
        taskKpi08421PayloadSha: reviewed.payloadSha,
        taskKpiProfileAuthBlob: reviewed.authBlob,
        changedPaths: ['routes/auth.js', ...reviewed.controllerPaths],
        migrations: []
    };
    const value = manifest(options, candidate);
    assert.equal(value.preparedRelease.taskKpiProfileAuthBlob, reviewed.authBlob);
    assert.equal(value.preparedRelease.sha, value.initialHeadSha);
    assert.deepEqual(value.allowedMigrationFiles, []);
    assert.equal(value.allowedQaScope.enabled, false);
    const plan = releaseCommandPlan(value);
    assert.ok(plan.some(step => step.includes('<exact-sha-run>')));
    assert.ok(plan.some(step => step.includes('<exact-sha-runtime-artifact-run>')));
    const file = blockFile(t, value);
    const exact = {
        ...await dryRuntime().drift(value),
        taskKpi08421PayloadSha: reviewed.payloadSha,
        taskKpiProfileAuthBlob: reviewed.authBlob
    };
    const dryRun = overrides => executeAction({
        blockFile: file, confirmation: confirmationValue(value), dryRun: true
    }, dryRuntime({ async drift() { return { ...exact, ...overrides }; } }));
    await assert.doesNotReject(dryRun({}));
    await assert.rejects(dryRun({ head: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_SHA_DRIFT' });
    await assert.rejects(dryRun({ taskKpiProfileAuthBlob: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT' });
    await assert.rejects(dryRun({ changedPaths: [...exact.changedPaths, 'services/unreviewed.js'] }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT' });

    for (const changes of [
        { live: { ...candidate.live, commitSha: RELEASE_SHA } },
        { live: { ...candidate.live, version: '0.84.30' } },
        { releaseVersion: '0.84.33' },
        { taskKpi08421PayloadSha: RELEASE_SHA },
        { taskKpiProfileAuthBlob: RELEASE_SHA },
        { changedPaths: [...candidate.changedPaths, 'middleware/auth.js'] },
        { changedPaths: [...candidate.changedPaths, 'db/migrations/432_example.sql'] }
    ]) {
        assert.throws(() => manifest(options, { ...candidate, ...changes }),
            { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    }
    assert.throws(() => manifest(options, { ...candidate, remoteSha: RELEASE_SHA }),
        { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest({ ...options, maxReleaseAttempts: 2 }, candidate),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => manifest({ ...options,
        qaScope: { enabled: true, kind: 'canary', date: '2026-11-23', fixtureLimit: 1, ttlMinutes: 10, animators: '1' }
    }, candidate), { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
});

test('payroll schema release binds the exact two migrations and a converged production base', () => {
    const scope = payrollSchemaFacts();
    const value = manifest(PAYROLL_SCHEMA_OPTIONS, scope);
    assert.doesNotThrow(() => validateManifest(value));
    assert.deepEqual(value.migrationClassifications.map(item => [item.number, item.red]), [[425, true], [426, false]]);
    assert.doesNotThrow(() => assertPreparedProductionBase(value, scope.live, LIVE_SHA));
    assert.throws(() => assertPreparedProductionBase(value, scope.live, RELEASE_SHA),
        { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest({}, scope), { code: 'PRODUCTION_BLOCK_RED_MIGRATION' });
    assert.throws(() => manifest(PAYROLL_SCHEMA_OPTIONS, { ...scope, remoteSha: RELEASE_SHA }),
        { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest(PAYROLL_SCHEMA_OPTIONS, { ...scope, releaseVersion: '0.84.17' }),
        { code: 'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED' });
    assert.throws(() => manifest({ ...PAYROLL_SCHEMA_OPTIONS, maxReleaseAttempts: 2 }, scope),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => manifest(PAYROLL_SCHEMA_OPTIONS, { ...scope, changedPaths: [...scope.changedPaths, 'routes/payroll.js'] }),
        { code: 'PRODUCTION_BLOCK_RED_PATHS' });
    assert.throws(() => manifest(PAYROLL_SCHEMA_OPTIONS, { ...scope, changedPaths: [...scope.changedPaths, 'db/migrations/427_extra.sql'] }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    for (const migration of scope.migrations) {
        const migrations = scope.migrations.map(item => item === migration ? { ...item, sql: item.sql + '\nSELECT 1;' } : item);
        assert.throws(() => manifest(PAYROLL_SCHEMA_OPTIONS, { ...scope, migrations }),
            { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    }
    const tampered = { ...value, allowedMigrationFiles: [value.allowedMigrationFiles[0]] };
    tampered.manifestHash = manifestHash(tampered);
    assert.throws(() => validateManifest(tampered), { code: 'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED' });
});

test('payroll schema execute checks the exact SHA and SQL before any write', async t => {
    const value = manifest(PAYROLL_SCHEMA_OPTIONS, payrollSchemaFacts());
    const options = { blockFile: blockFile(t, value), confirmation: confirmationValue(value), dryRun: true };
    const runtime = dryRuntime();
    assert.equal((await executeAction(options, runtime)).success, true);
    const normalDrift = await runtime.drift(value);
    await assert.rejects(executeAction(options, dryRuntime({
        async drift() { return { ...normalDrift, head: RELEASE_SHA }; }
    })), { code: 'PRODUCTION_BLOCK_SHA_DRIFT' });
    await assert.rejects(executeAction(options, dryRuntime({
        async drift() { return { ...normalDrift, migrationHashes: {} }; }
    })), { code: 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT' });
});

test('freelance cancellation workflow pins the reviewed SQL, production base and read-only scope', () => {
    const file = 'db/migrations/424_freelance_segment_cancellation.sql';
    const sql = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const base = '74e676086cee83ab33f80c60649e2696e3573d58';
    const facts = { live: { commitSha: base, version: '0.84.12', deploymentMetadata: { complete: true } },
        remoteSha: '60c9f296d93a9a8ce4b8a2f374d41085c4dd32e9',
        freelanceCancelFailedCi: { headSha: '60c9f296d93a9a8ce4b8a2f374d41085c4dd32e9',
            headBranch: 'codex/eventgenix-production', workflowName: 'CI', status: 'completed', conclusion: 'failure' },
        releaseVersion: '0.84.13', changedPaths: [file], migrations: [{ file, sql }] };
    const options = { protectedWorkflow: 'freelance-cancel-424', maxReleaseAttempts: 3 };
    const block = manifest(options, facts);
    assert.equal(block.migrationClassifications[0].red, true);
    assert.doesNotThrow(() => validateManifest(block));
    assert.doesNotThrow(() => assertPreparedProductionBase(block, { ...facts.live, sourceBranch: 'codex/eventgenix-production' }, facts.remoteSha));
    assert.throws(() => assertPreparedProductionBase(block, { ...facts.live, sourceBranch: 'codex/eventgenix-production' }, '4'.repeat(40)), { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest({}, facts), { code: 'PRODUCTION_BLOCK_RED_MIGRATION' });
    assert.throws(() => manifest(options, { ...facts, migrations: [{ file, sql: sql + '\nSELECT 1;' }] }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => manifest(options, { ...facts, remoteSha: HEAD_SHA }), { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest(options, { ...facts, changedPaths: [file, 'routes/auth.js'] }), { code: 'PRODUCTION_BLOCK_RED_PATHS' });
    assert.throws(() => manifest(options, { ...facts, migrations: [{ file, sql }, { file: 'db/migrations/425_unknown.sql', sql }] }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
});
test('freelance release binds the exact base, inventory, additive SQL and both CI workflows', () => {
    const migrations = Object.keys(FREELANCE_SQL_HASHES).map(file => ({
        file, sql: fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
    }));
    const release = {
        live: { commitSha: FREELANCE_BASE, sourceBranch: 'codex/eventgenix-production', version: '0.83.53' },
        releaseVersion: '0.83.55',
        changedPaths: [...FREELANCE_PATHS, ...FREELANCE_ATTENDANCE_RECOVERY_PATHS],
        migrations,
        freelanceRecovery: { parent: FREELANCE_RECOVERY_PARENT, changedPaths: FREELANCE_RECOVERY_PATHS }
    };
    const options = { protectedWorkflow: 'freelance-shift-blocks', maxReleaseAttempts: 1 };
    const value = manifest(options, release);
    assert.equal(validateManifest(value).preparedRelease.sha, HEAD_SHA);
    assert.equal(value.rollbackReference.preserveFreelanceHistory, true);
    assert.match(releaseCommandPlan(value).join('\n'), /exact-sha-runtime-artifact-run/);
    assert.throws(() => assertPreparedProductionBase(value, release.live, LIVE_SHA), { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.doesNotThrow(() => assertPreparedProductionBase(value, release.live, FREELANCE_RECOVERY_PARENT));
    assert.ok(FREELANCE_RECOVERY_PATHS.some(file => artifactInputs.includes(file)));
    assert.throws(() => manifest(options, { ...release, freelanceRecovery: {
        ...release.freelanceRecovery, changedPaths: FREELANCE_RECOVERY_PATHS.filter(file => file !== 'package.json')
    } }), { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => manifest(options, { ...release, changedPaths: [...release.changedPaths, 'routes/auth.js'] }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => manifest(options, { ...release, freelanceRecovery: { ...release.freelanceRecovery, parent: LIVE_SHA } }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => manifest(options, { ...release, migrations: migrations.map(item => ({ ...item, sql: item.sql + '\n-- drift' })) }),
        { code: 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT' });
    assert.throws(() => manifest(options, { ...release, live: { ...release.live, commitSha: LIVE_SHA } }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => manifest({ ...options, maxReleaseAttempts: 2 }, release),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
});

test('employee profile release pins protected bytes, exact SHA, inventory, and both CI gates', async t => {
    const base = '81a5719104948e54225616990924fab60502f0db';
    const options = { protectedWorkflow: 'profile-employee-release', maxReleaseAttempts: 1 };
    const candidate = {
        live: { commitSha: base, version: '0.85.80', deploymentMetadata: { complete: true } },
        remoteSha: 'a791c43359216390e99b72150e834ff45608416c',
        releaseVersion: '0.85.83',
        profileEmployeeAuthBlob: PROFILE_EMPLOYEE_AUTH_BLOB,
        changedPaths: [...PROFILE_EMPLOYEE_RELEASE_PATHS]
    };
    const value = manifest(options, candidate);
    const file = blockFile(t, value);
    const exactDrift = await dryRuntime().drift(value);
    const dryRun = drift => executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: true },
        dryRuntime({ async drift() { return { ...exactDrift, profileEmployeeAuthBlob: PROFILE_EMPLOYEE_AUTH_BLOB, ...drift }; } }));
    await assert.doesNotReject(dryRun({}));
    assert.ok(releaseCommandPlan(value).some(step => step.includes('exact-sha-runtime-artifact-run')));
    await assert.rejects(dryRun({ head: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_SHA_DRIFT' });
    await assert.rejects(dryRun({ profileEmployeeAuthBlob: 'f'.repeat(40) }), { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT' });
    assert.throws(() => manifest({}, candidate), { code: 'PRODUCTION_BLOCK_RED_PATHS' });
    assert.throws(() => manifest(options, { ...candidate, changedPaths: [...candidate.changedPaths, 'services/unrelated.js'] }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => manifest(options, { ...candidate, migrations: [{ file: 'db/migrations/399_test.sql', sql: 'SELECT 1' }] }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => manifest(options, { ...candidate, remoteSha: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest({ ...options, maxReleaseAttempts: 2 }, candidate),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
});

test('My Day profile release pins the reviewed payload and exact SHA with both CI gates', async t => {
    const { baseSha, baseVersion, version, payloadSha, controllerPaths } = MY_DAY_PROFILE_RELEASE;
    const options = { protectedWorkflow: 'my-day-profile-release-083100', maxReleaseAttempts: 1 };
    const candidate = {
        live: { commitSha: baseSha, version: baseVersion, deploymentMetadata: { complete: true } },
        remoteSha: baseSha,
        releaseVersion: version,
        myDayProfilePayloadSha: payloadSha,
        changedPaths: ['routes/auth.js', ...controllerPaths]
    };
    const value = manifest(options, candidate);
    const file = blockFile(t, value);
    const exactDrift = await dryRuntime().drift(value);
    const dryRun = drift => executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: true },
        dryRuntime({ async drift() { return { ...exactDrift, myDayProfilePayloadSha: payloadSha, ...drift }; } }));
    await assert.doesNotReject(dryRun({}));
    assert.ok(releaseCommandPlan(value).some(step => step.includes('exact-sha-runtime-artifact-run')));
    await assert.rejects(dryRun({ head: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_SHA_DRIFT' });
    await assert.rejects(dryRun({ myDayProfilePayloadSha: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT' });
    assert.throws(() => manifest(options, { ...candidate, myDayProfilePayloadSha: RELEASE_SHA }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT' });
    assert.throws(() => manifest(options, { ...candidate, changedPaths: [...candidate.changedPaths, 'middleware/auth.js'] }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => manifest(options, { ...candidate, remoteSha: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest(options, { ...candidate, releaseVersion: '0.83.101' }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
});

test('EventGenix 0.84.17 pins its reviewed CI and payload to one prepared release', async t => {
    const { baseSha, baseVersion, version, payloadSha, controllerPaths } = EVENTGENIX_REMEDIATION;
    const options = { protectedWorkflow: 'eventgenix-remediation-08417', maxReleaseAttempts: 1 };
    const candidate = {
        live: { commitSha: baseSha, version: baseVersion, deploymentMetadata: { complete: true } },
        remoteSha: baseSha,
        releaseVersion: version,
        eventGenixRemediationPayloadSha: payloadSha,
        changedPaths: ['.github/workflows/ci.yml', ...controllerPaths]
    };
    const value = manifest(options, candidate);
    const file = blockFile(t, value);
    const exactDrift = await dryRuntime().drift(value);
    const dryRun = drift => executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: true },
        dryRuntime({ async drift() { return { ...exactDrift, eventGenixRemediationPayloadSha: payloadSha, ...drift }; } }));
    await assert.doesNotReject(dryRun({}));
    assert.ok(releaseCommandPlan(value).some(step => step.includes('exact-sha-runtime-artifact-run')));
    await assert.rejects(dryRun({ head: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_SHA_DRIFT' });
    await assert.rejects(dryRun({ eventGenixRemediationPayloadSha: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT' });
    assert.throws(() => manifest(options, { ...candidate, changedPaths: [...candidate.changedPaths, 'routes/auth.js'] }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => manifest(options, { ...candidate, remoteSha: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest({ ...options, maxReleaseAttempts: 2 }, candidate),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
});

test('EventGenix retry requires the failed production SHA and CI identity', async t => {
    const { baseSha, baseVersion, version, payloadSha, controllerPaths,
        failedPredecessorSha, failedCiRunId } = EVENTGENIX_REMEDIATION_RETRY;
    const options = { protectedWorkflow: 'eventgenix-remediation-08417-retry', maxReleaseAttempts: 1 };
    const failedCi = {
        databaseId: Number(failedCiRunId), headSha: failedPredecessorSha, headBranch: 'codex/eventgenix-production',
        workflowName: 'CI', event: 'push', status: 'completed', conclusion: 'failure',
        jobs: ['My Day browser interactions', 'HR and payroll PostgreSQL integration']
            .map(name => ({ name, conclusion: 'failure' }))
    };
    const candidate = {
        live: { commitSha: baseSha, version: baseVersion, deploymentMetadata: { complete: true } },
        remoteSha: failedPredecessorSha,
        releaseVersion: version,
        eventGenixRemediationPayloadSha: payloadSha,
        eventGenixRemediationFailedCi: failedCi,
        changedPaths: ['.github/workflows/ci.yml', ...controllerPaths]
    };
    const value = manifest(options, candidate);
    assert.equal(value.preparedRelease.failedPredecessorSha, failedPredecessorSha);
    assert.equal(value.preparedRelease.failedCiRunId, failedCiRunId);
    assert.ok(releaseCommandPlan(value).some(step => step.includes('exact-sha-runtime-artifact-run')));
    assert.throws(() => manifest(options, { ...candidate, remoteSha: baseSha }),
        { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest(options, { ...candidate, eventGenixRemediationFailedCi: { ...failedCi, jobs: [] } }),
        { code: 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID' });
    const file = blockFile(t, value);
    const drift = await dryRuntime().drift(value);
    const dryRun = changed => executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: true },
        dryRuntime({ async drift() { return { ...drift, eventGenixRemediationPayloadSha: payloadSha,
            eventGenixRemediationFailedCi: failedCi, ...changed }; } }));
    await assert.doesNotReject(dryRun({}));
    await assert.rejects(dryRun({ eventGenixRemediationFailedCi: { ...failedCi, conclusion: 'success' } }),
        { code: 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID' });
});

test('Park timer recovery binds the corrected payload and failed production CI to a single attempt', () => {
    const options = { protectedWorkflow: 'park-timer-recovery-08443', maxReleaseAttempts: 1 };
    const recovery = eventGenixRemediationFor(options.protectedWorkflow);
    const failedCi = {
        databaseId: 45824126481,
        headSha: recovery.failedPredecessorSha,
        headBranch: 'codex/eventgenix-production',
        workflowName: 'CI',
        event: 'push',
        status: 'completed',
        conclusion: 'failure',
        jobs: recovery.failedJobs.map(name => ({ name, conclusion: 'failure' }))
    };
    const candidate = {
        live: { commitSha: recovery.baseSha, version: '0.84.42', deploymentMetadata: { complete: true } },
        remoteSha: recovery.failedPredecessorSha,
        releaseVersion: '0.84.43',
        eventGenixRemediationPayloadSha: recovery.payloadSha,
        eventGenixRemediationFailedCi: failedCi,
        changedPaths: [...recovery.controllerPaths, 'js/auth.js']
    };
    const value = manifest(options, candidate);
    assert.equal(value.preparedRelease.failedPredecessorSha, recovery.failedPredecessorSha);
    assert.equal(value.preparedRelease.version, '0.84.43');
    assert.ok(releaseCommandPlan(value).some(step => step.includes('exact-sha-runtime-artifact-run')));
    assert.throws(() => manifest(options, { ...candidate, eventGenixRemediationPayloadSha: RELEASE_SHA }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT' });
    assert.throws(() => manifest(options, { ...candidate, remoteSha: recovery.baseSha }),
        { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest(options, { ...candidate, eventGenixRemediationFailedCi: { ...failedCi, jobs: [] } }),
        { code: 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID' });
    assert.throws(() => manifest(options, { ...candidate, changedPaths: [...candidate.changedPaths, '.github/workflows/ci.yml'] }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
});

test('Task Mode 0.85.0 recovery binds the reviewed payload and failed production tip', () => {
    const options = { protectedWorkflow: 'task-mode-recovery-08500', maxReleaseAttempts: 1 };
    const reviewed = eventGenixRemediationFor(options.protectedWorkflow);
    const failedCi = {
        databaseId: 46288781148,
        headSha: 'c4a5572800537c1bbe2d0f8a676ce3de0ceddd7d',
        headBranch: 'codex/eventgenix-production',
        workflowName: 'CI',
        event: 'push',
        status: 'completed',
        conclusion: 'failure',
        jobs: [{ name: 'HR Team browser smoke', conclusion: 'failure' }]
    };
    const candidate = {
        live: { commitSha: '5ae0d54ed44cfe4cb3c7c39fe3b78861ea83d076', version: '0.84.114',
            sourceBranch: 'codex/eventgenix-production', deploymentMetadata: { complete: true } },
        remoteSha: failedCi.headSha,
        releaseVersion: '0.85.0',
        eventGenixRemediationPayloadSha: reviewed.payloadSha,
        eventGenixRemediationFailedCi: failedCi,
        changedPaths: [...reviewed.controllerPaths, 'js/tasks-page.js', 'package.json']
    };
    const value = manifest(options, candidate);
    assert.equal(value.preparedRelease.version, '0.85.0');
    assert.equal(value.preparedRelease.failedPredecessorSha, failedCi.headSha);
    assert.doesNotThrow(() => assertPreparedProductionBase(value, candidate.live, failedCi.headSha));
    assert.ok(releaseCommandPlan(value).some(step => step.includes('exact-sha-runtime-artifact-run')));
    for (const [facts, code] of [
        [{ remoteSha: RELEASE_SHA }, 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT'],
        [{ eventGenixRemediationPayloadSha: RELEASE_SHA }, 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT'],
        [{ eventGenixRemediationFailedCi: { ...failedCi, jobs: [] } }, 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID'],
        [{ releaseVersion: '0.84.116' }, 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID'],
        [{ changedPaths: [...candidate.changedPaths, '.github/workflows/ci.yml'] }, 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID']
    ]) {
        assert.throws(() => manifest(options, { ...candidate, ...facts }), { code });
    }
    assert.throws(() => manifest({ ...options, maxReleaseAttempts: 2 }, candidate),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
});

test('Task Mode Education continuation requires its own failed production push and browser shard', () => {
    const options = { protectedWorkflow: 'task-mode-recovery-08500-education-ci', maxReleaseAttempts: 1 };
    const reviewed = eventGenixRemediationFor(options.protectedWorkflow);
    const failed = {
        databaseId: 46719763836,
        headSha: '632ebd319a4193e8ca5e7bfe75b07cae14b43d90',
        headBranch: 'codex/eventgenix-production',
        workflowName: 'CI',
        event: 'push',
        status: 'completed',
        conclusion: 'failure',
        jobs: [{ name: 'Education shard chromium-lifecycle (chromium)', conclusion: 'failure' }]
    };
    const candidate = {
        live: { commitSha: reviewed.baseSha, version: '0.84.114', deploymentMetadata: { complete: true } },
        remoteSha: failed.headSha,
        releaseVersion: '0.85.0',
        eventGenixRemediationPayloadSha: reviewed.payloadSha,
        eventGenixRemediationFailedCi: failed,
        changedPaths: [...reviewed.controllerPaths, 'tests/browser/education-ready-async-browser.js', 'package.json']
    };
    const value = manifest(options, candidate);
    assert.equal(value.preparedRelease.failedCiRunId, String(failed.databaseId));
    assert.equal(value.preparedRelease.version, '0.85.0');
    assert.throws(() => manifest(options, { ...candidate, remoteSha: 'c4a5572800537c1bbe2d0f8a676ce3de0ceddd7d' }),
        { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest(options, { ...candidate, eventGenixRemediationFailedCi: { ...failed, databaseId: 46288781148 } }),
        { code: 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID' });
    assert.throws(() => manifest(options, { ...candidate, eventGenixRemediationFailedCi: { ...failed, conclusion: 'success' } }),
        { code: 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID' });
});

test('EventGenix HR retry accepts only its exact predecessor with one failed HR job', () => {
    const { baseSha, baseVersion, version, payloadSha, controllerPaths,
        failedPredecessorSha, failedCiRunId } = EVENTGENIX_REMEDIATION_HR_RETRY;
    const options = { protectedWorkflow: 'eventgenix-remediation-08417-hr-retry', maxReleaseAttempts: 1 };
    const failedCi = {
        databaseId: Number(failedCiRunId), headSha: failedPredecessorSha, headBranch: 'codex/eventgenix-production',
        workflowName: 'CI', event: 'push', status: 'completed', conclusion: 'failure',
        jobs: [{ name: 'HR and payroll PostgreSQL integration', conclusion: 'failure' },
            { name: 'My Day browser interactions', conclusion: 'success' }]
    };
    const candidate = {
        live: { commitSha: baseSha, version: baseVersion, deploymentMetadata: { complete: true } },
        remoteSha: failedPredecessorSha,
        releaseVersion: version,
        eventGenixRemediationPayloadSha: payloadSha,
        eventGenixRemediationFailedCi: failedCi,
        changedPaths: ['.github/workflows/ci.yml', ...controllerPaths]
    };
    const value = manifest(options, candidate);
    assert.equal(value.preparedRelease.failedPredecessorSha, failedPredecessorSha);
    assert.equal(value.preparedRelease.failedCiRunId, failedCiRunId);
    assert.ok(releaseCommandPlan(value).some(step => step.includes('exact-sha-runtime-artifact-run')));
    assert.throws(() => manifest(options, { ...candidate,
        eventGenixRemediationFailedCi: { ...failedCi, jobs: failedCi.jobs.map(job => ({ ...job, conclusion: 'failure' })) } }),
    { code: 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID' });
});

test('freelance schedule release admits only its reviewed payload with read-only QA', async t => {
    const { baseSha, baseVersion, version, payloadSha, controllerPaths } = FREELANCE_SCHEDULE_RELEASE;
    const options = { protectedWorkflow: 'freelance-schedule-release-083117', maxReleaseAttempts: 1 };
    const candidate = {
        live: { commitSha: baseSha, version: baseVersion, deploymentMetadata: { complete: true } },
        remoteSha: baseSha,
        releaseVersion: version,
        freelanceSchedulePayloadSha: payloadSha,
        changedPaths: ['routes/payroll.js', ...controllerPaths]
    };
    const value = manifest(options, candidate);
    const file = blockFile(t, value);
    const exactDrift = await dryRuntime().drift(value);
    const dryRun = drift => executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: true },
        dryRuntime({ async drift() { return { ...exactDrift, freelanceSchedulePayloadSha: payloadSha, ...drift }; } }));
    await assert.doesNotReject(dryRun({}));
    assert.ok(releaseCommandPlan(value).some(step => step.includes('exact-sha-runtime-artifact-run')));
    await assert.rejects(dryRun({ head: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_SHA_DRIFT' });
    await assert.rejects(dryRun({ freelanceSchedulePayloadSha: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT' });
    assert.throws(() => manifest(options, { ...candidate, freelanceSchedulePayloadSha: RELEASE_SHA }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT' });
    assert.throws(() => manifest(options, { ...candidate, changedPaths: [...candidate.changedPaths, 'middleware/auth.js'] }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => manifest(options, { ...candidate, remoteSha: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest({ ...options, maxReleaseAttempts: 2 }, candidate),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    assert.throws(() => manifest(options, { ...candidate, migrations: [{ file: 'db/migrations/999_test.sql', sql: 'SELECT 1' }] }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
});

test('freelance schedule recovery requires the reviewed remote predecessor and its failed CI', async t => {
    const { baseSha, baseVersion, version, payloadSha, failedPredecessorSha, failedCiRunId,
        controllerPaths } = FREELANCE_SCHEDULE_CI_RECOVERY;
    const options = { protectedWorkflow: 'freelance-schedule-ci-recovery-083118', maxReleaseAttempts: 1 };
    const failedCi = {
        databaseId: Number(failedCiRunId), headSha: failedPredecessorSha, headBranch: 'codex/eventgenix-production',
        workflowName: 'CI', event: 'push', status: 'completed', conclusion: 'failure',
        jobs: [{ name: 'HR Team browser smoke', conclusion: 'failure' }]
    };
    const candidate = {
        live: { commitSha: baseSha, version: baseVersion, deploymentMetadata: { complete: true } },
        remoteSha: failedPredecessorSha, releaseVersion: version, freelanceSchedulePayloadSha: payloadSha,
        freelanceScheduleFailedCi: failedCi, changedPaths: ['routes/payroll.js', ...controllerPaths]
    };
    const value = manifest(options, candidate);

    const live = { ...candidate.live, sourceBranch: 'codex/eventgenix-production' };
    assert.doesNotThrow(() => assertPreparedProductionBase(value, live, failedPredecessorSha));
    assert.doesNotThrow(() => assertPreparedProductionBase(value, live, value.initialHeadSha));
    assert.throws(() => assertPreparedProductionBase(value, live, baseSha),
        { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.equal(value.preparedRelease.failedPredecessorSha, failedPredecessorSha);
    assert.equal(value.preparedRelease.failedCiRunId, failedCiRunId);
    assert.throws(() => manifest(options, { ...candidate, remoteSha: baseSha }),
        { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    for (const overrides of [{ headSha: RELEASE_SHA }, { conclusion: 'success' }, { jobs: [] }]) {
        assert.throws(() => manifest(options, { ...candidate, freelanceScheduleFailedCi: { ...failedCi, ...overrides } }),
            { code: 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID' });
    }
    const file = blockFile(t, value);
    const exactDrift = await dryRuntime().drift(value);
    const dryRun = evidence => executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: true },
        dryRuntime({ async drift() {
            return { ...exactDrift, freelanceSchedulePayloadSha: payloadSha, freelanceScheduleFailedCi: evidence };
        } }));
    await assert.doesNotReject(dryRun(failedCi));
    await assert.rejects(dryRun(undefined), { code: 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID' });
});

function facts(overrides = {}) {
    return {
        head: HEAD_SHA,
        currentBranch: 'codex/eventgenix-autonomy-hardening',
        live: { commitSha: LIVE_SHA, sourceBranch: 'codex/eventgenix-production', version: '0.0.1' },
        descendsFromLive: true,
        changedPaths: ['scripts/production-block-controller.js'],
        migrations: [],
        ...overrides
    };
}

function manifest(options = {}, factOverrides = {}) {
    return buildManifest(facts(factOverrides), {
        now: new Date(Date.now() - 1_000),
        validityMinutes: 60,
        releaseLabel: 'Autonomy Hardening',
        ...options
    });
}

const TASK_CENTER_PROTECTED_OPTIONS = {
    protectedWorkflow: 'task-center-ci-base-b25f79cb',
    maxReleaseAttempts: 1,
    releaseLabel: TASK_CENTER_CI_BASE.label
};

function taskCenterCiFacts() {
    const reviewed = TASK_CENTER_CI_BASE;
    const files = Object.keys(reviewed.migrationHashes);
    return {
        live: { commitSha: reviewed.baseSha, version: reviewed.baseVersion,
            sourceBranch: 'codex/eventgenix-production', deploymentMetadata: { complete: true } },
        remoteSha: reviewed.remoteSha,
        releaseVersion: reviewed.version,
        taskCenterCiPayload: { payloadSha: reviewed.payloadSha, inheritedBlobs: { ...reviewed.inheritedBlobs } },
        changedPaths: [...Object.keys(reviewed.inheritedBlobs), ...reviewed.controllerPaths, ...files, 'package.json'],
        migrations: files.map(file => ({ file, sql: fs.readFileSync(path.join(__dirname, '..', file), 'utf8') }))
    };
}

test('Task Center CI base signs a single prepared SHA and keeps both production CI gates', () => {
    const facts = taskCenterCiFacts();
    const value = manifest(TASK_CENTER_PROTECTED_OPTIONS, facts);
    const plan = releaseCommandPlan(value);
    assert.equal(value.preparedRelease.sha, value.initialHeadSha);
    assert.equal(value.preparedRelease.remoteBaseSha, TASK_CENTER_CI_BASE.remoteSha);
    assert.deepEqual(value.preparedRelease.taskCenterCiPayload, facts.taskCenterCiPayload);
    assert.equal(value.rollbackReference.previousProductionSha, facts.live.commitSha);
    assert.equal(value.maxReleaseAttempts, 1);
    assert.deepEqual(value.allowedQaScope, { enabled: false });
    assert.deepEqual(Object.fromEntries(value.migrationClassifications.map(item => [item.file, item.sqlHash])),
        TASK_CENTER_CI_BASE.migrationHashes);
    assert.ok(plan.includes('npm run check:version (prepared exact SHA)'));
    assert.ok(plan.includes('gh run watch <exact-sha-run> --exit-status'));
    assert.ok(plan.includes('gh run watch <exact-sha-runtime-artifact-run> --exit-status'));
    assert.throws(() => manifest({}, facts), { code: 'PRODUCTION_BLOCK_RED_PATHS' });

    const tampered = structuredClone(value);
    tampered.preparedRelease.remoteBaseSha = tampered.baseLiveSha;
    tampered.manifestHash = manifestHash(tampered);
    assert.throws(() => validateManifest(tampered), { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
});

test('Task Center CI preparation refuses changed base, protected files and migration SQL', () => {
    const facts = taskCenterCiFacts();
    const changedCi = { ...facts.taskCenterCiPayload.inheritedBlobs, '.github/workflows/ci.yml': 'f'.repeat(40) };
    for (const [override, code] of [
        [{ remoteSha: facts.live.commitSha }, 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT'],
        [{ live: { ...facts.live, commitSha: HEAD_SHA } }, 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID'],
        [{ live: { ...facts.live, deploymentMetadata: { complete: false } } }, 'PRODUCTION_BLOCK_LIVE_BASE_DRIFT'],
        [{ changedPaths: [...facts.changedPaths, '.github/workflows/other.yml'] }, 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID'],
        [{ taskCenterCiPayload: { ...facts.taskCenterCiPayload, inheritedBlobs: changedCi } }, 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT'],
        [{ taskCenterCiPayload: { ...facts.taskCenterCiPayload, payloadSha: HEAD_SHA } }, 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT'],
        [{ migrations: facts.migrations.map(item => ({ ...item, sql: item.sql + '\\n-- drift\\n' })) },
            'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT']
    ]) {
        assert.throws(() => manifest(TASK_CENTER_PROTECTED_OPTIONS, { ...facts, ...override }), { code });
    }
    assert.throws(() => manifest({ ...TASK_CENTER_PROTECTED_OPTIONS, maxReleaseAttempts: 2 }, facts),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
});

test('Task Center execution rejects candidate, inherited fixture and migration drift before writes', async () => {
    const facts = taskCenterCiFacts();
    const value = manifest(TASK_CENTER_PROTECTED_OPTIONS, facts);
    const good = {
        head: value.initialHeadSha, descendsFromBase: true, descendsFromInitial: true,
        changedPaths: value.changedPaths, migrations: value.allowedMigrationFiles,
        migrationHashes: TASK_CENTER_CI_BASE.migrationHashes, taskCenterCiPayload: facts.taskCenterCiPayload
    };
    const check = overrides => assertExecuteDrift(value, { drift: async () => ({ ...good, ...overrides }) });
    await check({});
    await assert.rejects(check({ head: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_SHA_DRIFT' });
    const inheritedBlobs = { ...facts.taskCenterCiPayload.inheritedBlobs,
        'tests/integration/hr-fixture-qa.integration.test.js': RELEASE_SHA };
    await assert.rejects(check({ taskCenterCiPayload: { ...facts.taskCenterCiPayload, inheritedBlobs } }),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT' });
    await assert.rejects(check({ migrationHashes: {} }), { code: 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT' });
});

test('Task KPI CI handoff pins the exact live and Git bases separately', () => {
    const live = {
        commitSha: TASK_KPI_CI_BASE.liveSha,
        sourceBranch: 'codex/eventgenix-production',
        deploymentMetadata: { complete: true }
    };
    const readRemote = () => TASK_KPI_CI_BASE.gitSha;
    const isAncestor = (base, head) => base === TASK_KPI_CI_BASE.gitSha && head === HEAD_SHA;
    const baseGitSha = taskKpiCiGitBase(live, HEAD_SHA, readRemote, isAncestor);
    const block = manifest({}, { live, baseGitSha });
    assert.equal(block.baseGitSha, TASK_KPI_CI_BASE.gitSha);
    assert.equal(block.baseLiveSha, TASK_KPI_CI_BASE.liveSha);
    assert.equal(block.rollbackReference.previousProductionSha, block.baseLiveSha);
    assert.doesNotThrow(() => validateManifest(block));

    assert.equal(taskKpiCiGitBase({ ...live, commitSha: LIVE_SHA }, HEAD_SHA, readRemote, isAncestor), undefined);
    assert.equal(taskKpiCiGitBase(live, HEAD_SHA, () => RELEASE_SHA, isAncestor), undefined);
    assert.throws(() => taskKpiCiGitBase(live, RELEASE_SHA, readRemote, isAncestor),
        { code: 'PRODUCTION_BLOCK_NOT_DESCENDANT' });
    assert.throws(() => taskKpiCiGitBase({ ...live, deploymentMetadata: {} }, HEAD_SHA, readRemote, isAncestor),
        { code: 'PRODUCTION_BLOCK_LIVE_BASE_DRIFT' });
    assert.throws(() => manifest({}, { live, baseGitSha: RELEASE_SHA }),
        { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest({}, { live, baseGitSha, changedPaths: ['.github/workflows/ci.yml'] }),
        { code: 'PRODUCTION_BLOCK_RED_PATHS' });

    const altered = { ...block, baseGitSha: RELEASE_SHA };
    assert.throws(() => validateManifest(altered), { code: 'PRODUCTION_BLOCK_HASH_MISMATCH' });
    altered.manifestHash = manifestHash(altered);
    assert.throws(() => validateManifest(altered), { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
});

test('Task KPI CI handoff rejects new workflow changes or lost ancestry at execution', async () => {
    const block = manifest({}, {
        live: { commitSha: TASK_KPI_CI_BASE.liveSha },
        baseGitSha: TASK_KPI_CI_BASE.gitSha
    });
    const drift = {
        head: HEAD_SHA, descendsFromBase: true, descendsFromGitBase: true,
        migrations: [], changedPaths: block.changedPaths
    };
    const verify = overrides => assertExecuteDrift(block, { drift: async () => ({ ...drift, ...overrides }) });
    await assert.doesNotReject(verify());
    await assert.rejects(verify({ descendsFromGitBase: false }), { code: 'PRODUCTION_BLOCK_NOT_DESCENDANT' });
    await assert.rejects(verify({ changedPaths: ['.github/workflows/ci.yml'] }),
        { code: 'PRODUCTION_BLOCK_RED_PATHS' });
});

test('schedule recovery accepts only the pinned base, file inventory and one exact attempt', async () => {
    const recovery = SCHEDULE_CI_RECOVERY;
    const facts = { live: { commitSha: recovery.liveSha }, baseGitSha: recovery.gitSha, changedPaths: [...recovery.paths] };
    const options = { maxReleaseAttempts: 1, releaseLabel: recovery.label };
    const block = manifest(options, facts);
    assert.equal(block.rollbackReference.previousProductionSha, recovery.liveSha);
    assert.equal(block.baseGitSha, recovery.gitSha);
    assert.equal(parseOptions(['prepare', '--schedule-ci-recovery']).scheduleCiRecovery, true);
    assert.throws(() => manifest({ ...options, maxReleaseAttempts: 2 }, facts),
        { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest(options, { ...facts, changedPaths: [...recovery.paths, 'routes/customers.js'] }),
        { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    assert.throws(() => manifest(options, { ...facts, live: { commitSha: LIVE_SHA } }),
        { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });

    const drift = {
        head: HEAD_SHA, descendsFromBase: true, descendsFromGitBase: true, descendsFromInitial: true,
        migrations: [], changedPaths: [...block.changedPaths]
    };
    const verify = overrides => assertExecuteDrift(block, { drift: async () => ({ ...drift, ...overrides }) });
    await assert.doesNotReject(verify());
    await assert.rejects(verify({ head: RELEASE_SHA }), { code: 'PRODUCTION_BLOCK_RELEASE_SHA_DRIFT' });
});

function blockFile(t, value = manifest()) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eventgenix-production-block-test-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const file = path.join(directory, 'block.json');
    writeBlockFile(file, value);
    return file;
}

function dryRuntime(overrides = {}) {
    return {
        async drift(value) {
            return {
                head: value.initialHeadSha,
                descendsFromBase: true,
                descendsFromInitial: true,
                descendsFromRetry: true,
                descendsFromRenewal: true,
                migrations: [...value.allowedMigrationFiles],
                migrationHashes: Object.fromEntries(value.migrationClassifications.map(item => [item.file, item.sqlHash])),
                changedPaths: [...value.changedPaths]
            };
        },
        plan: releaseCommandPlan,
        async execute() {
            throw new Error('execute must not run in a dry-run test');
        },
        ...overrides
    };
}

function releaseResumeFixture(t, phase = 'pre-upload-failed', options = {}) {
    const value = manifest(options);
    Object.assign(value.runtimeState, {
        releaseAttempts: 1,
        lastFailureCode: 'PRODUCTION_BLOCK_COMMAND_FAILED',
        deployment: { releaseSha: RELEASE_SHA, artifactBase: LIVE_SHA, phase }
    });
    const file = blockFile(t, value);
    const request = parseOptions(['release-resume', '--', '--block-file', file, '--confirmation', confirmationValue(value)]);
    const calls = [];
    const evidence = {
        remote: RELEASE_SHA,
        live: { commitSha: LIVE_SHA, sourceBranch: value.allowedBranch, deploymentMetadata: { complete: true } }
    };
    const runtime = dryRuntime({
        async drift(current) {
            return { ...(await dryRuntime().drift(current)), head: RELEASE_SHA };
        },
        preflightReleaseResume(current, deployment) {
            return preflightReleaseResume(current, deployment, {
                liveVersion: () => evidence.live,
                remoteProductionSha: () => evidence.remote,
                requiresArtifactBuild: (base, sha) => {
                    assert.equal(base, LIVE_SHA);
                    assert.equal(sha, RELEASE_SHA);
                    return false;
                },
                waitForProductionCi(sha, workflow = 'ci.yml') {
                    assert.equal(sha, RELEASE_SHA);
                    calls.push(workflow);
                    return { run: { url: 'https://github.example.test/ci' } };
                }
            });
        },
        async uploadRelease(current, block, sha) {
            assert.equal(sha, RELEASE_SHA);
            assert.equal(readBlockFile(block).runtimeState.deployment.phase, 'upload-starting');
            calls.push('upload');
        },
        async proveRelease(current, sha) {
            assert.equal(sha, RELEASE_SHA);
            calls.push('proof');
        },
        async publishNotes(current) {
            assert.equal(current.runtimeState.releaseSha, RELEASE_SHA);
            assert.equal(current.runtimeState.deployment.phase, 'complete');
            calls.push('publish-notes');
            return { sha: RELEASE_SHA };
        }
    });
    return { request, value, file, runtime, calls, evidence };
}

test('release-resume dry-run binds both CI workflows and same SHA without changing state or uploading', async t => {
    for (const phase of ['awaiting-ci', 'pre-upload-failed']) {
        const f = releaseResumeFixture(t, phase);
        const before = fs.readFileSync(f.file, 'utf8');
        const result = await releaseResumeAction({ ...f.request, dryRun: true }, f.runtime);
        assert.equal(result.dryRun, true);
        assert.equal(result.mode, 'upload');
        assert.equal(result.releaseSha, RELEASE_SHA);
        assert.deepEqual(f.calls, ['ci.yml', 'runtime-artifact.yml']);
        assert.equal(fs.readFileSync(f.file, 'utf8'), before);
    }
});

test('release-resume persists the budget and makes competing or repeated execution harmless', async t => {
    const f = releaseResumeFixture(t);
    const originalUpload = f.runtime.uploadRelease;
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    f.runtime.uploadRelease = async (...args) => {
        await originalUpload(...args);
        entered.resolve();
        await release.promise;
    };
    const first = releaseResumeAction(f.request, f.runtime);
    await entered.promise;
    try {
        await assert.rejects(releaseResumeAction(f.request, f.runtime), { code: 'PRODUCTION_BLOCK_EXECUTION_IN_PROGRESS' });
        await assert.rejects(executeAction(f.request, f.runtime), { code: 'PRODUCTION_BLOCK_EXECUTION_IN_PROGRESS' });
    } finally {
        release.resolve();
    }
    await first;
    const state = readBlockFile(f.file).runtimeState;
    assert.equal(state.releaseAttempts, 2);
    assert.equal(state.releaseSha, RELEASE_SHA);
    assert.ok(state.releaseCompletedAt);
    assert.equal(state.lastFailureCode, null);
    assert.equal(state.deployment.phase, 'complete');
    assert.equal(state.changelog.status, 'published');
    assert.equal((await releaseResumeAction(f.request, f.runtime)).mode, 'already-complete');
    await assert.rejects(executeAction(f.request, f.runtime), { code: 'PRODUCTION_BLOCK_RELEASE_RESUME_REQUIRED' });
    assert.deepEqual(f.calls, ['ci.yml', 'runtime-artifact.yml', 'upload', 'proof', 'publish-notes']);
});

test('release-resume leaves a completed deployment when release notes need a separate retry', async t => {
    const f = releaseResumeFixture(t);
    f.runtime.publishNotes = async () => { throw new Error('publication temporarily unavailable'); };
    const resumed = await releaseResumeAction(f.request, f.runtime);
    assert.equal(resumed.changelog.status, 'pending');
    const state = readBlockFile(f.file).runtimeState;
    assert.equal(state.releaseSha, RELEASE_SHA);
    assert.equal(state.deployment.phase, 'complete');
    assert.equal(state.releaseAttempts, 2);
    const repeated = await releaseResumeAction(f.request, f.runtime);
    assert.equal(repeated.mode, 'already-complete');
    assert.equal(repeated.changelog.status, 'pending');
    assert.equal(f.calls.filter(call => call === 'upload').length, 1);
});

test('release-resume refuses drift, missing confirmation, and expired or exhausted authorization', async t => {
    const f = releaseResumeFixture(t);
    await assert.rejects(releaseResumeAction({ ...f.request, confirmation: 'wrong' }, f.runtime),
        { code: 'PRODUCTION_BLOCK_CONFIRMATION_INVALID' });
    f.evidence.remote = HEAD_SHA;
    await assert.rejects(releaseResumeAction(f.request, f.runtime), { code: 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT' });
    f.evidence.remote = RELEASE_SHA;
    f.evidence.live.commitSha = HEAD_SHA;
    await assert.rejects(releaseResumeAction(f.request, f.runtime), { code: 'PRODUCTION_BLOCK_LIVE_BASE_DRIFT' });
    const exhausted = releaseResumeFixture(t, 'pre-upload-failed', { maxReleaseAttempts: 1 });
    await assert.rejects(releaseResumeAction(exhausted.request, exhausted.runtime), { code: 'PRODUCTION_BLOCK_ATTEMPT_BUDGET_EXHAUSTED' });
    const expired = releaseResumeFixture(t, 'pre-upload-failed', { now: new Date(Date.now() - 7_200_000) });
    await assert.rejects(releaseResumeAction(expired.request, expired.runtime), { code: 'PRODUCTION_BLOCK_EXPIRED' });
    assert.equal(f.calls.includes('upload'), false);
});

test('only a confirmed pre-upload helper failure can spend another attempt', async t => {
    const f = releaseResumeFixture(t);
    f.runtime.uploadRelease = async () => {
        throw Object.assign(new Error('unpack failed'), {
            code: 'PRODUCTION_BLOCK_COMMAND_FAILED', details: { exitCode: PRE_UPLOAD_FAILURE_EXIT_CODE }
        });
    };
    await assert.rejects(releaseResumeAction(f.request, f.runtime), /unpack failed/);
    assert.equal(readBlockFile(f.file).runtimeState.deployment.phase, 'pre-upload-failed');
    f.runtime.uploadRelease = async () => { throw new Error('upload result unknown'); };
    await assert.rejects(releaseResumeAction(f.request, f.runtime), /upload result unknown/);
    assert.equal(readBlockFile(f.file).runtimeState.deployment.phase, 'upload-starting');
    await assert.rejects(releaseResumeAction(f.request, f.runtime), { code: 'PRODUCTION_BLOCK_UPLOAD_UNCERTAIN' });
    f.evidence.live.commitSha = RELEASE_SHA;
    assert.equal((await releaseResumeAction(f.request, f.runtime)).mode, 'proof');
    assert.equal(readBlockFile(f.file).runtimeState.releaseAttempts, 3);
    assert.equal(readBlockFile(f.file).runtimeState.releaseSha, RELEASE_SHA);
});

test('prepare is read-only apart from its local block manifest', async t => {
    let productionExecutions = 0;
    const file = blockFile(t);
    fs.rmSync(file);
    const result = await prepareAction({
        blockFile: file,
        now: new Date(Date.now() - 1_000),
        validityMinutes: 60,
        releaseLabel: 'Autonomy Hardening',
        qaScope: { enabled: false }
    }, {
        async facts() { return facts(); },
        async execute() { productionExecutions += 1; }
    });
    assert.equal(result.success, true);
    assert.equal(productionExecutions, 0);
    assert.equal(readBlockFile(file).initialHeadSha, HEAD_SHA);
});

test('prepare validates an enabled QA scope before writing its authorization manifest', async t => {
    const file = blockFile(t);
    fs.rmSync(file);
    let preflightCalls = 0;
    const result = await prepareAction({
        blockFile: file,
        now: new Date(Date.now() - 1_000),
        validityMinutes: 60,
        releaseLabel: 'Autonomy Hardening',
        qaScope: { enabled: true, kind: 'canary', date: '2026-09-02', ttlMinutes: 15, animators: '1', fixtureLimit: 1 }
    }, {
        async facts() { return facts(); },
        async preflightQa(scope, live) {
            preflightCalls += 1;
            assert.equal(scope.date, '2026-09-02');
            assert.equal(live.commitSha, LIVE_SHA);
            return { success: true, action: 'preflight', collisionFree: true, expectedEntityCount: 1 };
        }
    });
    assert.equal(result.success, true);
    assert.equal(preflightCalls, 1);
    assert.equal(readBlockFile(file).runtimeState.qaPreflight.expectedEntityCount, 1);
});

test('wrong confirmation is rejected before production execution', async t => {
    const file = blockFile(t);
    await assert.rejects(
        executeAction({ blockFile: file, confirmation: 'wrong', dryRun: true }, dryRuntime()),
        error => error.code === 'PRODUCTION_BLOCK_CONFIRMATION_INVALID'
    );
});

test('expired manifest is rejected', async t => {
    const expired = buildManifest(facts(), {
        now: new Date(Date.now() - (10 * 60_000)),
        validityMinutes: 5
    });
    const file = blockFile(t, expired);
    await assert.rejects(
        executeAction({ blockFile: file, confirmation: confirmationValue(expired), dryRun: true }, dryRuntime()),
        error => error.code === 'PRODUCTION_BLOCK_EXPIRED'
    );
});

test('SHA drift outside the authorized descendant envelope is rejected', async t => {
    const value = manifest();
    const file = blockFile(t, value);
    await assert.rejects(
        executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: true }, dryRuntime({
            async drift() {
                return { head: RELEASE_SHA, descendsFromBase: true, descendsFromInitial: false, migrations: [] };
            }
        })),
        error => error.code === 'PRODUCTION_BLOCK_SHA_DRIFT'
    );
});

test('manifest target drift is rejected even when its hash is recomputed', () => {
    const value = manifest();
    value.railwayServiceId = 'unexpected-service';
    value.manifestHash = manifestHash(value);
    assert.throws(() => validateManifest(value), error => error.code === 'PRODUCTION_BLOCK_TARGET_MISMATCH');
});

test('Secret Santa constraint replacement requires the reviewed file and SQL at prepare and execute', async () => {
    const file = 'db/migrations/456_secret_santa_same_day.sql';
    const sql = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const prepare = (name, content) => manifest({}, {
        changedPaths: [name], migrations: [{ file: name, sql: content }]
    });
    const block = prepare(file, sql);
    assert.equal(block.migrationClassifications[0].kind, 'schema');
    assert.equal(block.migrationClassifications[0].sqlHash, migrationSqlHash(sql));
    assert.throws(() => prepare(file, sql + ' '), { code: 'PRODUCTION_BLOCK_RED_MIGRATION' });
    assert.throws(() => prepare(file, 'CREATE TABLE example (id int);'), { code: 'PRODUCTION_BLOCK_RED_MIGRATION' });
    assert.throws(() => prepare('db/migrations/999_copy.sql', sql), { code: 'PRODUCTION_BLOCK_RED_MIGRATION' });
    const verify = hashes => assertExecuteDrift(block, { drift: async () => ({
        head: block.initialHeadSha, descendsFromBase: true, migrations: [file], migrationHashes: hashes
    }) });
    await verify({ [file]: migrationSqlHash(sql) });
    await assert.rejects(verify({ [file]: migrationSqlHash(sql + ' ') }), { code: 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT' });
    await assert.rejects(verify({}), { code: 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT' });
});

test('unknown migration classification is Red and prepare rejects it', () => {
    const migration = { file: 'db/migrations/999_unknown.sql', sql: 'SELECT 1;' };
    assert.equal(classifyMigration(migration.file, migration.sql).red, true);
    assert.throws(
        () => manifest({}, { changedPaths: [migration.file], migrations: [migration] }),
        error => error.code === 'PRODUCTION_BLOCK_RED_MIGRATION'
    );
});

test('cleanup migration requires separate Red approval', () => {
    const migration = {
        file: 'db/migrations/999_cleanup.sql',
        sql: '-- MIGRATION_KIND: cleanup\n-- SAFETY: exact scope\n-- ROLLBACK: restore backup\nDELETE FROM bookings;'
    };
    assert.equal(classifyMigration(migration.file, migration.sql).kind, 'cleanup');
    assert.throws(
        () => manifest({}, { changedPaths: [migration.file], migrations: [migration] }),
        error => error.code === 'PRODUCTION_BLOCK_RED_MIGRATION'
    );
});

test('data-fix needs bounded metadata and rejects protected real-data scope', () => {
    const safe = classifyMigration('db/migrations/999_safe.sql', [
        '-- MIGRATION_KIND: data-fix',
        '-- SAFETY: idempotent catalog-only update',
        '-- ROLLBACK: restore catalog mapping',
        '-- DATA_SCOPE: product catalog metadata',
        'UPDATE products SET timeline_code = code WHERE timeline_code IS NULL;'
    ].join('\n'));
    assert.equal(safe.red, false);
    const unsafe = classifyMigration('db/migrations/999_unsafe.sql', [
        '-- MIGRATION_KIND: data-fix',
        '-- SAFETY: scoped',
        '-- ROLLBACK: restore values',
        '-- DATA_SCOPE: real customer bookings',
        'UPDATE bookings SET status = status;'
    ].join('\n'));
    assert.equal(unsafe.red, true);
});



test('SYS-MB protected workflow permits only its exact auth cutover Red surface', () => {
    const value = manifest({ protectedWorkflow: 'sys-mb-auth-cutover' }, {
        changedPaths: [
            'middleware/auth.js',
            'routes/organizations.js',
            'routes/finance.js',
            'routes/payroll.js',
            'services/businessCutover.js',
            'db/migrations/364_catalog_ownership_markers.sql',
            'docs/workstreams/sys-multibusiness/recovery-02/IMPLEMENTATION_RECOVERY_REPORT.md'
        ],
        migrations: [{
            file: 'db/migrations/364_catalog_ownership_markers.sql',
            sql: '-- MIGRATION_KIND: schema\n-- SAFETY: additive catalog ownership markers\n-- ROLLBACK: leave additive columns unused\nALTER TABLE catalog_definitions ADD COLUMN IF NOT EXISTS business_context TEXT;'
        }]
    });
    assert.equal(value.allowedProtectedWorkflow.kind, 'sys-mb-auth-cutover');
    assert.deepEqual(value.allowedProtectedWorkflow.protectedChangedPaths, [
        'db/migrations/364_catalog_ownership_markers.sql',
        'docs/workstreams/sys-multibusiness/recovery-02/IMPLEMENTATION_RECOVERY_REPORT.md',
        'middleware/auth.js',
        'routes/finance.js',
        'routes/organizations.js',
        'routes/payroll.js',
        'services/businessCutover.js'
    ]);
    assert.doesNotThrow(() => validateManifest(value));
    assert.match(warningText(value), /Protected workflow: sys-mb-auth-cutover/);
});

test('SYS-MB protected workflow does not permit unrelated Red production paths', () => {
    assert.throws(() => manifest({ protectedWorkflow: 'sys-mb-auth-cutover' }, {
        changedPaths: ['middleware/auth.js', 'routes/payments.js']
    }), error => error.code === 'PRODUCTION_BLOCK_RED_PATHS');
    assert.throws(() => manifest({ protectedWorkflow: 'unknown' }, {
        changedPaths: ['middleware/auth.js']
    }), error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_INVALID');
});

test('certificate QA protected workflow keeps exactly the approved Red pair and migration', () => {
    const changedPaths = [
        'routes/auth.js', 'routes/finance.js', 'services/certificateQa.js',
        'scripts/trusted-qa-certificate-run.js',
        'db/migrations/371_trusted_qa_certificate_lookup.sql'
    ];
    const migrations = [{
        file: 'db/migrations/371_trusted_qa_certificate_lookup.sql',
        sql: '-- MIGRATION_KIND: schema\n-- SAFETY: additive and repeatable\n-- ROLLBACK: retain history\nCREATE INDEX IF NOT EXISTS qa_lookup ON trusted_qa_run_entities (entity_id);'
    }];
    const options = { protectedWorkflow: 'certificate-qa-isolation', qaScope: {
        enabled: true, kind: 'certificate', runId: 'certclose03_20260926_preflight',
        testAccountId: 48, businessContext: 'event_genix', ttlMinutes: 30, fixtureLimit: 1
    } };
    const value = manifest(options, { changedPaths, migrations });
    assert.equal(value.allowedProtectedWorkflow.kind, 'certificate-qa-isolation');
    assert.deepEqual(value.allowedProtectedWorkflow.protectedChangedPaths, ['routes/auth.js', 'routes/finance.js']);
    assert.doesNotThrow(() => validateManifest(value));
    assert.match(warningText(value), /1 запис, run certclose03_20260926_preflight, account 48, TTL 30 хв/);
    assert.throws(() => manifest(options, { changedPaths: [...changedPaths, 'routes/payments.js'], migrations }),
        error => error.code === 'PRODUCTION_BLOCK_RED_PATHS');
    assert.throws(() => manifest(options, { changedPaths: changedPaths.filter(file => !file.includes('/371_')), migrations: [] }),
        error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    assert.throws(() => manifest({ ...options, qaScope: { ...options.qaScope, fixtureLimit: 2 } },
        { changedPaths, migrations }), error => error.code === 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
});

test('certificate CI protected workflow signs only the expiry and booking precheck release', () => {
    const changedPaths = [
        '.github/workflows/ci.yml',
        'services/scheduler.js',
        'tests/browser/certificate-booking-precheck-app-smoke.js',
        'scripts/production-block-policy.js',
        'tests/production-block-controller.test.js'
    ];
    const options = { protectedWorkflow: 'certificate-ci-gate' };
    const value = manifest(options, { changedPaths });
    assert.deepEqual(value.allowedProtectedWorkflow, {
        enabled: true,
        kind: 'certificate-ci-gate',
        protectedChangedPaths: ['.github/workflows/ci.yml']
    });
    assert.equal(value.realDataMutationAllowed, false);
    assert.deepEqual(value.allowedMigrationFiles, []);
    assert.deepEqual(value.allowedQaScope, { enabled: false });
    assert.doesNotThrow(() => validateManifest(value));
    assert.match(warningText(value), /active із valid_until < поточної київської дати.*до 1000 записів/);

    assert.throws(() => manifest({}, { changedPaths }),
        error => error.code === 'PRODUCTION_BLOCK_RED_PATHS');
    for (const redPath of [
        '.github/workflows/deploy.yml',
        'middleware/auth.js',
        'routes/finance.js',
        'routes/payments.js',
        'railway.json',
        '.env.production'
    ]) {
        assert.throws(() => manifest(options, { changedPaths: [...changedPaths, redPath] }),
            error => error.code === 'PRODUCTION_BLOCK_RED_PATHS', redPath);
    }
    assert.throws(() => manifest(options, { changedPaths: [...changedPaths, 'routes/certificates.js'] }),
        error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    assert.throws(() => manifest(options, {
        changedPaths: changedPaths.filter(file => file !== 'services/scheduler.js')
    }), error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    assert.throws(() => manifest(options, {
        changedPaths: [...changedPaths, 'db/migrations/999_certificate_expiry.sql'],
        migrations: [{
            file: 'db/migrations/999_certificate_expiry.sql',
            sql: '-- MIGRATION_KIND: schema\n-- SAFETY: additive\n-- ROLLBACK: leave unused\nCREATE INDEX IF NOT EXISTS cert_expiry ON certificates (valid_until);'
        }]
    }), error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    assert.throws(() => manifest({ ...options, qaScope: {
        enabled: true, kind: 'canary', date: '2026-09-27', ttlMinutes: 15,
        animators: '1', fixtureLimit: 1
    } }, { changedPaths }), error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
});

test('CI runs the full suite only for production, release branches and [full-ci] commits', () => {
    const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8').replaceAll('\r\n', '\n');
    const [header, jobText] = workflow.split('\njobs:\n');
    const jobs = jobText.split(/\n(?=  [a-z][a-z-]*:\n)/);
    const full = "github.ref == 'refs/heads/codex/eventgenix-production' || contains(github.ref_name, 'release')"
        + " || contains(github.event.head_commit.message, '[full-ci]')";
    assert.equal(jobs.length, 9);
    for (const job of jobs) {
        const gate = job.match(/^    if: \$\{\{ (.+) \}\}$/m)?.[1];
        assert.equal(gate, /^\s*fast-baseline:/.test(job) ? undefined : full, job.trim().split('\n')[0]);
    }
    assert.ok(header.includes(`\${{ (${full}) && 'Full CI' || 'Fast CI' }}`), 'The run title must tell full runs from fast ones');
    assert.match(header, /\non:\n  push:\n    branches:\n      - '\*\*'\n/);
    assert.doesNotMatch(header, /pull_request|tags:/);
});

test('CI cost gate signs only its exact reviewed inventory', () => {
    const { CI_COST_GATE } = require('../scripts/production-block-policy');
    const changedPaths = [...CI_COST_GATE.paths];
    const live = { commitSha: CI_COST_GATE.baseSha, version: CI_COST_GATE.baseVersion,
        sourceBranch: 'codex/eventgenix-production', deploymentMetadata: { complete: true } };
    const base = { live, remoteSha: CI_COST_GATE.baseSha, releaseVersion: CI_COST_GATE.baseVersion };
    const options = { protectedWorkflow: 'ci-cost-gate' };
    const value = manifest(options, { ...base, changedPaths });
    assert.equal(value.baseLiveSha, CI_COST_GATE.baseSha);
    for (const drift of [{ ...live, version: '0.0.1' }, { ...live, commitSha: HEAD_SHA }]) {
        assert.throws(() => manifest(options, { ...base, live: drift, remoteSha: drift.commitSha, changedPaths }),
            error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    assert.deepEqual(value.allowedProtectedWorkflow, {
        enabled: true, kind: 'ci-cost-gate', protectedChangedPaths: ['.github/workflows/ci.yml']
    });
    assert.deepEqual(value.allowedMigrationFiles, []);
    assert.deepEqual(value.allowedQaScope, { enabled: false });
    assert.doesNotThrow(() => validateManifest(value));
    assert.throws(() => manifest({}, { changedPaths }), error => error.code === 'PRODUCTION_BLOCK_RED_PATHS');
    for (const extra of ['.github/workflows/runtime-artifact.yml', 'middleware/auth.js', 'railway.json']) {
        assert.throws(() => manifest(options, { ...base, changedPaths: [...changedPaths, extra] }),
            error => error.code === 'PRODUCTION_BLOCK_RED_PATHS', extra);
    }
    for (const paths of [[...changedPaths, 'server.js'], changedPaths.filter(file => file !== 'AGENTS.md')]) {
        assert.throws(() => manifest(options, { ...base, changedPaths: paths }),
            error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    const qaScope = { enabled: true, kind: 'canary', date: '2026-12-16', ttlMinutes: 15, animators: '1', fixtureLimit: 1 };
    assert.throws(() => manifest({ ...options, qaScope }, { ...base, changedPaths }),
        error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    const mutated = { ...value, allowedQaScope: qaScope };
    mutated.manifestHash = manifestHash(mutated);
    assert.throws(() => validateManifest(mutated),
        error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
});

test('lead UI CI protected workflow signs only the reviewed unified-card release', () => {
    const changedPaths = [
        '.github/workflows/ci.yml', 'js/leads-page.js', 'leads.html',
        'tests/browser/omni-lead-links-actual-app-browser-smoke.js',
        'tests/browser/omni-workspace-navigation-fixtures.js',
        'docs/CERTIFICATE_CLOSE_03_RELEASE_PLAN.md',
        'tests/browser/checkin-journal-browser-smoke.js',
        'scripts/production-block-policy.js', 'tests/production-block-controller.test.js'
    ];
    const options = { protectedWorkflow: 'lead-ui-ci-gate' };
    const value = manifest(options, { changedPaths });
    assert.deepEqual(value.allowedProtectedWorkflow, {
        enabled: true, kind: 'lead-ui-ci-gate', protectedChangedPaths: ['.github/workflows/ci.yml']
    });
    assert.equal(value.realDataMutationAllowed, false);
    assert.equal(value.settingsMutationAllowed, false);
    assert.deepEqual(value.allowedMigrationFiles, []);
    assert.deepEqual(value.allowedQaScope, { enabled: false });
    assert.doesNotThrow(() => validateManifest(value));
    assert.equal(parseOptions(['prepare', '--protected-workflow', 'lead-ui-ci-gate']).protectedWorkflow, 'lead-ui-ci-gate');
    assert.throws(() => manifest({}, { changedPaths }),
        error => error.code === 'PRODUCTION_BLOCK_RED_PATHS');
    assert.throws(() => manifest({ protectedWorkflow: 'certificate-ci-gate' }, { changedPaths }),
        error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    for (const extra of ['.github/workflows/deploy.yml', 'middleware/auth.js', 'routes/finance.js', 'railway.json', '.env.production']) {
        assert.throws(() => manifest(options, { changedPaths: [...changedPaths, extra] }),
            error => error.code === 'PRODUCTION_BLOCK_RED_PATHS', extra);
    }
    for (const extra of ['routes/leads.js', 'services/omni-hub.js', 'scripts/production-block-controller.js', 'docs/unreviewed-release.md']) {
        assert.throws(() => manifest(options, { changedPaths: [...changedPaths, extra] }),
            error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID', extra);
    }
    assert.throws(() => manifest(options, {
        changedPaths: changedPaths.filter(file => file !== 'tests/browser/omni-workspace-navigation-fixtures.js')
    }), error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    const migration = { file: 'db/migrations/999_unreviewed.sql',
        sql: '-- MIGRATION_KIND: schema\n-- SAFETY: additive\n-- ROLLBACK: leave unused\nCREATE INDEX IF NOT EXISTS test_idx ON leads (id);' };
    assert.throws(() => manifest(options, { changedPaths, migrations: [migration] }),
        error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    assert.throws(() => manifest({ ...options, qaScope: {
        enabled: true, kind: 'canary', date: '2026-09-28', ttlMinutes: 15, animators: '1', fixtureLimit: 1
    } }, { changedPaths }), error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    const mutated = { ...value, allowedQaScope: {
        enabled: true, kind: 'canary', date: '2026-09-28', ttlMinutes: 15, animators: '1', fixtureLimit: 1
    } };
    mutated.manifestHash = manifestHash(mutated);
    assert.throws(() => validateManifest(mutated),
        error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
});

test('protected workflow parsing is explicit and disabled by default', () => {
    assert.equal(parseOptions(['prepare', '--protected-workflow', 'sys-mb-auth-cutover']).protectedWorkflow, 'sys-mb-auth-cutover');
    assert.equal(parseOptions(['prepare', '--protected-workflow', 'certificate-ci-gate']).protectedWorkflow, 'certificate-ci-gate');
    assert.equal(parseOptions(['prepare']).protectedWorkflow, 'none');
    assert.throws(() => manifest({}, { changedPaths: ['middleware/auth.js'] }),
        error => error.code === 'PRODUCTION_BLOCK_RED_PATHS');
});

test('attempt budget stops execution before orchestration', async t => {
    const value = manifest({ maxReleaseAttempts: 1 });
    value.runtimeState.releaseAttempts = 1;
    const file = blockFile(t, value);
    await assert.rejects(
        executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: true }, dryRuntime()),
        error => error.code === 'PRODUCTION_BLOCK_ATTEMPT_BUDGET_EXHAUSTED'
    );
});

test('tooling preflight fails before consuming a release attempt', async t => {
    const value = manifest({ maxReleaseAttempts: 1 });
    const file = blockFile(t, value);
    await assert.rejects(
        executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: false }, dryRuntime({
            async preflightExecution() {
                const error = new Error('npm unavailable');
                error.code = 'PRODUCTION_BLOCK_NPM_CLI_MISSING';
                throw error;
            }
        })),
        error => error.code === 'PRODUCTION_BLOCK_NPM_CLI_MISSING'
    );
    assert.equal(readBlockFile(file).runtimeState.releaseAttempts, 0);
});

test('npm-stripped Windows execute arguments use strict positional block file and confirmation fallback', () => {
    const options = parseOptions(['execute', 'C:\\temp\\block.json', 'ALLOW_PRODUCTION_BLOCK:block:hash']);
    assert.equal(options.action, 'execute');
    assert.equal(options.blockFile, path.resolve('C:\\temp\\block.json'));
    assert.equal(options.confirmation, 'ALLOW_PRODUCTION_BLOCK:block:hash');
});

test('explicit production controller flags remain authoritative over positional fallback', () => {
    const options = parseOptions(['execute', '--block-file', 'explicit.json', '--confirmation', 'exact']);
    assert.equal(options.blockFile, path.resolve('explicit.json'));
    assert.equal(options.confirmation, 'exact');
});

test('manifest and reports redact secrets and database URLs', () => {
    const output = JSON.stringify(sanitize({
        password: 'do-not-print',
        nested: { authorization: 'Bearer abc', note: 'postgresql://user:pass@example/db' }
    }));
    assert.doesNotMatch(output, /do-not-print|Bearer abc|user:pass/);
    assert.match(output, /redacted/);
});

test('release plan requires exact-SHA CI, helper deploy, version proof, and no raw Railway command', () => {
    const plan = releaseCommandPlan(manifest()).join('\n');
    assert.match(plan, /gh run watch <exact-sha-run> --exit-status/);
    assert.match(plan, /gh run watch <exact-sha-runtime-artifact-run> --exit-status/);
    assert.match(plan, /npm run release:railway-up/);
    assert.match(plan, /npm run version:smoke/);
    assert.match(plan, /npm run release:timeline-proof/);
    assert.doesNotMatch(plan, /(^|\n)railway\s+up\b/);
});

test('release commands isolate inherited overrides while preserving local tooling and authentication', () => {
    const env = {
        RELEASE_DEPLOY_BRANCH: 'codex/eventgenix-production',
        RELEASE_RAILWAY_UP_PARSE_ONLY: 'true',
        VERSION_SMOKE_ALLOW_MISSING_METADATA: 'true',
        CODEX_PRODUCTION_BLOCK_ID: 'old-block',
        NPM_CONFIG_SKIP_REMOTE_CHECK: 'true',
        npm_config_branch: 'true',
        Path: 'portable-toolchain',
        GIT_BASH_PATH: 'portable-bash',
        GH_TOKEN: 'fixture',
        npm_config_cache: 'local-cache'
    };
    assert.deepEqual(withoutReleaseOverrides(env), {
        Path: 'portable-toolchain',
        GIT_BASH_PATH: 'portable-bash',
        GH_TOKEN: 'fixture',
        npm_config_cache: 'local-cache'
    });
    assert.equal(env.RELEASE_DEPLOY_BRANCH, 'codex/eventgenix-production');
});

test('production CI recovers from 502, checks the exact push and reads jobs from the successful attempt', () => {
    const workflowName = 'Runtime artifact smoke';
    const evidence = {
        databaseId: 42, attempt: 2,
        headSha: RELEASE_SHA, headBranch: 'codex/eventgenix-production', workflowName,
        event: 'push', status: 'completed', conclusion: 'success'
    };
    const transient = Object.assign(new Error('GitHub unavailable'), {
        code: 'PRODUCTION_BLOCK_COMMAND_FAILED', details: { stderr: 'HTTP 502: Server Error' }
    });
    const calls = [];
    const delays = [];
    let reads = 0;
    let jobReads = 0;
    const job = { name: 'runtime-artifact', status: 'completed', conclusion: 'success' };
    const dependencies = {
        findExactCiRun(sha, options) {
            assert.equal(sha, RELEASE_SHA);
            assert.deepEqual(options, { strictProduction: true, workflowFile: 'runtime-artifact.yml', workflowName });
            return { databaseId: 42 };
        },
        sleep: delay => delays.push(delay),
        commandResult(command, args) {
            assert.equal(command, 'gh');
            if (args[0] === 'api') {
                calls.push('jobs');
                assert.match(args.at(-1), /\/runs\/42\/attempts\/2\/jobs\?per_page=30$/);
                if (++jobReads === 1) throw transient;
                return JSON.stringify([{ jobs: [job] }]);
            }
            assert.equal(args[1], 'view');
            assert.equal(args[2], '42');
            assert.doesNotMatch(args.at(-1), /jobs/);
            calls.push('view');
            if (++reads === 1) throw transient;
            if (reads === 2) return JSON.stringify({ ...evidence, status: 'in_progress', conclusion: null });
            return JSON.stringify(evidence);
        }
    };
    assert.deepEqual(waitForProductionCi(RELEASE_SHA, 'runtime-artifact.yml', workflowName, dependencies).evidence,
        { ...evidence, jobs: [job] });
    assert.deepEqual(calls, ['view', 'view', 'view', 'jobs', 'jobs']);
    assert.deepEqual(delays, [1000, 10000, 1000]);
    evidence.workflowName = 'CI';
    assert.throws(() => waitForProductionCi(RELEASE_SHA, 'runtime-artifact.yml', workflowName, dependencies),
        { code: 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID' });
    evidence.workflowName = workflowName;
    evidence.conclusion = 'failure';
    assert.throws(() => waitForProductionCi(RELEASE_SHA, 'runtime-artifact.yml', workflowName, dependencies),
        { code: 'PRODUCTION_BLOCK_CI_INCOMPLETE' });
});

test('production CI bounds retries and pending waits, and does not retry a permission error', () => {
    let time = 0;
    let calls = 0;
    const dependencies = {
        findExactCiRun: () => ({ databaseId: 42 }),
        now: () => time,
        sleep: delay => { time += delay; },
        waitMs: 12000,
        commandResult() {
            calls++;
            throw Object.assign(new Error('GitHub unavailable'), {
                code: 'PRODUCTION_BLOCK_COMMAND_FAILED', details: { stderr: 'HTTP 502' }
            });
        }
    };
    assert.throws(() => waitForProductionCi(RELEASE_SHA, 'ci.yml', 'CI', dependencies),
        { code: 'PRODUCTION_BLOCK_CI_OBSERVATION_UNAVAILABLE' });
    assert.equal(calls, 4);
    assert.equal(time, 7000);
    dependencies.commandResult = () => {
        calls++;
        throw Object.assign(new Error('Forbidden'), {
            code: 'PRODUCTION_BLOCK_COMMAND_FAILED', details: { stderr: 'HTTP 403' }
        });
    };
    assert.throws(() => waitForProductionCi(RELEASE_SHA, 'ci.yml', 'CI', dependencies), { message: 'Forbidden' });
    assert.equal(calls, 5);
    dependencies.commandResult = () => JSON.stringify({ databaseId: 42, attempt: 1, headSha: RELEASE_SHA,
        headBranch: 'codex/eventgenix-production', workflowName: 'CI', event: 'push', status: 'queued' });
    assert.throws(() => waitForProductionCi(RELEASE_SHA, 'ci.yml', 'CI', dependencies),
        { code: 'PRODUCTION_BLOCK_CI_INCOMPLETE' });
    assert.equal(time, 19000);
});

test('production controller passes the authorized branch to timeline proof', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'production-block-controller.js'), 'utf8');
    assert.match(source, /release:timeline-proof[\s\S]{0,300}RELEASE_DEPLOY_BRANCH:\s*manifest\.allowedBranch/);
});

function historicalReleaseFixture(t) {
    const value = manifest({ now: new Date(Date.now() - 2 * 60 * 60 * 1000) });
    Object.assign(value.runtimeState, { releaseAttempts: 2, lastFailureCode: 'PRODUCTION_BLOCK_COMMAND_FAILED',
        deployment: { releaseSha: RELEASE_SHA, artifactBase: LIVE_SHA, phase: 'awaiting-ci' } });
    const file = blockFile(t, value);
    const directory = path.dirname(file);
    const log = path.join(directory, 'archived-upload.log');
    const receipt = path.join(directory, 'upload-receipt.json');
    const deploymentId = '55eb3474-2fc7-41ff-ac89-51fd2751de32';
    const packageVersion = '0.85.16';
    const lines = [
        `project=${value.railwayProjectId}`, `environment=${value.railwayEnvironment}`,
        `service=${value.railwayServiceId}`, `branch=${value.allowedBranch}`, `commit=${RELEASE_SHA}`,
        `liveUrl=${value.liveUrl}`
    ].map(line => '[release:railway-up] ' + line);
    lines.push(`Deployment: https://railway.com/project/${value.railwayProjectId}/service/3fb62d4c-2dc2-4701-8e2b-09ce16e188ee?id=${deploymentId}`,
        'Deploy complete', `[release:railway-up] Version smoke OK: ${value.liveUrl} -> v${packageVersion} — ${value.releaseLabel} @ ${RELEASE_SHA.slice(0, 12)} (${value.allowedBranch}) [metadata:manifest]`);
    fs.writeFileSync(log, lines.join('\n'));
    fs.writeFileSync(receipt, JSON.stringify({ block: 'QA-SEPARATE-UPLOAD', candidate: RELEASE_SHA, liveBase: LIVE_SHA,
        uploadNumber: 1, approvedAt: '2026-12-04T00:10:00Z', startedAt: '2026-12-04T00:14:00Z' }));
    const request = parseOptions(['reconcile-history', '--block-file', file, '--deployment-id', deploymentId,
        '--release-log', log, '--upload-receipt', receipt]);
    const calls = [];
    const proof = { deployments: [{ id: deploymentId, status: 'REMOVED' }], ciSha: RELEASE_SHA, releasePaths: '' };
    const trustedArchive = {
        blockId: value.blockId,
        manifestHash: value.manifestHash,
        releaseSha: RELEASE_SHA,
        archivedReleaseLogSha256: createHash('sha256').update(fs.readFileSync(log)).digest('hex')
    };
    const runtime = {
        historyTrustedArchives: { [deploymentId]: trustedArchive },
        historyFindCiRun: (sha, { workflowFile }) => ({ databaseId: workflowFile === 'ci.yml' ? 42 : 43 }),
        historyCommand(command, args) {
            calls.push([command, args[0]]);
            if (command === 'git' && args[0] === 'show') {
                assert.equal(args[1], `${RELEASE_SHA}:package.json`);
                return JSON.stringify({ version: packageVersion, eventGenix: { releaseLabel: value.releaseLabel } });
            }
            if (command === 'git' && args[0] === 'merge-base') {
                assert.deepEqual(args.slice(1), ['--is-ancestor', value.initialHeadSha, RELEASE_SHA]);
                return '';
            }
            if (command === 'git' && args[0] === 'diff') return args[3] === value.initialHeadSha ? proof.releasePaths : '';
            if (command === 'gh' && args[0] === 'run' && args[1] === 'view') return JSON.stringify({
                databaseId: Number(args[2]), attempt: 1, headSha: proof.ciSha, headBranch: value.allowedBranch,
                workflowName: args[2] === '42' ? 'CI' : 'Runtime artifact smoke', event: 'push', status: 'completed', conclusion: 'success'
            });
            if (command === 'gh' && args[0] === 'api') return JSON.stringify([{ jobs: [] }]);
            assert.equal(path.basename(command, '.exe'), 'railway');
            assert.deepEqual(args, ['deployment', 'list', '--project', value.railwayProjectId, '--environment', 'production',
                '--service', value.railwayServiceId, '--limit', '25', '--json']);
            return JSON.stringify(proof.deployments);
        }
    };
    return { file, directory, log, receipt, request, runtime, calls, proof, trustedArchive };
}

test('historical reconciliation writes one independent receipt while leaving an expired manifest byte-identical', async t => {
    const { file, request, runtime, calls } = historicalReleaseFixture(t);
    const before = fs.readFileSync(file);
    const preview = await execute({ ...request, dryRun: true }, runtime);
    assert.equal(fs.existsSync(preview.recordFile), false);
    const [first, second] = await Promise.all([execute(request, runtime), execute(request, runtime)]);
    assert.equal(first.alreadyRecorded, false);
    assert.equal(second.alreadyRecorded, true);
    assert.equal(first.recordFile, second.recordFile);
    assert.equal(first.controllerPhase, 'awaiting-ci');
    assert.equal(first.releaseAttempts, 2);
    assert.equal(first.evidence.uploadReceipt.block, 'QA-SEPARATE-UPLOAD');
    assert.deepEqual(fs.readFileSync(file), before);
    assert.deepEqual(JSON.parse(fs.readFileSync(first.recordFile)), first.evidence);
    assert.deepEqual(fs.readdirSync(path.dirname(first.recordFile)), [path.basename(first.recordFile)]);
    assert.equal(calls.length, 27);
});

test('historical reconciliation rejects mismatched CI, Railway history, changed evidence and a missing smoke', async t => {
    const { file, log, request, runtime, proof, trustedArchive } = historicalReleaseFixture(t);
    const before = fs.readFileSync(file);
    const archive = fs.readFileSync(log, 'utf8');
    proof.releasePaths = 'routes/auth.js\0';
    await assert.rejects(execute(request, runtime), { code: 'PRODUCTION_BLOCK_HISTORY_SCOPE_INVALID' });
    proof.releasePaths = '';
    proof.ciSha = HEAD_SHA;
    await assert.rejects(execute(request, runtime), { code: 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID' });
    proof.ciSha = RELEASE_SHA;
    const deployments = proof.deployments;
    proof.deployments = [];
    await assert.rejects(execute(request, runtime), { code: 'PRODUCTION_BLOCK_HISTORY_EVIDENCE_INVALID' });
    proof.deployments = deployments;
    const archiveWithoutSmoke = archive.replace(/\[release:railway-up\] Version smoke OK: .*$/, '');
    const originalHash = trustedArchive.archivedReleaseLogSha256;
    fs.writeFileSync(log, archiveWithoutSmoke);
    trustedArchive.archivedReleaseLogSha256 = createHash('sha256').update(archiveWithoutSmoke).digest('hex');
    await assert.rejects(execute(request, runtime), {
        code: 'PRODUCTION_BLOCK_HISTORY_EVIDENCE_INVALID',
        message: 'Archived upload lacks the exact live version smoke after a completed deploy'
    });
    trustedArchive.archivedReleaseLogSha256 = originalHash;
    fs.writeFileSync(log, archive);
    const result = await execute(request, runtime);
    const recorded = fs.readFileSync(result.recordFile);
    fs.appendFileSync(log, '\nadditional archived text');
    await assert.rejects(execute(request, runtime), { code: 'PRODUCTION_BLOCK_HISTORY_EVIDENCE_INVALID' });
    assert.deepEqual(fs.readFileSync(result.recordFile), recorded);
    assert.deepEqual(fs.readFileSync(file), before);
});

test('historical reconciliation rejects a changed archive before any write in either order', async t => {
    const { file, directory, log, request, runtime, calls, trustedArchive } = historicalReleaseFixture(t);
    const before = fs.readFileSync(file);
    const modified = path.join(directory, 'changed-upload.log');
    fs.writeFileSync(modified, Buffer.concat([fs.readFileSync(log), Buffer.from('\nAppended archive text\n')]));
    const hashError = { code: 'PRODUCTION_BLOCK_HISTORY_EVIDENCE_INVALID',
        message: 'Archived release helper log SHA-256 does not match the trusted release archive' };

    for (const changedFirst of [true, false]) {
        const recordDir = path.join(directory, changedFirst ? 'changed-first' : 'original-first');
        fs.mkdirSync(recordDir);
        const original = { ...request, recordDir };
        const changed = { ...original, releaseLog: modified };
        const rejectChanged = async () => {
            const previousCalls = calls.length;
            const files = fs.readdirSync(recordDir);
            await assert.rejects(execute(changed, runtime), hashError);
            assert.equal(calls.length, previousCalls);
            assert.deepEqual(fs.readdirSync(recordDir), files);
        };
        if (changedFirst) await rejectChanged();
        const accepted = await execute(original, runtime);
        assert.equal(accepted.alreadyRecorded, false);
        assert.equal(accepted.evidence.archivedReleaseLogSha256, trustedArchive.archivedReleaseLogSha256);
        const record = fs.readFileSync(accepted.recordFile);
        if (!changedFirst) await rejectChanged();
        assert.equal((await execute(original, runtime)).alreadyRecorded, true);
        assert.deepEqual(fs.readdirSync(recordDir), [path.basename(accepted.recordFile)]);
        assert.deepEqual(fs.readFileSync(accepted.recordFile), record);
    }
    assert.deepEqual(fs.readFileSync(file), before);
});

test('historical reconciliation requires an exact trusted archive binding even in dry-run', async t => {
    const { request, runtime, calls, trustedArchive } = historicalReleaseFixture(t);
    const unregistered = { code: 'PRODUCTION_BLOCK_HISTORY_EVIDENCE_INVALID',
        message: 'No trusted release archive is registered for this block, SHA and Railway deployment' };
    await assert.rejects(execute({ ...request, dryRun: true }, { ...runtime, historyTrustedArchives: {} }), unregistered);
    for (const field of ['blockId', 'manifestHash', 'releaseSha']) {
        const historyTrustedArchives = { [request.deploymentId]: { ...trustedArchive, [field]: 'different' } };
        await assert.rejects(execute({ ...request, dryRun: true }, { ...runtime, historyTrustedArchives }), unregistered);
    }
    assert.equal(calls.length, 0);
});

test('Windows npm commands use the bundled JS CLI instead of an unspawnable cmd shim', () => {
    const execPath = path.win32.join('C:\\', 'portable-node', 'node.exe');
    const resolved = resolveSpawnCommand('npm', ['test'], {
        platform: 'win32',
        execPath,
        env: {},
        existsSync: file => file.endsWith(path.win32.join('npm', 'bin', 'npm-cli.js'))
    });
    assert.equal(resolved.executable, execPath);
    assert.equal(resolved.args.at(-1), 'test');
    assert.match(resolved.args[0], /node_modules[\\/]npm[\\/]bin[\\/]npm-cli\.js$/);
    assert.doesNotMatch(resolved.executable, /npm\.cmd$/i);
});

test('Windows portable node resolves npm from the sibling node_modules package', () => {
    const execPath = path.win32.join('C:\\', 'portable', 'node_modules', 'node', 'bin', 'node.exe');
    const siblingNpmCli = path.win32.join('C:\\', 'portable', 'node_modules', 'npm', 'bin', 'npm-cli.js');
    const resolved = resolveSpawnCommand('npm', ['test'], {
        platform: 'win32',
        execPath,
        env: {},
        existsSync: file => file === siblingNpmCli
    });
    assert.equal(resolved.executable, execPath);
    assert.equal(resolved.args[0], siblingNpmCli);
    assert.deepEqual(resolved.args.slice(1), ['test']);
});

test('Windows npm commands fall back to the canonical inherited npm CLI', () => {
    const execPath = path.win32.resolve('C:\\system-node', 'node.exe');
    const inheritedNpmCli = path.win32.resolve('C:\\portable-node', 'node_modules', 'npm', 'bin', 'npm-cli.js');
    const resolved = resolveSpawnCommand('npm', ['run', 'verify'], {
        platform: 'win32',
        execPath,
        env: { npm_execpath: inheritedNpmCli },
        existsSync: file => file === inheritedNpmCli
    });
    assert.equal(resolved.executable, execPath);
    assert.deepEqual(resolved.args, [inheritedNpmCli, 'run', 'verify']);
});

test('Windows npm commands reject an arbitrary inherited executable', () => {
    const arbitraryNpmExecPath = path.win32.resolve('C:\\temp', 'npm-wrapper.js');
    assert.throws(() => resolveSpawnCommand('npm', ['test'], {
        platform: 'win32',
        execPath: path.win32.resolve('C:\\system-node', 'node.exe'),
        env: { npm_execpath: arbitraryNpmExecPath },
        existsSync: file => file === arbitraryNpmExecPath
    }), error => error?.code === 'PRODUCTION_BLOCK_NPM_CLI_MISSING');
});

test('release artifact allowlist accepts version/cache files only', () => {
    const accepted = [
        'package.json',
        'package-lock.json',
        'CHANGELOG.md',
        'sw.js',
        'timeline.html',
        'landing/index.html',
        'css/assistant-rail.css',
        'css/pages.css',
        'css/pages-shell.css',
        'css/sidebar-aurora.css',
        'js/designs-page.js',
        'server.js',
        'tests/ui-check.js',
        'docs/integrations/checkbox/IMPLEMENTATION_STATUS.md'
    ];
    accepted.forEach(file => assert.equal(isReleaseArtifact(file), true, file));
    const rejected = [
        ['css', 'arbitrary.css'].join('/'),
        ['js', 'arbitrary.js'].join('/'),
        ['docs', 'arbitrary.md'].join('/'),
        'scripts/production-block-controller.js',
        '.github/workflows/ci.yml'
    ];
    rejected.forEach(file => assert.equal(isReleaseArtifact(file), false, file));
});

test('warning describes a descendant release commit instead of promising the candidate SHA itself', () => {
    const text = warningText(manifest());
    assert.match(text, new RegExp(`Release commit.+candidate SHA ${HEAD_SHA}`));
    assert.doesNotMatch(text, new RegExp(`Push SHA ${HEAD_SHA}`));
});

test('QA controller receives only the explicitly authorized scope', () => {
    const value = manifest({
        qaScope: { enabled: true, kind: 'timeline', date: '2026-09-02', ttlMinutes: 15, animators: '1,2' }
    });
    const plan = releaseCommandPlan(value);
    assert.equal(plan.filter(command => command.includes('qa:timeline:controller')).length, 1);
    assert.deepEqual(value.allowedQaScope, {
        enabled: true,
        kind: 'timeline',
        date: '2026-09-02',
        ttlMinutes: 15,
        animators: '1,2'
    });
});

test('canary QA scope is fail-closed at exactly one fixture', () => {
    assert.doesNotThrow(() => manifest({
        qaScope: { enabled: true, kind: 'canary', date: '2026-09-03', ttlMinutes: 15, animators: '1', fixtureLimit: 1 }
    }));
    assert.throws(() => manifest({
        qaScope: { enabled: true, kind: 'canary', date: '2026-09-03', ttlMinutes: 15, animators: '1', fixtureLimit: 2 }
    }), error => error.code === 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
});

test('manifest rejects unsafe release note markup', () => {
    assert.throws(() => manifest({ releaseNotes: [{ title: '<unsafe>', text: 'text' }] }),
        error => error.code === 'PRODUCTION_BLOCK_RELEASE_NOTES_INVALID');
});

test('certificate QA remains pending for manual browser verification after exact live SHA proof', async () => {
    const value = manifest({ qaScope: { enabled: true, kind: 'certificate',
        runId: 'certclose03_20260926_preflight', testAccountId: 48,
        businessContext: 'event_genix', ttlMinutes: 30, fixtureLimit: 1 } });
    let called = false;
    const result = await resumeAuthorizedQa(value, RELEASE_SHA, {
        async liveVersion() { return { commitSha: RELEASE_SHA, sourceBranch: value.allowedBranch }; },
        async qaStatus() { called = true; },
        async qaRun() { called = true; }
    });
    assert.equal(result.status, 'pending_manual');
    assert.equal(result.runId, 'certclose03_20260926_preflight');
    assert.equal(called, false);
    assert.equal(releaseCommandPlan(value).some(command => command.includes('qa:timeline:controller')), false);
});

test('PowerShell-safe base64url QA scope preserves the same strict validation', () => {
    const scope = { enabled: true, kind: 'canary', date: '2026-09-03', ttlMinutes: 15, animators: '1', fixtureLimit: 1 };
    const encoded = Buffer.from(JSON.stringify(scope), 'utf8').toString('base64url');
    assert.deepEqual(parseOptions(['prepare', '--qa-scope-base64', encoded]).qaScope, scope);
    assert.throws(() => parseOptions(['prepare', '--qa-scope-base64', '%%%']),
        error => error.code === 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
});

test('unexpired active Trusted QA run is identified as a deferral blocker', () => {
    const now = new Date('2026-09-01T18:00:00.000Z');
    const blocker = findUnexpiredQaBlocker({ runs: [
        { runId: 'cleaned', state: 'cleaned', expiresAt: '2026-09-01T20:00:00.000Z' },
        { runId: 'expired', state: 'active', expiresAt: '2026-09-01T17:00:00.000Z' },
        { runId: 'manual-review', state: 'active', expiresAt: '2026-09-01T19:53:24.913Z', exactEntityCount: 36 }
    ] }, now);
    assert.equal(blocker.runId, 'manual-review');
});

test('authorized QA defers without invoking the write runner while another run is active', async () => {
    const value = manifest({
        qaScope: { enabled: true, kind: 'canary', date: '2026-09-03', ttlMinutes: 15, animators: '1', fixtureLimit: 1 }
    });
    let qaRuns = 0;
    const result = await resumeAuthorizedQa(value, RELEASE_SHA, {
        now: new Date('2026-09-01T18:00:00.000Z'),
        async liveVersion() { return { commitSha: RELEASE_SHA, sourceBranch: value.allowedBranch }; },
        async qaStatus() {
            return { runs: [{
                runId: 'manual-review', state: 'active', expiresAt: '2026-09-01T19:53:24.913Z', exactEntityCount: 36
            }] };
        },
        async qaRun() { qaRuns += 1; }
    });
    assert.equal(result.status, 'deferred');
    assert.equal(result.blockerRunId, 'manual-review');
    assert.equal(qaRuns, 0);
});

test('authorized QA rejects live release drift', async () => {
    const value = manifest({
        qaScope: { enabled: true, kind: 'canary', date: '2026-09-03', ttlMinutes: 15, animators: '1', fixtureLimit: 1 }
    });
    await assert.rejects(
        resumeAuthorizedQa(value, RELEASE_SHA, {
            async liveVersion() { return { commitSha: HEAD_SHA, sourceBranch: value.allowedBranch }; }
        }),
        error => error.code === 'PRODUCTION_BLOCK_QA_LIVE_DRIFT'
    );
});

test('authorized QA runner receives only the manifest-bound canary scope', async () => {
    const value = manifest({
        qaScope: { enabled: true, kind: 'canary', date: '2026-09-03', ttlMinutes: 15, animators: '1', fixtureLimit: 1 }
    });
    let captured = null;
    const result = await resumeAuthorizedQa(value, RELEASE_SHA, {
        async liveVersion() { return { commitSha: RELEASE_SHA, sourceBranch: value.allowedBranch }; },
        async qaStatus() { return { runs: [] }; },
        async qaRun(receivedManifest, receivedSha) {
            captured = { scope: receivedManifest.allowedQaScope, sha: receivedSha };
            return { status: 'active', runId: 'canary-run', ttlMinutes: 15 };
        }
    });
    assert.equal(result.runId, 'canary-run');
    assert.deepEqual(captured, { scope: value.allowedQaScope, sha: RELEASE_SHA });
    const args = qaRunArgs(value, RELEASE_SHA);
    assert.deepEqual(args.slice(1), [
        '--action', 'run',
        '--date', '2026-09-03',
        '--ttl-minutes', '15',
        '--animators', '1',
        '--release-sha', RELEASE_SHA,
        '--release-branch', value.allowedBranch,
        '--live-url', value.liveUrl,
        '--fixture-limit', '1'
    ]);
    assert.equal(args.slice(1).some(arg => /cleanup|booking/i.test(arg)), false);
});

test('QA resume requires exact confirmation and a recorded release SHA', async t => {
    const value = manifest({
        qaScope: { enabled: true, kind: 'canary', date: '2026-09-03', ttlMinutes: 15, animators: '1', fixtureLimit: 1 }
    });
    const file = blockFile(t, value);
    const runtime = { async resumeQa() { throw new Error('must not run'); } };
    await assert.rejects(
        qaResumeAction({ blockFile: file, confirmation: 'wrong' }, runtime),
        error => error.code === 'PRODUCTION_BLOCK_CONFIRMATION_INVALID'
    );
    await assert.rejects(
        qaResumeAction({ blockFile: file, confirmation: confirmationValue(value) }, runtime),
        error => error.code === 'PRODUCTION_BLOCK_RELEASE_SHA_MISSING'
    );
});

test('QA resume rejects an expired production block', async t => {
    const value = buildManifest(facts(), {
        now: new Date(Date.now() - (10 * 60_000)),
        validityMinutes: 5,
        qaScope: { enabled: true, kind: 'canary', date: '2026-09-03', ttlMinutes: 15, animators: '1', fixtureLimit: 1 }
    });
    value.runtimeState.releaseSha = RELEASE_SHA;
    const file = blockFile(t, value);
    await assert.rejects(
        qaResumeAction({ blockFile: file, confirmation: confirmationValue(value) }, { async resumeQa() {} }),
        error => error.code === 'PRODUCTION_BLOCK_EXPIRED'
    );
});

test('QA resume persists only the result returned for the signed QA scope', async t => {
    const value = manifest({
        qaScope: { enabled: true, kind: 'canary', date: '2026-09-03', ttlMinutes: 15, animators: '1', fixtureLimit: 1 }
    });
    value.runtimeState.releaseSha = RELEASE_SHA;
    const file = blockFile(t, value);
    const result = await qaResumeAction({ blockFile: file, confirmation: confirmationValue(value) }, {
        async resumeQa(received, sha) {
            assert.deepEqual(received.allowedQaScope, value.allowedQaScope);
            assert.equal(sha, RELEASE_SHA);
            return { status: 'active', runId: 'canary-run', ttlMinutes: 15 };
        }
    });
    assert.equal(result.result.runId, 'canary-run');
    assert.equal(readBlockFile(file).runtimeState.qa.runId, 'canary-run');
});

test('runtime state can be updated without weakening the signed authorization envelope', t => {
    const value = manifest();
    const originalHash = value.manifestHash;
    value.runtimeState.releaseAttempts = 1;
    value.runtimeState.lastFailureCode = 'CI_FAILED';
    const file = blockFile(t, value);
    const restored = readBlockFile(file);
    assert.equal(restored.manifestHash, originalHash);
    assert.equal(restored.runtimeState.releaseAttempts, 1);
});

test('production autonomy runbook documents npm-safe Windows argument boundaries', () => {
    const runbook = fs.readFileSync(path.join(__dirname, '..', 'docs', 'CODEX_PRODUCTION_AUTONOMY.md'), 'utf8');
    assert.match(runbook, /codex:production-block -- prepare -- \[options\]/);
    assert.match(runbook, /codex:production-block -- execute -- --block-file <path> --confirmation <exact-value>/);
    assert.match(runbook, /portable Windows PowerShell shim/);
});

require('./codex-autopilot-policy.test');

function hrPayFacts() {
    const migrationFile = 'db/migrations/374_payroll_day_exceptions.sql';
    return {
        releaseVersion: '0.0.2',
        changedPaths: ['routes/payroll.js', 'services/hrPayrollConditions.js', 'services/payrollConditionCalculation.js',
            'tests/integration/payroll-profiles-conditions.integration.test.js', migrationFile],
        migrations: [{ file: migrationFile, sql: fs.readFileSync(path.join(__dirname, '..', migrationFile), 'utf8') }]
    };
}
test('HR/payroll gate binds only its exact paths, migration and prepared version', () => {
    const scope = hrPayFacts();
    const options = { protectedWorkflow: 'hr-payroll' };
    const value = manifest(options, scope);
    assert.deepEqual(value.allowedProtectedWorkflow, { enabled: true, kind: 'hr-payroll', protectedChangedPaths: ['routes/payroll.js'] });
    assert.doesNotThrow(() => manifest(options, {...scope,changedPaths:[...scope.changedPaths,'.github/workflows/ci.yml','tests/browser/hr-pay-actual-app-browser-smoke.js']}));
    assert.equal(value.preparedRelease.sha, HEAD_SHA);
    assert.equal(value.preparedRelease.version, '0.0.2');
    assert.doesNotThrow(() => validateManifest(value));
    assert.ok(releaseCommandPlan(value).includes('npm run check:version (prepared exact SHA)'));
    assert.ok(!releaseCommandPlan(value).some(command => command.includes('version:bump')));
    assert.throws(() => manifest({}, scope), error => error.code === 'PRODUCTION_BLOCK_RED_PATHS');
    for (const extra of ['middleware/auth.js', 'routes/finance.js', '.github/workflows/deploy.yml', 'railway.json']) {
        assert.throws(() => manifest(options, { ...scope, changedPaths: [...scope.changedPaths, extra] }), error => error.code === 'PRODUCTION_BLOCK_RED_PATHS');
    }
    for (const extra of ['services/legacyBusinessSurface.js', 'routes/leads.js', 'docs/unreviewed.md']) {
        assert.throws(() => manifest(options, { ...scope, changedPaths: [...scope.changedPaths, extra] }), error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    assert.throws(() => manifest(options, { ...scope, migrations: [...scope.migrations, { file: 'db/migrations/999_extra.sql', sql: scope.migrations[0].sql }] }),
        error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    assert.throws(() => manifest(options, { ...scope, releaseVersion: '0.0.1' }), error => error.code === 'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    assert.throws(() => manifest({ ...options, qaScope: { enabled: true, kind: 'canary', date: '2026-10-03', ttlMinutes: 15, animators: '1', fixtureLimit: 1 } }, scope),
        error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    for (const foreign of ['certificate-ci-gate', 'certificate-qa-isolation', 'lead-ui-ci-gate']) {
        assert.throws(() => manifest({ protectedWorkflow: foreign }, scope));
    }
});
test('HR/payroll execution rejects target, descendant SHA, file and migration drift before any command', async t => {
    const value = manifest({ protectedWorkflow: 'hr-payroll' }, hrPayFacts());
    const file = blockFile(t, value);
    await assert.doesNotReject(executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: true }, dryRuntime()));
    for (const [override, code] of [
        [{ head: RELEASE_SHA, descendsFromInitial: true }, 'PRODUCTION_BLOCK_SHA_DRIFT'],
        [{ changedPaths: [...value.changedPaths, 'routes/finance.js'] }, 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT'],
        [{ migrations: [...value.allowedMigrationFiles, 'db/migrations/999_extra.sql'] }, 'PRODUCTION_BLOCK_MIGRATION_DRIFT']
    ]) {
        const runtime = dryRuntime({ async drift(current) { return { ...(await dryRuntime().drift(current)), ...override }; } });
        await assert.rejects(executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: true }, runtime), error => error.code === code);
    }
    for (const field of ['allowedBranch', 'railwayProjectId', 'railwayEnvironment', 'railwayServiceId', 'liveUrl']) {
        const changed = JSON.parse(JSON.stringify(value)); changed[field] = 'wrong'; changed.manifestHash = manifestHash(changed);
        assert.throws(() => validateManifest(changed), error => error.code === 'PRODUCTION_BLOCK_TARGET_MISMATCH');
    }
});
test('HR/payroll retains expiry, exact human confirmation and three-attempt stop', async t => {
    const value = manifest({ protectedWorkflow: 'hr-payroll', maxReleaseAttempts: 3 }, hrPayFacts());
    const file = blockFile(t, value);
    await assert.rejects(executeAction({ blockFile: file, confirmation: 'not-human-confirmation', dryRun: true }, dryRuntime()), error => error.code === 'PRODUCTION_BLOCK_CONFIRMATION_INVALID');
    value.runtimeState.releaseAttempts = 3; writeBlockFile(file, value);
    await assert.rejects(executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: true }, dryRuntime()), error => error.code === 'PRODUCTION_BLOCK_ATTEMPT_BUDGET_EXHAUSTED');
    const expired = manifest({ protectedWorkflow: 'hr-payroll', now: new Date(Date.now() - 10 * 60_000), validityMinutes: 5 }, hrPayFacts());
    const expiredFile = blockFile(t, expired);
    await assert.rejects(executeAction({ blockFile: expiredFile, confirmation: confirmationValue(expired), dryRun: true }, dryRuntime()), error => error.code === 'PRODUCTION_BLOCK_EXPIRED');
});

test('HR/payroll preflight rejects live or remote base drift and permits an exact-SHA push retry', () => {
    const value = manifest({ protectedWorkflow: 'hr-payroll' }, hrPayFacts());
    const live = { commitSha: LIVE_SHA, sourceBranch: value.allowedBranch };
    assert.doesNotThrow(() => assertHrPayrollProductionBase(value, live, LIVE_SHA));
    assert.doesNotThrow(() => assertHrPayrollProductionBase(value, live, HEAD_SHA));
    assert.throws(() => assertHrPayrollProductionBase(value, live, RELEASE_SHA), error => error.code === 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    assert.throws(() => assertHrPayrollProductionBase(value, { ...live, commitSha: RELEASE_SHA }, LIVE_SHA), error => error.code === 'PRODUCTION_BLOCK_LIVE_BASE_DRIFT');
    assert.throws(() => assertHrPayrollProductionBase(value, { ...live, sourceBranch: 'wrong' }, LIVE_SHA), error => error.code === 'PRODUCTION_BLOCK_LIVE_BASE_DRIFT');
});

function successfulHrPayrollCi() {
    return { databaseId: 17, headSha: HEAD_SHA, headBranch: 'codex/eventgenix-production',
        workflowName: 'CI', event: 'push', status: 'completed', conclusion: 'success', jobs: [
            'Fast baseline', 'Omni browser regression', 'Certificate redemption regression',
            'Checkbox park PostgreSQL mock integration', 'HR Team browser smoke',
            'HR and payroll PostgreSQL integration', 'My Day PostgreSQL integration', 'My Day browser interactions'
        ].map(name => ({ name, status: 'completed', conclusion: 'success' })) };
}

test('staff deletion CI release pins exact scope, content and prepared SHA', async t => {
    const options = { protectedWorkflow: 'staff-deletion-ci' };
    const scope = {
        live: { commitSha: 'a6e37b311202fbe7929118aa9c5c3c0422ab0211', version: '0.83.40' },
        releaseVersion: '0.83.41', changedPaths: STAFF_DELETION_PATHS,
        workflowHashes: { '.github/workflows/ci.yml': STAFF_DELETION_CI_HASH },
        staffDeletionGate: { parent: '8290ba7705971a94c0e9b1a1062993b25ce2037c', changedPaths: [
            'docs/STAFF_DELETION_RELEASE_REVIEW_2026-11-12.md', 'scripts/production-block-controller.js',
            'scripts/production-block-policy.js', 'tests/production-block-controller.test.js'
        ] }
    };
    const value = manifest(options, scope);
    assert.equal(validateManifest(value).preparedRelease.sha, HEAD_SHA);
    for (const override of [
        { changedPaths: [...scope.changedPaths, 'routes/auth.js'] },
        { changedPaths: scope.changedPaths.filter(file => file !== 'routes/hr.js') },
        { live: { ...scope.live, commitSha: LIVE_SHA } },
        { staffDeletionGate: { ...scope.staffDeletionGate, parent: LIVE_SHA } },
        { staffDeletionGate: { ...scope.staffDeletionGate, changedPaths: ['routes/hr.js'] } },
        { releaseVersion: '0.83.42' },
        { migrations: [{ file: 'db/migrations/999_test.sql', sql: 'CREATE TABLE test(id int);' }] },
        { workflowHashes: { '.github/workflows/ci.yml': 'f'.repeat(64) } }
    ]) assert.throws(() => manifest(options, { ...scope, ...override }));
    assert.throws(() => manifest({ ...options, qaScope: { enabled: true, kind: 'finance' } }, scope));
    assert.throws(() => manifest({}, scope), error => error.code === 'PRODUCTION_BLOCK_RED_PATHS');
    const tampered = structuredClone(value);
    tampered.preparedRelease.version = '0.83.42';
    tampered.manifestHash = manifestHash(tampered);
    assert.throws(() => validateManifest(tampered), error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    const file = blockFile(t, value);
    const execute = drift => executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: true },
        dryRuntime({ drift: async () => ({ head: HEAD_SHA, changedPaths: scope.changedPaths,
            descendsFromBase: true, migrations: [], workflowHashes: scope.workflowHashes, ...drift }) }));
    assert.equal((await execute()).success, true);
    await assert.rejects(execute({ head: RELEASE_SHA }), error => error.code === 'PRODUCTION_BLOCK_SHA_DRIFT');
    await assert.rejects(execute({ workflowHashes: {} }), error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
});

test('performance CI release pins the workflows and its single prepared release scope', async t => {
    const options = { protectedWorkflow: 'performance-ci-release', maxReleaseAttempts: 1 };
    const scope = {
        live: { commitSha: '8e5c312d73e9e92f9b81b0e233678b5e0d542238', version: '0.83.22' },
        releaseVersion: '0.83.23',
        changedPaths: PERFORMANCE_CI_CHANGED_PATHS,
        workflowHashes: PERFORMANCE_CI_WORKFLOW_HASHES,
        performanceCiRecovery: { parent: PERFORMANCE_CI_FAILED_SHA, changedPaths: PERFORMANCE_CI_RECOVERY_PATHS }
    };
    const value = manifest(options, scope);
    assert.equal(validateManifest(value).preparedRelease.sha, HEAD_SHA);
    for (const override of [
        { changedPaths: [...scope.changedPaths, '.github/workflows/unreviewed.yml'] },
        { changedPaths: [...scope.changedPaths, 'routes/customers.js'] },
        { changedPaths: scope.changedPaths.filter(file => file !== 'tests/payment-readiness.test.js') },
        { live: { ...scope.live, commitSha: LIVE_SHA } },
        { releaseVersion: '0.83.24' },
        { performanceCiRecovery: { ...scope.performanceCiRecovery, parent: LIVE_SHA } },
        { performanceCiRecovery: { ...scope.performanceCiRecovery, changedPaths: ['routes/customers.js'] } },
        { migrations: [{ file: 'db/migrations/999_new.sql', sql: 'CREATE TABLE test(id int);' }] },
        { workflowHashes: { ...scope.workflowHashes, '.github/workflows/ci.yml': 'f'.repeat(64) } }
    ]) assert.throws(() => manifest(options, { ...scope, ...override }));
    assert.throws(() => manifest({ ...options, maxReleaseAttempts: 2 }, scope));
    assert.throws(() => manifest({}, scope), error => error.code === 'PRODUCTION_BLOCK_RED_PATHS');
    const file = blockFile(t, value);
    const execute = drift => executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: true },
        dryRuntime({ drift: async () => ({ head: HEAD_SHA, changedPaths: scope.changedPaths, descendsFromBase: true,
            migrations: [], workflowHashes: scope.workflowHashes, performanceCiRecovery: scope.performanceCiRecovery, ...drift }) }));
    assert.equal((await execute()).success, true);
    await assert.rejects(execute({ head: RELEASE_SHA }), error => error.code === 'PRODUCTION_BLOCK_SHA_DRIFT');
    await assert.rejects(execute({ workflowHashes: {} }), error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
});

test('performance CI recovery requires the exact failed production artifact run', () => {
    const step = { name: 'Build and smoke-test clean release export', status: 'completed', conclusion: 'failure' };
    const job = { name: 'runtime-artifact', steps: [step] };
    const run = { databaseId: PERFORMANCE_CI_FAILED_RUN, headSha: PERFORMANCE_CI_FAILED_SHA,
        headBranch: 'codex/eventgenix-production', workflowName: 'Runtime artifact smoke',
        event: 'push', status: 'completed', conclusion: 'failure', jobs: [job] };
    assert.doesNotThrow(() => assertFailedPerformanceCiRun(run));
    for (const override of [{ databaseId: '123' }, { headSha: HEAD_SHA }, { event: 'pull_request' },
        { conclusion: 'success' }, { jobs: [{ ...job, steps: [] }] }]) {
        assert.throws(() => assertFailedPerformanceCiRun({ ...run, ...override }),
            error => error.code === 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID');
    }
});

test('runtime artifact workflow database matches the disposable smoke guard', () => {
    const root = path.join(__dirname, '..');
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/runtime-artifact.yml'), 'utf8');
    const database = workflow.match(/^\s+pgdatabase="([^"]+)"\s*$/m)?.[1];
    const smoke = fs.readFileSync(path.join(root, 'tests/benchmarks/runtime-artifact-smoke.js'), 'utf8');
    const boundary = smoke.indexOf('async function read(');
    assert.ok(boundary > 0);
    const verify = env => vm.runInNewContext(smoke.slice(0, boundary), {
        require: name => name === 'node:assert/strict' ? assert : {},
        process: { env: { PGDATABASE: database, PGHOST: 'eventgenix-artifact-db-123-1',
            BOOTSTRAP_CREATOR_USERNAME: 'artifact_smoke', ...env } }
    });
    assert.doesNotThrow(() => verify({}));
    assert.throws(() => verify({ PGDATABASE: 'eventgenix_production' }), { code: 'ERR_ASSERTION' });
    assert.throws(() => verify({ RAILWAY_PROJECT_ID: 'production' }), { code: 'ERR_ASSERTION' });
});

test('performance CI release requires all main jobs and an executed artifact build for the same SHA', () => {
    const main = successfulHrPayrollCi();
    main.jobs.push(...[
        'Education shard chromium-core (chromium)', 'Education shard chromium-lifecycle (chromium)',
        'Education shard chromium-journey (chromium)', 'Education shard webkit-flow (webkit)',
        'Education shard webkit-responsive (webkit)'
    ].map(name => ({ name, status: 'completed', conclusion: 'success' })));
    const step = { name: 'Build and smoke-test clean release export', status: 'completed', conclusion: 'success' };
    const job = { name: 'runtime-artifact', status: 'completed', conclusion: 'success', steps: [step] };
    const artifact = { ...main, workflowName: 'Runtime artifact smoke', jobs: [job] };
    assert.equal(selectHrPayrollCiRun([main, artifact], HEAD_SHA, 'Runtime artifact smoke'), artifact);
    assert.doesNotThrow(() => assertPerformanceCiResult(main, artifact, HEAD_SHA));
    assert.throws(() => assertPerformanceCiResult({ ...main, jobs: main.jobs.slice(0, -1) }, artifact, HEAD_SHA));
    assert.throws(() => assertPerformanceCiResult(main, { ...artifact, headSha: RELEASE_SHA }, HEAD_SHA));
    assert.throws(() => assertPerformanceCiResult(main, {
        ...artifact, jobs: [{ ...job, steps: [{ ...step, conclusion: 'skipped' }] }]
    }, HEAD_SHA));
});

test('runtime artifact probe builds version changes and packaging changes but ignores a label alone', () => {
    const before = {
        'package.json': { version: '1.2.3', eventGenix: { releaseLabel: 'old' }, scripts: { start: 'node server.js' } },
        'package-lock.json': { version: '1.2.3', packages: { '': { version: '1.2.3' }, 'node_modules/pg': { version: '8.1.0' } } }
    };
    const after = structuredClone(before);
    after['package.json'].version = after['package-lock.json'].version = after['package-lock.json'].packages[''].version = '1.2.4';
    after['package.json'].eventGenix.releaseLabel = 'new';
    const compare = (files, next = after) => requiresBuild(LIVE_SHA, HEAD_SHA, ([command, arg]) => {
        if (command === 'diff') return files.join('\0');
        const [sha, file] = arg.split(':');
        return JSON.stringify((sha === LIVE_SHA ? before : next)[file]);
    });
    assert.equal(compare(Object.keys(before)), true);
    const labelOnly = structuredClone(before);
    labelOnly['package.json'].eventGenix.releaseLabel = 'new';
    assert.equal(compare(['package.json'], labelOnly), false);
    const lockRoot = structuredClone(before);
    lockRoot['package-lock.json'].packages[''].version = '1.2.4';
    assert.equal(compare(['package-lock.json'], lockRoot), true);
    assert.equal(compare([]), false);
    const changed = structuredClone(before);
    changed['package-lock.json'].packages['node_modules/pg'].version = '8.2.0';
    assert.equal(compare(Object.keys(before), changed), true);
    changed['package.json'].scripts.start = 'node other.js';
    assert.equal(compare(['package.json'], changed), true);
    for (const file of artifactInputs.filter(file => !Object.hasOwn(before, file))) assert.equal(compare([file]), true);
    assert.equal(requiresBuild(LIVE_SHA, HEAD_SHA, () => { throw new Error('Missing shallow history'); }), true);
    assert.equal(requiresBuild('not-a-sha', HEAD_SHA), true);
});

test('release requires a runtime artifact trigger in the production push diff', () => {
    const expectDiff = output => args => {
        assert.deepEqual(args, ['diff', '--name-only', '--no-renames', HEAD_SHA, RELEASE_SHA, '--', ...artifactInputs]);
        return output;
    };
    assert.throws(() => assertRuntimeArtifactPushPaths(HEAD_SHA, RELEASE_SHA, expectDiff('')),
        { code: 'PRODUCTION_BLOCK_ARTIFACT_TRIGGER_MISSING' });
    assert.doesNotThrow(() => assertRuntimeArtifactPushPaths(HEAD_SHA, RELEASE_SHA, expectDiff('package.json')));
    assert.doesNotThrow(() => assertRuntimeArtifactPushPaths(RELEASE_SHA, RELEASE_SHA, () => {
        assert.fail('A retry of an existing production SHA must use its existing exact workflow run');
    }));
});

test('runtime artifact push paths match the controller preflight inputs', () => {
    const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/runtime-artifact.yml'), 'utf8');
    const pushPaths = workflow.match(/^  push:\r?\n    paths:\r?\n((?:      - [^\r\n]+\r?\n)+)/m);
    assert.ok(pushPaths, 'Expected an explicit push paths filter');
    assert.deepEqual(pushPaths[1].trim().split(/\r?\n/).map(line => line.trim().slice(2)).sort(),
        [...artifactInputs].sort());
});

test('HR/payroll selects only the latest exact production push CI', () => {
    const valid = successfulHrPayrollCi();
    const invalid = [
        { ...valid, databaseId: 30, workflowName: 'Unrelated workflow' },
        { ...valid, databaseId: 31, event: 'pull_request' },
        { ...valid, databaseId: 32, event: 'workflow_dispatch' },
        { ...valid, databaseId: 33, headBranch: 'codex/hr-pay-release-review-20261003' },
        { ...valid, databaseId: 34, headSha: LIVE_SHA }
    ];
    assert.equal(selectHrPayrollCiRun(invalid, HEAD_SHA), null);
    assert.equal(selectHrPayrollCiRun([...invalid, valid, { ...valid, databaseId: 18 }], HEAD_SHA).databaseId, 18);
});

test('HR/payroll rejects green summaries with missing, skipped or failed required jobs', () => {
    const valid = successfulHrPayrollCi();
    assert.doesNotThrow(() => assertHrPayrollCiResult(valid, HEAD_SHA));
    for (const required of valid.jobs) {
        const missing = { ...valid, jobs: valid.jobs.filter(job => job.name !== required.name) };
        assert.throws(() => assertHrPayrollCiResult(missing, HEAD_SHA), error => error.code === 'PRODUCTION_BLOCK_CI_REQUIRED_JOB_FAILED');
        for (const conclusion of ['skipped', 'failure', 'cancelled', 'neutral', '']) {
            const changed = { ...valid, jobs: valid.jobs.map(job => job.name === required.name ? { ...job, conclusion } : job) };
            assert.throws(() => assertHrPayrollCiResult(changed, HEAD_SHA), error => error.code === 'PRODUCTION_BLOCK_CI_REQUIRED_JOB_FAILED');
        }
    }
    assert.throws(() => assertHrPayrollCiResult({ ...valid, jobs: [...valid.jobs, valid.jobs[0]] }, HEAD_SHA), error => error.code === 'PRODUCTION_BLOCK_CI_REQUIRED_JOB_FAILED');
});

test('HR/payroll revalidates exact CI identity and completion after waiting', () => {
    const valid = successfulHrPayrollCi();
    for (const override of [{ headSha: RELEASE_SHA }, { headBranch: 'other' }, { workflowName: 'other' }, { event: 'pull_request' }]) {
        assert.throws(() => assertHrPayrollCiResult({ ...valid, ...override }, HEAD_SHA), error => error.code === 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID');
    }
    for (const override of [{ status: 'in_progress' }, { conclusion: 'failure' }, { conclusion: 'cancelled' }]) {
        assert.throws(() => assertHrPayrollCiResult({ ...valid, ...override }, HEAD_SHA), error => error.code === 'PRODUCTION_BLOCK_CI_INCOMPLETE');
    }
});

test('HR/payroll accepts the exact prepared release markers without admitting adjacent paths', () => {
    const scope = hrPayFacts();
    const releaseFiles = ["CHANGELOG.md","accounting-deposits.html","afisha.html","art-director.html","booking-summary.html","cashier-payments.html","center.html","certificates.html","chat-settings.html","chat.html","checkin.html","content.html","copilot.html","css/assistant-rail.css","css/pages-shell.css","css/pages.css","css/sidebar-aurora.css","customers.html","dashboard.html","data-deletion.html","demo.html","designer.html","designs.html","docs/integrations/checkbox/IMPLEMENTATION_STATUS.md","finance.html","game.html","graduation.html","guardian-ops.html","hermes-studio.html","hr.html","index.html","invite.html","js/designs-page.js","landing/index.html","leads.html","omni.html","package-lock.json","package.json","privacy-policy.html","profile.html","programs.html","quiz.html","report-agent.html","reports.html","room.html","server.js","shop.html","sound.html","staff.html","status.html","sw.js","tasks.html","terms-of-service.html","tests/ui-check.js","timeline-settings.html","training.html","warehouse.html","docs/HR_PAY_RELEASE_NOTES.json"];
    const options = { protectedWorkflow: 'hr-payroll' };
    const value = manifest(options, { ...scope, changedPaths: [...scope.changedPaths, ...releaseFiles] });
    assert.doesNotThrow(() => validateManifest(value));
    for (const foreign of ['future-page.html', 'css/account-access-editor.css', 'js/new-release.js',
        'docs/HR_PAY_RELEASE_NOTES_OTHER.json', 'scripts/unreviewed-release.js']) {
        assert.throws(() => manifest(options, { ...scope, changedPaths: [...value.changedPaths, foreign] }),
            error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
});

function financeQaScope(overrides = {}) {
    return { enabled: true, kind: 'finance', runId: 'finance-qa-scoped-run', testAccountId: 48,
        businessContext: 'event_genix', ttlMinutes: 15,
        planFile: path.join(os.tmpdir(), 'finance-production-plan.json'), planHash: 'a'.repeat(64), ...overrides };
}

test('finance QA scope requires a full plan hash and exact local scope without arbitrary commands', () => {
    const valid = financeQaScope();
    assert.deepEqual(validateQaScope(valid), valid);
    for (const override of [
        { planFile: 'relative-plan.json' }, { planFile: '\\\\remote\\share\\plan.json' },
        { planFile: '/tmp/plan.js' }, { planHash: '' }, { planHash: 'a'.repeat(63) },
        { testAccountId: 0 }, { ttlMinutes: 31 }, { businessContext: 'foreign' },
        { command: 'create' }, { fixtureLimit: 99 }, { date: '2026-10-08' }
    ]) assert.throws(() => validateQaScope({ ...valid, ...override }),
        error => error.code === 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
    assert.throws(() => manifest({ qaScope: valid }),
        error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
});

test('finance read-only preflight uses a fixed planner and rejects scope or complete plan hash drift', () => {
    const scope = financeQaScope();
    const env = { TRUSTED_QA_OPERATOR_DATABASE_URL: 'fixture-only', DATABASE_URL: 'fixture-only' };
    const report = { planHash: scope.planHash, plan: {
        runId: scope.runId, testAccountId: scope.testAccountId,
        businessContext: scope.businessContext, ttlMinutes: scope.ttlMinutes
    }, readiness: { isolated: true, openFinanceRuns: 0 } };
    let calls = 0;
    const run = (command, args) => {
        calls += 1;
        assert.equal(command, process.execPath);
        assert.equal(path.basename(args[0]), 'trusted-qa-finance-run.js');
        assert.deepEqual(args.slice(1), ['--mode', 'plan', '--plan-file', scope.planFile]);
        return JSON.stringify(report);
    };
    assert.equal(financeQaPreflight(scope, { env, commandResult: run }).planHash, scope.planHash);
    assert.equal(calls, 1);
    for (const invalid of [
        { ...report, planHash: 'b'.repeat(64) },
        { ...report, plan: { ...report.plan, testAccountId: 49 } },
        { ...report, plan: { ...report.plan, businessContext: 'other' } },
        { ...report, plan: { ...report.plan, ttlMinutes: 30 } },
        { ...report, plan: { ...report.plan, runId: 'another-run' } },
        { ...report, readiness: { isolated: false, openFinanceRuns: 0 } },
        { ...report, readiness: { isolated: true, openFinanceRuns: 1 } }
    ]) assert.throws(() => financeQaPreflight(scope, { env, commandResult: () => JSON.stringify(invalid) }),
        error => error.code === 'PRODUCTION_BLOCK_QA_PREFLIGHT_FAILED');
    assert.throws(() => financeQaPreflight(scope, { env: {}, commandResult: run }),
        error => error.code === 'PRODUCTION_BLOCK_QA_OPERATOR_DATABASE_MISSING');
    assert.throws(() => financeQaPreflight(scope, { env: { ...env, DATABASE_URL: 'other' }, commandResult: run }),
        error => error.code === 'PRODUCTION_BLOCK_QA_OPERATOR_DATABASE_MISSING');
    assert.equal(calls, 1, 'missing operator binding must not start the planner');
});

function financeFacts() {
    const files = ['db/migrations/381_finance_manual_money.sql', 'db/migrations/382_finance_trusted_qa.sql'];
    return { releaseVersion: '0.0.2', changedPaths: [
        'routes/finance.js', 'services/financeMoneyMovements.js', 'services/financeMoneyQa.js',
        'services/trustedQaRuns.js', 'scripts/trusted-qa-finance-run.js', 'scripts/run-isolated-postgres-tests.js',
        'tests/integration/finance-money-movements.integration.test.js',
        'tests/integration/finance-money-qa.integration.test.js', 'tests/browser/finance-money-actual-app-browser-smoke.js',
        ...files
    ], migrations: files.map(file => ({ file, sql: fs.readFileSync(path.join(__dirname, '..', file), 'utf8') })) };
}

test('finance gate binds exact reviewed SQL without weakening the generic destructive classifier', () => {
    const scope = financeFacts();
    const options = { protectedWorkflow: 'finance-manual-qa' };
    for (const migration of scope.migrations) {
        const executableSql = migration.sql.replace(/--.*$/gm, '').trim();
        assert.match(executableSql, /^SET LOCAL lock_timeout = '5s';\s+SET LOCAL statement_timeout = '60s';\s+CREATE\b/,
            'both exact migrations must establish transaction-local timeouts before any DDL');
    }
    assert.equal(classifyMigration(scope.migrations[0].file, scope.migrations[0].sql).red, true);
    const value = manifest(options, scope);
    assert.equal(value.preparedRelease.sha, HEAD_SHA);
    assert.equal(value.migrationClassifications[0].red, true, 'index replacement stays visible as Red');
    for (const item of value.migrationClassifications) {
        assert.equal(item.sqlHash, migrationSqlHash(scope.migrations.find(source => source.file === item.file).sql));
        assert.equal(item.protectedException, 'finance-manual-qa:reviewed-exact-sql');
    }
    assert.doesNotThrow(() => validateManifest(value));
    assert.match(warningText(value), /pre381/);
    assert.ok(releaseCommandPlan(value).includes('npm run check:version (prepared exact SHA)'));
    assert.ok(!releaseCommandPlan(value).some(command => command.includes('version:bump')));
    assert.throws(() => manifest({}, scope), error => error.code === 'PRODUCTION_BLOCK_RED_PATHS');
    assert.throws(() => manifest({ protectedWorkflow: 'sys-mb-auth-cutover' }, scope),
        error => error.code === 'PRODUCTION_BLOCK_RED_MIGRATION');
    assert.doesNotThrow(() => manifest(options, { ...scope, migrations: scope.migrations.map(item => ({
        ...item, sql: item.sql.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n')
    })) }), 'canonical LF hashes must behave identically on Windows and CI');
    for (let index = 0; index < scope.migrations.length; index += 1) {
        assert.throws(() => manifest(options, { ...scope, migrations: scope.migrations.map((item, position) =>
            position === index ? { ...item, sql: `${item.sql}\nSELECT 1;\n` } : item) }),
        error => error.code === 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT');
    }
    assert.throws(() => manifest(options, { ...scope, migrations: [...scope.migrations,
        { file: 'db/migrations/383_unreviewed.sql', sql: '-- MIGRATION_KIND: schema\nCREATE TABLE unauthorized(id int);' }] }),
    error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    assert.throws(() => manifest(options, { ...scope, migrations: scope.migrations.slice(0, 1) }),
        error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
});

test('finance gate rejects adjacent paths, other QA kinds, unprepared versions and forged SQL exceptions', () => {
    const scope = financeFacts(), options = { protectedWorkflow: 'finance-manual-qa' };
    for (const extra of ['middleware/auth.js', 'routes/payments.js', '.github/workflows/ci.yml', 'railway.json']) {
        assert.throws(() => manifest(options, { ...scope, changedPaths: [...scope.changedPaths, extra] }),
            error => error.code === 'PRODUCTION_BLOCK_RED_PATHS');
    }
    for (const extra of ['services/payroll.js', 'services/accountAccessPolicy.js', 'routes/leads.js',
        'docs/unreviewed.md', 'future-page.html', 'scripts/unreviewed-release.js']) {
        assert.throws(() => manifest(options, { ...scope, changedPaths: [...scope.changedPaths, extra] }),
            error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
    assert.throws(() => manifest(options, { ...scope, releaseVersion: '0.0.1' }),
        error => error.code === 'PRODUCTION_BLOCK_RELEASE_NOT_PREPARED');
    assert.throws(() => manifest({ ...options, qaScope: { enabled: true, kind: 'canary',
        date: '2026-10-08', ttlMinutes: 15, animators: '1', fixtureLimit: 1 } }, scope),
    error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    const value = manifest(options, scope);
    for (const override of [{ sqlHash: 'b'.repeat(64) }, { protectedException: 'any-sql' }, { red: false },
        { number: 382, kind: 'schema', red: false, destructive: false }]) {
        const tampered = structuredClone(value);
        Object.assign(tampered.migrationClassifications[0], override);
        tampered.manifestHash = manifestHash(tampered);
        assert.throws(() => validateManifest(tampered), error =>
            ['PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID'].includes(error.code));
    }
});

test('finance exact release rejects SHA, inventory and SQL drift before commands', async t => {
    const value = manifest({ protectedWorkflow: 'finance-manual-qa' }, financeFacts());
    const file = blockFile(t, value);
    const options = { blockFile: file, confirmation: confirmationValue(value), dryRun: true };
    await assert.doesNotReject(executeAction(options, dryRuntime()));
    for (const [override, code] of [
        [{ head: RELEASE_SHA, descendsFromInitial: true }, 'PRODUCTION_BLOCK_SHA_DRIFT'],
        [{ changedPaths: [...value.changedPaths, 'routes/auth.js'] }, 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT'],
        [{ migrationHashes: {} }, 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT'],
        [{ migrations: [...value.allowedMigrationFiles, 'db/migrations/999_extra.sql'] }, 'PRODUCTION_BLOCK_MIGRATION_DRIFT']
    ]) {
        await assert.rejects(executeAction(options, dryRuntime({ async drift(current) {
            return { ...(await dryRuntime().drift(current)), ...override };
        } })), error => error.code === code);
    }
    const live = { commitSha: LIVE_SHA, sourceBranch: value.allowedBranch };
    assert.doesNotThrow(() => assertPreparedProductionBase(value, live, LIVE_SHA));
    assert.doesNotThrow(() => assertPreparedProductionBase(value, live, HEAD_SHA));
    assert.throws(() => assertPreparedProductionBase(value, live, RELEASE_SHA), error => error.code === 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    assert.throws(() => assertPreparedProductionBase(value, { ...live, commitSha: RELEASE_SHA }, LIVE_SHA),
        error => error.code === 'PRODUCTION_BLOCK_LIVE_BASE_DRIFT');
});

test('finance retains six-hour expiry, exact confirmation and the three-attempt hard limit', async t => {
    const scope = financeFacts(), options = { protectedWorkflow: 'finance-manual-qa' };
    const value = manifest({ ...options, validityMinutes: 360, maxReleaseAttempts: 3 }, scope);
    assert.throws(() => manifest({ ...options, validityMinutes: 361 }, scope), error => error.code === 'PRODUCTION_BLOCK_VALIDITY_INVALID');
    assert.throws(() => manifest({ ...options, maxReleaseAttempts: 4 }, scope), error => error.code === 'PRODUCTION_BLOCK_ATTEMPTS_INVALID');
    const enlarged = structuredClone(value);
    enlarged.maxReleaseAttempts = 4;
    enlarged.manifestHash = manifestHash(enlarged);
    assert.throws(() => validateManifest(enlarged), error => error.code === 'PRODUCTION_BLOCK_ATTEMPTS_INVALID');
    const file = blockFile(t, value);
    await assert.rejects(executeAction({ blockFile: file, confirmation: 'wrong', dryRun: true }, dryRuntime()),
        error => error.code === 'PRODUCTION_BLOCK_CONFIRMATION_INVALID');
    value.runtimeState.releaseAttempts = 3; writeBlockFile(file, value);
    await assert.rejects(executeAction({ blockFile: file, confirmation: confirmationValue(value), dryRun: true }, dryRuntime()),
        error => error.code === 'PRODUCTION_BLOCK_ATTEMPT_BUDGET_EXHAUSTED');
    const expired = manifest({ ...options, now: new Date(Date.now() - 10 * 60_000), validityMinutes: 5 }, scope);
    await assert.rejects(executeAction({ blockFile: blockFile(t, expired), confirmation: confirmationValue(expired), dryRun: true }, dryRuntime()),
        error => error.code === 'PRODUCTION_BLOCK_EXPIRED');
});

test('finance QA after exact live proof stays manual and revalidates its signed plan', async () => {
    const value = manifest({ protectedWorkflow: 'finance-manual-qa', qaScope: financeQaScope() }, financeFacts());
    let preflightCalls = 0, writes = 0;
    const dependencies = {
        async liveVersion() { return { commitSha: HEAD_SHA, sourceBranch: value.allowedBranch }; },
        async financeQaPreflight(scope) { preflightCalls += 1; assert.deepEqual(scope, value.allowedQaScope); },
        async qaStatus() { throw new Error('finance must not enter the timeline QA flow'); },
        async qaRun() { writes += 1; }
    };
    const result = await resumeAuthorizedQa(value, HEAD_SHA, dependencies);
    assert.equal(result.status, 'pending_manual');
    assert.equal(result.planHash, value.allowedQaScope.planHash);
    assert.equal(preflightCalls, 1);
    assert.equal(writes, 0);
    await assert.rejects(resumeAuthorizedQa(value, HEAD_SHA, { ...dependencies,
        async liveVersion() { return { commitSha: RELEASE_SHA, sourceBranch: value.allowedBranch }; }
    }), error => error.code === 'PRODUCTION_BLOCK_QA_LIVE_DRIFT');
    assert.equal(preflightCalls, 1, 'foreign live release must stop before planner invocation');
    await assert.rejects(resumeAuthorizedQa(value, HEAD_SHA, { ...dependencies,
        async financeQaPreflight() { throw Object.assign(new Error('plan changed'), { code: 'PRODUCTION_BLOCK_QA_PREFLIGHT_FAILED' }); }
    }), error => error.code === 'PRODUCTION_BLOCK_QA_PREFLIGHT_FAILED');
    assert.equal(writes, 0);
});

function financeRetryFixture(t, overrides = {}) {
    const previous = overrides.previous || manifest({ protectedWorkflow: 'finance-manual-qa', validityMinutes: 120 }, financeFacts());
    previous.runtimeState = { releaseAttempts: 1, lastFailureCode: 'PRODUCTION_BLOCK_COMMAND_FAILED',
        lastAttemptAt: new Date().toISOString(), ...overrides.runtimeState };
    const previousFile = blockFile(t, previous);
    const newFile = path.join(path.dirname(previousFile), 'retry.json');
    const nextFacts = facts({ ...financeFacts(), head: RELEASE_SHA, ...overrides.facts });
    const failedCi = { ...successfulHrPayrollCi(), headSha: previous.initialHeadSha,
        conclusion: 'failure', jobs: [{ name: 'HR and payroll PostgreSQL integration', status: 'completed', conclusion: 'failure' }] };
    const options = { blockFile: newFile, retryFrom: previousFile, retryCiRun: '37693198330',
        protectedWorkflow: 'finance-manual-qa', releaseLabel: previous.releaseLabel,
        validityMinutes: 360, maxReleaseAttempts: 3, ...overrides.options };
    const runtime = { ...dryRuntime(),
        async facts() { return nextFacts; },
        async retryFacts(received, candidate, runId) {
            assert.equal(received.manifestHash, previous.manifestHash);
            assert.equal(candidate.head, nextFacts.head);
            assert.equal(runId, '37693198330');
            return { remoteSha: previous.initialHeadSha, descendsFromPrior: true, ciRun: failedCi, ...overrides.evidence };
        }
    };
    return { previous, previousFile, newFile, nextFacts, failedCi, options, runtime };
}

test('finance retry parsing requires prepare with an exact prior manifest and failed CI ID', () => {
    const parsed = parseOptions(['prepare', '--', '--retry-from', '/tmp/prior.json', '--retry-ci-run', '37693198330']);
    assert.equal(parsed.retryFrom, path.resolve('/tmp/prior.json'));
    assert.equal(parsed.retryCiRun, '37693198330');
    for (const args of [['prepare', '--retry-from', '/tmp/prior.json'], ['prepare', '--retry-ci-run', '1'],
        ['execute', '--block-file', '/tmp/current.json', '--retry-from', '/tmp/prior.json', '--retry-ci-run', '1']]) {
        assert.throws(() => parseOptions(args), error => error.code === 'PRODUCTION_BLOCK_RETRY_BINDING_INVALID');
    }
});

test('finance retry binds failed prior CI, preserves expiry and budget, and supersedes the old manifest', async t => {
    const fixture = financeRetryFixture(t);
    const prepared = await prepareAction(fixture.options, fixture.runtime);
    const next = readBlockFile(fixture.newFile);
    assert.equal(next.initialHeadSha, RELEASE_SHA);
    assert.equal(next.validUntil, fixture.previous.validUntil, 'fresh prepare must not extend the original window');
    assert.equal(next.runtimeState.releaseAttempts, 1, 'prior attempt must consume the aggregate budget');
    assert.deepEqual(next.retryFrom, { blockFile: fixture.previousFile, blockId: fixture.previous.blockId,
        manifestHash: fixture.previous.manifestHash, headSha: HEAD_SHA, ciRunId: '37693198330', attemptsUsed: 1 });
    assert.notEqual(prepared.confirmation, confirmationValue(fixture.previous));
    assert.equal(readBlockFile(fixture.previousFile).runtimeState.supersededBy.manifestHash, next.manifestHash);
    const execute = { blockFile: fixture.newFile, confirmation: confirmationValue(next), dryRun: true };
    await assert.doesNotReject(executeAction(execute, fixture.runtime));
    await assert.rejects(executeAction({ ...execute, confirmation: confirmationValue(fixture.previous) }, fixture.runtime),
        error => error.code === 'PRODUCTION_BLOCK_CONFIRMATION_INVALID');
    await assert.rejects(executeAction({ blockFile: fixture.previousFile, confirmation: confirmationValue(fixture.previous), dryRun: true }, fixture.runtime),
        error => error.code === 'PRODUCTION_BLOCK_RETRY_SUPERSEDED');
    const live = { commitSha: LIVE_SHA, sourceBranch: next.allowedBranch };
    assert.doesNotThrow(() => assertPreparedProductionBase(next, live, HEAD_SHA));
    assert.throws(() => assertPreparedProductionBase(manifest({ protectedWorkflow: 'finance-manual-qa' },
        { ...financeFacts(), head: RELEASE_SHA }), live, HEAD_SHA), error => error.code === 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    assert.throws(() => assertPreparedProductionBase(next, live, '4'.repeat(40)), error => error.code === 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    await assert.rejects(prepareAction({ ...fixture.options, blockFile: path.join(path.dirname(fixture.newFile), 'fork.json') }, fixture.runtime),
        error => error.code === 'PRODUCTION_BLOCK_RETRY_SUPERSEDED');
});

test('finance retry rejects unrelated CI, scope, remote, ancestry, exhausted or successful prior attempts', async t => {
    const failures = [
        [{ runtimeState: { releaseAttempts: 0 } }, 'PRODUCTION_BLOCK_RETRY_STATE_INVALID'],
        [{ runtimeState: { releaseAttempts: 3 } }, 'PRODUCTION_BLOCK_RETRY_STATE_INVALID'],
        [{ runtimeState: { lastFailureCode: null } }, 'PRODUCTION_BLOCK_RETRY_STATE_INVALID'],
        [{ runtimeState: { releaseSha: HEAD_SHA } }, 'PRODUCTION_BLOCK_RETRY_STATE_INVALID'],
        [{ runtimeState: { releaseCompletedAt: new Date().toISOString() } }, 'PRODUCTION_BLOCK_RETRY_STATE_INVALID'],
        [{ facts: { head: HEAD_SHA } }, 'PRODUCTION_BLOCK_RETRY_SHA_INVALID'],
        [{ facts: { releaseVersion: '0.0.3' } }, 'PRODUCTION_BLOCK_RETRY_SCOPE_DRIFT'],
        [{ facts: { changedPaths: [...financeFacts().changedPaths, 'tests/route-smoke.test.js'] } }, 'PRODUCTION_BLOCK_RETRY_SCOPE_DRIFT'],
        [{ options: { qaScope: financeQaScope() } }, 'PRODUCTION_BLOCK_RETRY_SCOPE_DRIFT'],
        [{ options: { maxReleaseAttempts: 2 } }, 'PRODUCTION_BLOCK_RETRY_SCOPE_DRIFT'],
        [{ evidence: { remoteSha: LIVE_SHA } }, 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT'],
        [{ evidence: { remoteSha: '4'.repeat(40) } }, 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT'],
        [{ evidence: { descendsFromPrior: false } }, 'PRODUCTION_BLOCK_RETRY_SHA_INVALID']
    ];
    for (const [override, code] of failures) {
        const fixture = financeRetryFixture(t, override);
        await assert.rejects(prepareAction(fixture.options, fixture.runtime), error => error.code === code);
        assert.equal(fs.existsSync(fixture.newFile), false);
        assert.equal(readBlockFile(fixture.previousFile).runtimeState.supersededBy, undefined);
    }
    for (const override of [{ headSha: RELEASE_SHA }, { headBranch: 'foreign' }, { workflowName: 'Other' },
        { event: 'pull_request' }, { conclusion: 'success' }, { conclusion: 'cancelled' }, { status: 'in_progress' }, { jobs: [] }]) {
        const fixture = financeRetryFixture(t);
        fixture.runtime.retryFacts = async () => ({ remoteSha: HEAD_SHA, descendsFromPrior: true, ciRun: { ...fixture.failedCi, ...override } });
        await assert.rejects(prepareAction(fixture.options, fixture.runtime), error => error.code === 'PRODUCTION_BLOCK_RETRY_CI_INVALID');
    }
    const expired = financeRetryFixture(t, { previous: manifest({ protectedWorkflow: 'finance-manual-qa',
        now: new Date(Date.now() - 10 * 60_000), validityMinutes: 5 }, financeFacts()) });
    await assert.rejects(prepareAction(expired.options, expired.runtime), error => error.code === 'PRODUCTION_BLOCK_EXPIRED');
});

test('finance retry detects copied manifests, modified predecessor records, reset counts and changed expiry', async t => {
    const fixture = financeRetryFixture(t);
    await prepareAction(fixture.options, fixture.runtime);
    const next = readBlockFile(fixture.newFile);
    const copyFile = path.join(path.dirname(fixture.newFile), 'copy.json');
    writeBlockFile(copyFile, next);
    assert.throws(() => readBlockFile(copyFile), error => error.code === 'PRODUCTION_BLOCK_RETRY_SUPERSEDED');
    for (const mutate of [
        value => { value.runtimeState.releaseAttempts = 0; },
        value => { value.validUntil = new Date(Date.parse(value.validUntil) + 60_000).toISOString(); },
        value => { value.retryFrom.headSha = '4'.repeat(40); },
        value => { value.retryFrom.attemptsUsed = 0; },
        value => { value.retryFrom.command = 'arbitrary'; }
    ]) {
        const tampered = structuredClone(next); mutate(tampered); tampered.manifestHash = manifestHash(tampered);
        writeBlockFile(fixture.newFile, tampered);
        assert.throws(() => readBlockFile(fixture.newFile), error => error.code === 'PRODUCTION_BLOCK_RETRY_BINDING_INVALID');
    }
    writeBlockFile(fixture.newFile, next);
    const predecessor = readBlockFile(fixture.previousFile);
    predecessor.runtimeState.releaseAttempts = 2;
    writeBlockFile(fixture.previousFile, predecessor);
    assert.throws(() => readBlockFile(fixture.newFile), error => error.code === 'PRODUCTION_BLOCK_RETRY_BINDING_INVALID');
});

test('finance retry serializes attempts and carries the original budget into a final third attempt', async t => {
    const fixture = financeRetryFixture(t);
    await prepareAction(fixture.options, fixture.runtime);
    const next = readBlockFile(fixture.newFile);
    let releaseAttempt;
    let signalStarted;
    const started = new Promise(resolve => { signalStarted = resolve; });
    const hold = new Promise(resolve => { releaseAttempt = resolve; });
    const failingRuntime = { ...fixture.runtime, async execute() {
        signalStarted(); await hold;
        throw Object.assign(new Error('CI failed'), { code: 'PRODUCTION_BLOCK_COMMAND_FAILED' });
    } };
    const execute = { blockFile: fixture.newFile, confirmation: confirmationValue(next) };
    const first = executeAction(execute, failingRuntime);
    const firstAssertion = assert.rejects(first, error => error.code === 'PRODUCTION_BLOCK_COMMAND_FAILED');
    await started;
    await assert.rejects(executeAction(execute, failingRuntime), error => error.code === 'PRODUCTION_BLOCK_EXECUTION_IN_PROGRESS');
    releaseAttempt(); await firstAssertion;
    const failedSecond = readBlockFile(fixture.newFile);
    assert.equal(failedSecond.runtimeState.releaseAttempts, 2);
    const thirdFile = path.join(path.dirname(fixture.newFile), 'third.json');
    const thirdOptions = { ...fixture.options, retryFrom: fixture.newFile, blockFile: thirdFile };
    const thirdRuntime = { ...dryRuntime(),
        async facts() { return facts({ ...financeFacts(), head: '4'.repeat(40) }); },
        async retryFacts() { return { remoteSha: RELEASE_SHA, descendsFromPrior: true,
            ciRun: { ...fixture.failedCi, headSha: RELEASE_SHA } }; },
        async execute() { throw Object.assign(new Error('CI failed again'), { code: 'PRODUCTION_BLOCK_COMMAND_FAILED' }); }
    };
    await prepareAction(thirdOptions, thirdRuntime);
    const third = readBlockFile(thirdFile);
    assert.equal(third.runtimeState.releaseAttempts, 2);
    assert.equal(third.validUntil, fixture.previous.validUntil);
    await assert.rejects(executeAction({ blockFile: thirdFile, confirmation: confirmationValue(third) }, thirdRuntime),
        error => error.code === 'PRODUCTION_BLOCK_COMMAND_FAILED');
    assert.equal(readBlockFile(thirdFile).runtimeState.releaseAttempts, 3);
    await assert.rejects(executeAction({ blockFile: thirdFile, confirmation: confirmationValue(third) }, thirdRuntime),
        error => error.code === 'PRODUCTION_BLOCK_ATTEMPT_BUDGET_EXHAUSTED');
    await assert.rejects(prepareAction({ ...thirdOptions, retryFrom: thirdFile,
        blockFile: path.join(path.dirname(thirdFile), 'fourth.json') }, {
        ...thirdRuntime, async facts() { return facts({ ...financeFacts(), head: '5'.repeat(40) }); }
    }), error => error.code === 'PRODUCTION_BLOCK_RETRY_STATE_INVALID');
});

test('release stage revalidates expiry after tests and CI without executing an expired push or deploy', t => {
    const value = manifest({ protectedWorkflow: 'finance-manual-qa' }, financeFacts());
    const file = blockFile(t, value);
    const calls = [];
    const run = (command, args) => { calls.push([command, args]); return 'executed'; };
    const validTime = new Date(Date.parse(value.validUntil) - 1);
    const expiredTime = new Date(Date.parse(value.validUntil) + 1);
    assert.equal(runAuthorizedReleaseStage(value, file, 'git', ['push'], {},
        { now: validTime, commandResult: run }), 'executed');
    assert.throws(() => runAuthorizedReleaseStage(value, file, 'npm', ['run', 'release:railway-up'], {},
        { now: expiredTime, commandResult: run }), error => error.code === 'PRODUCTION_BLOCK_EXPIRED');
    assert.throws(() => runAuthorizedReleaseStage(value, file, 'git', ['push'], {},
        { now: expiredTime, commandResult: run }), error => error.code === 'PRODUCTION_BLOCK_EXPIRED');
    assert.deepEqual(calls, [['git', ['push']]], 'no expired protected stage may invoke a subprocess');
});

const COSTING_FIXTURE_PATH = 'tests/integration/costing-management-postgres.test.js';

function financeRenewalFixture(t, overrides = {}) {
    const previous = overrides.previous || manifest({ protectedWorkflow: 'finance-manual-qa',
        now: new Date(Date.now() - 8 * 60 * 60_000), validityMinutes: 360 }, financeFacts());
    previous.runtimeState = { releaseAttempts: 3, lastFailureCode: 'PRODUCTION_BLOCK_COMMAND_FAILED',
        lastAttemptAt: previous.createdAt, ...overrides.runtimeState };
    const previousFile = blockFile(t, previous);
    const newFile = path.join(path.dirname(previousFile), 'renewal.json');
    const nextFacts = facts({ ...financeFacts(), head: RELEASE_SHA,
        changedPaths: [...financeFacts().changedPaths, COSTING_FIXTURE_PATH], ...overrides.facts });
    const failedCi = { ...successfulHrPayrollCi(), headSha: previous.initialHeadSha,
        conclusion: 'failure', jobs: [{ name: 'HR and payroll PostgreSQL integration', status: 'completed', conclusion: 'failure' }] };
    const options = { blockFile: newFile, renewalFrom: previousFile, renewalCiRun: '37699444465',
        renewalBlock: 'FIN-MONEY-03-RELEASE', renewalApprovedAt: new Date(Date.now() - 60_000).toISOString(),
        protectedWorkflow: 'finance-manual-qa', releaseLabel: previous.releaseLabel,
        validityMinutes: 360, maxReleaseAttempts: 1, ...overrides.options };
    const runtime = { ...dryRuntime(),
        async facts() { return nextFacts; },
        async retryFacts(received, candidate, runId) {
            assert.equal(received.manifestHash, previous.manifestHash);
            assert.equal(candidate.head, nextFacts.head);
            assert.equal(runId, '37699444465');
            return { remoteSha: previous.initialHeadSha, descendsFromPrior: true, ciRun: failedCi, ...overrides.evidence };
        }
    };
    return { previous, previousFile, newFile, nextFacts, failedCi, options, runtime };
}

test('finance renewal parsing requires all separate approval fields and cannot mix with retry', () => {
    const complete = ['--renewal-from', '/tmp/prior.json', '--renewal-ci-run', '37699444465',
        '--renewal-block', 'FIN-MONEY-03-RELEASE', '--renewal-approved-at', '2026-10-08T08:49:00.000Z'];
    const parsed = parseOptions(['prepare', '--', ...complete, '--max-release-attempts', '1']);
    assert.equal(parsed.renewalFrom, path.resolve('/tmp/prior.json'));
    assert.equal(parsed.renewalBlock, 'FIN-MONEY-03-RELEASE');
    assert.equal(parsed.maxReleaseAttempts, 1);
    for (let index = 0; index < complete.length; index += 2) {
        assert.throws(() => parseOptions(['prepare', ...complete.slice(0, index), ...complete.slice(index + 2)]),
            error => error.code === 'PRODUCTION_BLOCK_RENEWAL_BINDING_INVALID');
    }
    for (const args of [
        ['execute', '--block-file', '/tmp/current.json', ...complete],
        ['prepare', ...complete, '--retry-from', '/tmp/old.json', '--retry-ci-run', '1']
    ]) assert.throws(() => parseOptions(args), error => error.code === 'PRODUCTION_BLOCK_RENEWAL_BINDING_INVALID');
});

test('finance renewal preserves exhausted history and binds one separately approved attempt to its approval clock', async t => {
    const fixture = financeRenewalFixture(t);
    const original = structuredClone(fixture.previous);
    const prepared = await prepareAction(fixture.options, fixture.runtime);
    const next = readBlockFile(fixture.newFile);
    assert.equal(next.maxReleaseAttempts, 1);
    assert.equal(next.runtimeState.releaseAttempts, 0);
    assert.equal(next.validUntil, new Date(Date.parse(fixture.options.renewalApprovedAt) + 6 * 60 * 60_000).toISOString());
    assert.deepEqual(next.renewalFrom, { blockFile: fixture.previousFile, blockId: original.blockId,
        manifestHash: original.manifestHash, headSha: original.initialHeadSha, ciRunId: '37699444465', attemptsUsed: 3,
        humanBlockId: 'FIN-MONEY-03-RELEASE', approvedAt: fixture.options.renewalApprovedAt });
    assert.match(prepared.warning, /FIN-MONEY-03-RELEASE.*одна нова спроба/);
    const old = readBlockFile(fixture.previousFile, { requireUnexpired: false });
    assert.equal(old.runtimeState.releaseAttempts, 3);
    assert.equal(old.validUntil, original.validUntil);
    assert.equal(old.manifestHash, original.manifestHash);
    assert.deepEqual(old.runtimeState.supersededBy,
        { blockId: next.blockId, manifestHash: next.manifestHash, blockFile: fixture.newFile });
    assert.throws(() => readBlockFile(fixture.previousFile), error => error.code === 'PRODUCTION_BLOCK_EXPIRED');
    await assert.doesNotReject(executeAction({ blockFile: fixture.newFile, confirmation: prepared.confirmation, dryRun: true }, fixture.runtime));
    await assert.rejects(executeAction({ blockFile: fixture.newFile, confirmation: confirmationValue(original), dryRun: true }, fixture.runtime),
        error => error.code === 'PRODUCTION_BLOCK_CONFIRMATION_INVALID');
    const live = { commitSha: LIVE_SHA, sourceBranch: next.allowedBranch };
    assert.doesNotThrow(() => assertPreparedProductionBase(next, live, HEAD_SHA));
    assert.doesNotThrow(() => assertPreparedProductionBase(next, live, RELEASE_SHA));
    for (const remote of [LIVE_SHA, '4'.repeat(40)]) assert.throws(() => assertPreparedProductionBase(next, live, remote),
        error => error.code === 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    assert.throws(() => assertPreparedProductionBase(next, { ...live, commitSha: '4'.repeat(40) }, HEAD_SHA),
        error => error.code === 'PRODUCTION_BLOCK_LIVE_BASE_DRIFT');
});

test('finance renewal can read all three expired retry manifests as evidence without reviving them', async t => {
    const fixture = financeRenewalFixture(t);
    const directory = path.dirname(fixture.previousFile);
    const historical = [];
    const historicalExpiry = new Date(Date.now() - 5 * 60 * 60_000).toISOString();
    for (let index = 0; index < 3; index += 1) {
        const value = manifest({ protectedWorkflow: 'finance-manual-qa', now: new Date(Date.now() - (10 - index) * 60 * 60_000),
            validityMinutes: 360 }, { ...financeFacts(), head: String(index + 2).repeat(40) });
        value.validUntil = historicalExpiry;
        value.runtimeState = { releaseAttempts: index + 1, lastFailureCode: 'PRODUCTION_BLOCK_COMMAND_FAILED' };
        const file = index === 2 ? fixture.previousFile : path.join(directory, `history-${index}.json`);
        if (index > 0) {
            const prior = historical[index - 1];
            value.retryFrom = { attemptsUsed: index, blockFile: prior.file, blockId: prior.value.blockId,
                ciRunId: String(100 + index), headSha: prior.value.initialHeadSha, manifestHash: prior.value.manifestHash };
        }
        value.manifestHash = manifestHash(value);
        historical.push({ file, value });
    }
    for (let index = 0; index < historical.length; index += 1) {
        const current = historical[index], successor = historical[index + 1];
        if (successor) current.value.runtimeState.supersededBy = { blockId: successor.value.blockId,
            manifestHash: successor.value.manifestHash, blockFile: successor.file };
        writeBlockFile(current.file, current.value);
    }
    const predecessor = historical[2].value;
    const runtime = { ...fixture.runtime,
        async facts() { return { ...fixture.nextFacts, head: '5'.repeat(40) }; },
        async retryFacts() { return { remoteSha: predecessor.initialHeadSha, descendsFromPrior: true,
            ciRun: { ...fixture.failedCi, headSha: predecessor.initialHeadSha } }; }
    };
    await prepareAction(fixture.options, runtime);
    assert.equal(readBlockFile(fixture.newFile).renewalFrom.attemptsUsed, 3);
    for (const item of historical) {
        assert.throws(() => readBlockFile(item.file), error => error.code === 'PRODUCTION_BLOCK_EXPIRED');
        assert.equal(readBlockFile(item.file, { requireUnexpired: false }).runtimeState.releaseAttempts, item.value.runtimeState.releaseAttempts);
    }
});

test('finance renewal refuses expanded scopes, budgets, missing approval, ineligible history and unrelated CI', async t => {
    const failures = [
        [{ runtimeState: { releaseAttempts: 2 } }, 'PRODUCTION_BLOCK_RENEWAL_STATE_INVALID'],
        [{ runtimeState: { lastFailureCode: null } }, 'PRODUCTION_BLOCK_RENEWAL_STATE_INVALID'],
        [{ runtimeState: { releaseSha: HEAD_SHA } }, 'PRODUCTION_BLOCK_RENEWAL_STATE_INVALID'],
        [{ runtimeState: { releaseCompletedAt: new Date().toISOString() } }, 'PRODUCTION_BLOCK_RENEWAL_STATE_INVALID'],
        [{ options: { maxReleaseAttempts: 2 } }, 'PRODUCTION_BLOCK_RENEWAL_STATE_INVALID'],
        [{ options: { renewalBlock: 'some-new-permission' } }, 'PRODUCTION_BLOCK_RENEWAL_BINDING_INVALID'],
        [{ options: { renewalBlock: null } }, 'PRODUCTION_BLOCK_RENEWAL_BINDING_INVALID'],
        [{ options: { renewalApprovedAt: 'invalid' } }, 'PRODUCTION_BLOCK_RENEWAL_VALIDITY_INVALID'],
        [{ options: { renewalApprovedAt: new Date(Date.now() + 60_000).toISOString() } }, 'PRODUCTION_BLOCK_RENEWAL_VALIDITY_INVALID'],
        [{ options: { renewalApprovedAt: new Date(Date.now() - 7 * 60 * 60_000).toISOString() } }, 'PRODUCTION_BLOCK_RENEWAL_VALIDITY_INVALID'],
        [{ options: { releaseLabel: 'changed' } }, 'PRODUCTION_BLOCK_RENEWAL_SCOPE_DRIFT'],
        [{ options: { releaseNotes: [{ title: 'changed', text: 'changed' }] } }, 'PRODUCTION_BLOCK_RENEWAL_SCOPE_DRIFT'],
        [{ options: { qaScope: financeQaScope() } }, 'PRODUCTION_BLOCK_RENEWAL_SCOPE_DRIFT'],
        [{ facts: { releaseVersion: '0.0.3' } }, 'PRODUCTION_BLOCK_RENEWAL_SCOPE_DRIFT'],
        [{ facts: { head: HEAD_SHA } }, 'PRODUCTION_BLOCK_RENEWAL_SHA_INVALID'],
        [{ facts: { changedPaths: financeFacts().changedPaths } }, 'PRODUCTION_BLOCK_RENEWAL_SCOPE_DRIFT'],
        [{ facts: { changedPaths: [...financeFacts().changedPaths, COSTING_FIXTURE_PATH, 'tests/route-smoke.test.js'] } }, 'PRODUCTION_BLOCK_RENEWAL_SCOPE_DRIFT'],
        [{ evidence: { remoteSha: LIVE_SHA } }, 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT'],
        [{ evidence: { descendsFromPrior: false } }, 'PRODUCTION_BLOCK_RENEWAL_SHA_INVALID']
    ];
    for (const [override, code] of failures) {
        const fixture = financeRenewalFixture(t, override);
        await assert.rejects(prepareAction(fixture.options, fixture.runtime), error => error.code === code);
        assert.equal(fs.existsSync(fixture.newFile), false);
        assert.equal(readBlockFile(fixture.previousFile, { requireUnexpired: false }).runtimeState.supersededBy, undefined);
    }
    for (const override of [{ headSha: RELEASE_SHA }, { headBranch: 'foreign' }, { workflowName: 'Other' }, { event: 'pull_request' },
        { conclusion: 'success' }, { conclusion: 'cancelled' }, { status: 'in_progress' }, { jobs: [] }]) {
        const fixture = financeRenewalFixture(t);
        fixture.runtime.retryFacts = async () => ({ remoteSha: HEAD_SHA, descendsFromPrior: true, ciRun: { ...fixture.failedCi, ...override } });
        await assert.rejects(prepareAction(fixture.options, fixture.runtime), error => error.code === 'PRODUCTION_BLOCK_RETRY_CI_INVALID');
    }
    for (const extra of ['services/costingManagement.js', 'routes/costing.js', 'tests/integration/costing-unreviewed.test.js']) {
        assert.throws(() => manifest({ protectedWorkflow: 'finance-manual-qa' }, {
            ...financeFacts(), changedPaths: [...financeFacts().changedPaths, COSTING_FIXTURE_PATH, extra]
        }), error => error.code === 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID');
    }
});

test('finance renewal rejects copied manifests, predecessor tampering and modified approval binding', async t => {
    const fixture = financeRenewalFixture(t);
    await prepareAction(fixture.options, fixture.runtime);
    const next = readBlockFile(fixture.newFile);
    const copy = path.join(path.dirname(fixture.newFile), 'copy.json');
    writeBlockFile(copy, next);
    assert.throws(() => readBlockFile(copy), error => error.code === 'PRODUCTION_BLOCK_RENEWAL_SUPERSEDED');
    for (const mutate of [
        value => { value.renewalFrom.headSha = '4'.repeat(40); },
        value => { value.renewalFrom.manifestHash = 'a'.repeat(64); },
        value => { value.renewalFrom.attemptsUsed = 0; },
        value => { value.renewalFrom.humanBlockId = 'other'; },
        value => { value.renewalFrom.command = 'arbitrary'; },
        value => { value.renewalFrom.approvedAt = new Date(Date.now() + 60_000).toISOString(); },
        value => { value.validUntil = new Date(Date.parse(value.validUntil) + 1_000).toISOString(); },
        value => { value.runtimeState.releaseAttempts = -1; },
        value => { value.maxReleaseAttempts = 2; }
    ]) {
        const changed = structuredClone(next); mutate(changed); changed.manifestHash = manifestHash(changed);
        writeBlockFile(fixture.newFile, changed);
        assert.throws(() => readBlockFile(fixture.newFile), error => error.code.startsWith('PRODUCTION_BLOCK_RENEWAL_'));
    }
    writeBlockFile(fixture.newFile, next);
    const previous = readBlockFile(fixture.previousFile, { requireUnexpired: false });
    previous.runtimeState.releaseAttempts = 2; writeBlockFile(fixture.previousFile, previous);
    assert.throws(() => readBlockFile(fixture.newFile), error => error.code === 'PRODUCTION_BLOCK_RENEWAL_STATE_INVALID');
});

test('finance renewal has one successor, one attempt and no recursive renewal or original retry', async t => {
    const fixture = financeRenewalFixture(t);
    let releasePreparation, signalStarted;
    const started = new Promise(resolve => { signalStarted = resolve; });
    const hold = new Promise(resolve => { releasePreparation = resolve; });
    const originalRead = fixture.runtime.retryFacts;
    fixture.runtime.retryFacts = async (...args) => { signalStarted(); await hold; return originalRead(...args); };
    const prepare = prepareAction(fixture.options, fixture.runtime);
    await started;
    await assert.rejects(prepareAction({ ...fixture.options, blockFile: path.join(path.dirname(fixture.newFile), 'competing.json') }, fixture.runtime),
        error => error.code === 'PRODUCTION_BLOCK_EXECUTION_IN_PROGRESS');
    releasePreparation(); await prepare;
    await assert.rejects(prepareAction({ ...fixture.options, blockFile: path.join(path.dirname(fixture.newFile), 'fork.json') }, fixture.runtime),
        error => error.code === 'PRODUCTION_BLOCK_RENEWAL_SUPERSEDED');
    const value = readBlockFile(fixture.newFile);
    const execute = { blockFile: fixture.newFile, confirmation: confirmationValue(value) };
    let executions = 0;
    const failing = { ...fixture.runtime, async execute() {
        executions += 1; throw Object.assign(new Error('required CI failed'), { code: 'PRODUCTION_BLOCK_COMMAND_FAILED' });
    } };
    await assert.rejects(executeAction(execute, failing), error => error.code === 'PRODUCTION_BLOCK_COMMAND_FAILED');
    await assert.rejects(executeAction(execute, failing), error => error.code === 'PRODUCTION_BLOCK_ATTEMPT_BUDGET_EXHAUSTED');
    assert.equal(executions, 1);
    assert.equal(readBlockFile(fixture.newFile).runtimeState.releaseAttempts, 1);
    const another = path.join(path.dirname(fixture.newFile), 'another.json');
    await assert.rejects(prepareAction({ ...fixture.options, blockFile: another, renewalFrom: fixture.newFile }, fixture.runtime),
        error => ['PRODUCTION_BLOCK_RENEWAL_SCOPE_DRIFT', 'PRODUCTION_BLOCK_RENEWAL_STATE_INVALID'].includes(error.code));
    const retryOptions = { ...fixture.options, blockFile: another, renewalFrom: null, retryFrom: fixture.newFile, retryCiRun: '37699444465' };
    await assert.rejects(prepareAction(retryOptions, fixture.runtime), error => error.code === 'PRODUCTION_BLOCK_RENEWAL_STATE_INVALID');
});

test('finance renewal rechecks exact candidate, predecessor and new expiry immediately before protected stages', async t => {
    const fixture = financeRenewalFixture(t);
    await prepareAction(fixture.options, fixture.runtime);
    const value = readBlockFile(fixture.newFile);
    const options = { blockFile: fixture.newFile, confirmation: confirmationValue(value), dryRun: true };
    for (const override of [{ head: '4'.repeat(40) }, { descendsFromRenewal: false }]) {
        await assert.rejects(executeAction(options, { ...fixture.runtime, async drift(current) {
            return { ...(await dryRuntime().drift(current)), ...override };
        } }), error => ['PRODUCTION_BLOCK_SHA_DRIFT', 'PRODUCTION_BLOCK_RENEWAL_SHA_INVALID'].includes(error.code));
    }
    const calls = [], commandResult = (command, args) => { calls.push([command, args]); };
    const validTime = new Date(Date.parse(value.validUntil) - 1);
    runAuthorizedReleaseStage(value, fixture.newFile, 'git', ['push'], {}, { now: validTime, commandResult });
    for (const [command, args] of [['git', ['push']], ['npm', ['run', 'release:railway-up']]]) {
        assert.throws(() => runAuthorizedReleaseStage(value, fixture.newFile, command, args, {}, {
            now: new Date(Date.parse(value.validUntil) + 1), commandResult
        }), error => error.code === 'PRODUCTION_BLOCK_EXPIRED');
    }
    const prior = readBlockFile(fixture.previousFile, { requireUnexpired: false });
    prior.runtimeState.releaseAttempts = 2; writeBlockFile(fixture.previousFile, prior);
    assert.throws(() => runAuthorizedReleaseStage(value, fixture.newFile, 'npm', ['run', 'release:railway-up'], {}, { now: validTime, commandResult }),
        error => error.code === 'PRODUCTION_BLOCK_RENEWAL_STATE_INVALID');
    assert.equal(calls.length, 1, 'expired or altered renewal cannot start another protected subprocess');
});

test('changelog publication retry uses saved deployment state and preserves release attempts', async t => {
    const value = manifest();
    const file = blockFile(t, value);
    let calls = 0;
    const runtime = {
        async publishNotes(block) {
            calls += 1;
            assert.equal(block.runtimeState.releaseSha, RELEASE_SHA);
            return { version: '0.83.85', sha: RELEASE_SHA };
        }
    };
    const options = { action: 'publish-notes', blockFile: file, confirmation: confirmationValue(value) };
    await assert.rejects(execute(options, runtime), { code: 'PRODUCTION_BLOCK_RELEASE_SHA_MISSING' });
    Object.assign(value.runtimeState, { releaseSha: RELEASE_SHA, releaseCompletedAt: new Date().toISOString(), releaseAttempts: 1 });
    writeBlockFile(file, value);
    await assert.rejects(execute({ ...options, confirmation: 'wrong' }, runtime), { code: 'PRODUCTION_BLOCK_CONFIRMATION_INVALID' });
    assert.equal((await execute({ ...options, dryRun: true }, runtime)).dryRun, true);
    assert.equal(calls, 0);
    assert.equal((await execute(options, runtime)).result.status, 'published');
    assert.equal(calls, 1);
    assert.equal(readBlockFile(file).runtimeState.releaseAttempts, 1);
});

test('minor release signs exactly 0.83.120 to 0.84.0 and keeps ordinary release gates', () => {
    const value = manifest({ releaseBump: 'minor' }, { releaseVersion: '0.83.120', live: { commitSha: LIVE_SHA, version: '0.83.120' } });
    assert.deepEqual(value.versionBump, { type: 'minor', from: '0.83.120', to: '0.84.0' });
    assert.equal(validateManifest(value).versionBump.to, '0.84.0');
    const plan = releaseCommandPlan(value).join('\n');
    assert.match(plan, /version:bump -- minor/);
    assert.match(plan, /target 0\.84\.0/);
    assert.match(plan, /exact-sha-runtime-artifact-run/);
    assert.match(plan, /release:railway-up/);
    assert.equal(parseOptions(['prepare', '--release-bump', 'minor']).releaseBump, 'minor');
});

test('minor release changes are hash-bound and cannot widen the target even after rehashing', () => {
    const value = manifest({ releaseBump: 'minor' }, { releaseVersion: '0.83.120', live: { commitSha: LIVE_SHA, version: '0.83.120' } });
    value.versionBump.to = '0.85.0';
    assert.throws(() => validateManifest(value), { code: 'PRODUCTION_BLOCK_HASH_MISMATCH' });
    value.manifestHash = manifestHash(value);
    assert.throws(() => validateManifest(value), { code: 'PRODUCTION_BLOCK_VERSION_BUMP_INVALID' });
});

test('minor release rejects malformed versions, pre-bumped candidates and unsupported bump modes', () => {
    const live = { commitSha: LIVE_SHA, version: '0.83.120' };
    for (const releaseVersion of ['0.83.121', '0.83.120-beta', '00.83.120', '0.83', 'x']) {
        assert.throws(() => manifest({ releaseBump: 'minor' }, { releaseVersion, live }), { code: 'PRODUCTION_BLOCK_VERSION_BUMP_INVALID' });
    }
    assert.throws(() => manifest({ releaseBump: 'major' }), { code: 'PRODUCTION_BLOCK_VERSION_BUMP_INVALID' });
});

test('legacy patch manifests and plans retain their existing behavior', () => {
    const value = manifest();
    assert.equal(value.versionBump, undefined);
    assert.equal(validateManifest(value).versionBump, undefined);
    assert.match(releaseCommandPlan(value).join('\n'), /version:bump -- patch/);
    assert.equal(parseOptions(['prepare']).releaseBump, 'patch');
});

test('minor transition cannot carry arbitrary fields or override protected workflows', () => {
    const value = manifest({ releaseBump: 'minor' }, { releaseVersion: '0.83.120', live: { commitSha: LIVE_SHA, version: '0.83.120' } });
    value.versionBump.command = 'arbitrary';
    value.manifestHash = manifestHash(value);
    assert.throws(() => validateManifest(value), { code: 'PRODUCTION_BLOCK_VERSION_BUMP_INVALID' });
    assert.throws(() => manifest({ releaseBump: 'minor', protectedWorkflow: 'sys-mb-auth-cutover' },
        { releaseVersion: '0.83.120', live: { commitSha: LIVE_SHA, version: '0.83.120' }, changedPaths: ['middleware/auth.js'] }),
    { code: 'PRODUCTION_BLOCK_VERSION_BUMP_INVALID' });
});

function crashedControllerFixture(t, phase) {
    const f = releaseResumeFixture(t, phase || 'awaiting-ci');
    const state = f.value.runtimeState;
    const planned = phase !== null;
    if (planned) {
        state.deployment.attempt = 1;
        if (['upload-starting', 'proof-pending'].includes(phase)) state.deployment.upload = { captured: true };
    } else {
        delete state.deployment;
        f.evidence.remote = LIVE_SHA;
        f.runtime.drift = dryRuntime().drift;
    }
    state.attemptHistory = [{ attempt: 1, phase: phase || 'preparing',
        ...(planned && { releaseSha: RELEASE_SHA, artifactBase: LIVE_SHA }) }];
    writeBlockFile(f.file, f.value);
    const owner = { version: 1, host: 'a'.repeat(64), pid: 12345, started: '638030080000000000',
        token: '55eb3474-2fc7-41ff-ac89-51fd2751de32' };
    const lock = f.file + '.executing';
    fs.writeFileSync(lock, JSON.stringify(owner));
    f.runtime.recoveryIdentity = { hostIdentity: () => owner.host, processStart: () => null };
    f.runtime.recoveryFacts = async () => ({
        live: f.evidence.live, remoteSha: f.evidence.remote, railwaySettled: true, ci: [{ status: 'queued' }]
    });
    const recover = overrides => execute({ ...f.request, action: 'recover-execution', ...overrides }, f.runtime);
    return { ...f, owner, lock, recover };
}

test('crash before a push preserves the attempt and never pushes or uploads', async t => {
    const f = crashedControllerFixture(t, null);
    const before = fs.readFileSync(f.file);
    assert.equal((await f.recover({ dryRun: true })).mode, 'abandon-before-push');
    assert.deepEqual(fs.readFileSync(f.file), before);
    assert.equal(fs.existsSync(f.lock), true);
    assert.equal((await f.recover()).mode, 'abandon-before-push');
    assert.equal(fs.existsSync(f.lock), false);
    const state = readBlockFile(f.file).runtimeState;
    assert.equal(state.releaseAttempts, 1);
    assert.deepEqual(state.attemptHistory, [{ attempt: 1, phase: 'abandoned-before-push' }]);
    assert.deepEqual(f.calls, []);
});

test('crash after production push restores awaiting-ci and resumes the same attempt', async t => {
    const f = crashedControllerFixture(t, 'push-starting');
    assert.equal((await f.recover()).mode, 'awaiting-ci');
    const state = readBlockFile(f.file).runtimeState;
    assert.equal(state.releaseAttempts, 1);
    assert.equal(state.deployment.phase, 'awaiting-ci');
    assert.deepEqual(f.calls, []);
    const result = await execute(f.request, f.runtime);
    assert.equal(result.mode, 'upload');
    assert.equal(result.attempt, 1);
    assert.equal(f.calls.filter(operation => operation === 'upload').length, 1);
});

test('stale execution with exact live SHA uses proof only, with an exhausted budget', async t => {
    const f = crashedControllerFixture(t, 'upload-starting');
    f.evidence.live.commitSha = RELEASE_SHA;
    // The fixture's existing final attempt is already charged.
    f.value.maxReleaseAttempts = 1;
    f.value.manifestHash = manifestHash(f.value);
    f.request.confirmation = confirmationValue(f.value);
    writeBlockFile(f.file, f.value);
    f.runtime.completeEvidence = () => ({ status: 'archive-unavailable' });
    assert.equal((await f.recover({ dryRun: true })).mode, 'proof');
    assert.deepEqual(f.calls, ['ci.yml', 'runtime-artifact.yml']);
    const result = await f.recover();
    assert.equal(result.evidence.status, 'archive-unavailable');
    assert.equal(result.attempt, 1);
    assert.equal(readBlockFile(f.file).runtimeState.deployment.phase, 'complete');
    assert.equal(fs.existsSync(f.lock), false);
    assert.deepEqual(f.calls, ['ci.yml', 'runtime-artifact.yml', 'ci.yml', 'runtime-artifact.yml', 'proof']);
});

test('ambiguous, drifted, expired and nonlocal stale states keep the lock and upload nothing', async t => {
    const scenarios = [
        ['upload', 'upload-starting', () => {}, 'PRODUCTION_BLOCK_UPLOAD_UNCERTAIN'],
        ['unseen push', 'push-starting', f => { f.evidence.remote = LIVE_SHA; }, 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT'],
        ['production drift', 'awaiting-ci', f => { f.evidence.remote = 'a'.repeat(40); }, 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT'],
        ['active deploy', 'awaiting-ci', f => {
            const facts = f.runtime.recoveryFacts;
            f.runtime.recoveryFacts = async () => ({ ...await facts(), railwaySettled: false });
        }, 'PRODUCTION_BLOCK_UPLOAD_UNCERTAIN'],
        ['live owner', 'awaiting-ci', f => { f.runtime.recoveryIdentity.processStart = () => f.owner.started; },
            'PRODUCTION_BLOCK_EXECUTION_IN_PROGRESS'],
        ['legacy lock', 'awaiting-ci', f => fs.writeFileSync(f.lock, ''), 'PRODUCTION_BLOCK_LOCK_MANUAL_REVIEW'],
        ['other host', 'awaiting-ci', f => { f.runtime.recoveryIdentity.hostIdentity = () => 'b'.repeat(64); },
            'PRODUCTION_BLOCK_LOCK_MANUAL_REVIEW'],
        ['expiry', 'awaiting-ci', f => {
            const expired = manifest({ now: new Date(Date.now() - 8 * 60 * 60 * 1000) });
            expired.runtimeState = f.value.runtimeState;
            writeBlockFile(f.file, expired);
            f.request.confirmation = confirmationValue(expired);
        }, 'PRODUCTION_BLOCK_EXPIRED']
    ];
    for (const [label, phase, setup, code] of scenarios) {
        await t.test(label, async st => {
            const f = crashedControllerFixture(st, phase);
            setup(f);
            const before = fs.readFileSync(f.file);
            const lock = fs.readFileSync(f.lock);
            await assert.rejects(f.recover(), { code });
            assert.deepEqual(fs.readFileSync(f.file), before);
            assert.deepEqual(fs.readFileSync(f.lock), lock);
            assert.deepEqual(f.calls, []);
        });
    }
});

test('PID reuse is distinguished and concurrent recoveries cannot both own the stale lock', async t => {
    const f = crashedControllerFixture(t, 'push-starting');
    f.runtime.recoveryIdentity.processStart = () => '638030080000500000';
    let start, resume;
    const started = new Promise(resolve => { start = resolve; });
    const pending = new Promise(resolve => { resume = resolve; });
    const facts = f.runtime.recoveryFacts;
    f.runtime.recoveryFacts = async () => {
        start();
        await pending;
        return facts();
    };
    const recovery = f.recover();
    await started;
    try {
        await assert.rejects(f.recover(), { code: 'PRODUCTION_BLOCK_EXECUTION_IN_PROGRESS' });
        await assert.rejects(execute(f.request, f.runtime), { code: 'PRODUCTION_BLOCK_EXECUTION_IN_PROGRESS' });
    } finally {
        resume();
    }
    assert.equal((await recovery).mode, 'awaiting-ci');
    assert.deepEqual(f.calls, []);
});


test('password rules release permits only its exact protected source inventory', () => {
    const { PASSWORD_RULES_PATHS, validateProtectedWorkflow, redChangedPaths } = require('../scripts/production-block-policy');
    const scope = [...PASSWORD_RULES_PATHS];
    assert.deepEqual(redChangedPaths(scope), ['routes/auth.js']);
    assert.equal(validateProtectedWorkflow('password-rules-release', scope, redChangedPaths(scope)).enabled, true);
    assert.throws(() => validateProtectedWorkflow('none', scope, redChangedPaths(scope)), { code: 'PRODUCTION_BLOCK_RED_PATHS' });
    for (const drift of [scope.slice(1), [...scope, 'routes/payroll.js'], [...scope, 'db/migrations/999_drift.sql']]) {
        assert.throws(() => validateProtectedWorkflow('password-rules-release', drift, redChangedPaths(drift)),
            { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    }
});

test('kleshnya tables drop binds its exact base, inventory and reviewed cleanup SQL', () => {
    const { KLESHNYA_TABLES_DROP, validateProtectedWorkflow, redChangedPaths } = require('../scripts/production-block-policy');
    const file = KLESHNYA_TABLES_DROP.migrationFile;
    const sql = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const scope = [...KLESHNYA_TABLES_DROP.paths];
    assert.deepEqual(redChangedPaths(scope), []);
    assert.deepEqual(validateProtectedWorkflow('kleshnya-tables-drop', scope, []).protectedChangedPaths, []);
    for (const drift of [scope.filter(item => item !== 'services/scheduler.js'), [...scope, 'routes/auth.js'],
        [...scope, 'js/booking.js'], [...scope, 'db/migrations/999_drift.sql']]) {
        assert.throws(() => validateProtectedWorkflow('kleshnya-tables-drop', drift, redChangedPaths(drift)),
            { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    }
    const exact = {
        live: { commitSha: KLESHNYA_TABLES_DROP.baseSha, version: KLESHNYA_TABLES_DROP.baseVersion,
            sourceBranch: 'codex/eventgenix-production', deploymentMetadata: { complete: true } },
        remoteSha: KLESHNYA_TABLES_DROP.baseSha,
        releaseVersion: KLESHNYA_TABLES_DROP.baseVersion,
        changedPaths: scope,
        migrations: [{ file, sql }]
    };
    const options = { protectedWorkflow: 'kleshnya-tables-drop', maxReleaseAttempts: 3 };
    const value = manifest(options, exact);
    assert.doesNotThrow(() => validateManifest(value));
    assert.equal(value.allowedProtectedWorkflow.kind, 'kleshnya-tables-drop');
    assert.deepEqual(value.allowedMigrationFiles, [file]);
    assert.equal(value.migrationClassifications[0].kind, 'cleanup');
    assert.equal(value.migrationClassifications[0].red, true);
    assert.throws(() => manifest({}, exact));
    for (const [opts, drift] of [
        [{ ...options, maxReleaseAttempts: 4 }, {}],
        [options, { remoteSha: HEAD_SHA }],
        [options, { live: { ...exact.live, version: '0.85.98' } }],
        [options, { live: { ...exact.live, commitSha: LIVE_SHA } }],
        [options, { releaseVersion: '0.86.0' }],
        [options, { migrations: [{ file, sql: sql + '\nDROP TABLE IF EXISTS users;' }] }],
        [options, { migrations: [{ file, sql }, { file: 'db/migrations/462_unknown.sql', sql: 'CREATE TABLE x (id int);' }] }],
        [{ ...options, qaScope: { enabled: true, kind: 'canary', date: '2026-12-12', fixtureLimit: 1, ttlMinutes: 10, animators: '1' } }, {}]
    ]) {
        assert.throws(() => manifest(opts, { ...exact, ...drift }));
    }
});

test('audit 2b release binds its exact base, inventory, one attempt and no migrations', () => {
    const { AUDIT_RED_2B, validateProtectedWorkflow, redChangedPaths } = require('../scripts/production-block-policy');
    const scope = [...AUDIT_RED_2B.paths];
    assert.deepEqual(redChangedPaths(scope), ['config/timelineProtectedSurface.js', 'routes/auth.js']);
    assert.deepEqual(validateProtectedWorkflow('audit-red-2b', scope, redChangedPaths(scope)).protectedChangedPaths,
        ['config/timelineProtectedSurface.js', 'routes/auth.js']);
    assert.throws(() => validateProtectedWorkflow('none', scope, redChangedPaths(scope)), { code: 'PRODUCTION_BLOCK_RED_PATHS' });
    for (const drift of [scope.filter(file => file !== 'routes/auth.js'), [...scope, 'routes/payroll.js'],
        [...scope, 'middleware/auth.js'], [...scope, 'js/booking.js'], [...scope, 'db/migrations/999_drift.sql']]) {
        assert.throws(() => validateProtectedWorkflow('audit-red-2b', drift, redChangedPaths(drift)),
            { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    }
    const exact = {
        live: { commitSha: AUDIT_RED_2B.baseSha, version: AUDIT_RED_2B.baseVersion,
            sourceBranch: 'codex/eventgenix-production', deploymentMetadata: { complete: true } },
        remoteSha: AUDIT_RED_2B.baseSha,
        releaseVersion: AUDIT_RED_2B.baseVersion,
        changedPaths: scope
    };
    const options = { protectedWorkflow: 'audit-red-2b', maxReleaseAttempts: 1 };
    const value = manifest(options, exact);
    assert.doesNotThrow(() => validateManifest(value));
    assert.equal(value.allowedProtectedWorkflow.kind, 'audit-red-2b');
    assert.equal(value.baseLiveSha, AUDIT_RED_2B.baseSha);
    for (const [opts, drift] of [
        [{ ...options, maxReleaseAttempts: 2 }, {}],
        [options, { remoteSha: HEAD_SHA }],
        [options, { live: { ...exact.live, version: '0.0.1' } }],
        [options, { releaseVersion: '9.9.9' }],
        [{ ...options, qaScope: { enabled: true, kind: 'canary', date: '2026-12-11', fixtureLimit: 1, ttlMinutes: 10, animators: '1' } }, {}]
    ]) {
        assert.throws(() => manifest(opts, { ...exact, ...drift }));
    }
});

test('access audit bundle binds its exact base, inventory, three attempts and only migration 468', () => {
    const { ACCESS_AUDIT_BUNDLE, validateProtectedWorkflow, redChangedPaths } = require('../scripts/production-block-policy');
    const scope = [...ACCESS_AUDIT_BUNDLE.paths];
    const red = ['middleware/auth.js', 'routes/auth.js', 'routes/finance.js', 'routes/payroll.js'];
    assert.deepEqual([...ACCESS_AUDIT_BUNDLE.redPaths], red);
    assert.deepEqual(redChangedPaths(scope), red);
    for (const file of ['scripts/production-block-policy.js', 'scripts/production-block-controller.js',
        'tests/production-block-controller.test.js']) assert.ok(scope.includes(file), `${file} is in the inventory`);
    const migrationFile = 'db/migrations/468_park_schedule_supervise_right.sql';
    assert.deepEqual(scope.filter(file => file.startsWith('db/migrations/')), [migrationFile]);
    assert.ok(!scope.some(file => file.startsWith('.github/')));
    const reviewedSql = fs.readFileSync(path.join(__dirname, '..', migrationFile), 'utf8');
    assert.deepEqual(validateProtectedWorkflow('access-audit-bundle', scope, redChangedPaths(scope)).protectedChangedPaths, red);
    assert.throws(() => validateProtectedWorkflow('none', scope, redChangedPaths(scope)), { code: 'PRODUCTION_BLOCK_RED_PATHS' });
    for (const drift of [scope.filter(file => file !== 'routes/payroll.js'), scope.filter(file => !red.includes(file)),
        scope.filter(file => file !== 'scripts/production-block-policy.js'),
        [...scope, 'js/booking.js'], [...scope, 'config/timelineProtectedSurface.js'], [...scope, 'db/migrations/999_drift.sql']]) {
        assert.throws(() => validateProtectedWorkflow('access-audit-bundle', drift, redChangedPaths(drift)),
            { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    }
    const exact = {
        live: { commitSha: ACCESS_AUDIT_BUNDLE.baseSha, version: ACCESS_AUDIT_BUNDLE.baseVersion,
            sourceBranch: 'codex/eventgenix-production', deploymentMetadata: { complete: true } },
        remoteSha: ACCESS_AUDIT_BUNDLE.baseSha,
        releaseVersion: ACCESS_AUDIT_BUNDLE.baseVersion,
        changedPaths: scope,
        migrations: [{ file: migrationFile, sql: reviewedSql }]
    };
    const options = { protectedWorkflow: 'access-audit-bundle', maxReleaseAttempts: 3 };
    const value = manifest(options, exact);
    assert.doesNotThrow(() => validateManifest(value));
    assert.equal(value.allowedProtectedWorkflow.kind, 'access-audit-bundle');
    assert.equal(value.baseLiveSha, ACCESS_AUDIT_BUNDLE.baseSha);
    assert.equal(value.maxReleaseAttempts, 3);
    assert.deepEqual(value.allowedMigrationFiles, [migrationFile]);
    assert.equal(value.migrationClassifications[0].sqlHash, ACCESS_AUDIT_BUNDLE.migrations[0].sqlHash);
    assert.equal(value.migrationClassifications[0].red, true);
    assert.throws(() => validateManifest({ ...value, maxReleaseAttempts: 4 }));
    assert.throws(() => validateManifest({ ...value, migrationClassifications: [
        { ...value.migrationClassifications[0], sqlHash: 'f'.repeat(64) }] }));
    // A changed SQL hash or any other migration is refused.
    const otherMigration = 'db/migrations/465_drift.sql';
    for (const migrations of [
        [{ file: migrationFile, sql: reviewedSql.replace('hr.schedule.supervise', 'hr.schedule.manage') }],
        [{ file: migrationFile, sql: reviewedSql }, { file: otherMigration, sql: 'CREATE TABLE IF NOT EXISTS drift (id int);' }],
        []
    ]) {
        assert.throws(() => manifest(options, { ...exact, migrations, changedPaths: [...scope,
            ...migrations.filter(item => item.file === otherMigration).map(item => item.file)] }));
    }
    assert.throws(() => manifest(options, { ...exact,
        migrations: [{ file: migrationFile, sql: reviewedSql }, { file: otherMigration, sql: 'CREATE TABLE IF NOT EXISTS drift (id int);' }] }),
    { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    for (const [opts, drift] of [
        [{ ...options, maxReleaseAttempts: 4 }, {}],
        [{ ...options, maxReleaseAttempts: 1 }, {}],
        [options, { remoteSha: HEAD_SHA }],
        [options, { live: { ...exact.live, commitSha: HEAD_SHA } }],
        [options, { live: { ...exact.live, version: '0.0.1' } }],
        [options, { releaseVersion: '9.9.9' }],
        [options, { changedPaths: [...scope, 'js/booking.js'] }],
        [options, { changedPaths: scope.filter(file => file !== 'routes/auth.js') }],
        [{ ...options, qaScope: { enabled: true, kind: 'canary', date: '2026-12-11', fixtureLimit: 1, ttlMinutes: 10, animators: '1' } }, {}]
    ]) {
        assert.throws(() => manifest(opts, { ...exact, ...drift }));
    }
});

test('access legacy roles binds its exact base, inventory, three attempts and no migration', () => {
    const { ACCESS_LEGACY_ROLES, validateProtectedWorkflow, redChangedPaths } = require('../scripts/production-block-policy');
    const scope = [...ACCESS_LEGACY_ROLES.paths];
    const red = ['middleware/auth.js', 'routes/finance.js'];
    assert.deepEqual([...ACCESS_LEGACY_ROLES.redPaths], red);
    assert.deepEqual(redChangedPaths(scope), red);
    for (const file of ['scripts/production-block-policy.js', 'scripts/production-block-controller.js',
        'tests/production-block-controller.test.js', 'docs/access-legacy-roles-release-notes.json'])
        assert.ok(scope.includes(file), `${file} is in the inventory`);
    assert.ok(!scope.some(file => file.startsWith('db/migrations/')), 'no migration in the inventory');
    assert.ok(!scope.some(file => file.startsWith('.github/')));
    assert.deepEqual(validateProtectedWorkflow('access-legacy-roles', scope, redChangedPaths(scope)).protectedChangedPaths, red);
    assert.throws(() => validateProtectedWorkflow('none', scope, redChangedPaths(scope)), { code: 'PRODUCTION_BLOCK_RED_PATHS' });
    for (const drift of [scope.filter(file => file !== 'routes/finance.js'), scope.filter(file => !red.includes(file)),
        scope.filter(file => file !== 'scripts/production-block-policy.js'),
        [...scope, 'js/booking.js'], [...scope, 'routes/payroll.js'], [...scope, 'config/timelineProtectedSurface.js'],
        [...scope, 'db/migrations/999_drift.sql']]) {
        assert.throws(() => validateProtectedWorkflow('access-legacy-roles', drift, redChangedPaths(drift)),
            { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
    }
    const exact = {
        live: { commitSha: ACCESS_LEGACY_ROLES.baseSha, version: ACCESS_LEGACY_ROLES.baseVersion,
            sourceBranch: 'codex/eventgenix-production', deploymentMetadata: { complete: true } },
        remoteSha: ACCESS_LEGACY_ROLES.baseSha,
        releaseVersion: ACCESS_LEGACY_ROLES.baseVersion,
        changedPaths: scope,
        migrations: []
    };
    const options = { protectedWorkflow: 'access-legacy-roles', maxReleaseAttempts: 3 };
    const value = manifest(options, exact);
    assert.doesNotThrow(() => validateManifest(value));
    assert.equal(value.allowedProtectedWorkflow.kind, 'access-legacy-roles');
    assert.equal(value.baseLiveSha, ACCESS_LEGACY_ROLES.baseSha);
    assert.equal(value.maxReleaseAttempts, 3);
    assert.deepEqual(value.allowedMigrationFiles, []);
    assert.deepEqual(value.migrationClassifications, []);
    assert.throws(() => validateManifest({ ...value, maxReleaseAttempts: 4 }));
    assert.throws(() => validateManifest({ ...value, allowedMigrationFiles: ['db/migrations/999_drift.sql'] }));
    // Any migration is refused, even an additive one.
    const otherMigration = 'db/migrations/999_drift.sql';
    assert.throws(() => manifest(options, { ...exact, changedPaths: [...scope, otherMigration],
        migrations: [{ file: otherMigration, sql: 'CREATE TABLE IF NOT EXISTS drift (id int);' }] }));
    assert.throws(() => manifest(options, { ...exact,
        migrations: [{ file: otherMigration, sql: 'CREATE TABLE IF NOT EXISTS drift (id int);' }] }));
    for (const [opts, drift] of [
        [{ ...options, maxReleaseAttempts: 4 }, {}],
        [{ ...options, maxReleaseAttempts: 1 }, {}],
        [options, { remoteSha: HEAD_SHA }],
        [options, { live: { ...exact.live, commitSha: HEAD_SHA } }],
        [options, { live: { ...exact.live, version: '0.0.1' } }],
        [options, { releaseVersion: '9.9.9' }],
        [options, { changedPaths: [...scope, 'js/booking.js'] }],
        [options, { changedPaths: scope.filter(file => file !== 'middleware/auth.js') }],
        [{ ...options, qaScope: { enabled: true, kind: 'canary', date: '2026-12-16', fixtureLimit: 1, ttlMinutes: 10, animators: '1' } }, {}]
    ]) {
        assert.throws(() => manifest(opts, { ...exact, ...drift }));
    }
});

test('password QA binds one account to a registered operator and automatically retires the exact fixture', async () => {
    const qa = require('../services/passwordAccountQa');
    const run_id = 'pwaq-' + 'a'.repeat(24);
    const username = qa.usernameFor(run_id);
    const run = {
        id: 5, run_id, source: qa.SOURCE, business_context: 'event_genix', operator_user_id: 48,
        required_operator_user_id: 48, test_customer_marker: username, max_entity_count: 1,
        allowed_endpoints: qa.ENDPOINTS, created_at: new Date(0), expires_at: new Date(600_000), state: 'active'
    };
    const token = 'B'.repeat(43);
    const request = {
        get(header) { return { [qa.HEADER]: token, 'x-business-context': 'event_genix' }[header]; },
        user: { id: 48, businessMembershipAccess: { membershipEnabled: true, invalid: false,
            memberships: [{ businessContext: 'event_genix' }], activeMembership: {
                businessContext: 'event_genix', businessId: 1, organizationId: 1, role: 'senior_manager'
            } } }, body: { username, name: username, password: 'x', role: 'animator' }
    };
    const queries = [];
    const fixture = { id: 7, entity_type: qa.TYPE, entity_id: '42', payload: { username }, cleanup_state: 'active' };
    const db = { async query(sql, params) {
        queries.push({ sql, params });
        if (sql.includes('SELECT * FROM trusted_qa_runs') || sql.includes('SELECT r.*')) return { rows: [run], rowCount: 1 };
        if (sql.includes('SELECT 1 FROM trusted_qa_run_entities')) return { rows: [], rowCount: 0 };
        if (sql.includes('SELECT id FROM users')) return { rows: [{ id: 42 }], rowCount: 1 };
        return { rows: [], rowCount: 1 };
    } };
    assert.equal(await qa.lockCreation(db, { get() {} }, 'ordinary.user'), null);
    await assert.rejects(qa.lockCreation(db, { get() {} }, username), { code: 'PASSWORD_QA_SCOPE_MISMATCH' });
    await assert.rejects(qa.lockCreation(db, { ...request, body: { ...request.body, staffId: 9 } }, username),
        { code: 'PASSWORD_QA_SCOPE_MISMATCH' });
    await assert.rejects(qa.lockCreation(db, { ...request, user: { id: 3 } }, username), { code: 'PASSWORD_QA_SCOPE_MISMATCH' });
    assert.deepEqual(await qa.lockCreation(db, request, username), { trusted: true, run });
    assert.equal(await qa.loginAllowed(db, { id: 42, username }), false);
    assert.equal(await qa.loginAllowed(db, { id: 42, username }, token), true);
    assert.equal(await qa.loginAllowed(db, { id: 43, username: 'ordinary.user' }), true);
    const before = queries.length;
    await assert.rejects(qa.cleanup(db, { run, entities: [{ ...fixture, payload: { username: 'ordinary.user' } }] }),
        { code: 'PASSWORD_QA_SCOPE_MISMATCH' });
    assert.equal(queries.length, before);
    assert.equal((await qa.cleanup(db, { run, entities: [fixture] })).state, 'cleaned');
    assert(queries.some(q => q.sql.includes("password_hash='DISABLED_PASSWORD_QA'") && q.params[0] === '42'));
    assert(queries.some(q => q.sql.includes('UPDATE refresh_tokens') && q.params[0] === 42));
    assert(queries.some(q => q.sql.includes('UPDATE trusted_qa_run_entities') && q.params[0] === 7));
    const after = queries.length;
    assert.equal((await qa.cleanup(db, { run: { ...run, state: 'cleaned' }, entities: [{ ...fixture, cleanup_state: 'cleaned' }] })).state, 'cleaned');
    assert.equal(queries.length, after);
});


test('password CI recovery only binds the exact failed receipt browser job and reviewed inventory', () => {
    const {
        PASSWORD_RULES_PATHS, PASSWORD_RULES_CI_RECOVERY, TARGET,
        assertPasswordRulesFailedCi, validateProtectedWorkflow, redChangedPaths
    } = require('../scripts/production-block-policy');
    const failed = {
        databaseId: PASSWORD_RULES_CI_RECOVERY.failedRun, headSha: PASSWORD_RULES_CI_RECOVERY.failedSha,
        workflowName: 'CI', headBranch: TARGET.branch, event: 'push', status: 'completed', conclusion: 'failure',
        jobs: [{ name: 'HR Team browser smoke', conclusion: 'failure',
            steps: [{ name: 'Run HR Team browser smoke', conclusion: 'failure' }] }]
    };
    assert.doesNotThrow(() => assertPasswordRulesFailedCi(failed));
    assert.throws(() => assertPasswordRulesFailedCi({ ...failed, headSha: 'a'.repeat(40) }),
        { code: 'PRODUCTION_BLOCK_CI_INCOMPLETE' });
    assert.throws(() => assertPasswordRulesFailedCi({ ...failed, jobs: [...failed.jobs, { name: 'Other failure', conclusion: 'failure' }] }),
        { code: 'PRODUCTION_BLOCK_CI_INCOMPLETE' });
    const scope = [...PASSWORD_RULES_PATHS, ...PASSWORD_RULES_CI_RECOVERY.paths];
    assert.equal(validateProtectedWorkflow('password-rules-ci-recovery', scope, redChangedPaths(scope)).kind,
        'password-rules-ci-recovery');
    assert.throws(() => validateProtectedWorkflow('password-rules-ci-recovery', PASSWORD_RULES_PATHS, redChangedPaths(PASSWORD_RULES_PATHS)),
        { code: 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_SCOPE_INVALID' });
});
