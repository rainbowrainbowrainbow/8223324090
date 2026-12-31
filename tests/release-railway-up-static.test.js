'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');

test('Railway release helper deploys a pushed clean artifact with manifest and mandatory live proof', () => {
    const scriptPath = path.join(ROOT, 'scripts', 'railway-release-up.js');
    const script = fs.readFileSync(scriptPath, 'utf8');
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');

    assert.match(pkg.scripts['release:railway-up'], /scripts\/railway-release-up\.js/);
    assert.match(pkg.scripts['release:railway-up:branch'], /scripts\/railway-release-up\.js --branch$/);
    assert.match(pkg.scripts['release:railway-up:dry-run:branch'], /scripts\/railway-release-up\.js --dry-run --branch$/);
    assert.match(script, /git\(\['status', '--porcelain'\]\)/);
    assert.match(script, /git\(\['ls-remote', 'origin'/);
    assert.match(script, /writeDeploymentManifest\(sourceDir/);
    assert.match(script, /readDeploymentManifest\(\{ rootDir: sourceDir/);
    assert.match(script, /DEPLOYMENT_MANIFEST_FILENAME/);
    assert.match(script, /runPostDeploySmoke\(liveUrl, head, options\.branch\)/);
    assert.match(script, /RELEASE_RAILWAY_UP_PARSE_ONLY/);
    assert.match(script, /options\.parseOnly/);
    assert.match(script, /const DEFAULT_POST_DEPLOY_SMOKE_ATTEMPTS = 36;/);
    assert.match(script, /const DEFAULT_POST_DEPLOY_SMOKE_DELAY_MS = 5000;/);
    assert.match(script, /const DEFAULT_PROJECT = '[0-9a-f-]{36}';/);
    assert.match(script, /RELEASE_RAILWAY_PROJECT \|\| env\.RAILWAY_PROJECT_ID \|\| DEFAULT_PROJECT/);
    assert.match(script, /assertSafeRailwayTarget\(options\)/);
    assert.match(script, /fetchLiveVersionSnapshot\(liveUrl\)/);
    assert.match(script, /assertPreDeployLiveSafety\(\{/);
    assert.match(script, /assertReleaseDescendsFromLive\(preDeploy\.liveCommit, head\)/);
    assert.match(script, /fetchRequiredOmniCiCheck\(originUrl, head\)/);
    assert.match(script, /Required CI check/);
    assert.match(script, /merge-base', '--is-ancestor'/);
    assert.match(script, /Refusing same-version deploy/);
    assert.match(script, /Refusing to deploy v\$\{localVersion\} over newer live/);
    assert.match(script, /Live deployment metadata is not complete/);
    assert.match(script, /--migrate-live-source-branch-from/);
    assert.match(script, /--migrate-live-source-branch-commit/);
    assert.match(script, /migration requires both the previous branch and its exact 40-character live commit/);
    assert.match(script, /unless local release version is newer than live/);
    assert.match(script, /VERSION_SMOKE_EXPECT_COMMIT: head/);
    assert.match(script, /VERSION_SMOKE_EXPECT_BRANCH: branch/);
    assert.match(script, /VERSION_SMOKE_ALLOW_MISSING_METADATA: 'false'/);
    assert.match(script, /git archive/);
    assert.match(script, /createCleanExport/);
    assert.match(script, /validateExport/);
    assert.match(script, /'up',\s*\n\s*exportInfo\.sourceDir,\s*\n\s*\.\.\.\(archiveFd === undefined \? \['--ci'\] : \['--detach', '--json'\]\),\s*\n\s*'--path-as-root',\s*\n\s*'--project',\s*\n\s*options\.project/);
    assert.match(script, /dry-run > railway up <clean-export> --ci --path-as-root/);
    assert.match(script, /shell:\s*false/);
    assert.doesNotMatch(script, /'variable',\s*\n\s*'set'/);
    assert.doesNotMatch(script, /RELEASE_DEPLOY_COMMIT=\$\{head\}/);
    assert.doesNotMatch(script, /RELEASE_DEPLOY_BRANCH=\$\{options\.branch\}/);
    assert.doesNotMatch(script, /--skip-variable-set|--no-clean-export/);
    assert.doesNotMatch(pkg.scripts['release:railway-up'], /migrate-live-source-branch/);
    assert.equal(pkg.scripts['test:browser:omni'], 'npm exec --yes --package=playwright -c "node tests/browser/omni-responsive-browser-smoke.js"');
    assert.match(ci, /omni-browser:\s*\n\s*name: Omni browser regression/);
    assert.match(ci, /name: Run Omni browser regression\s*\n\s*run: npm run test:browser:omni/);
    assert.match(ci, /name: Upload Omni browser diagnostics\s*\n\s*if: always\(\)/);
    assert.match(ci, /name: omni-browser-\$\{\{ github\.sha \}\}/);
    assert.doesNotMatch(ci, /^\s+paths(?:-ignore)?:/m);
});

test('runtime workflow probe emits the build decision for real Git snapshots', t => {
    const { execFileSync } = require('node:child_process');
    const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'runtime-inputs-'));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
    git('init', '--quiet', '--object-format=sha1');
    const snapshot = (file, content) => {
        fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
        fs.writeFileSync(path.join(cwd, file), content);
        git('add', '--', file);
        return git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
            'commit-tree', git('write-tree'), '-m', 'fixture');
    };
    const probe = (event, head) => {
        const eventPath = path.join(cwd, 'event.json');
        fs.writeFileSync(eventPath, JSON.stringify(event));
        return execFileSync(process.execPath, [path.join(ROOT, 'scripts/runtime-artifact-inputs.js')], {
            cwd, encoding: 'utf8', env: { ...env, GITHUB_EVENT_PATH: eventPath, GITHUB_SHA: head }
        }).trim();
    };

    const before = snapshot('package.json', '{"version":"0.86.70"}');
    const release = snapshot('package.json', '{"version":"0.86.71"}');
    const ordinary = snapshot('README.md', 'notes');
    assert.equal(probe({ before, ref: 'refs/heads/codex/eventgenix-production' }, release), 'build=true');
    assert.equal(probe({ before: release, pull_request: { base: { sha: before } } }, release), 'build=true');
    assert.equal(probe({ before: release }, ordinary), 'build=false');
    for (const base of [undefined, '0'.repeat(40), 'invalid', 'f'.repeat(40)]) {
        assert.equal(probe({ before: base }, ordinary), 'build=true');
    }
    const packaging = snapshot('package.json', '{"version":"0.86.71","main":"server.js"}');
    assert.equal(probe({ before: ordinary }, packaging), 'build=true');
    const workflow = snapshot('.github/workflows/runtime-artifact.yml', '# changed workflow');
    assert.equal(probe({ before: packaging }, workflow), 'build=true');
    const script = snapshot('scripts/runtime-artifact-inputs.js', '// changed probe');
    assert.equal(probe({ before: workflow }, script), 'build=true');
    const malformed = snapshot('package.json', '{');
    assert.equal(probe({ before: script }, malformed), 'build=true');
});
