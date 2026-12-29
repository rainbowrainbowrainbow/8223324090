'use strict';

// A failed request is not a refused session: no page may answer an outage with the login form.
// Browser proof on the real app: npm run test:browser:page-outage:isolated

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const AUTH = read('js/auth.js');

function source(name) {
    const start = AUTH.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
    assert.ok(start >= 0, `${name} is missing from js/auth.js`);
    return AUTH.slice(start, AUTH.indexOf('\n}\n', start) + 3);
}

function load(names, globals) {
    const context = vm.createContext({ setTimeout, PERMISSION_RETRY_DELAY_MS: 0, ...globals });
    vm.runInContext(names.map(source).join('\n'), context);
    return context;
}

function profileLoader(answers) {
    let calls = 0;
    const context = load(['hydrateBusinessOperatingProfile'], {
        window: { CrmBusinessContext: { hydrateProfile: async () => {
            const answer = answers[Math.min(calls++, answers.length - 1)];
            if (answer instanceof Error) throw answer;
            return answer;
        } } },
        captureAuthBootstrapSession: () => ({}),
        isAuthBootstrapSessionCurrent: () => true,
        authBootstrapSessionChangedError: stage => new Error(stage),
        localStorage: { setItem() {} },
        CONFIG: { STORAGE: { CURRENT_USER: 'user' } }
    });
    return { run: () => context.hydrateBusinessOperatingProfile({ id: 1 }), calls: () => calls };
}

const httpError = status => Object.assign(new Error('HTTP ' + status), { status });

test('the business profile survives one dropped request or server fault', async () => {
    for (const failure of [new TypeError('Failed to fetch'), httpError(500), httpError(502)]) {
        const loader = profileLoader([failure, { id: 'event_genix' }]);
        assert.equal((await loader.run()).id, 'event_genix');
        assert.equal(loader.calls(), 2);
    }
});

test('a refused business profile is not repeated, a lasting outage is marked for the page', async () => {
    for (const [failure, calls] of [[httpError(401), 1], [httpError(403), 1], [httpError(500), 2], [new TypeError('Load failed'), 2]]) {
        const loader = profileLoader([failure]);
        await assert.rejects(loader.run(), error => error === failure && error.bootstrapStage === 'business-profile');
        assert.equal(loader.calls(), calls);
    }
});

function recovery({ known = null, onLine = true } = {}) {
    const drawn = [];
    const context = load(['pageBootstrapFailure', 'handleTransientAuthSessionBootstrap'], {
        navigator: { onLine },
        window: { location: { reload() {} } },
        getApiAuthSessionFailure: () => known,
        isApiAuthSessionFailureTransient: failure => failure?.kind === 'transient',
        resetAuthenticatedRuntimeReady() {},
        showAuthenticatedPageShell() {},
        renderAuthSessionBootstrapError: options => drawn.push(options)
    });
    return { open: options => context.handleTransientAuthSessionBootstrap(options), drawn };
}

test('only a refused session may open the login form', () => {
    for (const error of [new TypeError('Failed to fetch'), httpError(500), httpError(502), new SyntaxError('Unexpected token <')]) {
        const page = recovery();
        assert.equal(page.open({ error }), true, error.message);
        assert.equal(page.drawn.length, 1);
        assert.equal(typeof page.drawn[0].retry, 'function');
    }
    for (const error of [httpError(401), httpError(403), null, undefined]) assert.equal(recovery().open({ error }), false);
    // The known reason of the session wins over whatever the page has caught.
    assert.equal(recovery({ known: { kind: 'terminal', code: 'auth_user_deactivated' } }).open({ error: new TypeError('x') }), false);
    assert.equal(recovery({ known: { kind: 'transient' } }).open({ error: httpError(401) }), true);
});

test('rights that did not load stop the page with a retry; an ended session is left to the login page', async () => {
    for (const [permissions, terminal, cards] of [[{ actions: {} }, false, 0], [null, false, 1], [null, true, 0]]) {
        const drawn = [];
        const context = load(['requireActionPermissions'], {
            window: { location: { reload() {} } },
            hydrateActionPermissions: async () => permissions,
            isApiAuthSessionFailureTerminal: () => terminal,
            showAuthenticatedPageShell: options => assert.equal(options.markRuntimeReady, false),
            renderPermissionBootstrapError: options => drawn.push(options)
        });
        assert.equal(await context.requireActionPermissions({ id: 1 }), permissions);
        assert.equal(drawn.length, cards);
        if (cards) assert.equal(drawn[0].containerId, 'main-content');
    }
});

const PAGE_SOURCES = [
    ...fs.readdirSync(ROOT).filter(name => name.endsWith('.html')),
    ...fs.readdirSync(path.join(ROOT, 'js')).filter(name => name.endsWith('.js')).map(name => 'js/' + name)
].filter(name => name !== 'js/chat-page.js'); // The chat is owned by another change; see its handoff.

test('no page ignores rights that did not load', () => {
    for (const file of PAGE_SOURCES) {
        for (const line of read(file).split('\n')) {
            assert.doesNotMatch(line.replace(/^\s*if \(typeof hydrateActionPermissions === 'function'\) /, ''),
                /^\s*await hydrateActionPermissions\(/, `${file}: use requireActionPermissions so an outage offers a retry`);
        }
    }
});

test('a catch block that opens the login form first says what it has caught', () => {
    const offenders = [];
    for (const file of PAGE_SOURCES) {
        const code = read(file);
        for (const match of code.matchAll(/\n( *)\} catch(?: \((\w+)\))? \{\n/g)) {
            const end = code.indexOf(`\n${match[1]}}`, match.index + match[0].length);
            const body = code.slice(match.index + match[0].length, end);
            if (!/location\.(?:href = |assign\(|replace\()'\/'/.test(body)) continue;
            const named = match[2] && (new RegExp(`handleTransientAuthSessionBootstrap\\(\\{\\s*error(?:: ${match[2]})?,`).test(body)
                || new RegExp(`${match[2]}\\??\\.(?:status === 401|message === 'Invalid token')`).test(body));
            if (!named) offenders.push(`${file}:${code.slice(0, match.index).split('\n').length + 1}`);
        }
    }
    assert.deepEqual(offenders, []);
});
