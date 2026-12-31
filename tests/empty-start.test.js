'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const source = require('node:fs').readFileSync(require.resolve('../js/components/empty-start'), 'utf8');

function mount(t, options = {}) {
    const { role = 'manager', path = '/dashboard', status = 'ready', preview, pending, items = [] } = options;
    const { window } = new JSDOM('<main><section></section></main>', {
        url: 'https://example.invalid' + path, runScripts: 'outside-only'
    });
    t.after(() => window.close());
    Object.assign(window, {
        Sidebar: { mobileItems: () => items },
        AppState: { currentUser: { role } },
        getEffectiveUserRole: () => role,
        getPermissionLifecycle: () => ({ status }),
        RolePreview: { getPreviewRole: () => preview },
        __crmBusinessNavigationPending: pending
    });
    window.eval(source);
    const render = empty => window.EmptyStart.render(window.document.querySelector('section'), empty);
    const links = () => Array.from(window.document.querySelectorAll('a'), a => a.pathname + a.search + a.hash);
    render(true);
    return { window, render, links };
}

const tasks = { key: '/tasks', href: '/tasks?businessContext=demo' };
const training = { key: '/training', href: '/training' };
const leads = { key: '/sales-funnel', href: '/sales-funnel' };

for (const [name, options] of Object.entries({
    unavailable: { items: [] },
    pending: { pending: true },
    loading: { status: 'loading' },
    error: { status: 'error' },
    preview: { preview: 'director' },
    otherRole: { role: 'viewer' },
    differentPage: { path: '/tasks' },
    deepLink: { path: '/dashboard?settings=open' },
    noTraining: { role: 'animator', path: '/tasks', items: [tasks] },
    differentTarget: { items: [{ key: '/tasks', href: '/demo' }] },
    external: { items: [{ key: '/tasks', href: 'https://elsewhere.invalid/tasks' }] }
})) {
    test('empty start stays hidden: ' + name, t => {
        const { links } = mount(t, { items: [leads, tasks], ...options });
        assert.deepEqual(links(), []);
    });
}

test('use only the active business menu and preserve its query', t => {
    const { links } = mount(t, { items: [training, tasks] });
    assert.deepEqual(links(), [tasks.href]);
});

test('a stale link is cancelled if the item disappears', t => {
    const items = [leads];
    const { window, links } = mount(t, { items });
    const link = window.document.querySelector('a');
    items.pop();
    assert.equal(link.dispatchEvent(new window.MouseEvent('click', { cancelable: true })), false);
    assert.deepEqual(links(), []);
});

test('refresh respects collapse and clears shortcuts when work arrives', t => {
    const { window, links, render } = mount(t, { role: 'animator', path: '/tasks', items: [training] });
    assert.deepEqual(links(), ['/training#onboarding', '/training']);
    window.document.querySelector('details').open = false;
    render(false);
    assert.deepEqual(links(), []);
    render(true);
    assert.equal(window.document.querySelector('details').open, false);
    window.dispatchEvent(new window.Event('permissions:lifecycle'));
    assert.deepEqual(links(), []);
});
