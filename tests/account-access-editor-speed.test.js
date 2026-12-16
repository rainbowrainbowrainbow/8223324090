'use strict';

// Access editor speed (live QA 2026-12-16: 10–15 s to open for a senior_manager with membership scope).
// The editor must load its data in one network wave and render the opened state once, without
// changing which requests it sends or what it shows.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

const MEMBERSHIP = { role: 'senior_manager', extraRoles: [], pageAllowlist: [], pageDenylist: [], actionAllowlist: [], actionDenylist: [],
    isDefault: true, isActive: true, organizationRole: 'member' };

function accessProfile() {
    return { userId: 42, canEditAccount: true, membershipContextKeys: ['event_genix'], organizations: [{ id: 7, name: 'Fixture Organization', businesses: [
        { id: 11, contextKey: 'event_genix', label: 'Fixture Park', status: 'active', accessMode: 'membership', membership: MEMBERSHIP,
            canEdit: true, canDeactivate: true, canManageOrganizationRole: false }
    ] }] };
}

function catalogItems(count = 130) {
    return Array.from({ length: count }, (_, index) => index % 3 === 0
        ? { type: 'page', key: `/fixture-${index}`, label: `Розділ ${index}`, group: 'Розділи', defaultRoles: ['senior_manager'], explicitAllow: true }
        : { type: 'action', key: `fixture.action.${index}`, label: `Дія ${index}`, group: index % 2 ? 'HR' : 'Продажі',
            defaultRoles: index % 5 ? ['senior_manager'] : ['admin'], delegable: true, explicitAllow: true });
}

function explainFor(items, business = 'event_genix') {
    return {
        userId: 42, requestedBusinessContext: business, businessContext: business, accessMode: 'membership',
        membershipOverridesAccount: true, status: { state: 'ready' }, effective: { role: 'senior_manager', extraRoles: [] },
        items: items.map(item => ({ id: `${item.type}:${item.key}`, allowed: item.defaultRoles.includes('senior_manager'),
            source: item.defaultRoles.includes('senior_manager') ? 'role_preset' : 'default_deny', sourceRole: null,
            reason: 'granted_by_role_preset', origin: 'business_membership', narrowing: [], warnings: [], notes: [] })),
        scopes: {}, hrTabs: [], counts: { warnings: 0 },
        businessOptions: [{ key: business, label: 'Fixture Park', accessMode: 'membership' }]
    };
}

function editorWindow() {
    const dom = new JSDOM('<!doctype html><body><button id="opener">Відкрити</button><main id="page">HR</main></body>', {
        url: 'http://localhost/hr', runScripts: 'outside-only', pretendToBeVisual: true
    });
    const { window } = dom;
    window.eval(read('js/account-access-editor.js'));
    const requests = [];
    const items = catalogItems();
    window.getAuthHeaders = () => ({ 'Content-Type': 'application/json', 'X-Business-Context': 'dar', 'X-Business-Scope': 'all' });
    window.apiFetchWithAuthRetry = async url => {
        requests.push(url);
        await new Promise(resolve => setTimeout(resolve, 5));
        const business = new URL(url, 'http://localhost').searchParams.get('business') || 'event_genix';
        const body = url.includes('/access-profile') ? { success: true, accessProfile: accessProfile() }
            : url.includes('/effective-access') ? { success: true, effectiveAccess: explainFor(items, business) }
                : { success: true, history: [] };
        return { ok: true, status: 200, async json() { return body; } };
    };
    return { window, requests, items };
}

function openOptions(window, items, extra = {}) {
    return {
        opener: window.document.getElementById('opener'),
        user: { id: 42, username: 'fixture_senior' },
        catalog: { items },
        preferBusinessContexts: ['event_genix'],
        initial: { role: 'senior_manager', businessContexts: ['event_genix'], defaultBusinessContext: 'event_genix' },
        roles: [{ value: 'senior_manager', label: 'Старший менеджер' }, { value: 'admin', label: 'Адміністратор' }],
        roleLabels: { senior_manager: 'Старший менеджер' },
        businesses: [{ key: 'event_genix', label: 'Fixture Park' }],
        onSave: async () => ({ success: true }),
        ...extra
    };
}

function countRenders(window) {
    let renders = 0;
    const observer = new window.MutationObserver(records => {
        if (records.some(record => record.target.id === 'accountAccessEditorRoot' && record.type === 'childList')) renders += 1;
    });
    observer.observe(window.document.body, { childList: true, subtree: true });
    return { get count() { return renders; }, stop: () => observer.disconnect() };
}

async function settle(window, predicate) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
        if (predicate()) return;
        await new Promise(resolve => window.setTimeout(resolve, 5));
    }
    throw new Error('editor did not settle');
}

test('prefetch starts the business-access profile and the server explain together, with the editor transport', () => {
    const { window, requests } = editorWindow();
    const sent = [];
    window.apiFetchWithAuthRetry = (url, options) => { sent.push({ url, options }); return new Promise(() => {}); };
    const prefetch = window.AccountAccessEditor.prefetch({ userId: 42, preferBusinessContexts: ['event_genix', 'dar'] });
    assert.deepEqual(sent.map(item => item.url), [
        '/api/organizations/members/42/access-profile',
        '/api/users/42/effective-access?business=event_genix'
    ], 'both requests leave at once, before either answers');
    for (const { options } of sent) {
        assert.equal(options.authBusinessScope, false);
        assert.deepEqual(options.headers, { 'Content-Type': 'application/json' }, 'no business-scope headers, as the editor sends');
    }
    assert.equal(prefetch.userId, '42');
    assert.equal(prefetch.explainBusiness, 'event_genix');
    assert.equal(window.AccountAccessEditor.prefetch({ userId: 42, explain: false }), null);
    assert.equal(requests.length, 0);
});

test('prefetch failures settle instead of rejecting, so an editor that never opens leaves no unhandled rejection', async () => {
    const { window } = editorWindow();
    window.apiFetchWithAuthRetry = async () => ({ ok: false, status: 403, async json() { return { success: false, error: 'Fixture denied' }; } });
    const prefetch = window.AccountAccessEditor.prefetch({ userId: 42, preferBusinessContexts: [] });
    const [profile, explain] = await Promise.all([prefetch.profile.promise, prefetch.explain.promise]);
    assert.equal(profile.error.status, 403);
    assert.equal(explain.error.message, 'Fixture denied');
    assert.equal(prefetch.profile.settled, true);
});

test('a prefetched open sends no second wave and renders the opened editor once after the loading frame', async () => {
    const { window, requests, items } = editorWindow();
    const prefetch = window.AccountAccessEditor.prefetch({ userId: 42, preferBusinessContexts: ['event_genix'] });
    await Promise.all([prefetch.profile.promise, prefetch.explain.promise]);
    const renders = countRenders(window);
    const result = window.AccountAccessEditor.open(openOptions(window, items, { prefetch }));
    await settle(window, () => window.document.querySelector('.aae-explain'));
    renders.stop();
    assert.equal(requests.length, 2, 'only the two prefetched requests');
    assert.ok(renders.count <= 2, `opening rendered ${renders.count} times`);
    const root = window.document.getElementById('accountAccessEditorRoot');
    assert.equal(root.querySelector('[data-access-scope]').value, 'business:7:11', 'AC-28 membership scope still opens');
    assert.match(root.textContent, /Фактично дозволено/);
    assert.equal(root.querySelector('[role="dialog"]').getAttribute('aria-modal'), 'true');
    root.querySelector('[data-action="close"]').click();
    assert.equal((await result).saved, false);
});

test('a prefetch for another business or another account is ignored and the editor fetches as before', async () => {
    const { window, requests, items } = editorWindow();
    const other = window.AccountAccessEditor.prefetch({ userId: 42, preferBusinessContexts: ['dar'] });
    window.AccountAccessEditor.open(openOptions(window, items, { prefetch: other }));
    await settle(window, () => window.document.querySelector('.aae-explain'));
    assert.deepEqual(requests, [
        '/api/organizations/members/42/access-profile',
        '/api/users/42/effective-access?business=dar',
        '/api/users/42/effective-access?business=event_genix'
    ]);
    window.document.querySelector('[data-action="close"]').click();

    const second = editorWindow();
    const foreign = second.window.AccountAccessEditor.prefetch({ userId: 7, preferBusinessContexts: ['event_genix'] });
    second.window.AccountAccessEditor.open(openOptions(second.window, second.items, { prefetch: foreign }));
    await settle(second.window, () => second.window.document.querySelector('.aae-explain'));
    assert.deepEqual(second.requests.filter(url => url.includes('/42/') || url.includes('members/42')), [
        '/api/organizations/members/42/access-profile',
        '/api/users/42/effective-access?business=event_genix'
    ]);
});

test('an untouched draft skips the client forecast for every right; a real change still shows up', () => {
    const { window, items } = editorWindow();
    let resolves = 0;
    const model = window.AccountAccessEditor.createModel(openOptions(window, items, {
        resolveCapability: (user, key, context) => {
            resolves += 1;
            const definition = items.find(item => item.key === key);
            return { allowed: definition.defaultRoles.some(role => context.roles.includes(role)), source: 'role_preset', sourceRole: context.primaryRole };
        }
    }));
    assert.equal(model.effectiveDiff().length, 0);
    assert.equal(resolves, 0);
    const page = model.config.capabilities.find(item => item.type === 'page');
    model.setMode(page, 'deny');
    const changes = model.effectiveDiff();
    assert.deepEqual(Array.from(changes, change => change.definition.key), [page.key]);
    assert.ok(resolves > 0);
});

test('hr-page starts the prefetch with the workspace wave and hands it to the editor; cards skip off-screen layout', () => {
    const source = read('js/hr-page.js');
    const start = source.indexOf('async function openAccountAccessEditor');
    const body = source.slice(start, source.indexOf('async function toggleAccountActive', start));
    assert.ok(body.indexOf('AccountAccessEditor.prefetch') > 0);
    assert.ok(body.indexOf('AccountAccessEditor.prefetch') < body.indexOf('await Promise.all'), 'prefetch leaves before the workspace wave is awaited');
    assert.match(body, /prefetch: accessPrefetch/);
    const css = read('css/account-access-editor.css');
    assert.match(css, /\.aae-capability \{[^}]*content-visibility: auto;[^}]*contain-intrinsic-size: auto 170px;/);
});
