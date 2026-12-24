'use strict';

// js/components/sidebar.js owns the phone menu. A page script that adds its own
// "click outside closes the menu" handler closes it within the opening click.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { resolveCapability } = require('../services/accountAccessPolicy');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const SIDEBAR = read('js/components/sidebar.js');
const PAGES = [
    { name: 'center', url: '/center', html: 'center.html', script: 'js/center-page.js' },
    { name: 'art', url: '/art', html: 'art-director.html', script: 'js/art-director-page.js' },
    { name: 'demo', url: '/demo', html: 'demo.html', script: 'js/demo-page.js' }
];

// The real page markup and scripts, in the order the page loads them.
function openPage(t, page, width) {
    const dom = new JSDOM(read(page.html), { url: `https://crm.test${page.url}`, runScripts: 'outside-only' });
    t.after(async () => { await new Promise(resolve => setTimeout(resolve, 350)); dom.window.close(); });
    const { window } = dom;
    const user = { id: 101, username: 'menu_fixture', role: 'creator', roles: ['creator'], extraRoles: [], pageDenylist: [] };
    window.innerWidth = width;
    window.matchMedia = query => {
        const max = /max-width:\s*([\d.]+)px/.exec(query);
        const min = /min-width:\s*([\d.]+)px/.exec(query);
        const matches = Boolean(max || min) && (!max || width <= Number(max[1])) && (!min || width >= Number(min[1]));
        return { matches, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
    };
    window.requestAnimationFrame = () => 0;
    window.Element.prototype.scrollIntoView = () => {};
    window.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
    window.AppState = { currentUser: user };
    window.RolePreview = { getPreviewRole: () => null, getEffectiveRole: () => 'creator' };
    window.canAccessPage = target => resolveCapability(user, target, { type: 'page' }).allowed;
    window.resolveCapability = resolveCapability;
    // The page binds its handlers before the session check, so the check may stay pending.
    let sessionChecks = 0;
    window.apiHasStoredAuthSession = () => true;
    window.apiVerifyToken = () => { sessionChecks += 1; return new Promise(() => {}); };
    const run = (code, filename) => vm.runInContext(code, dom.getInternalVMContext(), { filename });
    run(SIDEBAR, 'js/components/sidebar.js');
    run("Sidebar.init('#sidebarLinks')", 'inline');
    run(read(page.script), page.script);
    if (sessionChecks === 0) window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
    assert.equal(sessionChecks, 1, 'the page script must have started');

    const $ = id => window.document.getElementById(id);
    return {
        window,
        click: id => $(id).dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })),
        state: () => ({
            open: $('sidebarNav').classList.contains('open'),
            veil: !$('sidebarOverlay').classList.contains('hidden'),
            locked: window.document.body.classList.contains('sidebar-mobile-open')
        })
    };
}

const OPEN = { open: true, veil: true, locked: true };
const CLOSED = { open: false, veil: false, locked: false };

for (const page of PAGES) {
    for (const opener of ['crmTabbarMenu', 'sidebarToggle']) {
        test(`${page.name}: #${opener} opens the phone menu and the veil closes it`, t => {
            const menu = openPage(t, page, 390);
            assert.deepEqual(menu.state(), CLOSED);
            menu.click(opener);
            assert.deepEqual(menu.state(), OPEN);
            menu.click('sidebarOverlay');
            assert.deepEqual(menu.state(), CLOSED);
            menu.click(opener);
            assert.deepEqual(menu.state(), OPEN);
        });
    }

    test(`${page.name}: "Back" closes the phone menu and keeps the page`, async t => {
        const menu = openPage(t, page, 390);
        menu.click('crmTabbarMenu');
        assert.deepEqual(menu.state(), OPEN);
        await new Promise(resolve => setTimeout(resolve, 50));
        menu.window.history.back();
        // The menu keeps its own "popstate" from other listeners, so wait for the result.
        for (let left = 40; left > 0 && menu.state().open; left -= 1) await new Promise(resolve => setTimeout(resolve, 25));
        assert.deepEqual(menu.state(), CLOSED);
        assert.equal(menu.window.location.pathname, page.url);
    });
}
