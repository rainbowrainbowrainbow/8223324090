'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { getConfiguredUnitTestArgs, runUnitTests } = require('../scripts/run-unit-tests');

test('unit runner reads the explicit package test list without invoking a shell', () => {
    const packageJson = {
        scripts: {
            'test:unit:files': 'node scripts/run-unit-tests.js tests/first.test.js tests/second.test.js'
        }
    };
    assert.deepEqual(getConfiguredUnitTestArgs(packageJson), [
        'tests/first.test.js',
        'tests/second.test.js'
    ]);
});

test('unit runner rejects a missing or empty package test list', () => {
    assert.throws(() => getConfiguredUnitTestArgs({ scripts: {} }), /must define test:unit:files/);
    assert.throws(() => getConfiguredUnitTestArgs({
        scripts: { 'test:unit:files': 'node scripts/run-unit-tests.js ' }
    }), /file list is empty/);
});

for (const platform of ['win32', 'linux']) {
    test(`unit runner preserves all file arguments and uses the ${platform} concurrency policy`, () => {
        const files = ['tests/first.test.js', 'path with spaces/second.test.js'];
        const calls = [];
        const status = runUnitTests(files, {
            platform,
            spawnSyncImpl: (...args) => { calls.push(args); return { status: 0 }; }
        });
        assert.equal(status, 0);
        assert.equal(calls.length, 1, 'No automatic retries');
        const [binary, args, options] = calls[0];
        assert.equal(binary, process.execPath);
        assert.deepEqual(args, ['--test', ...(platform === 'win32' ? ['--test-concurrency=2'] : []), ...files]);
        assert.equal(options.shell, false);
        assert.equal(options.windowsHide, true);
        assert.equal(options.stdio, 'inherit');
        assert.deepEqual(files, ['tests/first.test.js', 'path with spaces/second.test.js']);
    });
}

test('unit runner rejects an empty list instead of discovering unrelated integration tests', () => {
    const errors = [];
    assert.equal(runUnitTests([], {
        spawnSyncImpl: () => assert.fail('Must not spawn without an explicit list'),
        reportError: message => errors.push(message)
    }), 1);
    assert.equal(errors.length, 1);
});

test('unit runner preserves a nonzero child exit status', () => {
    assert.equal(runUnitTests(['tests/first.test.js'], {
        spawnSyncImpl: () => ({ status: 17 })
    }), 17);
});

test('unit runner fails closed on launch failure, termination or missing status', () => {
    for (const result of [
        { status: null, error: { code: 'ENOENT' } },
        { status: null, signal: 'SIGTERM' },
        { status: null }
    ]) {
        const errors = [];
        assert.equal(runUnitTests(['tests/first.test.js'], {
            spawnSyncImpl: () => result,
            reportError: message => errors.push(message)
        }), 1);
        assert.equal(errors.length, 1);
    }
});

for (const failure of [false, true]) {
    test(`unit runner CLI executes an actual ${failure ? 'failing' : 'passing'} test without masking its result`, () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eventgenix unit runner '));
        const file = path.join(directory, 'probe.test.cjs');
        try {
            fs.writeFileSync(file, `const { test } = require('node:test');
                test('unit runner probe', () => { ${failure ? "throw new Error('expected fixture failure');" : ''} });`);
            // This verifies a separate CLI invocation, not a recursive node:test run.
            const env = { ...process.env };
            delete env.NODE_TEST_CONTEXT;
            const result = spawnSync(process.execPath, [path.resolve(__dirname, '../scripts/run-unit-tests.js'), file], {
                encoding: 'utf8', env, windowsHide: true, shell: false, timeout: 15000
            });
            assert.ifError(result.error);
            assert.equal(result.status, failure ? 1 : 0, result.stderr);
            assert.match(result.stdout, /# tests 1\b/);
            assert.match(result.stdout, failure ? /# fail 1\b/ : /# pass 1\b/);
        } finally {
            if (fs.existsSync(file)) fs.unlinkSync(file);
            fs.rmdirSync(directory);
        }
    });
}


test('CI unit inventory keeps required evidence and source checks registered exactly once', () => {
    const files = getConfiguredUnitTestArgs();
    for (const required of ['tests/education-close-evidence.test.js', 'tests/js-syntax-check.test.js']) {
        assert.equal(files.filter(file => file === required).length, 1,
            'Required CI unit gate must execute exactly once: ' + required);
    }
});

// A live test signs in to TEST_URL and writes there, or opens the database from the environment.
// Such a file must never run from plain `npm test`: on a release machine those variables can be set.
const LIVE_TARGET_ENV = /\b(?:TEST_URL|TEST_USER|TEST_PASS|BASE_URL|(?:[A-Z]+_)*DATABASE_URL|PG(?:HOST|PORT|USER|PASSWORD|DATABASE))\b/;

function liveTargetReads(file, seen = new Set()) {
    if (seen.has(file)) return [];
    seen.add(file);
    const source = fs.readFileSync(file, 'utf8');
    const reads = [
        ...source.matchAll(/process\.env(?:\.|\[\s*['"])(\w+)(?!\w)(?!['"\]\s]*=(?!=))/g),
        ...source.matchAll(/\{([^{}]*)\}\s*=\s*process\.env\b/g)
    ].filter(match => LIVE_TARGET_ENV.test(match[1])).map(match => `${path.basename(file)}: ${match[0]}`);
    // Shared helpers count too: tests/helpers.js is how the API tests reach a server.
    for (const [, request] of source.matchAll(/require\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
        let dependency;
        try { dependency = require.resolve(path.resolve(path.dirname(file), request)); } catch { continue; }
        const inTests = !path.relative(__dirname, dependency).startsWith('..');
        if (inTests && dependency.endsWith('.js')) reads.push(...liveTargetReads(dependency, seen));
    }
    return reads;
}

test('the extra unit list holds no test that can reach a server or a database from the environment', () => {
    const prefix = 'node scripts/run-unit-tests.js ';
    const command = require('../package.json').scripts['test:unit:more'];
    assert.ok(command.startsWith(prefix));
    const files = command.slice(prefix.length).trim().split(/\s+/);
    assert.ok(files.length > 0);
    for (const file of files) {
        assert.match(file, /^tests\/[\w-]+\.test\.js$/, 'Only plain unit files, no patterns or folders');
        assert.deepEqual(liveTargetReads(path.resolve(__dirname, '..', file)), [], `${file} is a live test: keep it out of npm test`);
    }
});

test('the live-test check recognises the API tests that use the shared helpers', () => {
    for (const file of ['customers.test.js', 'leads.test.js', 'tasks.test.js']) {
        assert.ok(liveTargetReads(path.join(__dirname, file)).length > 0, file);
    }
});
