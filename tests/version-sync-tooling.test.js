const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    collectVersionedAssetFiles,
    expectedAssetVersion,
    replaceAssetVersions,
    shouldSkipVersionedAssetDir,
    syncCheckboxStatusText,
    versionedHtmlContractProblems
} = require('../scripts/version-sync');

function versionedAsset(ref, version) {
    return `${ref}?${'v='}${version}`;
}

test('version asset scanner skips generated dirs and inaccessible directories', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'event-genix-version-sync-'));

    for (const dir of [
        'js',
        'public',
        'tmp/pymupdf/bin',
        'output/playwright',
        'test-results/run',
        '.codex-temp/release-copy',
        'node_modules/pkg',
        '.git/hooks',
        'locked'
    ]) {
        fs.mkdirSync(path.join(root, dir), { recursive: true });
    }

    fs.writeFileSync(path.join(root, 'index.html'), `<script src="${versionedAsset('js/app.js', '1.2.3')}"></script>`);
    fs.writeFileSync(path.join(root, 'js/app.js'), `import "${versionedAsset('./feature.js', '1.2.3')}";`);
    fs.writeFileSync(path.join(root, 'public/page.html'), `<link href="${versionedAsset('page.css', '1.2.3')}">`);
    fs.writeFileSync(path.join(root, 'tmp/pymupdf/bin/stale.html'), `<script src="${versionedAsset('old.js', '0.0.1')}"></script>`);
    fs.writeFileSync(path.join(root, 'output/playwright/harness.html'), `<script src="${versionedAsset('old.js', '0.0.1')}"></script>`);
    fs.writeFileSync(path.join(root, 'test-results/run/harness.html'), `<script src="${versionedAsset('old.js', '0.0.1')}"></script>`);
    fs.writeFileSync(path.join(root, '.codex-temp/release-copy/index.html'), `<script src="${versionedAsset('old.js', '0.0.1')}"></script>`);
    fs.writeFileSync(path.join(root, 'node_modules/pkg/index.js'), 'module.exports = "ignored";');
    fs.writeFileSync(path.join(root, '.git/hooks/pre-commit.js'), 'module.exports = "ignored";');

    const originalReaddirSync = fs.readdirSync;
    fs.readdirSync = function guardedReaddirSync(dir, options) {
        if (path.normalize(dir) === path.join(root, 'locked')) {
            const err = new Error('Access denied');
            err.code = 'EACCES';
            throw err;
        }
        return originalReaddirSync.call(this, dir, options);
    };
    t.after(() => {
        fs.readdirSync = originalReaddirSync;
    });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    assert.equal(shouldSkipVersionedAssetDir('tmp'), true);
    assert.equal(shouldSkipVersionedAssetDir('output'), true);
    assert.equal(shouldSkipVersionedAssetDir('test-results'), true);
    assert.equal(shouldSkipVersionedAssetDir('.codex-temp'), true);
    assert.equal(shouldSkipVersionedAssetDir('public'), false);

    assert.deepEqual(
        collectVersionedAssetFiles(root, [], root),
        ['index.html', 'js/app.js', 'public/page.html']
    );
});

test('version sync owns both Checkbox release package markers', () => {
    const stale = [
        '- Release package baseline prepared for this handoff: `0.80.141` (`Old Release`).',
        '- Release `0.80.141` is the package baseline prepared in this handoff.'
    ].join('\n');

    const synced = syncCheckboxStatusText(stale, '0.80.142', 'Trusted QA Lifecycle Hardening');

    assert.match(synced, /Release package baseline prepared for this handoff: `0\.80\.142` \(`Trusted QA Lifecycle Hardening`\)\./);
    assert.match(synced, /Release `0\.80\.142` is the package baseline prepared in this handoff\./);
    assert.doesNotMatch(synced, /0\.80\.141/);
});

test('successive version bumps replace both markers after labels containing parentheses', () => {
    const markers = (version, label) => [
        'Before',
        `- Release package baseline prepared for this handoff: \`${version}\` (\`${label}\`).`,
        `- Release \`${version}\` is the package baseline prepared in this handoff.`,
        'After'
    ].join('\r\n');
    const first = syncCheckboxStatusText(markers('1.0.0', 'Start'), '1.0.1', 'Release (chat)');
    assert.equal(first, markers('1.0.1', 'Release (chat)'));
    assert.equal(syncCheckboxStatusText(first, '1.0.2', 'Next patch'), markers('1.0.2', 'Next patch'));
});

test('version sync rejects an incomplete marker pair instead of reporting a partial fix', () => {
    for (const onlyMarker of [
        '- Release package baseline prepared for this handoff: `1.0.0` (`Start`).',
        '- Release `1.0.0` is the package baseline prepared in this handoff.'
    ]) {
        assert.throws(() => syncCheckboxStatusText(onlyMarker, '1.0.1', 'Next patch'), /release package markers/);
    }
});

test('pages keep the token, scripts keep the number', () => {
    const page = `<link href="${versionedAsset('css/base.css', '1.2.3')}"><script>load('${versionedAsset('/js/auth.js', '1.2.2')}')</script>`;
    const token = versionedAsset('', '__APP_VERSION__');
    assert.equal(expectedAssetVersion('index.html', '1.2.4'), '__APP_VERSION__');
    assert.equal(expectedAssetVersion('js/a.js', '1.2.4'), '1.2.4');

    const synced = replaceAssetVersions(page, expectedAssetVersion('index.html', '1.2.4'));
    assert.equal(synced.wrong, 2);
    assert.equal(synced.text, `<link href="css/base.css${token}"><script>load('/js/auth.js${token}')</script>`);
    // A second run finds nothing, so a release leaves the pages alone.
    assert.equal(replaceAssetVersions(synced.text, '__APP_VERSION__').wrong, 0);

    // Nothing renders a script: the token there would reach the browser.
    const script = replaceAssetVersions(`img.src = "/images/a.png${token}"`, expectedAssetVersion('js/a.js', '1.2.4'));
    assert.equal(script.wrong, 1);
    assert.equal(script.text, `img.src = "/images/a.png${versionedAsset('', '1.2.4')}"`);
    // Other marks are not release numbers.
    assert.equal(replaceAssetVersions(`<img src="a.png${versionedAsset('', 'brand-07')}">`, '__APP_VERSION__').total, 0);
});

test('version check rejects a server that can hand out a page past the version step', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const serve = 'app.use(versionedHtml.serveVersionedHtml(__dirname));';
    const rootStatic = 'app.use(express.static(path.join(__dirname)));';
    assert.deepEqual(versionedHtmlContractProblems(server), []);
    assert.equal(versionedHtmlContractProblems(server.replace('versionedHtml.extendSendFile(app);', '')).length, 1);
    assert.equal(versionedHtmlContractProblems(server.replace(serve, '')).length, 1);
    assert.equal(versionedHtmlContractProblems(
        server.replace(serve, '').replace(rootStatic, `${rootStatic}\n${serve}`)).length, 1);
});
