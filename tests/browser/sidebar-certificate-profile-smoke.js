#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

function requirePlaywright() {
    try { return require('playwright'); } catch (error) {
        for (const entry of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
            if (!/node_modules[\\/]?\.bin$/i.test(entry.replace(/[\\/]+$/, ''))) continue;
            try { return require(path.join(path.dirname(entry), 'playwright')); } catch {}
        }
        throw error;
    }
}

const ROOT = path.resolve(__dirname, '../..');
const HTML = `<!doctype html><html lang="uk"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/css/base.css"><link rel="stylesheet" href="/css/layout.css">
<link rel="stylesheet" href="/css/sidebar-aurora.css"><link rel="stylesheet" href="/css/dark-mode.css">
</head><body class="shell-ready" data-page-group="crm">
<aside id="sidebarNav" class="sidebar-nav">
  <div class="sidebar-header" id="sidebarHeader"><div class="sidebar-brand"><span>CRM</span></div></div>
  <nav id="sidebarLinks" class="sidebar-links"></nav>
</aside><main id="main-content">Fixture</main>
<script>
window.AppState = { currentUser: { id: 1, name: 'Тестовий працівник', username: 'fixture', role: 'creator', roles: ['creator'] } };
window.RolePreview = { getPreviewRole: () => null, getEffectiveRole: () => 'creator' };
window.CrmBusinessContext = { current: () => 'event_genix', hasModule: () => true, activeProfile: () => null };
window.canAccessPage = page => !new URLSearchParams(location.search).has('checkOnly') || page === '/certificates/check';
</script>
<script src="/js/components/sidebar.js"></script>
<script>Sidebar.render('#sidebarLinks', { refreshOperational: false }); Sidebar.initToggle(); Sidebar.initUserCard();</script>
</body></html>`;

function fixtureServer() {
    const mutations = [];
    const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://fixture');
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
            mutations.push(`${req.method} ${url.pathname}`);
            return res.writeHead(405).end();
        }
        if (url.pathname.startsWith('/api/')) return res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
        if (url.pathname.startsWith('/css/') || url.pathname === '/js/components/sidebar.js') {
            const file = path.resolve(ROOT, '.' + url.pathname);
            if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file)) return res.writeHead(404).end();
            return res.writeHead(200, { 'content-type': url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript' }).end(fs.readFileSync(file));
        }
        // The sidebar loads its app-button script on every page; this fixture does not exercise it.
        if (url.pathname === '/js/mobile-navigation.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end();
        return res.writeHead(200, { 'content-type': 'text/html' }).end(HTML);
    });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, mutations, base: `http://127.0.0.1:${server.address().port}` })));
}

async function main() {
    const fixture = await fixtureServer();
    const browser = await requirePlaywright().chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        for (const route of ['/certificates', '/certificates/check?code=TEST', '/certificates/new', '/certificates/batch', '/hr', '/dashboard']) {
            await page.goto(fixture.base + route);
            await page.locator('#sidebarIdentityName').filter({ hasText: 'Тестовий працівник' }).waitFor();
            const visible = await page.evaluate(() => ({
                profiles: document.querySelectorAll('#sidebarIdentityCard, .sidebar-user-card, #sidebarCompactProfile').length,
                deck: getComputedStyle(document.querySelector('#sidebarIdentityCard')).display !== 'none',
                name: document.querySelector('#sidebarIdentityName')?.textContent
            }));
            assert.equal(visible.profiles, 1, `${route}: no duplicate profile`);
            assert.equal(visible.deck, true, `${route}: shared profile remains visible`);
            assert.equal(visible.name, 'Тестовий працівник');
            if (route.startsWith('/certificates')) {
                const link = page.locator('#sidebarNav a.sbn-row:is([data-page-access="/certificates"], [data-sidebar-favorite="/certificates"])');
                assert.equal(await link.count(), 1, `${route}: one menu entry`);
                assert.equal(await link.getAttribute('aria-current'), 'page');
            }
        }

        await page.goto(fixture.base + '/certificates/check?checkOnly=1');
        const entry = page.locator('#sidebarNav a.sbn-row:is([data-page-access="/certificates"], [data-sidebar-favorite="/certificates"])');
        assert.equal(await entry.getAttribute('href'), '/certificates/check', 'check-only user gets an allowed destination');
        await page.locator('#sidebarIdentityCard').focus();
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'sidebarIdentityCard');
        await page.keyboard.press('Enter');
        await page.locator('#sidebarProfileMenu').waitFor({ state: 'visible' });
        await page.keyboard.press('Escape');
        await page.locator('#sidebarProfileMenu').waitFor({ state: 'hidden' });
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'sidebarIdentityCard', 'Escape returns the focus');
        await page.locator('#sidebarFoldButton').click();
        assert.equal(await page.locator('html').getAttribute('data-crm-sidebar'), 'rail');
        assert.equal(await page.locator('#sidebarIdentityAvatar').isVisible(), true, 'the folded column keeps the profile');
        // The name is clipped out of sight but still names the button for screen readers.
        const nameBox = await page.locator('.sbn-profile-copy').evaluate(node => ({
            width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height,
            overflow: getComputedStyle(node).overflow, clip: getComputedStyle(node).clipPath
        }));
        assert.deepEqual(nameBox, { width: 1, height: 1, overflow: 'hidden', clip: 'inset(50%)' }, 'the folded column shows no name');
        assert.equal(await page.getByRole('button', { name: /Тестовий працівник/ }).count(), 1, 'the folded profile keeps its spoken name');
        await page.locator('#sidebarFoldButton').click();
        assert.equal(await page.locator('#sidebarIdentityName').isVisible(), true);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => document.body.classList.add('dark-mode'));
        await page.locator('#crmTabbarMenu').click();
        assert.equal(await page.locator('#sidebarIdentityCard').isVisible(), true, 'the phone menu shows the same profile');
        // A page may change its address while the menu is open (a timeline view does): closing must not bring the old one back.
        await page.waitForFunction(() => history.state?.sidebarLayer === 1);
        const entries = await page.evaluate(() => {
            history.replaceState(history.state, '', '/certificates/check?checkOnly=1&view=changed');
            return history.length;
        });
        await page.locator('#sidebarMobileClose').click();
        await page.waitForFunction(() => history.state?.sidebarLayer === 0);
        assert.equal(new URL(page.url()).searchParams.get('view'), 'changed', 'closing the menu keeps the new address');
        assert.equal(await page.evaluate(() => history.length), entries);
        assert.deepEqual(errors, [], 'browser runtime errors');
        assert.deepEqual(fixture.mutations, [], 'fixture is read only');
        console.log('Sidebar certificate/profile browser smoke passed.');
    } finally {
        await browser.close();
        await new Promise(resolve => fixture.server.close(resolve));
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
