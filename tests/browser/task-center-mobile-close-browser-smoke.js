#!/usr/bin/env node
'use strict';

// Task Center on a phone: closing four tasks in a row with slow responses must hit the
// intended cards, never replace the board with a spinner, and non-managers get no bulk UI.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const requirePlaywright = require('../helpers/playwright');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const MIME = {
    '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.ico': 'image/x-icon',
    '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'
};
const RESPONSE_DELAY_MS = 350;
const TASK_IDS = [101, 102, 103, 104];

function userFor(role) {
    return {
        id: 901, username: `mobile.close.${role}`, name: 'Mobile Close QA', role,
        businessContexts: ['event_genix'], business_contexts: ['event_genix'],
        defaultBusinessContext: 'event_genix', default_business_context: 'event_genix',
        pageAllowlist: ['/tasks'], page_allowlist: ['/tasks'], actionAllowlist: [], action_allowlist: []
    };
}

function authPermissions(user) {
    const snapshot = buildCapabilitySnapshot(user);
    return {
        role: user.role, roles: [user.role], pageAllowlist: ['/tasks'], actionAllowlist: [], actionDenylist: [],
        pages: snapshot.pages, actions: snapshot.actions, capabilities: snapshot.decisions, capabilityCatalog: snapshot.catalog
    };
}

function makeTask(id) {
    return {
        id, version: 1, title: `Mobile close task ${id}`, status: 'in_progress', workflowState: 'in_progress',
        priority: 'normal', taskMode: 'work', taskKind: 'action', visibility: 'team', category: 'admin',
        date: '2026-07-30', deadline: '2026-07-30T10:00:00.000Z', ownerUserId: 901, ownerLabel: 'Mobile Close QA',
        owner_name: 'Mobile Close QA', assigned_to: 'Mobile Close QA', viewerRoles: ['owner'], businessContext: 'event_genix'
    };
}

function createStaticServer() {
    const server = http.createServer((req, res) => {
        const url = new URL(req.url || '/', 'http://fixture');
        let relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
        if (relative === 'tasks') relative = 'tasks.html';
        const file = path.resolve(ROOT, relative);
        if (!file.startsWith(`${ROOT}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            res.writeHead(404); res.end(); return;
        }
        res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
    });
}

const json = (route, payload, status = 200) => route.fulfill({
    status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(payload)
});

async function installRoutes(context, baseUrl, user, taskVisibility, state) {
    const permissions = authPermissions(user);
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (url.pathname === '/' && request.isNavigationRequest()) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const method = request.method();
        if (url.pathname === '/api/auth/verify') return json(route, { user });
        if (url.pathname === '/api/auth/permissions') return json(route, permissions);
        if (url.pathname === '/api/business/profile') {
            return json(route, { businessProfile: {
                activeBusinessId: 'event_genix', activeBusinessContext: 'event_genix',
                scope: { mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'], readOnly: false },
                businesses: [{ key: 'event_genix', id: 'event_genix', businessContext: 'event_genix', modules: { enabled: { tasks: true } } }]
            } });
        }
        if (url.pathname === '/api/tasks/permissions') {
            return json(route, { success: true, role: user.role,
                permissions: { canCreateTasks: false, canDeleteTasks: false, canAssignAnyone: false, taskVisibility,
                    canBulkManageTasks: taskVisibility !== 'own' },
                capabilities: { create: { allowed: false }, delete: { allowed: false }, review: { allowed: false } } });
        }
        if (url.pathname === '/api/tasks/owners') return json(route, { success: true, users: [] });
        if (url.pathname === '/api/tasks/preferences') return json(route, { success: true, preferences: { savedTaskViews: [], savedTaskViewsRevision: 1 } });
        if (url.pathname === '/api/tasks/decomposition-saved-templates') return json(route, { success: true, templates: [] });
        if (url.pathname === '/api/task-templates') return json(route, []);
        if (url.pathname === '/api/dashboard/alerts') return json(route, { alerts: [] });
        const complete = url.pathname.match(/^\/api\/tasks\/(\d+)\/complete$/);
        if (complete && method === 'POST') {
            const id = Number(complete[1]);
            state.completeCalls.push(id);
            await new Promise(resolve => setTimeout(resolve, RESPONSE_DELAY_MS));
            const task = state.tasks.find(item => item.id === id);
            if (task) { task.status = 'done'; task.workflowState = 'done'; task.version += 1; }
            return json(route, { success: true, task: task || null });
        }
        if (url.pathname === '/api/tasks' && method === 'GET') {
            return json(route, {
                success: true, tasks: state.tasks.filter(task => task.status !== 'done'),
                pagination: { page: 1, limit: 100, total: state.tasks.length, hasMore: false, nextPage: null }
            });
        }
        return json(route, { success: true });
    });
}

async function runScenario(playwright, browser, baseUrl, device, role, taskVisibility) {
    const descriptor = playwright.devices[device];
    assert.ok(descriptor, `Playwright device ${device} exists`);
    const user = userFor(role);
    const state = { tasks: TASK_IDS.map(makeTask), completeCalls: [] };
    const context = await browser.newContext({ ...descriptor, serviceWorkers: 'block' });
    await context.addInitScript(fixtureUser => {
        localStorage.setItem('pzp_token', 'mobile-close-fixture');
        localStorage.setItem('pzp_current_user', JSON.stringify(fixtureUser));
        localStorage.setItem('pzp_dark_mode', 'false');
        localStorage.setItem('pzp_sidebar_collapsed', 'true');
        window.__spinnerSeen = false;
        new MutationObserver(() => {
            if (document.querySelector('#boardContent .loading-spinner')) window.__spinnerSeen = true;
        }).observe(document, { childList: true, subtree: true });
    }, { ...user, permissions: authPermissions(user) });
    await installRoutes(context, baseUrl, user, taskVisibility, state);
    const page = await context.newPage();
    page.setDefaultTimeout(25000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    try {
        await Promise.all([
            page.waitForEvent('console', message => message.text() === '[tasks:boot] render:done'),
            page.goto(`${baseUrl}/tasks?mode=overview&dashboardFilter=my-overdue`, { waitUntil: 'domcontentloaded', timeout: 30000 })
        ]);
        for (const id of TASK_IDS) await page.locator(`#boardContent .task-card[data-task-id="${id}"]`).waitFor();
        await page.evaluate(() => { window.__spinnerSeen = false; });

        const checkboxes = await page.locator('.task-bulk-cb').count();
        if (taskVisibility === 'own') {
            assert.equal(checkboxes, 0, `${device}: non-managers get no selection checkboxes`);
        } else {
            assert.equal(checkboxes, TASK_IDS.length, `${device}: managers get selection checkboxes`);
            await page.locator('.task-bulk-cb[data-id="104"]').check();
        }

        // Close all four cards back to back; each response is delayed.
        const buttons = id => page.locator(`#boardContent .task-card[data-task-id="${id}"] .task-row-primary[data-next-status="done"]`);
        for (const id of TASK_IDS) {
            await buttons(id).first().tap();
            await page.waitForTimeout(60);
        }
        await page.waitForFunction(() => !document.querySelector('#boardContent .task-card[data-task-id]'), null, { timeout: 15000 });
        assert.deepEqual(state.completeCalls, TASK_IDS, `${device}: every tap hit its intended card, once`);
        assert.equal(await page.evaluate(() => window.__spinnerSeen), false, `${device}: board was never replaced by a spinner`);
        assert.deepEqual(pageErrors, [], `${device}: no uncaught page errors`);
        console.log(`Task Center mobile close smoke passed: ${device} / ${role}`);
    } finally {
        await page.close().catch(() => {});
        await context.close().catch(() => {});
    }
}

async function run() {
    const playwright = requirePlaywright();
    const browser = await playwright.chromium.launch({ headless: process.env.TASK_CENTER_BROWSER_SMOKE_HEADLESS !== 'false' });
    const fixture = await createStaticServer();
    try {
        await runScenario(playwright, browser, fixture.baseUrl, 'iPhone 11', 'creator', 'all');
        await runScenario(playwright, browser, fixture.baseUrl, 'Pixel 7', 'creator', 'all');
        await runScenario(playwright, browser, fixture.baseUrl, 'iPhone 11', 'animator', 'own');
    } finally {
        await browser.close().catch(() => {});
        await new Promise(resolve => fixture.server.close(resolve));
    }
}

run().catch(error => {
    console.error(`Task Center mobile close smoke failed: ${error.stack || error.message}`);
    process.exitCode = 1;
});
