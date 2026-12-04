#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const pkg = require('../package.json');
const {
    DEPLOYMENT_MANIFEST_FILENAME,
    writeDeploymentManifest,
    readDeploymentManifest
} = require('../services/releaseDeploymentManifest');

const DEFAULT_SERVICE = '8223324090';
const DEFAULT_ENVIRONMENT = 'production';
const DEFAULT_PROJECT = 'bc28b46c-d4bc-491c-893a-d8401c633668';
const DEFAULT_LIVE_URL = 'https://8223324090-production.up.railway.app';
const DEFAULT_POST_DEPLOY_SMOKE_ATTEMPTS = 36;
const DEFAULT_POST_DEPLOY_SMOKE_DELAY_MS = 5000;
const FULL_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/i;
const COMPLETE_DEPLOYMENT_METADATA_STATUSES = new Set(['railway', 'manifest']);
const REQUIRED_OMNI_CI_CHECK = 'Omni browser regression';
const PRE_UPLOAD_FAILURE_EXIT_CODE = 78;

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseVersion(value) {
    const match = String(value || '').trim().match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
    if (!match) return null;
    return match.slice(1, 4).map(part => Number(part));
}

function compareVersions(left, right) {
    const a = parseVersion(left);
    const b = parseVersion(right);
    if (!a || !b) throw new Error(`Cannot compare versions: ${left || '(missing)'} vs ${right || '(missing)'}`);
    for (let index = 0; index < 3; index += 1) {
        if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
    }
    return 0;
}

function envBoolean(value) {
    return ['1', 'true', 'yes'].includes(String(value || '').trim().toLowerCase());
}

function missingOptionValue(value) {
    const normalized = String(value || '').trim();
    return !normalized || normalized === 'true';
}

function normalizeCommit(value) {
    const commit = String(value || '').trim().toLowerCase();
    return FULL_COMMIT_SHA_PATTERN.test(commit) ? commit : '';
}

function githubRepositoryFromRemote(remoteUrl) {
    const value = String(remoteUrl || '').trim().replace(/[?#].*$/, '').replace(/\/$/, '');
    const match = value.match(/github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/i);
    if (!match) throw new Error('Could not resolve the GitHub repository from origin');
    return `${match[1]}/${match[2]}`;
}

function assertRequiredOmniCiCheck(payload, expectedSha, requiredName = REQUIRED_OMNI_CI_CHECK) {
    const sha = normalizeCommit(expectedSha);
    if (!sha) throw new Error('Omni CI proof requires an exact 40-character release SHA');
    if (!isPlainObject(payload) || !Array.isArray(payload.check_runs)) {
        throw new Error(`Required CI check "${requiredName}" result is unavailable`);
    }
    const namedRuns = payload.check_runs.filter(run => String(run?.name || '') === requiredName);
    const exactRuns = namedRuns.filter(run => normalizeCommit(run?.head_sha) === sha);
    if (!exactRuns.length) {
        if (namedRuns.length) throw new Error(`Required CI check "${requiredName}" belongs to a different SHA`);
        throw new Error(`Required CI check "${requiredName}" is missing for ${shortSha(sha)}`);
    }
    const latest = exactRuns.slice().sort((left, right) => {
        const leftTime = Date.parse(left.completed_at || left.started_at || '') || 0;
        const rightTime = Date.parse(right.completed_at || right.started_at || '') || 0;
        if (leftTime !== rightTime) return rightTime - leftTime;
        return Number(right.id || 0) - Number(left.id || 0);
    })[0];
    const status = String(latest.status || 'unknown').toLowerCase();
    const conclusion = String(latest.conclusion || 'unknown').toLowerCase();
    if (status !== 'completed' || conclusion !== 'success') {
        throw new Error(`Required CI check "${requiredName}" is ${status}/${conclusion} for ${shortSha(sha)}`);
    }
    return {
        name: requiredName,
        sha,
        status,
        conclusion,
        detailsUrl: String(latest.details_url || '')
    };
}

async function fetchRequiredOmniCiCheck(remoteUrl, expectedSha, options = {}) {
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== 'function') throw new Error('fetch is required to verify GitHub CI');
    const repository = githubRepositoryFromRemote(remoteUrl);
    const sha = normalizeCommit(expectedSha);
    if (!sha) throw new Error('Cannot query GitHub CI without an exact 40-character SHA');
    const apiBase = String(options.apiBase || 'https://api.github.com').replace(/\/$/, '');
    const url = `${apiBase}/repos/${repository}/commits/${sha}/check-runs?filter=latest&per_page=100`;
    const token = String(options.token || process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '').trim();
    const headers = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'eventgenix-release-helper',
        'X-GitHub-Api-Version': '2022-11-28'
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetchImpl(url, {
        headers,
        signal: options.signal || AbortSignal.timeout(15000)
    });
    if (!response || response.ok !== true) {
        throw new Error(`GitHub CI check lookup returned HTTP ${response?.status || 'unknown'}`);
    }
    let payload;
    try {
        payload = JSON.parse(await response.text());
    } catch {
        throw new Error('GitHub CI check lookup did not return JSON');
    }
    return assertRequiredOmniCiCheck(payload, sha);
}

function assertCompleteLiveDeploymentMetadata(live) {
    if (!isPlainObject(live)) throw new Error('Live /api/version did not return an object');
    if (!String(live.version || '').trim()) throw new Error('Live /api/version is missing version');
    if (!normalizeCommit(live.commitSha)) throw new Error('Live /api/version is missing a valid commitSha');
    if (!String(live.sourceBranch || '').trim()) throw new Error('Live /api/version is missing sourceBranch');
    const meta = live.deploymentMetadata;
    if (!isPlainObject(meta)) throw new Error('Live /api/version is missing deploymentMetadata');
    if (meta.complete !== true || !COMPLETE_DEPLOYMENT_METADATA_STATUSES.has(meta.status)) {
        throw new Error(`Live deployment metadata is not complete (${meta.status || 'unknown'})`);
    }
}

function liveDeploymentMetadataIsComplete(live) {
    try {
        assertCompleteLiveDeploymentMetadata(live);
        return true;
    } catch {
        return false;
    }
}

function assertPreDeployLiveSafety({
    live,
    localVersion,
    head,
    branch,
    remoteSha = null,
    recoverMissingLiveMetadataCommit = '',
    migrateLiveSourceBranchFrom = '',
    migrateLiveSourceBranchCommit = ''
}) {
    if (!isPlainObject(live)) throw new Error('Live /api/version did not return an object');
    if (!String(live.version || '').trim()) throw new Error('Live /api/version is missing version');
    const localHead = normalizeCommit(head);
    const metadataComplete = liveDeploymentMetadataIsComplete(live);
    const recoveryCommit = normalizeCommit(recoverMissingLiveMetadataCommit);
    const migrationFrom = String(migrateLiveSourceBranchFrom || '').trim();
    const migrationCommit = normalizeCommit(migrateLiveSourceBranchCommit);
    const migrationRequested = Boolean(migrationFrom || migrateLiveSourceBranchCommit);
    if (migrationRequested && (!migrationFrom || !migrationCommit)) {
        throw new Error('Live source branch migration requires both the previous branch and its exact 40-character live commit');
    }
    if (migrationRequested && recoveryCommit) {
        throw new Error('Live source branch migration cannot be combined with missing metadata recovery');
    }
    if (!metadataComplete && !recoveryCommit) assertCompleteLiveDeploymentMetadata(live);
    if (metadataComplete && recoveryCommit) {
        throw new Error('Refusing metadata recovery override because live deployment metadata is complete');
    }
    const liveCommit = metadataComplete ? normalizeCommit(live.commitSha) : recoveryCommit;
    if (!localHead) throw new Error('Local release HEAD is not an exact 40-character SHA');
    if (remoteSha !== null && normalizeCommit(remoteSha) !== localHead) {
        throw new Error(`Remote release branch is ${shortSha(remoteSha)}, but local HEAD is ${shortSha(localHead)}`);
    }
    const liveBranch = metadataComplete ? String(live.sourceBranch || '').trim() : branch;
    if (migrationRequested) {
        if (!metadataComplete) {
            throw new Error('Live source branch migration requires complete live deployment metadata');
        }
        if (migrationFrom === branch) {
            throw new Error('Live source branch migration target must differ from the previous branch');
        }
        if (liveBranch !== migrationFrom) {
            throw new Error(`Live source branch is "${liveBranch}", expected migration source "${migrationFrom}"`);
        }
        if (liveCommit !== migrationCommit) {
            throw new Error(`Live source branch migration commit is ${shortSha(liveCommit)}, expected ${shortSha(migrationCommit)}`);
        }
    } else if (metadataComplete && liveBranch !== branch) {
        throw new Error(`Live source branch is "${live.sourceBranch}", expected release branch "${branch}"`);
    }
    const versionComparison = compareVersions(localVersion, live.version);
    if (versionComparison < 0) {
        throw new Error(`Refusing to deploy v${localVersion} over newer live v${live.version}`);
    }
    if (!metadataComplete && versionComparison <= 0) {
        throw new Error('Refusing metadata recovery override unless local release version is newer than live');
    }
    if (migrationRequested && versionComparison <= 0) {
        throw new Error('Refusing live source branch migration unless local release version is newer than live');
    }
    if (versionComparison === 0 && liveCommit !== localHead) {
        throw new Error(`Refusing same-version deploy v${localVersion}: live is ${shortSha(liveCommit)}, release is ${shortSha(localHead)}`);
    }
    return {
        liveVersion: live.version,
        liveCommit,
        liveBranch,
        localVersion,
        head: localHead,
        branch,
        recoveredMissingLiveMetadata: !metadataComplete,
        migratingLiveSourceBranch: migrationRequested,
        previousLiveBranch: migrationRequested ? migrationFrom : ''
    };
}

function parseArgs(argv, env = process.env) {
    const options = {
        project: env.RELEASE_RAILWAY_PROJECT || env.RAILWAY_PROJECT_ID || DEFAULT_PROJECT,
        service: env.RELEASE_RAILWAY_SERVICE || env.RAILWAY_SERVICE || DEFAULT_SERVICE,
        environment: env.RELEASE_RAILWAY_ENVIRONMENT || env.RAILWAY_ENVIRONMENT || DEFAULT_ENVIRONMENT,
        branch: env.RELEASE_DEPLOY_BRANCH || env.npm_config_branch || '',
        commit: env.RELEASE_DEPLOY_COMMIT || env.npm_config_commit || '',
        message: env.RELEASE_DEPLOY_MESSAGE || env.npm_config_message || '',
        liveUrl: env.RELEASE_LIVE_URL || env.npm_config_live_url || DEFAULT_LIVE_URL,
        dryRun: envBoolean(env.npm_config_dry_run),
        parseOnly: env.RELEASE_RAILWAY_UP_PARSE_ONLY === 'true',
        skipRemoteCheck: envBoolean(env.npm_config_skip_remote_check),
        keepExport: env.RELEASE_RAILWAY_KEEP_EXPORT === 'true' || envBoolean(env.npm_config_keep_export),
        exportRoot: env.RELEASE_RAILWAY_EXPORT_ROOT || env.npm_config_export_root || '',
        recoverMissingLiveMetadataCommit: env.RELEASE_RECOVER_MISSING_LIVE_METADATA_COMMIT || env.npm_config_recover_missing_live_metadata_commit || '',
        migrateLiveSourceBranchFrom: env.RELEASE_MIGRATE_LIVE_SOURCE_BRANCH_FROM || env.npm_config_migrate_live_source_branch_from || '',
        migrateLiveSourceBranchCommit: env.RELEASE_MIGRATE_LIVE_SOURCE_BRANCH_COMMIT || env.npm_config_migrate_live_source_branch_commit || ''
    };

    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '--dry-run') {
            options.dryRun = true;
        } else if (arg === '--parse-only') {
            options.parseOnly = true;
        } else if (arg === '--skip-remote-check') {
            options.skipRemoteCheck = true;
        } else if (arg === '--keep-export') {
            options.keepExport = true;
        } else if (arg === '--export-root') {
            options.exportRoot = requireValue(argv, index += 1, arg);
        } else if (arg === '--service') {
            options.service = requireValue(argv, index += 1, arg);
        } else if (arg === '--project') {
            options.project = requireValue(argv, index += 1, arg);
        } else if (arg === '--environment') {
            options.environment = requireValue(argv, index += 1, arg);
        } else if (arg === '--branch') {
            options.branch = requireValue(argv, index += 1, arg);
        } else if (arg === '--commit') {
            options.commit = requireValue(argv, index += 1, arg);
        } else if (arg === '--recover-missing-live-metadata-commit') {
            options.recoverMissingLiveMetadataCommit = requireValue(argv, index += 1, arg);
        } else if (arg === '--migrate-live-source-branch-from') {
            options.migrateLiveSourceBranchFrom = requireValue(argv, index += 1, arg);
        } else if (arg === '--migrate-live-source-branch-commit') {
            options.migrateLiveSourceBranchCommit = requireValue(argv, index += 1, arg);
        } else if (arg === '--message') {
            options.message = requireValue(argv, index += 1, arg);
        } else if (arg === '--live-url') {
            options.liveUrl = requireValue(argv, index += 1, arg);
        } else if (isForwardedNpmConfigValue(arg, options)) {
            // npm on Windows/PowerShell can consume `--branch value` style flags
            // into npm_config_* env vars and append only the positional values.
            // Accept only exact values already represented in npm config; every
            // unrelated positional argument remains a hard failure.
            continue;
        } else if (applyForwardedNpmRunPositional(arg, options, env)) {
            continue;
        } else {
            fail(`Unknown argument: ${arg}`);
        }
    }

    return options;
}

function isForwardedNpmConfigValue(arg, options) {
    const value = String(arg || '').trim();
    if (!value || value.startsWith('--')) return false;
    return [
        options.branch,
        options.commit,
        options.message,
        options.liveUrl,
        options.project,
        options.service,
        options.environment,
        options.exportRoot,
        options.recoverMissingLiveMetadataCommit,
        options.migrateLiveSourceBranchFrom,
        options.migrateLiveSourceBranchCommit
    ].some(optionValue => value === String(optionValue || '').trim());
}

function applyForwardedNpmRunPositional(arg, options, env) {
    const value = String(arg || '').trim();
    if (!value || value.startsWith('--')) return false;
    if (missingOptionValue(options.branch) && /^[A-Za-z0-9._/-]+$/.test(value) && value.includes('/')) {
        options.branch = value;
        return true;
    }
    if (missingOptionValue(options.commit) && FULL_COMMIT_SHA_PATTERN.test(value)) {
        options.commit = value.toLowerCase();
        return true;
    }
    if (missingOptionValue(options.migrateLiveSourceBranchFrom)
        && !missingOptionValue(options.branch)
        && /^[A-Za-z0-9._/-]+$/.test(value)
        && value.includes('/')) {
        options.migrateLiveSourceBranchFrom = value;
        return true;
    }
    if (!missingOptionValue(options.migrateLiveSourceBranchFrom)
        && missingOptionValue(options.migrateLiveSourceBranchCommit)
        && FULL_COMMIT_SHA_PATTERN.test(value)) {
        options.migrateLiveSourceBranchCommit = value.toLowerCase();
        return true;
    }
    if (missingOptionValue(options.recoverMissingLiveMetadataCommit) && FULL_COMMIT_SHA_PATTERN.test(value)) {
        options.recoverMissingLiveMetadataCommit = value.toLowerCase();
        return true;
    }
    if (!env.RELEASE_LIVE_URL && (missingOptionValue(options.liveUrl) || options.liveUrl === DEFAULT_LIVE_URL) && /^https?:\/\//i.test(value)) {
        options.liveUrl = value;
        return true;
    }
    return false;
}

function requireValue(argv, index, flag) {
    const value = argv[index];
    if (!value || value.startsWith('--')) fail(`${flag} requires a value`);
    return value;
}

function fail(message) {
    throw new Error(message);
}

function commandText(command, args) {
    return [command, ...args].join(' ');
}

function resolveCommandExecutable(command, platform = process.platform, env = process.env, exists = fs.existsSync) {
    if (command === 'railway') {
        const explicit = String(env.RELEASE_RAILWAY_BIN || '').trim();
        if (explicit) {
            if (!exists(explicit)) fail(`RELEASE_RAILWAY_BIN does not exist: ${explicit}`);
            return explicit;
        }
    }
    if (platform !== 'win32') return command;
    if (command === 'git') return 'git.exe';
    if (command === 'tar') {
        const systemRoot = env.SystemRoot || env.WINDIR;
        if (!systemRoot || !path.win32.isAbsolute(systemRoot)) fail('Windows SystemRoot is required to resolve system tar.exe');
        const executable = path.win32.join(systemRoot, 'System32', 'tar.exe');
        if (!exists(executable)) fail(`Windows system tar.exe is unavailable: ${executable}`);
        return executable;
    }
    if (command !== 'railway') return command;

    const native = spawnSync('where.exe', ['railway.exe'], { encoding: 'utf8', windowsHide: true });
    const executableOnPath = native.status === 0 && native.stdout.split(/\r?\n/).map(value => value.trim()).find(Boolean);
    if (executableOnPath) return executableOnPath;
    const lookup = spawnSync('where.exe', ['railway.cmd'], {
        encoding: 'utf8',
        shell: false,
        windowsHide: true
    });
    const wrappers = lookup.status === 0
        ? String(lookup.stdout || '').split(/\r?\n/).map(value => value.trim()).filter(Boolean)
        : [];
    for (const wrapper of wrappers) {
        const executable = path.join(path.dirname(wrapper), 'node_modules', '@railway', 'cli', 'bin', 'railway.exe');
        if (fs.existsSync(executable)) return executable;
    }
    fail('Could not resolve native Railway CLI on Windows. Set RELEASE_RAILWAY_BIN to railway.exe.');
}

function run(command, args, options = {}) {
    const executable = resolveCommandExecutable(command);
    const result = spawnSync(executable, args, {
        encoding: 'utf8',
        shell: false,
        timeout: options.timeout,
        stdio: options.archiveFd !== undefined ? ['ignore', options.archiveFd, 'inherit']
            : options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
        env: { ...process.env, ...options.env }
    });
    if (result.error) fail(`${commandText(command, args)} failed: ${result.error.message}`);
    if (result.status !== 0) {
        const stderr = String(result.stderr || '').trim();
        fail(`${commandText(command, args)} exited ${result.status}${stderr ? `: ${stderr}` : ''}`);
    }
    return String(result.stdout || '').trim();
}

function git(args) {
    return run('git', args, { capture: true });
}

function gitExitStatus(args) {
    const executable = resolveCommandExecutable('git');
    const result = spawnSync(executable, args, {
        encoding: 'utf8',
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: process.env
    });
    if (result.error) fail(`${commandText('git', args)} failed: ${result.error.message}`);
    return result.status;
}

function assertCleanWorktree() {
    const status = git(['status', '--porcelain']);
    if (status) fail('Worktree is dirty. Use a clean release worktree before deploying.');
}

function assertSafeBranchName(branch) {
    if (!branch) fail('RELEASE_DEPLOY_BRANCH or --branch is required.');
    if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.includes('..') || branch.startsWith('/') || branch.endsWith('/')) {
        fail(`Unsafe deploy branch name: ${branch}`);
    }
}

function assertSafeRailwayTarget(options) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(options.project)) {
        fail(`Invalid Railway project ID: ${options.project || '(missing)'}`);
    }
    if (!options.service || !options.environment) {
        fail('Railway service and environment are required.');
    }
}

function normalizeLiveUrl(value) {
    let url;
    try {
        url = new URL(value);
    } catch {
        fail(`Invalid --live-url: ${value || ''}`);
    }
    if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
        fail('Release live URL must use HTTPS outside localhost.');
    }
    return url.origin;
}

function remoteBranchSha(branch) {
    const output = git(['ls-remote', 'origin', `refs/heads/${branch}`]);
    const sha = output.split(/\s+/)[0] || '';
    if (!/^[0-9a-f]{40}$/i.test(sha)) fail(`Could not resolve origin/${branch}`);
    return sha;
}

function assertReleaseDescendsFromLive(liveCommit, head) {
    const liveSha = normalizeCommit(liveCommit);
    const headSha = normalizeCommit(head);
    if (!liveSha || !headSha || liveSha === headSha) return;
    const status = gitExitStatus(['merge-base', '--is-ancestor', liveSha, headSha]);
    if (status !== 0) {
        fail(`Release HEAD ${shortSha(headSha)} is not a descendant of live SHA ${shortSha(liveSha)}. Rebase onto current production before deploying.`);
    }
}

function shortSha(sha) {
    return String(sha || '').slice(0, 8);
}

function assertSafeExportRoot(exportRoot) {
    const resolved = path.resolve(exportRoot);
    const allowedParents = [path.resolve(os.tmpdir()), path.resolve(process.cwd(), '.codex-temp')];
    const allowed = allowedParents.some(parent => resolved === parent || resolved.startsWith(parent + path.sep));
    if (!allowed) fail(`Refusing export root outside temp/.codex-temp: ${resolved}`);
    return resolved;
}

function validateExport(sourceDir, head, branch) {
    const packagePath = path.join(sourceDir, 'package.json');
    const indexPath = path.join(sourceDir, 'index.html');
    if (!fs.existsSync(packagePath)) fail('Clean export is missing package.json');
    if (!fs.existsSync(indexPath)) fail('Clean export is missing index.html');
    const exportedPkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
    if (exportedPkg.version !== pkg.version) {
        fail(`Clean export package.json version ${exportedPkg.version} does not match local ${pkg.version}`);
    }
    const indexHtml = fs.readFileSync(indexPath, 'utf8');
    if (!indexHtml.includes(`?v=${pkg.version}`) && !indexHtml.includes(`v${pkg.version}`)) {
        fail(`Clean export index.html does not expose v${pkg.version}`);
    }
    const manifestResult = readDeploymentManifest({ rootDir: sourceDir, expectedVersion: pkg.version });
    if (manifestResult.state !== 'valid'
        || manifestResult.manifest.commitSha !== head
        || manifestResult.manifest.sourceBranch !== branch) {
        fail(`Clean export ${DEPLOYMENT_MANIFEST_FILENAME} does not match release target.`);
    }
    const exportHead = run('git', ['rev-parse', head], { capture: true });
    if (exportHead !== head) fail(`Clean export source HEAD mismatch: ${exportHead} !== ${head}`);
}

function createCleanExport(head, branch, options, execute = run) {
    const exportBase = options.exportRoot
        ? assertSafeExportRoot(options.exportRoot)
        : fs.mkdtempSync(path.join(os.tmpdir(), `eventgenix-release-${shortSha(head)}-`));
    if (options.exportRoot) {
        if (fs.existsSync(exportBase) && fs.readdirSync(exportBase).length) {
            fail(`Export root already exists and is not empty: ${exportBase}`);
        }
        fs.mkdirSync(exportBase, { recursive: true });
    }
    const sourceDir = path.join(exportBase, 'source');
    const archivePath = path.join(exportBase, 'source.tar');
    fs.mkdirSync(sourceDir);
    try {
        execute('git', ['archive', '--format=tar', '--output', archivePath, head]);
        if (options.sourceArchiveSha256) {
            const actual = crypto.createHash('sha256').update(fs.readFileSync(archivePath)).digest('hex');
            if (actual !== options.sourceArchiveSha256) fail('Clean source archive differs from the approved artifact.');
        }
        execute('tar', ['-xf', archivePath, '-C', sourceDir]);
        fs.rmSync(archivePath, { force: true });
        const manifestInfo = writeDeploymentManifest(sourceDir, {
            applicationVersion: pkg.version,
            commitSha: head,
            sourceBranch: branch
        });
        validateExport(sourceDir, head, branch);
        return { sourceDir, exportBase, manifestPath: manifestInfo.filePath };
    } catch (error) {
        fs.rmSync(archivePath, { force: true });
        fs.rmSync(sourceDir, { recursive: true, force: true });
        if (!options.exportRoot) fs.rmdirSync(exportBase);
        throw error;
    }
}

function cleanupExport(exportInfo, options) {
    if (!exportInfo || options.keepExport) return;
    fs.rmSync(exportInfo.exportBase, { recursive: true, force: true });
}

function uploadCleanExport(exportInfo, options, message, archiveFd) {
    assertSafeRailwayTarget(options);
    run('railway', [
        'up',
        exportInfo.sourceDir,
        ...(archiveFd === undefined ? ['--ci'] : ['--detach', '--json']),
        '--path-as-root',
        '--project',
        options.project,
        '--service',
        options.service,
        '--environment',
        options.environment,
        '--message',
        message
    ], { archiveFd });
}

function sleep(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function waitForControlledDeployment(options, payload, corroborateCurrentDeployment) {
    const deadline = Date.now() + 20 * 60 * 1000;
    do {
        const deployments = JSON.parse(run('railway', ['deployment', 'list', '--project', options.project,
            '--environment', options.environment, '--service', options.service, '--limit', '25', '--json'],
        { capture: true, timeout: 30000 }));
        const matches = Array.isArray(deployments) && deployments.filter(item => item.id === payload.deploymentId);
        if (!matches || matches.length > 1) fail('Railway upload evidence is ambiguous');
        if (matches[0]?.status === 'SUCCESS') {
            corroborateCurrentDeployment(payload, deployments);
            return;
        }
        if (['FAILED', 'CRASHED', 'REMOVED', 'SKIPPED', 'CANCELED', 'CANCELLED'].includes(matches[0]?.status)) {
            fail('Exact Railway deployment did not succeed: ' + payload.deploymentId);
        }
        sleep(5000);
    } while (Date.now() < deadline);
    fail('Timed out waiting for exact Railway deployment: ' + payload.deploymentId);
}

function runPostDeploySmoke(liveUrl, head, branch) {
    let lastOutput = '';
    for (let attempt = 1; attempt <= DEFAULT_POST_DEPLOY_SMOKE_ATTEMPTS; attempt += 1) {
        const result = spawnSync(process.execPath, ['scripts/live-version-smoke.js', liveUrl], {
            cwd: process.cwd(),
            encoding: 'utf8',
            shell: false,
            env: {
                ...process.env,
                VERSION_SMOKE_EXPECT_COMMIT: head,
                VERSION_SMOKE_EXPECT_BRANCH: branch,
                VERSION_SMOKE_ALLOW_MISSING_METADATA: 'false',
                VERSION_SMOKE_RETRIES: '1',
                VERSION_SMOKE_TIMEOUT_MS: '10000',
                VERSION_SMOKE_RETRY_DELAY_MS: '0'
            }
        });
        if (result.status === 0) {
            const output = String(result.stdout || '').trim();
            if (output) console.log(`[release:railway-up] ${output}`);
            return;
        }
        lastOutput = String(result.stderr || result.stdout || '').trim();
        if (attempt < DEFAULT_POST_DEPLOY_SMOKE_ATTEMPTS) {
            console.warn(`[release:railway-up] post-deploy smoke attempt ${attempt}/${DEFAULT_POST_DEPLOY_SMOKE_ATTEMPTS} did not pass yet.`);
            sleep(DEFAULT_POST_DEPLOY_SMOKE_DELAY_MS);
        }
    }
    fail(`Post-deploy version smoke did not verify the uploaded artifact: ${lastOutput || 'no output'}`);
}

async function fetchLiveVersionSnapshot(liveUrl, options = {}) {
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== 'function') throw new Error('fetch is required to read live /api/version');
    const response = await fetchImpl(`${liveUrl}/api/version`, {
        headers: { Accept: 'application/json' },
        signal: options.signal
    });
    if (!response || response.ok !== true) {
        throw new Error(`Live /api/version returned HTTP ${response?.status || 'unknown'}`);
    }
    const text = await response.text();
    try {
        return JSON.parse(text);
    } catch {
        throw new Error('Live /api/version did not return JSON');
    }
}

async function main(onUploadStart) {
    const releaseEvidence = require('./production-release-evidence');
    const capture = process.env.RELEASE_EVIDENCE_CAPTURE ? JSON.parse(process.env.RELEASE_EVIDENCE_CAPTURE) : null;
    const keys = capture && releaseEvidence.readKeys(true);
    delete process.env[releaseEvidence.PUBLIC_KEY_FILE];
    delete process.env[releaseEvidence.PRIVATE_KEY_FILE];
    delete process.env.RELEASE_EVIDENCE_CAPTURE;
    const options = parseArgs(process.argv.slice(2));
    if (options.parseOnly) {
        console.log(JSON.stringify({
            branch: options.branch,
            commit: options.commit,
            liveUrl: options.liveUrl,
            dryRun: options.dryRun,
            skipRemoteCheck: options.skipRemoteCheck,
            project: options.project,
            service: options.service,
            environment: options.environment,
            recoverMissingLiveMetadataCommit: options.recoverMissingLiveMetadataCommit,
            migrateLiveSourceBranchFrom: options.migrateLiveSourceBranchFrom,
            migrateLiveSourceBranchCommit: options.migrateLiveSourceBranchCommit
        }));
        return;
    }
    assertSafeBranchName(options.branch);
    assertSafeRailwayTarget(options);
    assertCleanWorktree();
    const liveUrl = normalizeLiveUrl(options.liveUrl);

    const head = git(['rev-parse', 'HEAD']);
    const expectedCommit = options.commit || head;
    if (expectedCommit !== head) fail(`Expected commit ${expectedCommit} does not match local HEAD ${head}`);

    let remoteSha = null;
    if (!options.skipRemoteCheck) {
        remoteSha = remoteBranchSha(options.branch);
        if (remoteSha !== head) fail(`origin/${options.branch} is ${remoteSha}, but local HEAD is ${head}. Push and wait for CI first.`);
    }

    let omniCiProof = null;
    if (!options.dryRun) {
        const originUrl = git(['remote', 'get-url', 'origin']);
        omniCiProof = await fetchRequiredOmniCiCheck(originUrl, head);
        console.log(`[release:railway-up] requiredCI=${omniCiProof.name} ${omniCiProof.status}/${omniCiProof.conclusion} ${shortSha(omniCiProof.sha)}`);
    }

    const liveSnapshot = await fetchLiveVersionSnapshot(liveUrl);
    const preDeploy = assertPreDeployLiveSafety({
        live: liveSnapshot,
        localVersion: pkg.version,
        head,
        branch: options.branch,
        remoteSha,
        recoverMissingLiveMetadataCommit: options.recoverMissingLiveMetadataCommit,
        migrateLiveSourceBranchFrom: options.migrateLiveSourceBranchFrom,
        migrateLiveSourceBranchCommit: options.migrateLiveSourceBranchCommit
    });
    assertReleaseDescendsFromLive(preDeploy.liveCommit, head);

    const message = options.message || `Release v${pkg.version} ${pkg.eventGenix?.releaseLabel || pkg.name} (${shortSha(head)}; ${options.branch})`;
    console.log(`[release:railway-up] project=${options.project}`);
    console.log(`[release:railway-up] service=${options.service}`);
    console.log(`[release:railway-up] environment=${options.environment}`);
    console.log(`[release:railway-up] branch=${options.branch}`);
    console.log(`[release:railway-up] commit=${head}`);
    console.log(`[release:railway-up] manifest=${DEPLOYMENT_MANIFEST_FILENAME}`);
    console.log(`[release:railway-up] liveUrl=${liveUrl}`);
    if (preDeploy.recoveredMissingLiveMetadata) {
        console.log(`[release:railway-up] recoveredMissingLiveMetadataFrom=${preDeploy.liveCommit}`);
    }
    if (preDeploy.migratingLiveSourceBranch) {
        console.log(`[release:railway-up] migratingLiveSourceBranch=${preDeploy.previousLiveBranch} -> ${options.branch}`);
        console.log(`[release:railway-up] migrationLiveCommit=${preDeploy.liveCommit}`);
    }
    console.log(`[release:railway-up] message=${message}`);

    if (options.dryRun) {
        console.log('[release:railway-up] dry-run > git archive --format=tar HEAD + deployment manifest');
        console.log(`[release:railway-up] dry-run > railway up <clean-export> --ci --path-as-root --project ${options.project} --service ${options.service} --environment ${options.environment}`);
        console.log(`[release:railway-up] dry-run > VERSION_SMOKE_EXPECT_COMMIT=${head} VERSION_SMOKE_EXPECT_BRANCH=${options.branch} npm run version:smoke -- ${liveUrl}`);
        return;
    }

    if (capture) {
        const { context, file } = capture;
        if (!path.isAbsolute(file) || !file.endsWith('.log') || context.blockId !== process.env.CODEX_PRODUCTION_BLOCK_ID
            || context.manifestHash !== process.env.CODEX_PRODUCTION_BLOCK_HASH || context.releaseSha !== head
            || context.project !== options.project || context.environment !== options.environment
            || context.service !== options.service || context.branch !== options.branch || context.liveUrl !== liveUrl
            || options.skipRemoteCheck) fail('Invalid controlled upload evidence context');
        const help = run('railway', ['up', '--help'], { capture: true });
        if (!help.includes('--detach') || !help.includes('--json')) fail('Railway CLI does not support a structured upload receipt');
    }
    options.sourceArchiveSha256 = process.env.FRONTLINE_PILOT_SOURCE_ARCHIVE_SHA256;
    const exportInfo = createCleanExport(head, options.branch, options);
    try {
        console.log(`[release:railway-up] clean export=${exportInfo.sourceDir}`);
        onUploadStart();
        if (capture) {
            const payload = releaseEvidence.captureUpload(capture.file, capture.context, keys, fd =>
                uploadCleanExport(exportInfo, options, message, fd));
            console.log('[release:railway-up] deploymentId=' + payload.deploymentId);
            waitForControlledDeployment(options, payload, releaseEvidence.corroborateCurrentDeployment);
        } else {
            uploadCleanExport(exportInfo, options, message);
        }
        runPostDeploySmoke(liveUrl, head, options.branch);
    } finally {
        cleanupExport(exportInfo, options);
    }
}

if (require.main === module) {
    let uploadStarted = false;
    main(() => { uploadStarted = true; }).catch(error => {
        console.error(`[release:railway-up] ${error?.message || String(error)}`);
        const controlled = process.env.CODEX_PRODUCTION_BLOCK_ID && process.env.CODEX_PRODUCTION_BLOCK_HASH;
        process.exitCode = controlled && !uploadStarted ? PRE_UPLOAD_FAILURE_EXIT_CODE : 1;
    });
}

module.exports = {
    PRE_UPLOAD_FAILURE_EXIT_CODE,
    resolveCommandExecutable,
    parseArgs,
    assertSafeRailwayTarget,
    compareVersions,
    assertPreDeployLiveSafety,
    fetchLiveVersionSnapshot,
    githubRepositoryFromRemote,
    assertRequiredOmniCiCheck,
    fetchRequiredOmniCiCheck,
    validateExport,
    createCleanExport,
    cleanupExport,
    uploadCleanExport,
    runPostDeploySmoke
};
