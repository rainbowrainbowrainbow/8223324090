'use strict';

const childProcess = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { publishReleaseNotes } = require('./publish-release-notes');
const { REPOSITORY } = require('../services/release-changelog');
const { reconcileReleaseHistory } = require('./production-release-history');
const releaseEvidence = require('./production-release-evidence');
const blockLock = require('./production-block-lock');
const { inputs: artifactInputs, requiresBuild: requiresArtifactBuild } = require('./runtime-artifact-inputs');
const { PRE_UPLOAD_FAILURE_EXIT_CODE, resolveCommandExecutable } = require('./railway-release-up');
const frontline = require('./frontline-pilot-first-release');
const {
    ProductionBlockError,
    SANTA_SCHEDULE_MIGRATION,
    ACCESS_AUDIT_BUNDLE,
    MAX_VALIDITY_MS,
    TASK_KPI_CI_BASE,
    SCHEDULE_CI_RECOVERY,
    PASSWORD_RULES_CI_RECOVERY,
    assertPasswordRulesFailedCi,
    PROTECTED_WORKFLOWS,
    BOOKING_PROFILE_08655,
    STAFF_DELETION_CI_HASH,
    PERFORMANCE_CI_WORKFLOW_HASHES,
    PERFORMANCE_CI_FAILED_SHA,
    FREELANCE_RECOVERY_PARENT,
    FREELANCE_RECOVERY_CI_RUN,
    assertFreelanceRecovery,
    PERFORMANCE_CI_FAILED_RUN,
    assertPerformanceCiWorkflowHashes,
    assertPerformanceCiRecovery,
    assertProfileEmployeeAuthBlob,
    MY_DAY_PROFILE_RELEASE,
    TASK_CENTER_CI_BASE,
    PROFILE_EMPLOYEE_FAILED_PREDECESSOR_SHA,
    assertTaskCenterCiPayload,
    taskKpiReleaseFor,
    eventGenixRemediationFor,
    assertEventGenixRemediationFailedCi,
    assertEventGenixRemediationPayload,
    freelanceScheduleReleaseFor,
    assertFreelanceSchedulePayload,
    assertFreelanceScheduleFailedCi,
    assertMyDayProfilePayload,
    isPreparedProtectedRelease,
    migrationSqlHash,
    validateProtectedWorkflow,
    redChangedPaths,
    TARGET,
    buildManifest,
    manifestHash,
    confirmationValue,
    sanitize,
    stableJson,
    validateManifest,
    validateQaScope,
    warningText
} = require('./production-block-policy');

const ROOT = path.resolve(__dirname, '..');
const SHA_PATTERN = /^[a-f0-9]{40}$/;
const TRUSTED_QA_CONTROLLER = path.join(ROOT, 'scripts', 'trusted-qa-timeline-controller.js');
const CERTIFICATE_QA_OPERATOR = path.join(ROOT, 'scripts', 'trusted-qa-certificate-run.js');
const FINANCE_QA_OPERATOR = path.join(ROOT, 'scripts', 'trusted-qa-finance-run.js');

function fail(condition, message, code, details = {}) {
    if (!condition) throw new ProductionBlockError(message, code, details);
}

function cleanText(value, max = 300) {
    return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

function argValue(args, name, fallback = null) {
    const inline = args.find(arg => arg.startsWith(`${name}=`));
    if (inline) return inline.slice(name.length + 1);
    const index = args.indexOf(name);
    return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
}

function argPresent(args, name) {
    return args.includes(name) || args.some(arg => arg === `${name}=true`);
}

function parseQaScope(value) {
    if (!value || value === 'none') return { enabled: false };
    let parsed;
    try { parsed = JSON.parse(value); } catch {
        throw new ProductionBlockError('--qa-scope must be JSON or none', 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
    }
    return sanitize(validateQaScope(parsed));
}

function decodeQaScope(value) {
    const encoded = String(value || '').trim();
    fail(/^[A-Za-z0-9_-]+={0,2}$/.test(encoded),
        '--qa-scope-base64 must be canonical base64url', 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
    const decoded = Buffer.from(encoded, 'base64url').toString('utf8');
    const canonical = Buffer.from(decoded, 'utf8').toString('base64url');
    fail(canonical === encoded.replace(/=+$/, ''),
        '--qa-scope-base64 is malformed', 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
    return decoded;
}

function defaultBlockFile(blockId) {
    return path.join(os.tmpdir(), 'eventgenix-production-blocks', `${blockId}.json`);
}

function writeBlockFile(file, manifest) {
    const target = path.resolve(file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const pending = `${target}.${randomUUID()}.tmp`;
    try {
        fs.writeFileSync(pending, stableJson(manifest), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        fs.renameSync(pending, target);
    } finally {
        fs.rmSync(pending, { force: true });
    }
    return target;
}

function readBlockFile(file, options = {}) {
    fail(Boolean(file) && fs.existsSync(file), 'Production block file is unavailable', 'PRODUCTION_BLOCK_FILE_MISSING');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    validateManifest(manifest, options);
    if (manifest.retryFrom) validateFinanceRetryBinding(manifest, { ...options, blockFile: path.resolve(file) });
    if (manifest.renewalFrom) validateFinanceRenewalBinding(manifest, { ...options, blockFile: path.resolve(file) });
    return manifest;
}

const FINANCE_RETRY_SCOPE_FIELDS = Object.freeze([
    'baseLiveSha', 'allowedBranch', 'railwayProjectId', 'railwayEnvironment', 'railwayServiceId', 'liveUrl',
    'allowedMigrationFiles', 'migrationClassifications', 'allowedQaScope', 'allowedProtectedWorkflow',
    'changedPaths', 'releaseLabel', 'releaseNotes', 'rollbackReference', 'maxReleaseAttempts'
]);

function assertFinanceRetryScope(previous, candidate) {
    fail(!previous.renewalFrom && !candidate.renewalFrom,
        'A separately renewed finance release cannot reuse the original retry budget', 'PRODUCTION_BLOCK_RENEWAL_STATE_INVALID');
    fail(previous.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.FINANCE_MANUAL_QA
        && candidate.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.FINANCE_MANUAL_QA
        && previous.allowedQaScope?.enabled === false && candidate.allowedQaScope?.enabled === false
        && FINANCE_RETRY_SCOPE_FIELDS.every(field => stableJson(previous[field]) === stableJson(candidate[field]))
        && previous.preparedRelease.version === candidate.preparedRelease.version
        && previous.preparedRelease.baseVersion === candidate.preparedRelease.baseVersion,
    'Finance retry must preserve the exact prior release scope, version, SQL and target', 'PRODUCTION_BLOCK_RETRY_SCOPE_DRIFT');
    const attempts = previous.runtimeState?.releaseAttempts;
    fail(Number.isInteger(attempts) && attempts >= 1 && attempts < previous.maxReleaseAttempts
        && ['PRODUCTION_BLOCK_COMMAND_FAILED', 'PRODUCTION_BLOCK_CI_REQUIRED_JOB_FAILED', 'PRODUCTION_BLOCK_CI_INCOMPLETE']
            .includes(previous.runtimeState?.lastFailureCode)
        && !previous.runtimeState.releaseSha && !previous.runtimeState.releaseCompletedAt,
    'Finance retry requires a recorded failed pre-deploy attempt with remaining budget', 'PRODUCTION_BLOCK_RETRY_STATE_INVALID');
    fail(candidate.initialHeadSha !== previous.initialHeadSha,
        'Finance retry requires a new exact candidate; unchanged SHA uses the existing block', 'PRODUCTION_BLOCK_RETRY_SHA_INVALID');
    return attempts;
}

function assertFailedFinanceRetryCi(previous, run) {
    fail(run?.headSha === previous.initialHeadSha && run.headBranch === previous.allowedBranch
        && run.workflowName === 'CI' && run.event === 'push'
        && run.status === 'completed' && run.conclusion === 'failure'
        && Array.isArray(run.jobs) && run.jobs.some(job => job.conclusion === 'failure'),
    'Finance retry requires failed completed production-push CI for the exact prior SHA', 'PRODUCTION_BLOCK_RETRY_CI_INVALID');
}

async function withBlockFileLock(file, action) {
    fail(Boolean(file) && fs.existsSync(file), 'Production block file is unavailable', 'PRODUCTION_BLOCK_FILE_MISSING');
    const target = fs.realpathSync(file);
    const lockFile = `${target}.executing`;
    blockLock.takeLock(lockFile, blockLock.lockIdentity());
    try {
        fail(!fs.existsSync(target + '.recovering'), 'Execution lock is under recovery', 'PRODUCTION_BLOCK_EXECUTION_IN_PROGRESS');
        return await action(target);
    } finally { fs.unlinkSync(lockFile); }
}

function validateFinanceRetryBinding(manifest, options = {}) {
    const binding = manifest.retryFrom;
    const depth = Number(options.retryDepth || 0);
    fail(depth < 2 && binding && typeof binding === 'object' && !Array.isArray(binding)
        && Object.keys(binding).sort().join(',') === 'attemptsUsed,blockFile,blockId,ciRunId,headSha,manifestHash'
        && path.isAbsolute(binding.blockFile || '') && /^\d+$/.test(String(binding.ciRunId || '')),
    'Finance retry binding is malformed or exceeds the three-attempt chain', 'PRODUCTION_BLOCK_RETRY_BINDING_INVALID');
    const previous = readBlockFile(binding.blockFile, { ...options, retryDepth: depth + 1 });
    const attempts = assertFinanceRetryScope(previous, manifest);
    fail(binding.blockId === previous.blockId && binding.manifestHash === previous.manifestHash
        && binding.headSha === previous.initialHeadSha && binding.attemptsUsed === attempts
        && manifest.validUntil === previous.validUntil
        && Date.parse(manifest.createdAt) >= Date.parse(previous.createdAt)
        && Number.isInteger(manifest.runtimeState?.releaseAttempts)
        && manifest.runtimeState.releaseAttempts >= attempts
        && manifest.runtimeState.releaseAttempts <= manifest.maxReleaseAttempts,
    'Finance retry changed the prior identity, expiry or aggregate attempt budget', 'PRODUCTION_BLOCK_RETRY_BINDING_INVALID');
    const successor = previous.runtimeState.supersededBy;
    fail(successor?.blockId === manifest.blockId && successor.manifestHash === manifest.manifestHash
        && path.resolve(successor.blockFile || '') === options.blockFile,
    'Finance retry is not the sole recorded continuation of its prior block', 'PRODUCTION_BLOCK_RETRY_SUPERSEDED');
    return previous;
}

const FINANCE_RENEWAL_BLOCK = 'FIN-MONEY-03-RELEASE';
const FINANCE_RENEWAL_ADDED_PATH = 'tests/integration/costing-management-postgres.test.js';

function assertFinanceRenewalScope(previous, candidate) {
    const sameFields = FINANCE_RETRY_SCOPE_FIELDS.filter(field => !['maxReleaseAttempts', 'changedPaths'].includes(field));
    fail(previous.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.FINANCE_MANUAL_QA
        && candidate.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.FINANCE_MANUAL_QA
        && previous.allowedQaScope?.enabled === false && candidate.allowedQaScope?.enabled === false
        && sameFields.every(field => stableJson(previous[field]) === stableJson(candidate[field]))
        && previous.preparedRelease.version === candidate.preparedRelease.version
        && previous.preparedRelease.baseVersion === candidate.preparedRelease.baseVersion
        && !previous.changedPaths.includes(FINANCE_RENEWAL_ADDED_PATH)
        && stableJson([...candidate.changedPaths].sort())
            === stableJson([...previous.changedPaths, FINANCE_RENEWAL_ADDED_PATH].sort()),
    'Renewed finance release must preserve the reviewed scope and add only the costing integration fixture',
    'PRODUCTION_BLOCK_RENEWAL_SCOPE_DRIFT');
    fail(!previous.renewalFrom && !candidate.retryFrom
        && previous.maxReleaseAttempts === 3 && previous.runtimeState?.releaseAttempts === 3
        && candidate.maxReleaseAttempts === 1
        && ['PRODUCTION_BLOCK_COMMAND_FAILED', 'PRODUCTION_BLOCK_CI_REQUIRED_JOB_FAILED', 'PRODUCTION_BLOCK_CI_INCOMPLETE']
            .includes(previous.runtimeState?.lastFailureCode)
        && !previous.runtimeState.releaseSha && !previous.runtimeState.releaseCompletedAt,
    'Renewal requires an exhausted original three-attempt pre-deploy block and exactly one new attempt',
    'PRODUCTION_BLOCK_RENEWAL_STATE_INVALID');
    fail(candidate.initialHeadSha !== previous.initialHeadSha,
        'Renewal requires a corrected exact candidate', 'PRODUCTION_BLOCK_RENEWAL_SHA_INVALID');
}

function validateFinanceRenewalBinding(manifest, options = {}) {
    const binding = manifest.renewalFrom;
    const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
    fail(!options.renewalDepth && !manifest.retryFrom && binding && typeof binding === 'object' && !Array.isArray(binding)
        && Object.keys(binding).sort().join(',')
            === 'approvedAt,attemptsUsed,blockFile,blockId,ciRunId,headSha,humanBlockId,manifestHash'
        && path.isAbsolute(binding.blockFile || '') && /^\d+$/.test(String(binding.ciRunId || ''))
        && binding.humanBlockId === FINANCE_RENEWAL_BLOCK,
    'Finance renewal requires its exact separately approved block and predecessor binding', 'PRODUCTION_BLOCK_RENEWAL_BINDING_INVALID');
    const approvedAt = new Date(binding.approvedAt);
    fail(Number.isFinite(approvedAt.valueOf()) && approvedAt.toISOString() === binding.approvedAt
        && approvedAt <= now && approvedAt <= new Date(manifest.createdAt)
        && Date.parse(manifest.validUntil) <= approvedAt.valueOf() + MAX_VALIDITY_MS,
    'Finance renewal must expire within six hours of its separate human approval', 'PRODUCTION_BLOCK_RENEWAL_VALIDITY_INVALID');
    // Expired predecessors are evidence only. The new manifest still requires its own live authorization window.
    const previous = readBlockFile(binding.blockFile, { ...options, requireUnexpired: false, renewalDepth: 1 });
    assertFinanceRenewalScope(previous, manifest);
    fail(binding.blockId === previous.blockId && binding.manifestHash === previous.manifestHash
        && binding.headSha === previous.initialHeadSha && binding.attemptsUsed === previous.runtimeState.releaseAttempts
        && Date.parse(manifest.createdAt) >= Date.parse(previous.createdAt)
        && Number.isInteger(manifest.runtimeState?.releaseAttempts)
        && manifest.runtimeState.releaseAttempts >= 0 && manifest.runtimeState.releaseAttempts <= 1,
    'Finance renewal changed its predecessor identity or one-attempt budget', 'PRODUCTION_BLOCK_RENEWAL_BINDING_INVALID');
    const successor = previous.runtimeState.supersededBy;
    fail(successor?.blockId === manifest.blockId && successor.manifestHash === manifest.manifestHash
        && path.resolve(successor.blockFile || '') === options.blockFile,
    'Finance renewal is not the sole recorded successor of its exhausted block', 'PRODUCTION_BLOCK_RENEWAL_SUPERSEDED');
    return previous;
}

function releaseNotesFromFile(file) {
    if (!file) return [];
    const target = path.resolve(ROOT, file);
    const relative = path.relative(ROOT, target).replaceAll('\\', '/');
    fail(/^docs\/[a-zA-Z0-9_/-]+\.json$/.test(relative)
        && !relative.split('/').includes('..'),
    'Release notes file must be a JSON file under docs/',
    'PRODUCTION_BLOCK_RELEASE_NOTES_FILE_INVALID');
    try {
        return JSON.parse(fs.readFileSync(target, 'utf8'));
    } catch {
        throw new ProductionBlockError('Release notes file is missing or invalid JSON',
            'PRODUCTION_BLOCK_RELEASE_NOTES_FILE_INVALID');
    }
}

function resolveSpawnCommand(command, args, options = {}) {
    const platform = options.platform || process.platform;
    const execPath = options.execPath || process.execPath;
    const existsSync = options.existsSync || fs.existsSync;
    const env = options.env || process.env;
    if (platform === 'win32' && command === 'npm') {
        const windowsPath = path.win32;
        const executableDirectory = windowsPath.dirname(execPath);
        const bundledNpmCandidates = [
            windowsPath.join(executableDirectory, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
            windowsPath.resolve(executableDirectory, '..', '..', 'npm', 'bin', 'npm-cli.js')
        ];
        const inheritedNpmCli = cleanText(env.npm_execpath, 1000);
        const isCanonicalNpmCli = file => {
            if (!file || !windowsPath.isAbsolute(file)) return false;
            const binDirectory = windowsPath.dirname(file);
            const npmDirectory = windowsPath.dirname(binDirectory);
            return windowsPath.basename(file).toLowerCase() === 'npm-cli.js'
                && windowsPath.basename(binDirectory).toLowerCase() === 'bin'
                && windowsPath.basename(npmDirectory).toLowerCase() === 'npm';
        };
        const npmCli = [...bundledNpmCandidates, inheritedNpmCli]
            .find(file => isCanonicalNpmCli(file) && existsSync(file));
        fail(Boolean(npmCli), 'Bundled or inherited npm CLI is unavailable for the active Node runtime',
            'PRODUCTION_BLOCK_NPM_CLI_MISSING');
        return { executable: execPath, args: [npmCli, ...args] };
    }
    return { executable: command, args };
}

function commandResult(command, args, options = {}) {
    const resolved = resolveSpawnCommand(command, args);
    const result = childProcess.spawnSync(resolved.executable, resolved.args, {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: options.timeout,
        maxBuffer: options.maxBuffer,
        windowsHide: true,
        stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
        env: { ...(options.isolateReleaseEnv ? withoutReleaseOverrides(process.env) : process.env), ...(options.env || {}) }
    });
    if (result.error) throw result.error;
    fail(result.status === 0, `${command} ${args.join(' ')} failed`, 'PRODUCTION_BLOCK_COMMAND_FAILED', {
        command: [command, ...args].join(' '),
        exitCode: result.status,
        stderr: cleanText(result.stderr, 1000)
    });
    return String(result.stdout || '').trim();
}

function withoutReleaseOverrides(env) {
    // npm can forward release arguments as npm_config_* in PowerShell.
    const releaseConfig = /^npm_config_(branch|commit|message|live_url|dry_run|skip_remote_check|keep_export|export_root|recover_missing_live_metadata_commit|migrate_live_source_branch_from|migrate_live_source_branch_commit)$/i;
    return Object.fromEntries(Object.entries(env).filter(([key]) =>
        !/^(RELEASE_|VERSION_SMOKE_|CODEX_PRODUCTION_BLOCK_|FRONTLINE_PILOT_SOURCE_ARCHIVE_SHA256$)/i.test(key)
        && !/^EVENTGENIX_RELEASE_EVIDENCE_(?:PRIVATE|PUBLIC)_KEY_FILE$/i.test(key)
        && !releaseConfig.test(key)));
}

function git(args) {
    return commandResult('git', args);
}

function gitIsAncestor(base, head) {
    const result = childProcess.spawnSync('git', ['merge-base', '--is-ancestor', base, head], {
        cwd: ROOT, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    return result.status === 0;
}

function changedPaths(base, head, ...diffOptions) {
    const output = git(['diff', '--name-only', ...diffOptions, `${base}..${head}`]);
    return output ? output.split(/\r?\n/).filter(Boolean) : [];
}

function assertRuntimeArtifactPushPaths(remoteSha, releaseSha, readGit = git) {
    // An existing production SHA may already have its exact push workflow on retry.
    if (remoteSha === releaseSha) return;
    const matchingPaths = readGit(['diff', '--name-only', '--no-renames', remoteSha, releaseSha, '--', ...artifactInputs]);
    fail(Boolean(matchingPaths),
        'This push would not trigger Runtime artifact smoke. Prepare a release candidate with a version bump and verify the production ref before retrying.',
        'PRODUCTION_BLOCK_ARTIFACT_TRIGGER_MISSING', { remoteSha, releaseSha });
}

function loadMigrations(paths) {
    return paths
        .filter(file => /^db\/migrations\/\d{3}_[a-z0-9_]+\.sql$/.test(file.replaceAll('\\', '/')))
        .map(file => ({ file: file.replaceAll('\\', '/'), sql: fs.readFileSync(path.join(ROOT, file), 'utf8') }));
}

async function liveVersion(url = TARGET.liveUrl) {
    // Synchronous test and CI commands can leave an idle socket stale between version checks.
    const response = await fetch(`${url}/api/version`, {
        headers: { Accept: 'application/json', Connection: 'close' },
        redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12000)
    });
    fail(response.ok, `Live /api/version returned HTTP ${response.status}`, 'PRODUCTION_BLOCK_LIVE_VERSION_FAILED');
    const body = await response.json();
    fail(SHA_PATTERN.test(String(body.commitSha || '').toLowerCase()) && body.sourceBranch === TARGET.branch,
        'Live version lacks exact production SHA/branch proof', 'PRODUCTION_BLOCK_LIVE_IDENTITY_INVALID');
    return body;
}

function assertPreparedProductionBase(manifest, live, remoteSha) {
    if (!isPreparedProtectedRelease(manifest)) return;
    fail(live.sourceBranch === TARGET.branch && live.commitSha === manifest.baseLiveSha,
        'Live production changed after exact release preparation', 'PRODUCTION_BLOCK_LIVE_BASE_DRIFT');
    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.PERFORMANCE_CI_RELEASE) {
        fail(remoteSha === PERFORMANCE_CI_FAILED_SHA || remoteSha === manifest.initialHeadSha,
            'Performance CI remote differs from its failed predecessor or corrected SHA', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
        return;
    }
    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.FREELANCE_SHIFT_BLOCKS) {
        fail(remoteSha === FREELANCE_RECOVERY_PARENT || remoteSha === manifest.initialHeadSha,
            'Freelance remote differs from the reviewed predecessor or corrected SHA', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
        return;
    }

    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.FREELANCE_CANCEL_424) {
        fail(remoteSha === '60c9f296d93a9a8ce4b8a2f374d41085c4dd32e9' || remoteSha === manifest.initialHeadSha,
            'Freelance cancellation remote differs from the failed predecessor or exact candidate', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
        return;
    }

    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.PROFILE_EMPLOYEE_RELEASE) {
        fail(remoteSha === PROFILE_EMPLOYEE_FAILED_PREDECESSOR_SHA || remoteSha === manifest.initialHeadSha,
            'Employee profile remote differs from the failed predecessor or exact candidate', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
        return;
    }

    const reviewedPredecessor = freelanceScheduleReleaseFor(manifest.allowedProtectedWorkflow?.kind)?.failedPredecessorSha
        || eventGenixRemediationFor(manifest.allowedProtectedWorkflow?.kind)?.failedPredecessorSha
        || taskKpiReleaseFor(manifest.allowedProtectedWorkflow?.kind)?.failedPredecessorSha;
    if (reviewedPredecessor) {
        fail(remoteSha === reviewedPredecessor || remoteSha === manifest.initialHeadSha,
            'Recovery remote differs from its reviewed predecessor or corrected SHA',
            'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
        return;
    }
    if (manifest.renewalFrom) {
        fail(remoteSha === manifest.renewalFrom.headSha || remoteSha === manifest.initialHeadSha,
            'Renewed production branch differs from its exact failed or corrected candidate', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
        return;
    }
    fail(remoteSha === manifest.baseLiveSha || remoteSha === manifest.initialHeadSha
        || (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.FINANCE_MANUAL_QA
            && manifest.retryFrom && remoteSha === manifest.retryFrom.headSha),
        'Production branch changed outside the exact prepared release', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
}

function remoteProductionSha() {
    const output = git(['ls-remote', '--heads', 'origin', 'refs/heads/' + TARGET.branch]);
    const sha = output.split(/\s+/)[0].toLowerCase();
    fail(SHA_PATTERN.test(sha), 'Cannot verify remote production SHA', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    return sha;
}

function taskKpiCiGitBase(live, head, readRemote = remoteProductionSha, isAncestor = gitIsAncestor) {
    if (live.commitSha !== TASK_KPI_CI_BASE.liveSha || readRemote() !== TASK_KPI_CI_BASE.gitSha) return undefined;
    fail(live.sourceBranch === TARGET.branch && live.deploymentMetadata?.complete === true,
        'The Task KPI CI-only base requires verified live production identity', 'PRODUCTION_BLOCK_LIVE_BASE_DRIFT');
    fail(isAncestor(TASK_KPI_CI_BASE.gitSha, head),
        'Base the release candidate on the reviewed Task KPI CI commit', 'PRODUCTION_BLOCK_NOT_DESCENDANT');
    return TASK_KPI_CI_BASE.gitSha;
}

function scheduleCiRecoveryGitBase(live, head) {
    const recovery = SCHEDULE_CI_RECOVERY;
    fail(live.commitSha === recovery.liveSha && live.sourceBranch === TARGET.branch
        && live.deploymentMetadata?.complete === true,
    'Schedule recovery requires its verified live base', 'PRODUCTION_BLOCK_LIVE_BASE_DRIFT');
    fail(remoteProductionSha() === recovery.gitSha && gitIsAncestor(recovery.featureSha, head)
        && gitIsAncestor(recovery.gitSha, head),
    'Schedule recovery requires the failed production ref and the reviewed corrected candidate',
    'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    const readRun = runId => JSON.parse(commandResult('gh', ['run', 'view', runId, '--json',
        'headSha,headBranch,workflowName,event,status,conclusion,jobs']));
    const failed = readRun(recovery.failedRun);
    const failedJobs = failed.jobs.filter(job => job.conclusion !== 'success');
    fail(failed.headSha === recovery.gitSha && failed.headBranch === TARGET.branch
        && failed.workflowName === 'CI' && failed.event === 'push' && failed.status === 'completed'
        && failed.conclusion === 'failure' && failedJobs.length === 1
        && failedJobs[0].name === 'HR and payroll PostgreSQL integration' && failedJobs[0].conclusion === 'failure'
        && failedJobs[0].steps.some(step => step.name === 'Run browser to API to PostgreSQL onboarding flow' && step.conclusion === 'failure'),
    'Schedule recovery requires the exact failed onboarding check', 'PRODUCTION_BLOCK_CI_INCOMPLETE');
    const corrected = readRun(recovery.correctedRun);
    fail(corrected.headSha === recovery.featureSha && corrected.headBranch === 'codex/schedule-my-row'
        && corrected.workflowName === 'CI' && corrected.event === 'push' && corrected.status === 'completed'
        && corrected.conclusion === 'success'
        && corrected.jobs.some(job => job.name === 'HR and payroll PostgreSQL integration' && job.conclusion === 'success'
            && job.steps.some(step => step.name === 'Run browser to API to PostgreSQL onboarding flow' && step.conclusion === 'success')),
    'Schedule recovery requires successful CI for the corrected feature test', 'PRODUCTION_BLOCK_CI_INCOMPLETE');
    return recovery.gitSha;
}

async function assertStandardProductionBase(manifest, expectedRemote) {
    const live = await liveVersion(manifest.liveUrl);
    fail(live.commitSha === manifest.baseLiveSha && live.sourceBranch === manifest.allowedBranch
        && live.deploymentMetadata?.complete === true,
        'Live production changed after release preparation', 'PRODUCTION_BLOCK_LIVE_BASE_DRIFT');
    const workflow = manifest.allowedProtectedWorkflow?.kind;
    if (workflow === PROTECTED_WORKFLOWS.PAYROLL_425_426 || workflow === PROTECTED_WORKFLOWS.TASK_CENTER_CI_BASE
        || taskKpiReleaseFor(workflow) || workflow === frontline.WORKFLOW) {
        fail(live.version === manifest.preparedRelease.baseVersion,
            'Live version changed after protected release preparation', 'PRODUCTION_BLOCK_LIVE_BASE_DRIFT');
    }
    fail(remoteProductionSha() === expectedRemote,
        'Remote production does not match the expected release stage', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
}

function runAuthorizedReleaseStage(manifest, blockFile, command, args, options = {}, dependencies = {}) {
    validateManifest(manifest, { now: dependencies.now });
    if (manifest.retryFrom || manifest.renewalFrom) readBlockFile(blockFile, { now: dependencies.now });
    return (dependencies.commandResult || commandResult)(command, args, options);
}

function supportsReleaseResume(manifest) {
    return !manifest.allowedProtectedWorkflow?.enabled && !manifest.allowedQaScope.enabled
        && manifest.allowedMigrationFiles.length === 0;
}

function uploadRelease(manifest, blockFile, releaseSha) {
    const upload = manifest.runtimeState.deployment?.upload;
    const capture = upload && {
        context: upload, file: releaseEvidence.archiveFiles(blockFile, upload).log
    };
    runAuthorizedReleaseStage(manifest, blockFile, 'npm', ['run', 'release:railway-up', '--',
        '--branch', manifest.allowedBranch,
        '--commit', releaseSha,
        '--project', manifest.railwayProjectId,
        '--environment', manifest.railwayEnvironment,
        '--service', manifest.railwayServiceId,
        '--live-url', manifest.liveUrl
    ], {
        inherit: true,
        isolateReleaseEnv: true,
        env: {
            RELEASE_RAILWAY_BIN: process.env.RELEASE_RAILWAY_BIN,
            RELEASE_RAILWAY_EXPORT_ROOT: process.env.RELEASE_RAILWAY_EXPORT_ROOT,
            RELEASE_DEPLOY_BRANCH: manifest.allowedBranch,
            ...(manifest.allowedProtectedWorkflow?.kind === frontline.WORKFLOW
                ? { FRONTLINE_PILOT_SOURCE_ARCHIVE_SHA256: manifest.preparedRelease.sourceArchiveSha256 } : {}),
            ...(capture && {
                RELEASE_EVIDENCE_CAPTURE: stableJson(capture),
                [releaseEvidence.PUBLIC_KEY_FILE]: process.env[releaseEvidence.PUBLIC_KEY_FILE],
                [releaseEvidence.PRIVATE_KEY_FILE]: process.env[releaseEvidence.PRIVATE_KEY_FILE]
            }),
            CODEX_PRODUCTION_BLOCK_ID: manifest.blockId,
            CODEX_PRODUCTION_BLOCK_HASH: manifest.manifestHash
        }
    });
}

function proveRelease(manifest, releaseSha) {
    commandResult('npm', ['run', 'version:smoke', '--', manifest.liveUrl], {
        inherit: true,
        isolateReleaseEnv: true,
        env: { VERSION_SMOKE_EXPECT_COMMIT: releaseSha, VERSION_SMOKE_EXPECT_BRANCH: manifest.allowedBranch }
    });
    commandResult('npm', ['run', 'release:timeline-proof', '--', manifest.liveUrl], {
        inherit: true,
        isolateReleaseEnv: true,
        env: { RELEASE_DEPLOY_BRANCH: manifest.allowedBranch, VERSION_SMOKE_EXPECT_COMMIT: releaseSha }
    });
}

async function preflightReleaseResume(manifest, deployment, dependencies = {}) {
    const readLive = dependencies.liveVersion || liveVersion;
    const readRemote = dependencies.remoteProductionSha || remoteProductionSha;
    const waitForCi = dependencies.waitForProductionCi || waitForProductionCi;
    const needsArtifactBuild = dependencies.requiresArtifactBuild || ((base, sha) => requiresArtifactBuild(base, sha, git));
    const sha = deployment.releaseSha;
    const { run } = waitForCi(sha);
    const { evidence: artifact } = waitForCi(sha, 'runtime-artifact.yml', 'Runtime artifact smoke');
    if (needsArtifactBuild(deployment.artifactBase, sha)) assertRuntimeArtifactBuild(artifact);
    fail(readRemote() === sha, 'Remote production no longer matches the recorded release SHA',
        'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    const live = await readLive(manifest.liveUrl);
    fail(live.sourceBranch === manifest.allowedBranch && live.deploymentMetadata?.complete === true,
        'Live production identity is incomplete or on a different branch', 'PRODUCTION_BLOCK_LIVE_BASE_DRIFT');
    if (live.commitSha === sha) return { mode: 'proof', ciUrl: run.url };
    fail(live.commitSha === manifest.baseLiveSha, 'Live production changed after release preparation',
        'PRODUCTION_BLOCK_LIVE_BASE_DRIFT');
    fail(deployment.phase === 'pre-upload-failed' || deployment.phase === 'awaiting-ci',
        'An upload may already be in flight. Check Railway and wait for the exact SHA to go live before resuming.',
        'PRODUCTION_BLOCK_UPLOAD_UNCERTAIN');
    return { mode: 'upload', ciUrl: run.url };
}

async function finishReleaseUpload(manifest, blockFile, runtime, mode, { recovery = false } = {}) {
    const state = manifest.runtimeState;
    const deployment = state.deployment;
    if (mode === 'upload') {
        deployment.phase = 'upload-starting';
        deployment.upload = releaseEvidence.binding(manifest, deployment.releaseSha, deployment.artifactBase,
            state.releaseAttempts, randomUUID());
        setAttemptState(state, 'upload-starting', { uploadId: deployment.upload.uploadId });
        writeBlockFile(blockFile, manifest);
        try {
            await runtime.uploadRelease(manifest, blockFile, deployment.releaseSha);
        } catch (error) {
            if (error.code === 'PRODUCTION_BLOCK_COMMAND_FAILED' && error.details?.exitCode === PRE_UPLOAD_FAILURE_EXIT_CODE) {
                deployment.phase = 'pre-upload-failed';
                setAttemptState(state, 'pre-upload-failed');
            }
            throw error;
        }
        deployment.phase = 'proof-pending';
        setAttemptState(state, 'proof-pending');
        writeBlockFile(blockFile, manifest);
    }
    await runtime.proveRelease(manifest, deployment.releaseSha);
    if (recovery) validateManifest(manifest);
    if (runtime.completeEvidence) {
        try {
            deployment.evidence = await runtime.completeEvidence(manifest, blockFile);
        } catch (error) {
            deployment.evidence = { status: 'manual-review', code: error.code || 'PRODUCTION_BLOCK_EVIDENCE_UNAVAILABLE' };
        }
    }
    deployment.phase = 'complete';
    setAttemptState(state, 'complete');
    state.releaseSha = deployment.releaseSha;
    state.releaseCompletedAt ||= new Date().toISOString();
    state.lastFailureCode = null;
    writeBlockFile(blockFile, manifest);
}

function setAttemptState(state, phase, values) {
    const journal = state.attemptHistory;
    const entry = journal?.find(item => item.attempt === state.releaseAttempts);
    if (entry) Object.assign(entry, { ...values, phase });
}

function readRailwayDeployments(manifest, deploymentId, runCommand = commandResult) {
    for (const limit of deploymentId ? [25, 100, 500, 1000] : [25]) {
        const result = JSON.parse(runCommand(process.env.RELEASE_RAILWAY_BIN || 'railway', [
            'deployment', 'list', '--project', manifest.railwayProjectId, '--environment', manifest.railwayEnvironment,
            '--service', manifest.railwayServiceId, '--limit', String(limit), '--json'
        ], { timeout: 30000, maxBuffer: 32 * 1024 * 1024 }));
        fail(Array.isArray(result), 'Railway deployment history is invalid', 'PRODUCTION_BLOCK_HISTORY_EVIDENCE_INVALID');
        if (!deploymentId || result.some(item => item.id === deploymentId) || result.length < limit) return result;
    }
    return [];
}

function reviewedReleasePayloadSha(head, { payloadSha, controllerPaths }) {
    fail(gitIsAncestor(payloadSha, head)
        && stableJson(changedPaths(payloadSha, head).sort()) === stableJson(controllerPaths),
    'Release differs from its reviewed payload', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
    return payloadSha;
}

function readReviewedFailedCi(reviewed) {
    if (!reviewed.failedCiRunId) return undefined;
    return JSON.parse(commandResult('gh', ['run', 'view', reviewed.failedCiRunId, '--json',
        'databaseId,headSha,headBranch,workflowName,event,status,conclusion,jobs']));
}

function freelanceScheduleFacts(head, reviewed) {
    if (!reviewed) return {};
    if (reviewed.failedPredecessorSha) {
        fail(gitIsAncestor(reviewed.failedPredecessorSha, reviewed.payloadSha)
            && git(['rev-list', '--parents', '-n', '1', head]) === `${head} ${reviewed.payloadSha}`,
        'Freelance recovery requires one controller commit on the reviewed corrected payload',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
    }
    return {
        freelanceSchedulePayloadSha: reviewedReleasePayloadSha(head, reviewed),
        freelanceScheduleFailedCi: readReviewedFailedCi(reviewed)
    };
}

function eventGenixRemediationFacts(head, reviewed) {
    if (!reviewed) return {};
    if (reviewed.failedPredecessorSha) {
        fail(gitIsAncestor(reviewed.failedPredecessorSha, reviewed.payloadSha)
            && git(['rev-list', '--parents', '-n', '1', head]) === `${head} ${reviewed.payloadSha}`,
        'EventGenix retry requires one controller commit on its corrected payload',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
    }
    return {
        eventGenixRemediationPayloadSha: reviewedReleasePayloadSha(head, reviewed),
        eventGenixRemediationFailedCi: readReviewedFailedCi(reviewed)
    };
}

function taskCenterCiFacts(head, workflow) {
    if (workflow !== PROTECTED_WORKFLOWS.TASK_CENTER_CI_BASE) return {};
    const reviewed = TASK_CENTER_CI_BASE;
    fail(git(['rev-list', '--parents', '-n', '1', head]) === head + ' ' + reviewed.payloadSha
        && gitIsAncestor(reviewed.remoteSha, reviewed.payloadSha),
        'Task Center requires one controller commit directly above the reviewed release payload',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
    const inheritedBlobs = Object.fromEntries(Object.keys(reviewed.inheritedBlobs).map(file =>
        [file, git(['rev-parse', head + ':' + file])]));
    return { taskCenterCiPayload: { payloadSha: reviewedReleasePayloadSha(head, reviewed), inheritedBlobs } };
}

function passwordRulesRecoveryFacts(head, liveBase) {
    const recovery = PASSWORD_RULES_CI_RECOVERY;
    const parents = git(['rev-list', '--parents', '-n', '1', head]);
    const delta = changedPaths(recovery.failedSha, head, '--no-renames').sort();
    fail(parents === head + ' ' + recovery.failedSha
        && stableJson(delta) === stableJson([...recovery.paths].sort())
        && gitIsAncestor(liveBase, recovery.functionalSha)
        && git(['rev-parse', recovery.failedSha + '^']) === recovery.functionalSha,
    'Password CI recovery is outside its exact reviewed source inventory', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
    return {
        changedPaths: [...new Set([...changedPaths(liveBase, recovery.functionalSha, '--no-renames'), ...delta])].sort(),
        failedCi: readReviewedFailedCi({ failedCiRunId: String(recovery.failedRun) })
    };
}

function usesStandardProtectedReleaseFlow(kind) {
    if (kind === PROTECTED_WORKFLOWS.BOOKING_PROFILE_08655) return true;
    return [PROTECTED_WORKFLOWS.PASSWORD_RULES_RELEASE, PROTECTED_WORKFLOWS.PASSWORD_RULES_CI_RECOVERY, PROTECTED_WORKFLOWS.AUDIT_RED_2B, PROTECTED_WORKFLOWS.ACCESS_AUDIT_BUNDLE, PROTECTED_WORKFLOWS.ACCESS_LEGACY_ROLES, PROTECTED_WORKFLOWS.KLESHNYA_TABLES_DROP, PROTECTED_WORKFLOWS.PROFILE_EMPLOYEE_RELEASE, PROTECTED_WORKFLOWS.MY_DAY_PROFILE_RELEASE,
        PROTECTED_WORKFLOWS.FREELANCE_CANCEL_424, PROTECTED_WORKFLOWS.PAYROLL_425_426,
        PROTECTED_WORKFLOWS.TASK_CENTER_CI_BASE, frontline.WORKFLOW].includes(kind)
        || Boolean(freelanceScheduleReleaseFor(kind) || eventGenixRemediationFor(kind) || taskKpiReleaseFor(kind));
}

function bookingProfileFacts(head, workflow) {
    if (workflow !== PROTECTED_WORKFLOWS.BOOKING_PROFILE_08655) return {};
    const reviewed = BOOKING_PROFILE_08655;
    const parent = git(['rev-parse', head + '^']);
    const tree = git(['rev-parse', parent + '^{tree}']);
    fail(git(['rev-list', '--parents', '-n', '1', head]) === head + ' ' + parent
        && git(['rev-list', '--parents', '-n', '1', parent]) === parent + ' ' + reviewed.candidate
        && tree === reviewed.payloadTree
        && stableJson(changedPaths(parent, head, '--no-renames').sort()) === stableJson(reviewed.controllerPaths),
    'Expected one reviewed Undo commit and one controller commit', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
    return { bookingProfileTree: tree, bookingProfileAuthBlob: git(['rev-parse', head + ':routes/auth.js']) };
}

function taskKpiReleaseFacts(head, workflow) {
    const reviewed = taskKpiReleaseFor(workflow);
    if (!reviewed) return {};
    if (reviewed.failedPredecessorSha) {
        fail(gitIsAncestor(reviewed.failedPredecessorSha, reviewed.payloadSha)
            && git(['rev-list', '--parents', '-n', '1', head]) === `${head} ${reviewed.payloadSha}`,
        'Task KPI recovery must be one controller commit following the reviewed recovery payload',
        'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
    }
    if (reviewed.authBlob) {
        fail(git(['rev-list', '--parents', '-n', '1', head]) === `${head} ${reviewed.payloadSha}`,
            'Profile KPI release must be one controller commit following the reviewed payload',
            'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
    }
    return {
        ...(reviewed.authBlob ? { taskKpiProfileAuthBlob: git(['rev-parse', `${head}:routes/auth.js`]) } : {}),
        taskKpi08421PayloadSha: reviewedReleasePayloadSha(head, reviewed),
        ...(reviewed.failedCiRunId ? { taskKpi08421FailedCi: readReviewedFailedCi(reviewed) } : {})
    };
}

function frontlineReleaseFacts(head, workflow) {
    return workflow === frontline.WORKFLOW ? {
        frontlineAuthBlob: git(['rev-parse', `${head}:routes/auth.js`]),
        frontlineSourceArchiveSha256: frontline.sourceArchiveHash(head)
    } : {};
}

function checkEmptyFrontlinePilot() {
    const railway = resolveCommandExecutable('railway');
    const target = frontline.PILOT;
    const scope = ['--project', target.projectId, '--environment', target.environmentId];
    frontline.assertPilotFirstTarget(JSON.parse(commandResult(railway, ['status', ...scope, '--json'])));
    // Values are checked in process and never included in manifest or command output.
    const settings = JSON.parse(commandResult(railway, ['variable', 'list', ...scope, '--service', target.serviceId, '--json']));
    frontline.assertPilotRuntimeSettings(settings);
}

function defaultRuntime() {
    const runtime = {
        async facts(options = {}) {
            fail(!git(['status', '--porcelain']), 'Prepare requires a clean worktree', 'PRODUCTION_BLOCK_DIRTY_WORKTREE');
            const head = git(['rev-parse', 'HEAD']).toLowerCase();
            const currentBranch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
            const live = await liveVersion();
            if (options.protectedWorkflow === frontline.WORKFLOW) checkEmptyFrontlinePilot();
            const baseGitSha = options.scheduleCiRecovery
                ? scheduleCiRecoveryGitBase(live, head)
                : (!options.protectedWorkflow || options.protectedWorkflow === 'none' ? taskKpiCiGitBase(live, head) : undefined);
            if (options.scheduleCiRecovery) {
                const testPath = 'tests/browser/hr-onboarding-fullstack-browser-smoke.js';
                fail(git(['rev-parse', `${head}:${testPath}`])
                    === git(['rev-parse', `${SCHEDULE_CI_RECOVERY.featureSha}:${testPath}`]),
                'Schedule onboarding correction differs from the successful feature run', 'PRODUCTION_BLOCK_RELEASE_SHA_DRIFT');
            }
            const passwordRecovery = options.protectedWorkflow === PROTECTED_WORKFLOWS.PASSWORD_RULES_CI_RECOVERY
                ? passwordRulesRecoveryFacts(head, live.commitSha) : null;
            const paths = passwordRecovery?.changedPaths
                || (baseGitSha ? changedPaths(baseGitSha, head, '--no-renames') : changedPaths(live.commitSha, head));
            const performanceCi = options.protectedWorkflow === PROTECTED_WORKFLOWS.PERFORMANCE_CI_RELEASE;
            const profileEmployee = options.protectedWorkflow === PROTECTED_WORKFLOWS.PROFILE_EMPLOYEE_RELEASE;
            const myDayProfile = options.protectedWorkflow === PROTECTED_WORKFLOWS.MY_DAY_PROFILE_RELEASE;
            if (performanceCi) assertPerformanceCiRecoveryBase();
            const freelance = options.protectedWorkflow === PROTECTED_WORKFLOWS.FREELANCE_SHIFT_BLOCKS;
            if (freelance) assertFreelanceRecoveryBase();
            return {
                head,
                currentBranch,
                releaseVersion: JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version,
                live,
                baseGitSha,
                descendsFromLive: gitIsAncestor(live.commitSha, head),
                changedPaths: paths,
                migrations: loadMigrations(paths),
                ...(passwordRecovery ? { passwordRulesFailedCi: passwordRecovery.failedCi } : {}),
                ...(usesStandardProtectedReleaseFlow(options.protectedWorkflow)
                    ? { remoteSha: remoteProductionSha() } : {}),
                ...(options.protectedWorkflow === PROTECTED_WORKFLOWS.FREELANCE_CANCEL_424 ? {
                    freelanceCancelFailedCi: JSON.parse(commandResult('gh', ['run', 'view', '44527459519', '--json', 'headSha,headBranch,workflowName,status,conclusion']))
                } : {}),
                ...(profileEmployee ? {
                    profileEmployeeAuthBlob: git(['rev-parse', `${head}:routes/auth.js`])
                } : {}),
                ...(myDayProfile ? { myDayProfilePayloadSha: reviewedReleasePayloadSha(head, MY_DAY_PROFILE_RELEASE) } : {}),
                ...taskCenterCiFacts(head, options.protectedWorkflow),
                ...taskKpiReleaseFacts(head, options.protectedWorkflow),
                ...bookingProfileFacts(head, options.protectedWorkflow),
                ...frontlineReleaseFacts(head, options.protectedWorkflow),
                ...eventGenixRemediationFacts(head, eventGenixRemediationFor(options.protectedWorkflow)),
                ...freelanceScheduleFacts(head, freelanceScheduleReleaseFor(options.protectedWorkflow)),
                workflowHashes: performanceCi ? performanceCiWorkflowHashes(paths)
                    : options.protectedWorkflow === PROTECTED_WORKFLOWS.STAFF_DELETION_CI ? staffDeletionWorkflowHashes() : undefined,
                staffDeletionGate: options.protectedWorkflow === PROTECTED_WORKFLOWS.STAFF_DELETION_CI
                    ? staffDeletionGateFacts(head) : undefined,
                performanceCiRecovery: performanceCi ? performanceCiRecoveryFacts(head) : undefined,
                freelanceRecovery: freelance ? freelanceRecoveryFacts(head) : undefined
            };
        },
        async drift(manifest) {
            fail(!git(['status', '--porcelain']), 'Execute requires a clean worktree', 'PRODUCTION_BLOCK_DIRTY_WORKTREE');
            const head = git(['rev-parse', 'HEAD']).toLowerCase();
            const passwordRecovery = manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.PASSWORD_RULES_CI_RECOVERY
                ? passwordRulesRecoveryFacts(head, manifest.baseLiveSha) : null;
            const paths = passwordRecovery?.changedPaths || (manifest.baseGitSha
                ? changedPaths(manifest.baseGitSha, head, '--no-renames') : changedPaths(manifest.baseLiveSha, head));
            const performanceCi = manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.PERFORMANCE_CI_RELEASE;
            const freelance = manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.FREELANCE_SHIFT_BLOCKS;
            return {
                head,
                descendsFromBase: gitIsAncestor(manifest.baseLiveSha, head),
                descendsFromGitBase: !manifest.baseGitSha || gitIsAncestor(manifest.baseGitSha, head),
                descendsFromInitial: gitIsAncestor(manifest.initialHeadSha, head),
                descendsFromRetry: !manifest.retryFrom || gitIsAncestor(manifest.retryFrom.headSha, head),
                descendsFromRenewal: !manifest.renewalFrom || gitIsAncestor(manifest.renewalFrom.headSha, head),
                migrations: loadMigrations(paths).map(item => item.file).sort(),
                migrationHashes: Object.fromEntries(loadMigrations(paths).map(item => [item.file, migrationSqlHash(item.sql)])),
                changedPaths: paths,
                ...(passwordRecovery ? { passwordRulesFailedCi: passwordRecovery.failedCi } : {}),
                ...(manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.PROFILE_EMPLOYEE_RELEASE
                    ? { profileEmployeeAuthBlob: git(['rev-parse', `${head}:routes/auth.js`]) } : {}),
                ...(manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.MY_DAY_PROFILE_RELEASE
                    ? { myDayProfilePayloadSha: reviewedReleasePayloadSha(head, MY_DAY_PROFILE_RELEASE) } : {}),
                ...taskCenterCiFacts(head, manifest.allowedProtectedWorkflow?.kind),
                ...taskKpiReleaseFacts(head, manifest.allowedProtectedWorkflow?.kind),
                ...bookingProfileFacts(head, manifest.allowedProtectedWorkflow?.kind),
                ...frontlineReleaseFacts(head, manifest.allowedProtectedWorkflow?.kind),
                ...eventGenixRemediationFacts(head, eventGenixRemediationFor(manifest.allowedProtectedWorkflow?.kind)),
                ...freelanceScheduleFacts(head, freelanceScheduleReleaseFor(manifest.allowedProtectedWorkflow?.kind)),
                workflowHashes: performanceCi ? performanceCiWorkflowHashes(paths)
                    : manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.STAFF_DELETION_CI ? staffDeletionWorkflowHashes() : undefined,
                performanceCiRecovery: performanceCi ? performanceCiRecoveryFacts(head) : undefined,
                freelanceRecovery: freelance ? freelanceRecoveryFacts(head) : undefined
            };
        },
        plan(manifest) {
            return releaseCommandPlan(manifest);
        },
        async preflightPilot(manifest, { dryRun, proofOnly }) {
            const head = git(['rev-parse', 'HEAD']);
            const evidence = {
                head, clean: !git(['status', '--porcelain']),
                artifactVersion: JSON.parse(git(['show', head + ':package.json'])).version,
                sourceArchiveSha256: frontline.sourceArchiveHash(head),
                live: await liveVersion(),
                remoteSha: remoteProductionSha()
            };
            const phase = frontline.assertPilotReleaseSource(manifest, evidence, { dryRun });
            if (!proofOnly) checkEmptyFrontlinePilot();
            return phase;
        },
        checkPilotCi(manifest) {
            const { sha } = manifest.preparedRelease;
            const { evidence: ci } = waitForProductionCi(sha);
            const { evidence: artifact } = waitForProductionCi(sha, 'runtime-artifact.yml', 'Runtime artifact smoke');
            assertRuntimeArtifactBuild(artifact);
            return { ciUrl: ci.url, artifactCiUrl: artifact.url };
        },
        uploadPilot: frontline.uploadPilotArchive,
        provePilot: frontline.readPilotProof,
        async publishNotes(manifest, blockFile) {
            const sha = manifest.runtimeState.releaseSha;
            const pkg = JSON.parse(git(['show', sha + ':package.json']));
            fail(pkg.eventGenix?.releaseLabel === manifest.releaseLabel,
                'Release metadata differs from the approved changelog', 'PRODUCTION_BLOCK_RELEASE_NOTES_LABEL_DRIFT');
            const entry = { version: pkg.version, sha, label: manifest.releaseLabel, notes: manifest.releaseNotes };
            let live = manifest.runtimeState.changelogProof;
            if (!live) {
                live = await liveVersion(manifest.liveUrl);
                fail(live.version === entry.version && live.commitSha === sha && live.deploymentMetadata?.complete === true,
                    'Live release differs from the approved changelog', 'PRODUCTION_BLOCK_RELEASE_NOTES_LIVE_DRIFT');
                manifest.runtimeState.changelogProof = {
                    version: live.version, commitSha: live.commitSha, sourceBranch: live.sourceBranch,
                    deploymentMetadata: { complete: true }
                };
                writeBlockFile(blockFile, manifest);
            }
            validateManifest(manifest);
            return publishReleaseNotes({ entry, live, sourceBranch: manifest.allowedBranch });
        },
        async retryFacts(previous, facts, ciRunId) {
            return {
                remoteSha: remoteProductionSha(),
                descendsFromPrior: gitIsAncestor(previous.initialHeadSha, facts.head),
                ciRun: JSON.parse(commandResult('gh', ['run', 'view', ciRunId, '--json',
                    'headSha,headBranch,workflowName,event,status,conclusion,jobs']))
            };
        },
        async preflightExecution(manifest) {
            if ([PROTECTED_WORKFLOWS.PASSWORD_RULES_RELEASE, PROTECTED_WORKFLOWS.PASSWORD_RULES_CI_RECOVERY]
                .includes(manifest.allowedProtectedWorkflow?.kind)) {
                const recovery = manifest.allowedProtectedWorkflow.kind === PROTECTED_WORKFLOWS.PASSWORD_RULES_CI_RECOVERY;
                await assertStandardProductionBase(manifest, recovery ? PASSWORD_RULES_CI_RECOVERY.failedSha : manifest.baseLiveSha);
                commandResult('node', ['scripts/trusted-qa-password-account.js', '--mode', 'preflight', '--sha', manifest.baseLiveSha]);
            }
            if (manifest.allowedProtectedWorkflow?.kind === frontline.WORKFLOW) {
                await assertStandardProductionBase(manifest, manifest.baseLiveSha);
                checkEmptyFrontlinePilot();
            }
            if (manifest.baseGitSha) await assertStandardProductionBase(manifest, manifest.baseGitSha);
            const taskKpiRelease = taskKpiReleaseFor(manifest.allowedProtectedWorkflow?.kind);
            if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.PAYROLL_425_426 || taskKpiRelease?.authBlob) {
                await assertStandardProductionBase(manifest, manifest.baseLiveSha);
                assertRuntimeArtifactPushPaths(manifest.baseLiveSha, manifest.initialHeadSha);
            } else if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.TASK_CENTER_CI_BASE) {
                await assertStandardProductionBase(manifest, manifest.preparedRelease.remoteBaseSha);
                assertRuntimeArtifactPushPaths(manifest.preparedRelease.remoteBaseSha, manifest.initialHeadSha);
            } else if (taskKpiRelease?.failedPredecessorSha) {
                await assertStandardProductionBase(manifest, taskKpiRelease.failedPredecessorSha);
                assertRuntimeArtifactPushPaths(taskKpiRelease.failedPredecessorSha, manifest.initialHeadSha);
            } else if (isPreparedProtectedRelease(manifest)) {
                assertPreparedProductionBase(manifest, await liveVersion(), remoteProductionSha());
            }
            if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.PERFORMANCE_CI_RELEASE) {
                assertPerformanceCiRecoveryBase();
            }
            const previousBinding = manifest.retryFrom || manifest.renewalFrom;
            if (previousBinding) {
                const previous = readBlockFile(previousBinding.blockFile, { requireUnexpired: !manifest.renewalFrom });
                const run = JSON.parse(commandResult('gh', ['run', 'view', previousBinding.ciRunId, '--json',
                    'headSha,headBranch,workflowName,event,status,conclusion,jobs']));
                assertFailedFinanceRetryCi(previous, run);
            }
            if (manifest.allowedQaScope?.kind === 'finance') financeQaPreflight(manifest.allowedQaScope);
            resolveSpawnCommand('npm', ['test']);
        },
        async resumeQa(manifest, releaseSha) {
            return resumeAuthorizedQa(manifest, releaseSha);
        },
        preflightReleaseResume,
        recoveryFacts: readRecoveryFacts,
        async completeEvidence(manifest, blockFile) {
            const context = manifest.runtimeState.deployment.upload;
            if (!context) return { status: 'archive-unavailable' };
            const keys = releaseEvidence.readKeys(true);
            return releaseEvidence.finalizeEvidence(blockFile, context, keys, id => readRailwayDeployments(manifest, id));
        },
        uploadRelease,
        proveRelease,
        async preflightQa(scope, live) {
            if (scope.kind === 'finance') return financeQaPreflight(scope);
            return scope.kind === 'certificate' ? certificateQaPreflight(scope) : trustedQaPreflight(scope, live);
        },
        async execute(manifest, blockFile) {
            const standardProtectedRelease = usesStandardProtectedReleaseFlow(manifest.allowedProtectedWorkflow?.kind);
            commandResult('npm', ['test'], { inherit: true, isolateReleaseEnv: true });
            if (isPreparedProtectedRelease(manifest)) {
                commandResult('npm', ['run', 'check:version'], { inherit: true });
                fail(git(['rev-parse', 'HEAD']).toLowerCase() === manifest.initialHeadSha
                    && !git(['status', '--porcelain'])
                    && JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version === manifest.preparedRelease.version,
                    'Prepared protected release drifted', 'PRODUCTION_BLOCK_RELEASE_SHA_DRIFT');
            } else {
                if (manifest.versionBump) fail(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version === manifest.versionBump.from,
                    'Package version drifted before minor release', 'PRODUCTION_BLOCK_VERSION_BUMP_DRIFT');
                commandResult('npm', ['run', 'version:bump', '--', manifest.versionBump?.type || 'patch', '--label', manifest.releaseLabel], { inherit: true });
                if (manifest.versionBump) fail(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version === manifest.versionBump.to,
                    'Generated version differs from signed minor target', 'PRODUCTION_BLOCK_VERSION_BUMP_DRIFT');
                const releasePaths = git(['diff', '--name-only']).split(/\r?\n/).filter(Boolean);
                fail(releasePaths.length > 0, 'Version bump did not produce release artifacts', 'PRODUCTION_BLOCK_RELEASE_ARTIFACTS_MISSING');
                const invalidReleasePaths = releasePaths.filter(file => !isReleaseArtifact(file));
                fail(invalidReleasePaths.length === 0, 'Version bump changed files outside the release artifact allowlist',
                    'PRODUCTION_BLOCK_RELEASE_ARTIFACT_DRIFT', { paths: invalidReleasePaths });
                commandResult('git', ['add', '--', ...releasePaths]);
                const versionStatus = git(['status', '--porcelain']);
                if (versionStatus) commandResult('git', ['commit', '-m', `Release ${manifest.releaseLabel}`], { inherit: true });
            }
            const releaseSha = git(['rev-parse', 'HEAD']).toLowerCase();
            fail(gitIsAncestor(manifest.initialHeadSha, releaseSha),
                'Release commit is not a descendant of the authorized functional SHA', 'PRODUCTION_BLOCK_RELEASE_SHA_DRIFT');
            const migrationFiles = loadMigrations(changedPaths(manifest.baseLiveSha, releaseSha)).map(item => item.file).sort();
            fail(JSON.stringify(migrationFiles) === JSON.stringify(manifest.allowedMigrationFiles),
                'Migration set drifted after authorization', 'PRODUCTION_BLOCK_MIGRATION_DRIFT');
            const protectedRelease = isPreparedProtectedRelease(manifest);
            const workflow = manifest.allowedProtectedWorkflow?.kind;
            const remoteSha = remoteProductionSha();
            if (workflow === PROTECTED_WORKFLOWS.FREELANCE_SHIFT_BLOCKS) {
                assertPreparedProductionBase(manifest, await liveVersion(), remoteSha);
                assertFreelanceRecoveryBase();
            }
            if (workflow === PROTECTED_WORKFLOWS.PERFORMANCE_CI_RELEASE) {
                assertPreparedProductionBase(manifest, await liveVersion(), remoteSha);
                assertPerformanceCiRecoveryBase();
            }
            if (standardProtectedRelease) {
                const reviewed = freelanceScheduleReleaseFor(workflow);
                if (reviewed?.failedPredecessorSha) assertFreelanceScheduleFailedCi(readReviewedFailedCi(reviewed), reviewed);
                const eventGenix = eventGenixRemediationFor(workflow);
                if (eventGenix?.failedCiRunId) assertEventGenixRemediationFailedCi(readReviewedFailedCi(eventGenix), eventGenix);
                const taskKpiRecovery = taskKpiReleaseFor(workflow);
                if (taskKpiRecovery?.failedCiRunId) assertEventGenixRemediationFailedCi(readReviewedFailedCi(taskKpiRecovery), taskKpiRecovery);
                if (workflow === PROTECTED_WORKFLOWS.PASSWORD_RULES_CI_RECOVERY) {
                    assertPasswordRulesFailedCi(readReviewedFailedCi({ failedCiRunId: String(PASSWORD_RULES_CI_RECOVERY.failedRun) }));
                }
                const expectedRemote = workflow === PROTECTED_WORKFLOWS.PASSWORD_RULES_CI_RECOVERY
                    ? PASSWORD_RULES_CI_RECOVERY.failedSha
                    : workflow === PROTECTED_WORKFLOWS.FREELANCE_CANCEL_424
                    ? '60c9f296d93a9a8ce4b8a2f374d41085c4dd32e9'
                    : workflow === PROTECTED_WORKFLOWS.TASK_CENTER_CI_BASE ? manifest.preparedRelease.remoteBaseSha
                    : workflow === PROTECTED_WORKFLOWS.PROFILE_EMPLOYEE_RELEASE
                        ? (remoteSha === manifest.initialHeadSha ? remoteSha : PROFILE_EMPLOYEE_FAILED_PREDECESSOR_SHA)
                        : reviewed?.failedPredecessorSha || eventGenix?.failedPredecessorSha
                            || taskKpiRecovery?.failedPredecessorSha || manifest.baseLiveSha;
                await assertStandardProductionBase(manifest, expectedRemote);
            }
            if (needsRuntimeArtifactRun(manifest)) assertRuntimeArtifactPushPaths(remoteSha, releaseSha);
            if (manifest.baseGitSha) {
                const releasePaths = changedPaths(manifest.baseGitSha, releaseSha, '--no-renames');
                validateProtectedWorkflow('none', releasePaths, redChangedPaths(releasePaths));
                await assertStandardProductionBase(manifest, manifest.baseGitSha);
            }
            fail(remoteProductionSha() === remoteSha,
                'Remote production changed while verifying push checks', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
            const artifactBase = standardProtectedRelease ? manifest.baseLiveSha : remoteSha;
            if (supportsReleaseResume(manifest)) {
                const attempt = manifest.runtimeState.releaseAttempts;
                fail(artifactBase === (manifest.baseGitSha || manifest.baseLiveSha),
                    'Remote production differs from the approved push base', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
                manifest.runtimeState.deployment = { releaseSha, artifactBase, attempt, phase: 'push-starting' };
                setAttemptState(manifest.runtimeState, 'push-starting', { releaseSha, artifactBase });
                writeBlockFile(blockFile, manifest);
            }
            runAuthorizedReleaseStage(manifest, blockFile,
                'git', ['push', 'origin', `${releaseSha}:refs/heads/${manifest.allowedBranch}`], { inherit: true });
            if (supportsReleaseResume(manifest)) {
                manifest.runtimeState.deployment.phase = 'awaiting-ci';
                setAttemptState(manifest.runtimeState, 'awaiting-ci');
                writeBlockFile(blockFile, manifest);
            }
            const { run: exact, evidence: ci } = waitForProductionCi(releaseSha);
            if (workflow === PROTECTED_WORKFLOWS.PAYROLL_425_426) assertHrPayrollCiResult(ci, releaseSha);
            if (protectedRelease && !standardProtectedRelease) {
                if (manifest.allowedProtectedWorkflow.kind === PROTECTED_WORKFLOWS.PERFORMANCE_CI_RELEASE) {
                    const { evidence: artifact } = waitForProductionCi(releaseSha, 'runtime-artifact.yml', 'Runtime artifact smoke');
                    assertPerformanceCiResult(ci, artifact, releaseSha);
                } else {
                    assertHrPayrollCiResult(ci, releaseSha);
                    if (manifest.allowedProtectedWorkflow.kind === PROTECTED_WORKFLOWS.FREELANCE_SHIFT_BLOCKS) {
                        const { evidence: artifact } = waitForProductionCi(releaseSha, 'runtime-artifact.yml', 'Runtime artifact smoke');
                        if (requiresArtifactBuild(manifest.baseLiveSha, releaseSha, git)) assertRuntimeArtifactBuild(artifact);
                    }
                }
                // CI can take minutes; check foreign live/remote drift again immediately before upload.
                const remote = remoteProductionSha();
                assertPreparedProductionBase(manifest, await liveVersion(), remote);
                if ([PROTECTED_WORKFLOWS.PERFORMANCE_CI_RELEASE, PROTECTED_WORKFLOWS.FREELANCE_SHIFT_BLOCKS]
                    .includes(manifest.allowedProtectedWorkflow.kind)) {
                    fail(remote === releaseSha, 'Prepared release SHA is not on the production ref', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
                }
            } else {
                const { evidence: artifact } = waitForProductionCi(releaseSha, 'runtime-artifact.yml', 'Runtime artifact smoke');
                if (requiresArtifactBuild(artifactBase, releaseSha, git)) assertRuntimeArtifactBuild(artifact);
                await assertStandardProductionBase(manifest, releaseSha);
            }
            if (manifest.runtimeState.deployment) {
                manifest.runtimeState.deployment.ciUrl = exact.url;
                await finishReleaseUpload(manifest, blockFile, runtime, 'upload');
            } else {
                uploadRelease(manifest, blockFile, releaseSha);
                proveRelease(manifest, releaseSha);
                manifest.runtimeState.releaseSha = releaseSha;
                manifest.runtimeState.releaseCompletedAt = new Date().toISOString();
                manifest.runtimeState.lastFailureCode = null;
                writeBlockFile(blockFile, manifest);
            }
            const changelog = await publishNotesAfterProof(manifest, blockFile, runtime);
            let qa = null;
            if (manifest.allowedQaScope?.enabled) {
                qa = await runtime.resumeQa(manifest, releaseSha);
                manifest.runtimeState.qa = qa;
                writeBlockFile(blockFile, manifest);
            }
            return { releaseSha, ciUrl: exact.url, changelog, qa, blockFile, evidence: manifest.runtimeState.deployment?.evidence };
        }
    };
    return runtime;
}

function performanceCiWorkflowHashes(changedPaths) {
    const workflows = Object.keys(PERFORMANCE_CI_WORKFLOW_HASHES);
    if (!workflows.every(file => changedPaths.includes(file))) return undefined;
    return Object.fromEntries(workflows.map(file => [file, migrationSqlHash(fs.readFileSync(path.join(ROOT, file), 'utf8'))]));
}

function staffDeletionWorkflowHashes() {
    return { '.github/workflows/ci.yml': migrationSqlHash(fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')) };
}

function staffDeletionGateFacts(head) {
    const [, parent, ...others] = git(['rev-list', '--parents', '-n', '1', head]).split(/\s+/);
    return { parent: others.length ? null : parent,
        changedPaths: changedPaths('8290ba7705971a94c0e9b1a1062993b25ce2037c', head) };
}

function performanceCiRecoveryFacts(head) {
    const [, parent, ...otherParents] = git(['rev-list', '--parents', '-n', '1', head]).split(/\s+/);
    return {
        parent: otherParents.length ? null : parent,
        changedPaths: changedPaths(PERFORMANCE_CI_FAILED_SHA, head)
    };
}

function assertFailedPerformanceCiRun(run) {
    const job = run?.jobs?.[0];
    fail(String(run?.databaseId) === PERFORMANCE_CI_FAILED_RUN
        && run.headSha === PERFORMANCE_CI_FAILED_SHA && run.headBranch === TARGET.branch
        && run.workflowName === 'Runtime artifact smoke' && run.event === 'push'
        && run.status === 'completed' && run.conclusion === 'failure'
        && run.jobs?.length === 1 && job?.name === 'runtime-artifact'
        && job.steps?.some(step => step.name === 'Build and smoke-test clean release export'
            && step.status === 'completed' && step.conclusion === 'failure'),
    'Performance CI recovery requires its exact failed production artifact run', 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID');
}

function assertPerformanceCiRecoveryBase() {
    fail(remoteProductionSha() === PERFORMANCE_CI_FAILED_SHA,
        'Production branch no longer points at the failed performance CI candidate', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    const run = JSON.parse(commandResult('gh', ['run', 'view', PERFORMANCE_CI_FAILED_RUN, '--json',
        'databaseId,headSha,headBranch,workflowName,event,status,conclusion,jobs']));
    assertFailedPerformanceCiRun(run);
}

function freelanceRecoveryFacts(head) {
    const [, parent, ...otherParents] = git(['rev-list', '--parents', '-n', '1', head]).split(/\s+/);
    return { parent: otherParents.length ? null : parent, changedPaths: changedPaths(FREELANCE_RECOVERY_PARENT, head) };
}

function assertFreelanceRecoveryBase() {
    fail(remoteProductionSha() === FREELANCE_RECOVERY_PARENT,
        'Production branch no longer points at the reviewed freelance predecessor', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    const run = JSON.parse(commandResult('gh', ['run', 'view', FREELANCE_RECOVERY_CI_RUN, '--json',
        'databaseId,headSha,headBranch,workflowName,event,status,conclusion,jobs']));
    fail(String(run.databaseId) === FREELANCE_RECOVERY_CI_RUN
        && run.jobs?.some(job => job.name === 'HR and payroll PostgreSQL integration'
            && job.steps?.some(step => step.name === 'Run attendance lock and full backup recovery integration'
                && step.status === 'completed' && step.conclusion === 'success')),
    'Freelance recovery requires the exact CI run with successful attendance restore', 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID');
    assertHrPayrollCiResult(run, FREELANCE_RECOVERY_PARENT);
}

function isReleaseArtifact(file) {
    const normalized = String(file || '').replaceAll('\\', '/');
    const exactPaths = new Set([
        'package.json',
        'package-lock.json',
        'CHANGELOG.md',
        'sw.js',
        'landing/index.html',
        'css/assistant-rail.css',
        'css/pages.css',
        'css/pages-shell.css',
        'css/sidebar-aurora.css',
        'js/designs-page.js',
        'server.js',
        'tests/ui-check.js',
        'docs/integrations/checkbox/IMPLEMENTATION_STATUS.md'
    ]);
    return exactPaths.has(normalized) || /^[^/]+\.html$/.test(normalized);
}

function parseControllerJson(output, code) {
    try {
        return JSON.parse(String(output || ''));
    } catch {
        throw new ProductionBlockError('Trusted QA controller returned malformed JSON', code);
    }
}

function trustedQaStatus() {
    return parseControllerJson(
        commandResult(process.execPath, [TRUSTED_QA_CONTROLLER, '--action', 'status']),
        'PRODUCTION_BLOCK_QA_STATUS_INVALID'
    );
}

function trustedQaPreflight(scope, live) {
    const args = [
        TRUSTED_QA_CONTROLLER,
        '--action', 'preflight',
        '--date', scope.date,
        '--ttl-minutes', String(scope.ttlMinutes),
        '--animators', String(scope.animators),
        '--release-sha', String(live.commitSha || '').toLowerCase(),
        '--release-branch', live.sourceBranch,
        '--live-url', TARGET.liveUrl
    ];
    if (scope.kind === 'canary' || scope.fixtureLimit === 1) args.push('--fixture-limit', '1');
    const report = parseControllerJson(
        commandResult(process.execPath, args),
        'PRODUCTION_BLOCK_QA_PREFLIGHT_MALFORMED'
    );
    fail(report.success === true && report.action === 'preflight' && report.collisionFree === true,
        'Trusted QA preflight did not confirm an available collision-free scope',
        'PRODUCTION_BLOCK_QA_PREFLIGHT_FAILED', sanitize(report));
    return report;
}

function certificateQaPreflight(scope) {
    fail(Boolean(process.env.TRUSTED_QA_OPERATOR_DATABASE_URL)
        && process.env.DATABASE_URL === process.env.TRUSTED_QA_OPERATOR_DATABASE_URL,
    'Certificate QA preflight requires the exact process-local operator database URL',
    'PRODUCTION_BLOCK_QA_OPERATOR_DATABASE_MISSING');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eventgenix-certificate-qa-preflight-'));
    const planFile = path.join(directory, 'plan.json');
    try {
        fs.writeFileSync(planFile, stableJson({
            runId: scope.runId,
            testAccountId: scope.testAccountId,
            businessContext: scope.businessContext,
            ttlMinutes: scope.ttlMinutes
        }), { encoding: 'utf8', mode: 0o600 });
        const report = parseControllerJson(commandResult(process.execPath, [
            CERTIFICATE_QA_OPERATOR, '--mode', 'plan', '--plan-file', planFile
        ]), 'PRODUCTION_BLOCK_QA_PREFLIGHT_MALFORMED');
        fail(report.plan?.runId === scope.runId
            && report.plan?.testAccountId === scope.testAccountId
            && report.plan?.businessContext === scope.businessContext
            && report.plan?.ttlMinutes === scope.ttlMinutes
            && report.readiness?.isolated === true
            && report.readiness?.openCertificateRuns === 0,
        'Certificate QA read-only preflight did not confirm its exact isolated scope',
        'PRODUCTION_BLOCK_QA_PREFLIGHT_FAILED');
        return { success: true, action: 'preflight', collisionFree: true,
            expectedEntityCount: 1, planHash: report.planHash, runId: scope.runId };
    } finally {
        if (fs.existsSync(planFile)) fs.unlinkSync(planFile);
        fs.rmdirSync(directory);
    }
}

function financeQaPreflight(scope, dependencies = {}) {
    validateQaScope(scope);
    fail(scope.kind === 'finance', 'Finance planner requires a finance scope', 'PRODUCTION_BLOCK_QA_SCOPE_INVALID');
    const env = dependencies.env || process.env;
    const run = dependencies.commandResult || commandResult;
    fail(Boolean(env.TRUSTED_QA_OPERATOR_DATABASE_URL)
        && env.DATABASE_URL === env.TRUSTED_QA_OPERATOR_DATABASE_URL,
    'Finance QA preflight requires the exact process-local operator database URL',
    'PRODUCTION_BLOCK_QA_OPERATOR_DATABASE_MISSING');
    const report = parseControllerJson(run(process.execPath, [
        FINANCE_QA_OPERATOR, '--mode', 'plan', '--plan-file', scope.planFile
    ]), 'PRODUCTION_BLOCK_QA_PREFLIGHT_MALFORMED');
    fail(report.planHash === scope.planHash
        && report.plan?.runId === scope.runId
        && report.plan?.testAccountId === scope.testAccountId
        && report.plan?.businessContext === scope.businessContext
        && report.plan?.ttlMinutes === scope.ttlMinutes
        && report.readiness?.isolated === true
        && report.readiness?.openFinanceRuns === 0,
    'Finance QA read-only preflight did not confirm the full signed plan and isolated scope',
    'PRODUCTION_BLOCK_QA_PREFLIGHT_FAILED');
    return { success: true, action: 'preflight', collisionFree: true,
        planHash: report.planHash, runId: scope.runId };
}

function findUnexpiredQaBlocker(status, now = new Date()) {
    return (status?.runs || []).find(run => run?.state === 'active'
        && Number.isFinite(Date.parse(String(run.expiresAt || '')))
        && Date.parse(String(run.expiresAt)) > now.valueOf()) || null;
}

function qaRunArgs(manifest, releaseSha) {
    const qaScope = manifest.allowedQaScope;
    const args = [TRUSTED_QA_CONTROLLER,
        '--action', 'run',
        '--date', qaScope.date,
        '--ttl-minutes', String(qaScope.ttlMinutes),
        '--animators', String(qaScope.animators),
        '--release-sha', releaseSha,
        '--release-branch', manifest.allowedBranch,
        '--live-url', manifest.liveUrl
    ];
    if (qaScope.kind === 'canary') args.push('--fixture-limit', '1');
    return args;
}

function runAuthorizedQa(manifest, releaseSha) {
    const report = parseControllerJson(
        commandResult(process.execPath, qaRunArgs(manifest, releaseSha)),
        'PRODUCTION_BLOCK_QA_REPORT_INVALID'
    );
    fail(report.success === true && report.action === 'run',
        'Trusted QA controller did not confirm a successful run', 'PRODUCTION_BLOCK_QA_RUN_FAILED');
    return sanitize({
        status: 'active',
        kind: manifest.allowedQaScope.kind,
        ttlMinutes: manifest.allowedQaScope.ttlMinutes,
        runId: report.runId,
        expiresAt: report.expiresAt,
        reportFile: report.reportFile
    });
}

async function resumeAuthorizedQa(manifest, releaseSha, dependencies = {}) {
    fail(manifest.allowedQaScope?.enabled === true,
        'Production block does not authorize QA', 'PRODUCTION_BLOCK_QA_NOT_AUTHORIZED');
    fail(SHA_PATTERN.test(String(releaseSha || '').toLowerCase()),
        'QA resume requires a recorded exact release SHA', 'PRODUCTION_BLOCK_RELEASE_SHA_MISSING');
    const readLiveVersion = dependencies.liveVersion || liveVersion;
    const readQaStatus = dependencies.qaStatus || trustedQaStatus;
    const executeQa = dependencies.qaRun || runAuthorizedQa;
    const live = await readLiveVersion(manifest.liveUrl);
    fail(String(live.commitSha || '').toLowerCase() === releaseSha
        && live.sourceBranch === manifest.allowedBranch,
    'Live release identity differs from the block release SHA/branch', 'PRODUCTION_BLOCK_QA_LIVE_DRIFT');
    if (manifest.allowedQaScope.kind === 'finance') {
        const preflight = dependencies.financeQaPreflight || financeQaPreflight;
        await preflight(manifest.allowedQaScope);
        return sanitize({ status: 'pending_manual', kind: 'finance',
            runId: manifest.allowedQaScope.runId,
            testAccountId: manifest.allowedQaScope.testAccountId,
            ttlMinutes: manifest.allowedQaScope.ttlMinutes,
            planHash: manifest.allowedQaScope.planHash });
    }
    if (manifest.allowedQaScope.kind === 'certificate') {
        return sanitize({ status: 'pending_manual', kind: 'certificate',
            runId: manifest.allowedQaScope.runId,
            testAccountId: manifest.allowedQaScope.testAccountId,
            ttlMinutes: manifest.allowedQaScope.ttlMinutes,
            fixtureLimit: 1 });
    }
    const blocker = findUnexpiredQaBlocker(await readQaStatus(), dependencies.now || new Date());
    if (blocker) {
        return sanitize({
            status: 'deferred',
            reason: 'unexpired_trusted_qa_run',
            blockerRunId: blocker.runId,
            retryAfter: blocker.expiresAt,
            exactEntityCount: blocker.exactEntityCount
        });
    }
    return executeQa(manifest, releaseSha);
}

const HR_PAYROLL_REQUIRED_CI_JOBS = Object.freeze([
    'Fast baseline',
    'Omni browser regression',
    'Certificate redemption regression',
    'Checkbox park PostgreSQL mock integration',
    'HR Team browser smoke',
    'HR and payroll PostgreSQL integration',
    'My Day PostgreSQL integration',
    'My Day browser interactions'
]);

function selectHrPayrollCiRun(runs, releaseSha, workflowName = 'CI') {
    return runs.filter(run => run.headSha === releaseSha && run.headBranch === TARGET.branch
        && run.workflowName === workflowName && run.event === 'push')
        .sort((left, right) => Number(right.databaseId) - Number(left.databaseId))[0] || null;
}

function assertPerformanceCiResult(main, artifact, releaseSha) {
    assertHrPayrollCiResult(main, releaseSha);
    const education = [
        'Education shard chromium-core (chromium)', 'Education shard chromium-lifecycle (chromium)',
        'Education shard chromium-journey (chromium)', 'Education shard webkit-flow (webkit)',
        'Education shard webkit-responsive (webkit)'
    ];
    const jobs = Array.isArray(main.jobs) ? main.jobs : [];
    fail(jobs.length === HR_PAYROLL_REQUIRED_CI_JOBS.length + education.length
        && education.every(name => jobs.filter(job => job.name === name && job.status === 'completed'
            && job.conclusion === 'success').length === 1),
    'Performance CI requires all 13 main jobs, including every Education shard', 'PRODUCTION_BLOCK_CI_REQUIRED_JOB_FAILED');
    fail(artifact?.headSha === releaseSha && artifact.headBranch === TARGET.branch
        && artifact.workflowName === 'Runtime artifact smoke' && artifact.event === 'push'
        && artifact.status === 'completed' && artifact.conclusion === 'success',
    'Performance CI requires successful production artifact CI for the exact SHA', 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID');
    assertRuntimeArtifactBuild(artifact);
}

function assertRuntimeArtifactBuild(artifact) {
    const job = artifact.jobs?.[0];
    fail(artifact.jobs?.length === 1 && job.name === 'runtime-artifact' && job.status === 'completed'
        && job.conclusion === 'success' && job.steps?.some(step => step.name === 'Build and smoke-test clean release export'
            && step.status === 'completed' && step.conclusion === 'success'),
    'Release requires an executed artifact build and smoke check', 'PRODUCTION_BLOCK_CI_REQUIRED_JOB_FAILED');
}

function assertHrPayrollCiResult(run, releaseSha) {
    fail(run?.headSha === releaseSha && run.headBranch === TARGET.branch
        && run.workflowName === 'CI' && run.event === 'push',
    'Prepared protected release requires production push CI for the exact SHA', 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID');
    fail(run.status === 'completed' && run.conclusion === 'success',
        'Prepared protected release CI is not successful', 'PRODUCTION_BLOCK_CI_INCOMPLETE');
    const jobs = Array.isArray(run.jobs) ? run.jobs : [];
    fail(HR_PAYROLL_REQUIRED_CI_JOBS.every(name => {
        const matching = jobs.filter(job => job.name === name);
        return matching.length === 1 && matching[0].status === 'completed' && matching[0].conclusion === 'success';
    }), 'Prepared protected release CI jobs are missing, skipped or unsuccessful', 'PRODUCTION_BLOCK_CI_REQUIRED_JOB_FAILED');
}

function waitForCiPoll(delayMs) {
    childProcess.spawnSync(process.execPath, ['-e', `setTimeout(() => {}, ${delayMs})`], {
        cwd: ROOT, windowsHide: true, stdio: 'ignore'
    });
}

function readCiJson(args, { runCommand = commandResult, sleep = waitForCiPoll, now = Date.now, deadline = Infinity } = {}) {
    for (const delay of [1000, 2000, 4000, null]) {
        try {
            return JSON.parse(runCommand('gh', args, { timeout: 30000 }));
        } catch (error) {
            const transient = error.code === 'ETIMEDOUT' || (error.code === 'PRODUCTION_BLOCK_COMMAND_FAILED'
                && /\bHTTP (?:429|500|502|503|504)\b/.test(error.details?.stderr || ''));
            if (!transient) throw error;
            fail(delay !== null && now() + delay < deadline, 'GitHub CI evidence is temporarily unavailable',
                'PRODUCTION_BLOCK_CI_OBSERVATION_UNAVAILABLE', { command: args.slice(0, 3).join(' ') });
            sleep(delay);
        }
    }
}

function findExactCiRun(releaseSha, options = {}) {
    const strictProduction = options.strictProduction === true || options.hrPayroll === true;
    const attempts = Number(options.attempts || 12);
    const delayMs = Number(options.delayMs || 5000);
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        const runs = readCiJson([
            'run', 'list', '--commit', releaseSha, '--limit', '10',
            ...(strictProduction ? ['--workflow', options.workflowFile || 'ci.yml', '--branch', TARGET.branch, '--event', 'push'] : []),
            '--json', 'databaseId,headSha,headBranch,workflowName,event,status,conclusion,url'
        ]);
        const exact = strictProduction ? selectHrPayrollCiRun(runs, releaseSha, options.workflowName) : runs.find(run => run.headSha === releaseSha);
        if (exact) return exact;
        if (attempt < attempts) waitForCiPoll(delayMs);
    }
    return null;
}

function waitForProductionCi(releaseSha, workflowFile = 'ci.yml', workflowName = 'CI', dependencies = {}) {
    const findRun = dependencies.findExactCiRun || findExactCiRun;
    const run = findRun(releaseSha, { strictProduction: true, workflowFile, workflowName });
    fail(Boolean(run), `Exact-SHA ${workflowName} run was not found`, 'PRODUCTION_BLOCK_CI_NOT_FOUND');
    const id = String(run.databaseId);
    fail(/^[1-9]\d*$/.test(id), 'GitHub CI run ID is invalid', 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID');
    const now = dependencies.now || Date.now;
    const sleep = dependencies.sleep || waitForCiPoll;
    const deadline = now() + (dependencies.waitMs ?? 40 * 60 * 1000);
    const read = args => readCiJson(args, { runCommand: dependencies.commandResult, now, sleep, deadline });
    for (;;) {
        const evidence = read(['run', 'view', id, '--repo', REPOSITORY, '--json',
            'databaseId,attempt,headSha,headBranch,workflowName,event,status,conclusion']);
        fail(String(evidence.databaseId) === id && Number.isSafeInteger(evidence.attempt) && evidence.attempt > 0
            && evidence.headSha === releaseSha && evidence.headBranch === TARGET.branch
            && evidence.event === 'push' && evidence.workflowName === workflowName,
        `GitHub ${workflowName} run does not match the production push`, 'PRODUCTION_BLOCK_CI_IDENTITY_INVALID');
        if (evidence.status === 'completed') {
            fail(evidence.conclusion === 'success', `GitHub ${workflowName} run is not successful`, 'PRODUCTION_BLOCK_CI_INCOMPLETE');
            const pages = read(['api', '--hostname', 'github.com', '--paginate', '--slurp',
                `repos/${REPOSITORY}/actions/runs/${id}/attempts/${evidence.attempt}/jobs?per_page=30`]);
            fail(Array.isArray(pages) && pages.length > 0 && pages.every(page => Array.isArray(page.jobs)),
                'GitHub CI jobs evidence is invalid', 'PRODUCTION_BLOCK_CI_OBSERVATION_UNAVAILABLE');
            return { run, evidence: { ...evidence, jobs: pages.flatMap(page => page.jobs) } };
        }
        const remaining = deadline - now();
        fail(remaining > 0, `Timed out waiting for GitHub ${workflowName} run ${id}`, 'PRODUCTION_BLOCK_CI_INCOMPLETE');
        sleep(Math.min(10000, remaining));
    }
}

function releaseCommandPlan(manifest) {
    return [
        'npm test',
        ...(isPreparedProtectedRelease(manifest)
            ? ['npm run check:version (prepared exact SHA)']
            : [`npm run version:bump -- ${manifest.versionBump?.type || 'patch'} --label "${manifest.releaseLabel}"${manifest.versionBump ? ' (target ' + manifest.versionBump.to + ')' : ''}`]),
        ...(needsRuntimeArtifactRun(manifest) ? ['Verify Runtime artifact smoke trigger against the production push diff'] : []),
        `git push origin <exact-release-sha>:refs/heads/${manifest.allowedBranch}`,
        'gh run watch <exact-sha-run> --exit-status',
        ...(needsRuntimeArtifactRun(manifest)
            ? ['gh run watch <exact-sha-runtime-artifact-run> --exit-status'] : []),
        `npm run release:railway-up -- --branch ${manifest.allowedBranch} --project ${manifest.railwayProjectId} --environment ${manifest.railwayEnvironment} --service ${manifest.railwayServiceId}`,
        'npm run version:smoke -- <live-url>',
        'npm run release:timeline-proof -- <live-url>',
        'publish release notes for the verified production SHA',
        ...(manifest.allowedProtectedWorkflow?.kind === frontline.WORKFLOW
            ? ['pilot-first-deploy (same signed block): check exact production, CI, and empty dedicated Railway service, upload the same archive, verify pilot proof']
            : []),
        ...(manifest.allowedQaScope?.kind === 'finance'
            ? ['Finance QA: fresh hash-bound plan preflight, then pending_manual; no automatic record creation']
            : manifest.allowedQaScope?.kind === 'certificate'
            ? ['Certificate QA: one manual plan/create/finish run after exact live identity proof']
            : manifest.allowedQaScope?.enabled
                ? ['npm run qa:timeline:controller -- --action run <authorized-scope>'] : [])
    ];
}

function needsRuntimeArtifactRun(manifest) {
    const kind = manifest.allowedProtectedWorkflow?.kind;
    return !isPreparedProtectedRelease(manifest)
        || usesStandardProtectedReleaseFlow(kind)
        || [PROTECTED_WORKFLOWS.PERFORMANCE_CI_RELEASE, PROTECTED_WORKFLOWS.FREELANCE_SHIFT_BLOCKS].includes(kind);
}

async function prepareAction(options, runtime) {
    fail(!(options.retryFrom && options.renewalFrom),
        'Retry and separately approved renewal are mutually exclusive', 'PRODUCTION_BLOCK_RENEWAL_BINDING_INVALID');
    const facts = await runtime.facts(options);
    const manifest = buildManifest(facts, {
        ...options,
        releaseNotes: options.releaseNotes || releaseNotesFromFile(options.releaseNotesFile)
    });
    const targetFile = path.resolve(options.blockFile || defaultBlockFile(manifest.blockId));
    let blockFile;
    if (options.renewalFrom) {
        blockFile = await withBlockFileLock(options.renewalFrom, async () => {
            const previous = readBlockFile(options.renewalFrom, { requireUnexpired: false });
            fail(!previous.runtimeState?.supersededBy && !fs.existsSync(targetFile)
                && targetFile !== path.resolve(options.renewalFrom),
            'Exhausted finance block already has a successor or the new output exists', 'PRODUCTION_BLOCK_RENEWAL_SUPERSEDED');
            assertFinanceRenewalScope(previous, manifest);
            fail(options.renewalBlock === FINANCE_RENEWAL_BLOCK
                && /^\d+$/.test(String(options.renewalCiRun || '')) && typeof runtime.retryFacts === 'function',
            'Renewal requires the separately approved finance block and exact failed CI', 'PRODUCTION_BLOCK_RENEWAL_BINDING_INVALID');
            const approvedAt = new Date(options.renewalApprovedAt);
            fail(Number.isFinite(approvedAt.valueOf()) && approvedAt.toISOString() === options.renewalApprovedAt
                && approvedAt <= new Date(manifest.createdAt) && approvedAt <= new Date()
                && Date.parse(manifest.createdAt) < approvedAt.valueOf() + MAX_VALIDITY_MS,
            'Renewal needs the recorded human approval time within its six-hour window', 'PRODUCTION_BLOCK_RENEWAL_VALIDITY_INVALID');
            const evidence = await runtime.retryFacts(previous, facts, String(options.renewalCiRun));
            fail(evidence.descendsFromPrior === true,
                'Renewed candidate is not a descendant of the exact failed candidate', 'PRODUCTION_BLOCK_RENEWAL_SHA_INVALID');
            fail(evidence.remoteSha === previous.initialHeadSha,
                'Remote production is not the exact failed predecessor', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
            assertFailedFinanceRetryCi(previous, evidence.ciRun);
            manifest.renewalFrom = { blockFile: path.resolve(options.renewalFrom), blockId: previous.blockId,
                manifestHash: previous.manifestHash, headSha: previous.initialHeadSha,
                ciRunId: String(options.renewalCiRun), attemptsUsed: previous.runtimeState.releaseAttempts,
                humanBlockId: options.renewalBlock, approvedAt: approvedAt.toISOString() };
            manifest.validUntil = new Date(Math.min(Date.parse(manifest.validUntil), approvedAt.valueOf() + MAX_VALIDITY_MS)).toISOString();
            manifest.manifestHash = manifestHash(manifest);
            validateManifest(manifest);
            const newFile = writeBlockFile(targetFile, manifest);
            previous.runtimeState.supersededBy = { blockId: manifest.blockId, manifestHash: manifest.manifestHash, blockFile: newFile };
            writeBlockFile(options.renewalFrom, previous);
            readBlockFile(newFile);
            return newFile;
        });
    } else if (options.retryFrom) {
        blockFile = await withBlockFileLock(options.retryFrom, async () => {
        const previous = readBlockFile(options.retryFrom);
        fail(!previous.runtimeState?.supersededBy && !fs.existsSync(targetFile)
            && targetFile !== path.resolve(options.retryFrom),
        'Prior finance block already has a continuation or the new output exists', 'PRODUCTION_BLOCK_RETRY_SUPERSEDED');
        const attempts = assertFinanceRetryScope(previous, manifest);
        fail(/^\d+$/.test(String(options.retryCiRun || '')) && typeof runtime.retryFacts === 'function',
            'Finance retry requires one exact failed CI run ID', 'PRODUCTION_BLOCK_RETRY_CI_INVALID');
        const evidence = await runtime.retryFacts(previous, facts, String(options.retryCiRun));
        fail(evidence.descendsFromPrior === true, 'Finance retry candidate is not a descendant of the prior exact SHA',
            'PRODUCTION_BLOCK_RETRY_SHA_INVALID');
        fail(evidence.remoteSha === previous.initialHeadSha,
            'Remote production branch is not the exact failed prior candidate', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
        assertFailedFinanceRetryCi(previous, evidence.ciRun);
        manifest.retryFrom = { blockFile: path.resolve(options.retryFrom), blockId: previous.blockId,
            manifestHash: previous.manifestHash, headSha: previous.initialHeadSha,
            ciRunId: String(options.retryCiRun), attemptsUsed: attempts };
        manifest.validUntil = previous.validUntil;
        manifest.runtimeState.releaseAttempts = attempts;
        manifest.manifestHash = manifestHash(manifest);
        validateManifest(manifest);
        const newFile = writeBlockFile(targetFile, manifest);
        previous.runtimeState.supersededBy = { blockId: manifest.blockId, manifestHash: manifest.manifestHash, blockFile: newFile };
        writeBlockFile(options.retryFrom, previous);
        readBlockFile(newFile);
        return newFile;
        });
    } else {
        if (manifest.allowedQaScope?.enabled === true) {
            const qaPreflight = await runtime.preflightQa(manifest.allowedQaScope, facts.live);
            manifest.runtimeState.qaPreflight = sanitize(qaPreflight);
        }
        blockFile = writeBlockFile(targetFile, manifest);
    }
    return sanitize({ success: true, action: 'prepare', blockFile, manifest, confirmation: confirmationValue(manifest), warning: warningText(manifest) });
}

async function statusAction(options) {
    const manifest = readBlockFile(options.blockFile, { requireUnexpired: false });
    return sanitize({ success: true, action: 'status', expired: new Date() > new Date(manifest.validUntil), manifest });
}

function reconcileHistoryAction(options, runtime) {
    const manifest = readBlockFile(options.blockFile, { requireUnexpired: false });
    fail(supportsReleaseResume(manifest), 'Historical reconciliation requires an ordinary release without writable QA',
        'PRODUCTION_BLOCK_HISTORY_SCOPE_INVALID');
    const runCommand = runtime?.historyCommand || commandResult;
    const localGit = args => runCommand('git', args);
    return reconcileReleaseHistory(options, manifest, {
        trustedArchives: runtime?.historyTrustedArchives,
        publicKey: options.signedProof ? (runtime?.historyPublicKey || releaseEvidence.readKeys()?.publicKey) : undefined,
        readPackage(sha, signedBase) {
            if (signedBase) {
                localGit(['merge-base', '--is-ancestor', signedBase, sha]);
                const paths = localGit(['diff', '--name-only', '-z', signedBase, sha]).split('\0').filter(Boolean);
                validateProtectedWorkflow('none', paths, redChangedPaths(paths));
                fail(paths.every(file => !/^db\/migrations\//.test(file)), 'Signed release scope includes migrations',
                    'PRODUCTION_BLOCK_HISTORY_SCOPE_INVALID');
            }
            localGit(['merge-base', '--is-ancestor', manifest.initialHeadSha, sha]);
            if (!signedBase) {
                const releasePaths = localGit(['diff', '--name-only', '-z', manifest.initialHeadSha, sha])
                    .split('\0').filter(Boolean);
                fail(releasePaths.every(isReleaseArtifact), 'Historical release contains changes beyond the approved source and release artifacts',
                    'PRODUCTION_BLOCK_HISTORY_SCOPE_INVALID');
            }
            return JSON.parse(localGit(['show', `${sha}:package.json`]));
        },
        readCi(sha, base) {
            const workflows = [['ci.yml', 'CI'], ['runtime-artifact.yml', 'Runtime artifact smoke']];
            return workflows.map(([file, name]) => {
                const { evidence } = waitForProductionCi(sha, file, name, {
                    findExactCiRun: runtime?.historyFindCiRun,
                    commandResult: runCommand,
                    waitMs: 30000
                });
                if (file === 'runtime-artifact.yml' && requiresArtifactBuild(base, sha, localGit)) {
                    assertRuntimeArtifactBuild(evidence);
                }
                return { workflow: name, runId: evidence.databaseId, attempt: evidence.attempt };
            });
        },
        listDeployments(current) {
            return readRailwayDeployments(current, options.deploymentId, runCommand);
        }
    });
}

async function assertExecuteDrift(manifest, runtime) {
    const drift = await runtime.drift(manifest);
    if (manifest.allowedMigrationFiles.includes(SANTA_SCHEDULE_MIGRATION.file)) {
        fail(drift.migrationHashes?.[SANTA_SCHEDULE_MIGRATION.file] === SANTA_SCHEDULE_MIGRATION.sqlHash,
            'Secret Santa schedule migration differs from reviewed SQL', 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT');
    }
    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.KLESHNYA_TABLES_DROP) {
        fail(drift.head === manifest.initialHeadSha && stableJson(drift.changedPaths.slice().sort()) === stableJson(manifest.changedPaths),
            'Kleshnya tables drop requires the exact approved candidate', 'PRODUCTION_BLOCK_RELEASE_SHA_DRIFT');
    }
    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.AUDIT_RED_2B) {
        fail(drift.head === manifest.initialHeadSha && stableJson(drift.changedPaths.slice().sort()) === stableJson(manifest.changedPaths),
            'Audit 2b release requires the exact approved candidate', 'PRODUCTION_BLOCK_RELEASE_SHA_DRIFT');
    }
    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.ACCESS_LEGACY_ROLES) {
        fail(drift.head === manifest.initialHeadSha && stableJson(drift.changedPaths.slice().sort()) === stableJson(manifest.changedPaths),
            'Access legacy roles release requires the exact approved candidate', 'PRODUCTION_BLOCK_RELEASE_SHA_DRIFT');
    }
    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.ACCESS_AUDIT_BUNDLE) {
        fail(drift.head === manifest.initialHeadSha && stableJson(drift.changedPaths.slice().sort()) === stableJson(manifest.changedPaths),
            'Access audit bundle release requires the exact approved candidate', 'PRODUCTION_BLOCK_RELEASE_SHA_DRIFT');
        for (const reviewed of ACCESS_AUDIT_BUNDLE.migrations) {
            fail(drift.migrationHashes?.[reviewed.file] === reviewed.sqlHash,
                'Access audit bundle migration differs from reviewed SQL', 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT');
        }
    }
    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.PASSWORD_RULES_CI_RECOVERY) {
        fail(drift.head === manifest.initialHeadSha && stableJson(drift.changedPaths.slice().sort()) === stableJson(manifest.changedPaths),
            'Password CI recovery requires the exact approved candidate', 'PRODUCTION_BLOCK_RELEASE_SHA_DRIFT');
        assertPasswordRulesFailedCi(drift.passwordRulesFailedCi);
    }
    if (manifest.baseGitSha) {
        fail(drift.descendsFromGitBase === true,
            'Candidate lost the reviewed CI base', 'PRODUCTION_BLOCK_NOT_DESCENDANT');
        if (manifest.baseGitSha === SCHEDULE_CI_RECOVERY.gitSha) {
            fail(drift.head === manifest.initialHeadSha && JSON.stringify(drift.changedPaths.slice().sort()) === JSON.stringify(manifest.changedPaths),
                'Schedule recovery requires its exact reviewed candidate', 'PRODUCTION_BLOCK_RELEASE_SHA_DRIFT');
        }
        validateProtectedWorkflow('none', drift.changedPaths, redChangedPaths(drift.changedPaths));
    }
    if (isPreparedProtectedRelease(manifest)) {
        fail(drift.head === manifest.initialHeadSha, 'Protected release requires its exact prepared SHA', 'PRODUCTION_BLOCK_SHA_DRIFT');
        fail(JSON.stringify([...(drift.changedPaths || [])].sort()) === JSON.stringify([...manifest.changedPaths].sort()),
            'Protected release file inventory drifted', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
        validateProtectedWorkflow(manifest.allowedProtectedWorkflow.kind, drift.changedPaths, redChangedPaths(drift.changedPaths));
    }
    if (manifest.allowedProtectedWorkflow?.kind === frontline.WORKFLOW) {
        fail(drift.frontlineAuthBlob === frontline.AUTH_BLOB
            && drift.frontlineSourceArchiveSha256 === manifest.preparedRelease.sourceArchiveSha256,
        'Frontline pilot auth or source archive differs from preparation', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
    }
    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.TASK_CENTER_CI_BASE) {
        assertTaskCenterCiPayload(drift.taskCenterCiPayload);
        fail(stableJson(drift.migrationHashes) === stableJson(TASK_CENTER_CI_BASE.migrationHashes),
            'Task Center migration SQL changed after preparation', 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT');
    }
    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.PROFILE_EMPLOYEE_RELEASE) {
        assertProfileEmployeeAuthBlob(drift.profileEmployeeAuthBlob);
    }
    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.MY_DAY_PROFILE_RELEASE) {
        assertMyDayProfilePayload(drift.myDayProfilePayloadSha);
    }
    const taskKpiRelease = taskKpiReleaseFor(manifest.allowedProtectedWorkflow?.kind);
    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.BOOKING_PROFILE_08655) {
        fail(drift.bookingProfileTree === BOOKING_PROFILE_08655.payloadTree
            && drift.bookingProfileAuthBlob === BOOKING_PROFILE_08655.authBlob,
        'Booking profile payload or protected route drifted', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
        fail(stableJson(drift.migrationHashes) === stableJson(BOOKING_PROFILE_08655.migrationHashes),
            'Booking profile SQL changed', 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT');
    }
    if (taskKpiRelease) {
        fail(drift.taskKpi08421PayloadSha === taskKpiRelease.payloadSha
            && (!taskKpiRelease.authBlob || drift.taskKpiProfileAuthBlob === taskKpiRelease.authBlob),
            'Task KPI release differs from its reviewed payload or protected route', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
        assertEventGenixRemediationFailedCi(drift.taskKpi08421FailedCi, taskKpiRelease);
    }
    const eventGenix = eventGenixRemediationFor(manifest.allowedProtectedWorkflow?.kind);
    if (eventGenix) {
        assertEventGenixRemediationPayload(drift.eventGenixRemediationPayloadSha, eventGenix);
        assertEventGenixRemediationFailedCi(drift.eventGenixRemediationFailedCi, eventGenix);
    }
    const freelanceSchedule = freelanceScheduleReleaseFor(manifest.allowedProtectedWorkflow?.kind);
    if (freelanceSchedule) {
        assertFreelanceSchedulePayload(drift.freelanceSchedulePayloadSha, freelanceSchedule);
        assertFreelanceScheduleFailedCi(drift.freelanceScheduleFailedCi, freelanceSchedule);
    }
    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.PERFORMANCE_CI_RELEASE) {
        assertPerformanceCiWorkflowHashes(drift.workflowHashes);
        assertPerformanceCiRecovery(drift.performanceCiRecovery);
    }
    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.STAFF_DELETION_CI) {
        fail(drift.workflowHashes?.['.github/workflows/ci.yml'] === STAFF_DELETION_CI_HASH,
            'Staff deletion CI workflow differs from the reviewed content', 'PRODUCTION_BLOCK_PROTECTED_WORKFLOW_DRIFT');
    }
    if (taskKpiRelease || [PROTECTED_WORKFLOWS.FINANCE_MANUAL_QA, PROTECTED_WORKFLOWS.FREELANCE_SHIFT_BLOCKS,
        PROTECTED_WORKFLOWS.FREELANCE_CANCEL_424, PROTECTED_WORKFLOWS.PAYROLL_425_426, PROTECTED_WORKFLOWS.KLESHNYA_TABLES_DROP]
        .includes(manifest.allowedProtectedWorkflow?.kind)) {
        const expectedHashes = Object.fromEntries(manifest.migrationClassifications.map(item => [item.file, item.sqlHash]));
        fail(stableJson(drift.migrationHashes || {}) === stableJson(expectedHashes),
            'Protected migration SQL changed after exact authorization', 'PRODUCTION_BLOCK_MIGRATION_HASH_DRIFT');
    }
    if (manifest.allowedProtectedWorkflow?.kind === PROTECTED_WORKFLOWS.FREELANCE_SHIFT_BLOCKS) {
        assertFreelanceRecovery(drift.freelanceRecovery);
    }
    if (manifest.retryFrom) fail(drift.descendsFromRetry === true,
        'Finance retry no longer descends from its exact prior candidate', 'PRODUCTION_BLOCK_RETRY_SHA_INVALID');
    if (manifest.renewalFrom) fail(drift.descendsFromRenewal === true,
        'Finance renewal no longer descends from its exact failed candidate', 'PRODUCTION_BLOCK_RENEWAL_SHA_INVALID');
    fail(drift.descendsFromBase === true && gitIsSafeDescendant(manifest.initialHeadSha, drift.head, drift),
        'Candidate SHA is outside the authorized descendant envelope', 'PRODUCTION_BLOCK_SHA_DRIFT');
    fail(JSON.stringify(drift.migrations) === JSON.stringify(manifest.allowedMigrationFiles),
        'Migration set differs from the authorized envelope', 'PRODUCTION_BLOCK_MIGRATION_DRIFT', {
            expected: manifest.allowedMigrationFiles,
            actual: drift.migrations
        });
    return drift;
}

function gitIsSafeDescendant(initialHead, currentHead, drift) {
    if (currentHead === initialHead) return true;
    return drift.descendsFromInitial === true;
}

async function executeAction(options, runtime) {
    return withBlockFileLock(options.blockFile, blockFile => executeBlockAction({ ...options, blockFile }, runtime));
}

async function executeBlockAction(options, runtime) {
    const manifest = readBlockFile(options.blockFile);
    fail(!manifest.runtimeState?.supersededBy, 'Production block has been superseded by its exact continuation',
        'PRODUCTION_BLOCK_RETRY_SUPERSEDED');
    fail(options.confirmation === confirmationValue(manifest),
        'Execute requires the exact block confirmation', 'PRODUCTION_BLOCK_CONFIRMATION_INVALID');
    fail(!manifest.runtimeState?.deployment,
        'This exact release already reached deployment. Use release-resume.', 'PRODUCTION_BLOCK_RELEASE_RESUME_REQUIRED');
    const attempts = Number(manifest.runtimeState?.releaseAttempts || 0);
    fail(attempts < manifest.maxReleaseAttempts, 'Production block attempt budget is exhausted', 'PRODUCTION_BLOCK_ATTEMPT_BUDGET_EXHAUSTED');
    await assertExecuteDrift(manifest, runtime);
    if (typeof runtime.preflightExecution === 'function') await runtime.preflightExecution(manifest);
    if (options.dryRun) return sanitize({
        success: true,
        action: 'execute',
        dryRun: true,
        blockId: manifest.blockId,
        commands: runtime.plan(manifest)
    });
    manifest.runtimeState = {
        ...manifest.runtimeState,
        releaseAttempts: attempts + 1,
        ...(supportsReleaseResume(manifest) && {
            attemptHistory: [...(manifest.runtimeState?.attemptHistory || []), { attempt: attempts + 1, phase: 'preparing', startedAt: new Date().toISOString() }]
        }),
        lastAttemptAt: new Date().toISOString(),
        lastFailureCode: null
    };
    writeBlockFile(options.blockFile, manifest);
    try {
        const result = await runtime.execute(manifest, options.blockFile);
        manifest.runtimeState.releaseSha = result.releaseSha;
        manifest.runtimeState.releaseCompletedAt = manifest.runtimeState.releaseCompletedAt || new Date().toISOString();
        manifest.runtimeState.qa = result.qa || null;
        manifest.runtimeState.lastFailureCode = null;
        writeBlockFile(options.blockFile, manifest);
        return sanitize({ success: true, action: 'execute', blockId: manifest.blockId, attempt: attempts + 1, result });
    } catch (error) {
        if (!manifest.runtimeState.deployment) setAttemptState(manifest.runtimeState, 'pre-push-failed');
        manifest.runtimeState.lastFailureCode = error.code || 'PRODUCTION_BLOCK_EXECUTE_FAILED';
        writeBlockFile(options.blockFile, manifest);
        throw error;
    }
}

async function publishConfirmedNotes(manifest, blockFile, runtime) {
    const result = await runtime.publishNotes(manifest, blockFile);
    manifest.runtimeState.changelog = { status: 'published', ...result };
    writeBlockFile(blockFile, manifest);
    return manifest.runtimeState.changelog;
}

async function publishNotesAfterProof(manifest, blockFile, runtime) {
    try {
        return await publishConfirmedNotes(manifest, blockFile, runtime);
    } catch (error) {
        const changelog = { status: 'pending', reason: cleanText(error.message, 300) };
        manifest.runtimeState.changelog = changelog;
        writeBlockFile(blockFile, manifest);
        return changelog;
    }
}

async function publishNotesAction(options, runtime) {
    return withBlockFileLock(options.blockFile, async blockFile => {
        const manifest = readBlockFile(blockFile);
        fail(options.confirmation === confirmationValue(manifest),
            'Changelog retry requires the exact block confirmation', 'PRODUCTION_BLOCK_CONFIRMATION_INVALID');
        fail(manifest.runtimeState?.releaseCompletedAt && SHA_PATTERN.test(manifest.runtimeState?.releaseSha),
            'Changelog retry requires a completed deployment', 'PRODUCTION_BLOCK_RELEASE_SHA_MISSING');
        if (options.dryRun) return { success: true, action: 'publish-notes', dryRun: true };
        return sanitize({ success: true, action: 'publish-notes',
            result: await publishConfirmedNotes(manifest, blockFile, runtime) });
    });
}

async function releaseResumeAction(options, runtime) {
    return withBlockFileLock(options.blockFile, blockFile => releaseResumeBlockAction({ ...options, blockFile }, runtime));
}

async function releaseResumeBlockAction(options, runtime) {
    const blockFile = options.blockFile;
    const manifest = readBlockFile(blockFile);
    fail(options.confirmation === confirmationValue(manifest),
        'Release resume requires the exact block confirmation', 'PRODUCTION_BLOCK_CONFIRMATION_INVALID');
    fail(supportsReleaseResume(manifest) && !manifest.runtimeState?.supersededBy,
        'Release resume requires an ordinary, current release without migrations or writable QA',
        'PRODUCTION_BLOCK_RELEASE_RESUME_NOT_AUTHORIZED');
    const state = manifest.runtimeState;
    const deployment = state?.deployment;
    fail(SHA_PATTERN.test(deployment?.releaseSha || '') && SHA_PATTERN.test(deployment?.artifactBase || '')
        && ['awaiting-ci', 'pre-upload-failed', 'upload-starting', 'proof-pending', 'complete', ...(options.proofOnly ? ['push-starting'] : [])].includes(deployment.phase)
        && Number.isInteger(state.releaseAttempts) && state.releaseAttempts >= 1
        && state.releaseAttempts <= manifest.maxReleaseAttempts,
    'No resumable deployment is recorded on this block', 'PRODUCTION_BLOCK_RELEASE_RESUME_INVALID');
    const releaseSha = deployment.releaseSha;
    const result = { success: true, action: 'release-resume', releaseSha, blockId: manifest.blockId };
    const completed = deployment.phase === 'complete';
    if (completed && (!deployment.upload || !runtime.completeEvidence)
        && !options.proofOnly) return sanitize({ ...result, mode: 'already-complete', ciUrl: deployment.ciUrl,
        evidence: deployment.evidence, changelog: state.changelog });

    const drift = await assertExecuteDrift(manifest, runtime);
    fail(drift.head === releaseSha && redChangedPaths(drift.changedPaths).length === 0,
        'Resume requires the exact recorded release SHA and ordinary paths', 'PRODUCTION_BLOCK_RELEASE_SHA_DRIFT');
    const { mode, ciUrl } = await runtime.preflightReleaseResume(manifest, deployment);
    validateManifest(manifest);
    fail(!(options.proofOnly || completed) || mode === 'proof',
        'Recovery cannot upload a release', 'PRODUCTION_BLOCK_UPLOAD_UNCERTAIN');
    const reuseAttempt = deployment.phase === 'awaiting-ci' && deployment.attempt === state.releaseAttempts && !deployment.upload;
    if (mode === 'upload' && !reuseAttempt) {
        fail(state.releaseAttempts < manifest.maxReleaseAttempts,
            'Production block attempt budget is exhausted', 'PRODUCTION_BLOCK_ATTEMPT_BUDGET_EXHAUSTED');
    }
    if (options.dryRun) return sanitize({ ...result, dryRun: true, mode, ciUrl });

    if (mode === 'upload' && !reuseAttempt) {
        state.releaseAttempts += 1;
        state.lastAttemptAt = new Date().toISOString();
        state.attemptHistory = [...(state.attemptHistory || []), { attempt: state.releaseAttempts,
            releaseSha, artifactBase: deployment.artifactBase, phase: 'awaiting-ci', startedAt: state.lastAttemptAt }];
    }
    deployment.ciUrl = ciUrl;
    try {
        await finishReleaseUpload(manifest, blockFile, runtime, mode, { recovery: options.proofOnly });
    } catch (error) {
        state.lastFailureCode = error.code || 'PRODUCTION_BLOCK_RELEASE_RESUME_FAILED';
        writeBlockFile(blockFile, manifest);
        throw error;
    }
    const changelog = completed || options.proofOnly ? state.changelog : await publishNotesAfterProof(manifest, blockFile, runtime);
    return sanitize({ ...result, mode, ciUrl, attempt: state.releaseAttempts, evidence: deployment.evidence, changelog });
}

async function readRecoveryFacts(manifest, sha) {
    const remoteSha = remoteProductionSha();
    const live = await liveVersion(manifest.liveUrl);
    const deployments = readRailwayDeployments(manifest);
    const ciSha = sha && sha === remoteSha ? sha : remoteSha;
    const ci = [['ci.yml', 'CI'], ['runtime-artifact.yml', 'Runtime artifact smoke']].map(([workflowFile, workflowName]) => {
        const run = findExactCiRun(ciSha, { strictProduction: true, workflowFile, workflowName, attempts: 1 });
        return { workflowName, status: run?.status || 'not-observed', conclusion: run?.conclusion || null };
    });
    const latestLive = await liveVersion(manifest.liveUrl);
    fail(remoteProductionSha() === remoteSha && latestLive.commitSha === live.commitSha
        && latestLive.sourceBranch === live.sourceBranch && latestLive.deploymentMetadata?.complete === true,
    'Production changed while checking the stale lock', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
    const settled = new Set(['SUCCESS', 'FAILED', 'CRASHED', 'REMOVED', 'SKIPPED', 'CANCELED', 'CANCELLED']);
    return { remoteSha, live, ci, railwaySettled: deployments.length > 0 && deployments.every(item => settled.has(item.status)) };
}

async function recoverExecutionAction(options, runtime) {
    fail(Boolean(options.blockFile) && fs.existsSync(options.blockFile),
        'Production block file is unavailable', 'PRODUCTION_BLOCK_FILE_MISSING');
    const blockFile = fs.realpathSync(options.blockFile);
    const lockFile = blockFile + '.executing';
    const recoveryFile = blockFile + '.recovering';
    if (!options.dryRun) blockLock.takeLock(recoveryFile, blockLock.lockIdentity());
    try {
        const lockBytes = blockLock.checkOwner(lockFile, runtime.recoveryIdentity);
        const manifest = readBlockFile(blockFile);
        fail(options.confirmation === confirmationValue(manifest),
            'Recovery requires the exact block confirmation', 'PRODUCTION_BLOCK_CONFIRMATION_INVALID');
        fail(supportsReleaseResume(manifest) && !manifest.runtimeState?.supersededBy,
            'Only ordinary, current releases can recover automatically', 'PRODUCTION_BLOCK_RELEASE_RESUME_NOT_AUTHORIZED');
        const state = manifest.runtimeState;
        const deployment = state?.deployment;
        const attempt = state?.releaseAttempts;
        const attemptEntry = state?.attemptHistory?.find(entry => entry.attempt === attempt);
        const base = manifest.baseGitSha || manifest.baseLiveSha;
        fail(attemptEntry && Number.isSafeInteger(attempt) && attempt >= 1 && attempt <= manifest.maxReleaseAttempts,
            'No matching attempt journal; reconcile manually', 'PRODUCTION_BLOCK_LOCK_MANUAL_REVIEW');

        const drift = await assertExecuteDrift(manifest, runtime);
        fail(redChangedPaths(drift.changedPaths).length === 0, 'Protected path prevents automatic recovery',
            'PRODUCTION_BLOCK_RELEASE_RESUME_NOT_AUTHORIZED');
        if (deployment) {
            fail(SHA_PATTERN.test(deployment.releaseSha) && deployment.releaseSha === drift.head
                && deployment.artifactBase === base && attemptEntry.releaseSha === deployment.releaseSha
                && attemptEntry.artifactBase === base && attemptEntry.phase === deployment.phase,
            'Planned release differs from the journal or exact checkout', 'PRODUCTION_BLOCK_RELEASE_SHA_DRIFT');
        } else {
            fail(['preparing', 'pre-push-failed', 'abandoned-before-push'].includes(attemptEntry.phase)
                && drift.head === manifest.initialHeadSha,
            'No push plan and checkout is not the original candidate; reconcile manually', 'PRODUCTION_BLOCK_LOCK_MANUAL_REVIEW');
        }
        const { remoteSha, live, ci, railwaySettled } = await runtime.recoveryFacts(manifest, deployment?.releaseSha);
        fail(live.sourceBranch === manifest.allowedBranch && live.deploymentMetadata?.complete === true
            && (live.commitSha === manifest.baseLiveSha || live.commitSha === deployment?.releaseSha),
        'Live production changed or is unidentified', 'PRODUCTION_BLOCK_LIVE_BASE_DRIFT');
        fail(remoteSha === (deployment?.releaseSha || base),
            'Production ref changed or a started push cannot be resolved; reconcile manually', 'PRODUCTION_BLOCK_REMOTE_BASE_DRIFT');
        fail(railwaySettled, 'Railway has a pending or uncertain deployment; reconcile manually', 'PRODUCTION_BLOCK_UPLOAD_UNCERTAIN');

        let mode;
        if (!deployment) {
            mode = 'abandon-before-push';
        } else if (live.commitSha === deployment.releaseSha) {
            mode = 'proof';
        } else {
            fail(['push-starting', 'awaiting-ci'].includes(deployment.phase) && !deployment.upload
                && deployment.attempt === attempt,
            'A Railway upload may already have started; reconcile manually', 'PRODUCTION_BLOCK_UPLOAD_UNCERTAIN');
            mode = 'awaiting-ci';
        }

        validateManifest(manifest);
        blockLock.assertUnchanged(lockFile, lockBytes);
        const result = { success: true, action: 'recover-execution', blockId: manifest.blockId, attempt,
            releaseSha: deployment?.releaseSha, ci, dryRun: options.dryRun, mode };
        if (mode === 'proof') {
            // Reuse release-resume's exact check and proof while still holding the recovery lease.
            if (!options.dryRun && deployment.phase === 'push-starting') {
                deployment.phase = 'awaiting-ci';
                setAttemptState(state, 'awaiting-ci');
                writeBlockFile(blockFile, manifest);
            }
            const proof = await releaseResumeBlockAction({ ...options, blockFile, proofOnly: true }, runtime);
            result.evidence = proof.evidence;
        } else if (!options.dryRun) {
            if (mode === 'awaiting-ci') {
                deployment.phase = 'awaiting-ci';
                setAttemptState(state, 'awaiting-ci');
            } else {
                setAttemptState(state, 'abandoned-before-push');
            }
            writeBlockFile(blockFile, manifest);
        }

        if (!options.dryRun) {
            validateManifest(manifest);
            blockLock.assertUnchanged(lockFile, lockBytes);
            fs.unlinkSync(lockFile);
        }
        return sanitize(result);
    } finally {
        if (!options.dryRun) fs.unlinkSync(recoveryFile);
    }
}


async function qaResumeAction(options, runtime) {
    const manifest = readBlockFile(options.blockFile);
    fail(options.confirmation === confirmationValue(manifest),
        'QA resume requires the exact block confirmation', 'PRODUCTION_BLOCK_CONFIRMATION_INVALID');
    fail(manifest.allowedQaScope?.enabled === true,
        'Production block does not authorize QA', 'PRODUCTION_BLOCK_QA_NOT_AUTHORIZED');
    const releaseSha = String(manifest.runtimeState?.releaseSha || '').toLowerCase();
    fail(SHA_PATTERN.test(releaseSha),
        'QA resume requires a completed release with an exact SHA', 'PRODUCTION_BLOCK_RELEASE_SHA_MISSING');
    const result = await runtime.resumeQa(manifest, releaseSha);
    manifest.runtimeState.qa = result;
    manifest.runtimeState.qaLastAttemptAt = new Date().toISOString();
    writeBlockFile(options.blockFile, manifest);
    return sanitize({ success: true, action: 'qa-resume', blockId: manifest.blockId, releaseSha, result });
}

async function pilotFirstDeployAction(options, runtime) {
    return withBlockFileLock(options.blockFile, async blockFile => {
        const manifest = readBlockFile(blockFile);
        fail(manifest.allowedProtectedWorkflow?.kind === frontline.WORKFLOW
            && options.confirmation === confirmationValue(manifest),
        'Pilot upload requires the exact confirmed frontline release block', 'FRONTLINE_PILOT_CONFIRMATION_INVALID');
        const state = manifest.runtimeState;
        const releaseSha = manifest.preparedRelease.sha;
        const proofOnly = Boolean(state.pilotFirstDeployment);
        const phase = await runtime.preflightPilot(manifest, { dryRun: options.dryRun, proofOnly });
        if (options.dryRun) return sanitize({ success: true, action: 'pilot-first-deploy', dryRun: true, phase,
            operation: proofOnly ? 'verify-only' : 'first-upload',
            releaseSha, pilotTarget: manifest.allowedProtectedWorkflow.pilotTarget });
        fail(phase === 'ready' && state.releaseSha === releaseSha && state.releaseCompletedAt
            && state.releaseAttempts === 1,
        'Production proof must be recorded on this exact block before first pilot deployment', 'FRONTLINE_PILOT_PRIMARY_PROOF_REQUIRED');
        const ci = runtime.checkPilotCi(manifest);
        if (!proofOnly) {
            await runtime.uploadPilot(manifest, async () => {
                await runtime.preflightPilot(manifest, { dryRun: false, proofOnly: false });
                validateManifest(manifest);
                state.pilotFirstDeployment = { phase: 'upload-starting', startedAt: new Date().toISOString(), ...ci };
                writeBlockFile(blockFile, manifest);
            });
        }
        const proof = await runtime.provePilot(manifest);
        await runtime.preflightPilot(manifest, { dryRun: false, proofOnly: true });
        state.pilotFirstDeployment = { ...state.pilotFirstDeployment, phase: 'complete', proof };
        writeBlockFile(blockFile, manifest);
        return sanitize({ success: true, action: 'pilot-first-deploy', mode: proofOnly ? 'verify-only' : 'first-upload', proof, ...ci });
    });
}

function parseOptions(argv) {
    const args = [...argv];
    const action = cleanText(args[0] && !args[0].startsWith('-') ? args[0] : argValue(args, '--action', 'status'), 20).toLowerCase();
    fail(['prepare', 'status', 'execute', 'release-resume', 'qa-resume', 'publish-notes', 'pilot-first-deploy', 'reconcile-history', 'recover-execution'].includes(action),
        'Unsupported production block action', 'PRODUCTION_BLOCK_ACTION_INVALID');
    const actionOffset = args[0] && !args[0].startsWith('-') ? 1 : 0;
    const actionArgs = args.slice(actionOffset);
    const knownValueFlags = new Set([
        '--action',
        '--block-file',
        '--deployment-id',
        '--release-log',
        '--signed-proof',
        '--upload-receipt',
        '--record-dir',
        '--confirmation',
        '--validity-minutes',
        '--max-release-attempts',
        '--release-label',
        '--release-bump',
        '--release-notes-file',
        '--retry-from',
        '--retry-ci-run',
        '--renewal-from',
        '--renewal-ci-run',
        '--renewal-block',
        '--renewal-approved-at',
        '--protected-workflow',
        '--qa-scope',
        '--qa-scope-base64'
    ]);
    const hasKnownValueFlag = actionArgs.some(arg => knownValueFlags.has(arg) || [...knownValueFlags].some(flag => arg.startsWith(`${flag}=`)));
    const positionalArgs = hasKnownValueFlag ? [] : actionArgs.filter(arg => arg !== '--' && !arg.startsWith('-'));
    const blockFileValue = argValue(args, '--block-file') || (action === 'prepare' ? null : positionalArgs[0]);
    if (action !== 'prepare') fail(Boolean(blockFileValue), `${action} requires --block-file`, 'PRODUCTION_BLOCK_FILE_REQUIRED');
    const qaScopeBase64 = argValue(args, '--qa-scope-base64');
    const qaScopeValue = qaScopeBase64 ? decodeQaScope(qaScopeBase64) : argValue(args, '--qa-scope', 'none');
    const retryFrom = argValue(args, '--retry-from');
    const retryCiRun = argValue(args, '--retry-ci-run');
    const renewalFrom = argValue(args, '--renewal-from');
    const renewalCiRun = argValue(args, '--renewal-ci-run');
    const renewalBlock = argValue(args, '--renewal-block');
    const renewalApprovedAt = argValue(args, '--renewal-approved-at');
    fail((!retryFrom && !retryCiRun) || (action === 'prepare' && retryFrom && retryCiRun),
        'Finance retry flags require prepare and both prior manifest and CI run', 'PRODUCTION_BLOCK_RETRY_BINDING_INVALID');
    const renewalFields = [renewalFrom, renewalCiRun, renewalBlock, renewalApprovedAt];
    fail(renewalFields.every(value => !value) || (action === 'prepare' && renewalFields.every(Boolean) && !retryFrom && !retryCiRun),
        'Finance renewal requires prepare, all four exact renewal fields and no retry flags', 'PRODUCTION_BLOCK_RENEWAL_BINDING_INVALID');
    return {
        action,
        blockFile: blockFileValue ? path.resolve(blockFileValue) : null,
        ...(action === 'reconcile-history' && {
            deploymentId: argValue(args, '--deployment-id'),
            releaseLog: argValue(args, '--release-log'),
            signedProof: argValue(args, '--signed-proof'),
            uploadReceipt: argValue(args, '--upload-receipt'),
            recordDir: argValue(args, '--record-dir')
        }),
        confirmation: argValue(args, '--confirmation')
            || (['execute', 'release-resume', 'recover-execution', 'qa-resume', 'publish-notes'].includes(action) ? positionalArgs[1] : null),
        validityMinutes: Number(argValue(args, '--validity-minutes', '360')),
        maxReleaseAttempts: Number(argValue(args, '--max-release-attempts', '3')),
        releaseLabel: cleanText(argValue(args, '--release-label', 'Autonomy Hardening'), 120),
        releaseNotesFile: argValue(args, '--release-notes-file'),
        releaseBump: argValue(args, '--release-bump', 'patch'),
        retryFrom: retryFrom ? path.resolve(retryFrom) : null,
        retryCiRun,
        scheduleCiRecovery: action === 'prepare' && argPresent(args, '--schedule-ci-recovery'),
        renewalFrom: renewalFrom ? path.resolve(renewalFrom) : null,
        renewalCiRun,
        renewalBlock,
        renewalApprovedAt,
        protectedWorkflow: cleanText(argValue(args, '--protected-workflow', 'none'), 80),
        qaScope: parseQaScope(qaScopeValue),
        dryRun: argPresent(args, '--dry-run')
    };
}

async function execute(options, runtime) {
    if (options.action === 'reconcile-history') return reconcileHistoryAction(options, runtime);
    runtime ??= defaultRuntime();
    if (options.action === 'prepare') return prepareAction(options, runtime);
    if (options.action === 'status') return statusAction(options);
    if (options.action === 'publish-notes') return publishNotesAction(options, runtime);
    if (options.action === 'recover-execution') return recoverExecutionAction(options, runtime);
    if (options.action === 'release-resume') return releaseResumeAction(options, runtime);
    if (options.action === 'qa-resume') return qaResumeAction(options, runtime);
    if (options.action === 'pilot-first-deploy') return pilotFirstDeployAction(options, runtime);
    return executeAction(options, runtime);
}

function publicError(error) {
    return sanitize({ success: false, code: error?.code || 'PRODUCTION_BLOCK_FAILED', message: cleanText(error?.message, 500), details: error?.details });
}

async function main() {
    return execute(parseOptions(process.argv.slice(2)));
}

if (require.main === module) {
    main()
        .then(result => process.stdout.write(stableJson(result)))
        .catch(error => {
            process.stderr.write(stableJson(publicError(error)));
            process.exitCode = 1;
        });
}

module.exports = {
    assertExecuteDrift,
    taskKpiCiGitBase,
    assertHrPayrollProductionBase: assertPreparedProductionBase,
    assertPreparedProductionBase,
    assertRuntimeArtifactPushPaths,
    assertFailedFinanceRetryCi,
    assertHrPayrollCiResult,
    assertPerformanceCiResult,
    assertFailedPerformanceCiRun,
    selectHrPayrollCiRun,
    defaultBlockFile,
    decodeQaScope,
    execute,
    executeAction,
    findExactCiRun,
    findUnexpiredQaBlocker,
    financeQaPreflight,
    isReleaseArtifact,
    liveVersion,
    parseOptions,
    parseQaScope,
    prepareAction,
    preflightReleaseResume,
    releaseResumeAction,
    publicError,
    qaResumeAction,
    qaRunArgs,
    readBlockFile,
    runAuthorizedReleaseStage,
    releaseCommandPlan,
    resolveSpawnCommand,
    waitForProductionCi,
    withoutReleaseOverrides,
    resumeAuthorizedQa,
    statusAction,
    trustedQaPreflight,
    writeBlockFile
};
