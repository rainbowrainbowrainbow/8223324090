#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');
const ROOT = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..', '..');
const USER = {
    id: 9001,
    username: 'ci.sidebar',
    name: 'CI Sidebar',
    role: 'creator',
    businessContexts: ['event_genix', 'dar'],
    business_contexts: ['event_genix', 'dar'],
    defaultBusinessContext: 'event_genix',
    default_business_context: 'event_genix',
    pageAllowlist: null,
    page_allowlist: null,
    actionAllowlist: [],
    action_allowlist: []
};
const PERMISSIONS = (() => {
    const snapshot = buildCapabilitySnapshot(USER);
    return {
        role: USER.role,
        roles: [USER.role],
        pageAllowlist: [],
        actionAllowlist: [],
        actionDenylist: [],
        pages: snapshot.pages,
        actions: snapshot.actions,
        capabilities: snapshot.decisions,
        capabilityCatalog: snapshot.catalog
    };
})();
const PROFILE = {
    activeBusinessId: 'event_genix',
    activeBusinessContext: 'event_genix',
    scope: { mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'], readOnly: false },
    businesses: [{
        key: 'event_genix',
        id: 'event_genix',
        businessContext: 'event_genix',
        shell: { timelineEnabled: true },
        timeline: { mode: 'park', enabled: true, timelineEnabled: true, roomTimelineEnabled: true, defaultTimelineView: 'rooms' },
        modules: { enabled: { timeline: true, tasks: true, customers: true, leads: true, omni: true, chat: true } }
    }]
};
const MIME = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml', '.png':'image/png', '.woff2':'font/woff2', '.json':'application/json' };

function playwright() {
    try { return require('playwright'); } catch (error) {
        for (const entry of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
            if (!/node_modules[\\/]?\.bin$/i.test(entry.replace(/[\\/]+$/, ''))) continue;
            try { return require(path.join(path.dirname(entry), 'playwright')); } catch {}
        }
        throw error;
    }
}

function fixtureServer() {
    const requests = [];
    const mutations = [];
    const json = (res, value) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://fixture');
        const key = `${req.method} ${url.pathname}${url.search}`;
        requests.push(key);
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
            mutations.push(key);
            return res.writeHead(405).end();
        }
        if (url.pathname === '/api/auth/verify') return json(res, { user: USER });
        if (url.pathname === '/api/auth/permissions') return json(res, PERMISSIONS);
if (url.pathname === '/api/auth/business-profile') return json(res, { user: USER, businessProfile: PROFILE });
        if (url.pathname === '/api/business/profile') return json(res, { businessProfile: PROFILE });
        if (/^\/api\/bookings\/\d{4}-\d{2}-\d{2}$/.test(url.pathname)) return json(res, []);
        if (/^\/api\/lines\/\d{4}-\d{2}-\d{2}$/.test(url.pathname)) return json(res, []);
        if (url.pathname === '/api/products') return json(res, []);
        if (url.pathname.startsWith('/api/tasks')) return json(res, { tasks: [] });
        if (url.pathname.startsWith('/api/dashboard/alerts')) return json(res, { alerts: [] });
        if (url.pathname.startsWith('/api/timeline/resources')) return json(res, { resources: [] });
        if (url.pathname.startsWith('/api/')) return json(res, {});
        const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
        const file = path.resolve(ROOT, relative);
        if (!file.startsWith(`${ROOT}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
        res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve({ server, requests, mutations, base: `http://127.0.0.1:${server.address().port}` }));
    });
}

async function waitForStableSidebarRuntime(page) {
    // Auth readiness fires before the sidebar's async summary refresh finishes.
    // Wait for the same DOM to survive two frames, so a late sidebar render
    // cannot replace the keyboard target between focus and press.
    await page.waitForLoadState('networkidle');
    await page.waitForFunction(() => typeof window.CrmBusinessContext?.applyProfile === 'function');
    await page.evaluate(({ profile, user }) => {
        if (!window.CrmBusinessContext.profileFor?.('event_genix')) {
            window.CrmBusinessContext.applyProfile(profile, { user, emit: true, updateUrl: false });
        }
    }, { profile: PROFILE, user: USER });
    await publishFixtureTimelineSummary(page);
    try {
        await page.waitForFunction(() => {
            const launcher = document.querySelector('#sidebarNav [data-sidebar-timeline-launcher]');
            const modes = [...launcher?.querySelectorAll('[data-sidebar-timeline-mode]') || []];
            const ready = modes.length === 2 && modes.every(mode => {
                const count = mode.querySelector('[data-sidebar-timeline-count-mode]');
                return count?.dataset.sidebarTimelineCountStatus === 'ready' && /^\d+$/.test(count.textContent.trim());
            });
            const stable = window.__sidebarTimelineRuntimeStable || { frames: 0, modes: [] };
            const unchanged = ready && stable.launcher === launcher && modes.every((mode, index) => mode === stable.modes[index]);
            window.__sidebarTimelineRuntimeStable = { launcher, modes, frames: unchanged ? stable.frames + 1 : 0 };
            return unchanged && stable.frames >= 2;
        }, null, { polling: 'raf' });
    } catch (error) {
        const diagnostics = await page.evaluate(() => ({
            href: location.href,
            hasExtras: Boolean(document.getElementById('sidebarDesignExtras')),
            currentContext: window.CrmBusinessContext?.current?.() || '',
            launchers: [...document.querySelectorAll('[data-sidebar-timeline-launcher]')].map(item => item.outerHTML)
        })).catch(() => null);
        throw new Error(`sidebar runtime did not stabilize: ${JSON.stringify(diagnostics)}; ${error.message}`);
    }
}

async function publishFixtureTimelineSummary(page) {
    await page.waitForFunction(() => window.CrmBusinessContext && document.getElementById('sidebarNav'));
    await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('timeline:summary-changed', {
            detail: {
                date: '2099-01-01',
                businessContext: 'event_genix',
                timelineView: 'animators',
                count: 0,
                status: 'ready'
            }
        }));
    });
}

async function readState(page) {
    return page.evaluate(() => {
        const height = element => element?.getBoundingClientRect().height || 0;
        return {
            href: location.href,
            timeOrigin: performance.timeOrigin,
            context: window.CrmBusinessContext?.current?.(),
            launchers: document.querySelectorAll('[data-sidebar-timeline-launcher]').length,
            underTimelineRow: document.querySelector('[data-sidebar-timeline-launcher]')?.previousElementSibling?.querySelector('a.sbn-row')?.classList.contains('is-active') || false,
            modes: [...document.querySelectorAll('[data-sidebar-timeline-mode]')].map(link => ({
                key: link.dataset.sidebarTimelineMode, height: height(link), pressed: link.getAttribute('aria-pressed')
            }))
        };
    });
}

async function run() {
    const fixture = await fixtureServer();
    const { chromium } = playwright();
    const browser = await chromium.launch({ headless: true });
    const blocked = [];
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
    await context.addInitScript(user => {
        localStorage.setItem('pzp_token', 'ci-read-only-token');
        localStorage.setItem('pzp_current_user', JSON.stringify(user));
        localStorage.setItem('pzp_dark_mode', 'true');
        localStorage.removeItem('pzp_sidebar_collapsed');
    }, USER);
    await context.route('**/*', route => {
        if (new URL(route.request().url()).origin !== fixture.base) {
            return route.abort('blockedbyclient');
        }
        const method = route.request().method();
        if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return route.continue();
        blocked.push(`${method} ${route.request().url()}`);
        return route.abort('blockedbyclient');
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    try {
        await page.goto(`${fixture.base}/?businessContext=event_genix&date=2099-01-01`, { waitUntil: 'domcontentloaded' });
        await publishFixtureTimelineSummary(page);
        await waitForStableSidebarRuntime(page);
        let current = await readState(page);
        const canonical = new URL(current.href);
        assert.equal(current.context, 'event_genix', 'default business context is active');
        assert.equal(canonical.searchParams.has('businessContext'), false, 'default context is canonicalized');
        assert.equal(canonical.searchParams.get('date'), '2099-01-01', 'explicit date survives canonicalization');
        assert.equal(current.launchers, 1, 'one mode switch renders');
        assert.equal(current.underTimelineRow, true, 'the switch belongs to the active timeline row');
        assert.equal(current.modes.length, 2, 'both runtime modes render');
        current.modes.forEach(mode => assert.ok(mode.height >= 28 && mode.height <= 40, `${mode.key} remains compact: ${mode.height}`));

        const timeOrigin = (await readState(page)).timeOrigin;
        await page.locator('[data-sidebar-timeline-mode="animators"]').press('Space');
        await page.waitForFunction(() => document.querySelector('[data-sidebar-timeline-mode="animators"]')?.getAttribute('aria-pressed') === 'true');
        await page.locator('[data-sidebar-timeline-mode="rooms"]').press('Enter');
        await page.waitForFunction(() => document.querySelector('[data-sidebar-timeline-mode="rooms"]')?.getAttribute('aria-pressed') === 'true');
        current = await readState(page);
        assert.equal(current.timeOrigin, timeOrigin, 'mode switching does not reload');
        assert.equal(new URL(current.href).searchParams.get('date'), '2099-01-01', 'mode switching preserves date');

        const edit = page.locator('#sidebarDesignExtras [data-sidebar-favorites-edit]');
        assert.equal(await edit.getAttribute('data-sidebar-favorites-edit'), 'start');
        await edit.press('Enter');
        await page.locator('#sidebarDesignExtras [data-sidebar-favorites-edit="done"]').waitFor();
        assert.equal(await page.evaluate(() => document.activeElement?.closest('#sidebarNav') !== null), true, 'focus stays in the column');
        assert.equal(await page.locator('#sidebarDesignExtras [data-sidebar-timeline-launcher]').count(), 0, 'the switch is hidden while favorites are edited');
        await edit.press('Enter');
        await page.locator('#sidebarDesignExtras [data-sidebar-favorites-edit="start"]').waitFor();
        await waitForStableSidebarRuntime(page);

        for (const theme of ['dark', 'light']) {
            await page.evaluate(theme => {
                document.documentElement.setAttribute('data-theme', theme);
                document.body.classList.toggle('dark-mode', theme === 'dark');
            }, theme);
            for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
                await page.setViewportSize(viewport);
                const phone = viewport.width < 769;
                if (phone) {
                    await page.locator('#crmTabbarMenu').click();
                    await page.waitForFunction(() => document.getElementById('sidebarNav').classList.contains('open'));
                }
                for (const mode of ['animators', 'rooms']) {
                    assert.equal(await page.locator(`[data-sidebar-timeline-mode="${mode}"]`).isVisible(), true, `${theme}/${viewport.width}: ${mode}`);
                }
                if (phone) await page.locator('#crmTabbarMenu').click();
            }
        }
        await page.setViewportSize({ width: 1440, height: 900 });

        PROFILE.businesses[0].timeline.roomTimelineEnabled = false;
        await page.reload({ waitUntil: 'domcontentloaded' });
        const timelineRow = page.locator('#sidebarDesignExtras .sbn-row.is-active');
        await timelineRow.first().waitFor();
        await page.waitForFunction(() => !document.querySelector('[data-sidebar-timeline-mode="rooms"]'));
        assert.equal(await timelineRow.count(), 1, 'disabled room timeline retains one navigation link');

        PROFILE.businesses.push({
            key: 'dar', id: 'dar', businessContext: 'dar', shell: { timelineEnabled: true },
            timeline: { mode: 'simple', enabled: true, timelineEnabled: true, roomTimelineEnabled: true },
            modules: { enabled: { timeline: true, tasks: true, customers: true } }
        });
        PROFILE.activeBusinessId = PROFILE.activeBusinessContext = PROFILE.scope.activeContext = 'dar';
        PROFILE.scope.selectedContexts = ['dar'];
        await page.goto(`${fixture.base}/?businessContext=dar&date=2099-01-01`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.CrmBusinessContext?.current?.() === 'dar' && document.querySelector('#sidebarNav .sbn-row.is-active'));
        assert.equal(await page.locator('[data-sidebar-timeline-mode="rooms"]').count(), 0, 'simple business context does not gain Park room mode');

        PROFILE.activeBusinessId = PROFILE.activeBusinessContext = PROFILE.scope.activeContext = 'event_genix';
        PROFILE.scope.selectedContexts = ['event_genix'];
        PROFILE.businesses[0].timeline.roomTimelineEnabled = true;
        await page.goto(`${fixture.base}/?businessContext=event_genix&date=2099-01-01`, { waitUntil: 'domcontentloaded' });
        await waitForStableSidebarRuntime(page);
        assert.equal(await page.locator('[data-sidebar-timeline-mode]').count(), 2, 'both Park modes return after switching context');

        assert.ok(fixture.requests.some(request => request.includes('GET /api/bookings/2099-01-01')), 'runtime requests retain explicit date');
        assert.deepEqual(blocked, [], 'browser attempted no same-origin mutation requests');
        assert.deepEqual(fixture.mutations, [], 'fixture received no mutation requests');
        console.log('Sidebar timeline real-runtime CI smoke OK');
    } finally {
        await context.close();
        await browser.close();
        await new Promise(resolve => fixture.server.close(resolve));
    }
}

run().catch(error => {
    console.error(`Sidebar timeline real-runtime CI smoke failed: ${error.stack || error.message}`);
    process.exit(1);
});
