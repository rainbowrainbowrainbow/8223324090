#!/usr/bin/env node
'use strict';

// Mobile smoke for the My Day desync (MOB-03/MOB-16): four tasks are closed with finger taps
// 300 ms apart while /api/tasks/my-cabinet answers in 1500 ms. Every closed task must end in
// Done, none may come back to Active, every tap must hit the intended card and no request may be a 409.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const ROOT = path.resolve(__dirname, '..', '..');
const HEADLESS = process.env.MY_DAY_FAST_CLOSE_SMOKE_HEADLESS !== 'false';
const CABINET_LATENCY_MS = 1500;
const TAP_GAP_MS = 300;
const MIME = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.ico': 'image/x-icon',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2'
};
const DEVICES = [
    { name: 'iPhone 11', viewport: { width: 414, height: 896 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
    { name: 'Pixel 7', viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true }
];
const TASK_IDS = [9101, 9102, 9103, 9104, 9105];
const CLOSE_IDS = TASK_IDS.slice(0, 4);

const USER = {
    id: 905,
    username: 'my.day.fast.close.qa',
    name: 'My Day Fast Close QA',
    role: 'admin',
    businessContexts: ['event_genix'],
    business_contexts: ['event_genix'],
    defaultBusinessContext: 'event_genix',
    activeBusinessContext: 'event_genix',
    default_business_context: 'event_genix',
    pageAllowlist: ['/profile'],
    page_allowlist: ['/profile']
};

const AUTH_PERMISSIONS = (() => {
    const snapshot = buildCapabilitySnapshot(USER);
    return {
        role: USER.role,
        roles: [USER.role],
        pageAllowlist: ['/profile'],
        actionAllowlist: [],
        actionDenylist: [],
        pages: snapshot.pages,
        actions: snapshot.actions,
        capabilities: snapshot.decisions,
        capabilityCatalog: snapshot.catalog
    };
})();

const BUSINESS_PROFILE = {
    activeBusinessId: 'event_genix',
    activeBusinessContext: 'event_genix',
    scope: { mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'], readOnly: false },
    businesses: [{ key: 'event_genix', id: 'event_genix', businessContext: 'event_genix', modules: { enabled: { tasks: true } } }]
};

function requirePlaywright() {
    try {
        return require('playwright');
    } catch (error) {
        for (const entry of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
            const normalized = entry.replace(/[\\/]+$/, '');
            if (!/node_modules[\\/]?\.bin$/i.test(normalized)) continue;
            const packageDir = path.join(path.dirname(normalized), 'playwright');
            if (fs.existsSync(packageDir)) return require(packageDir);
        }
        throw error;
    }
}

function createStaticServer() {
    const server = http.createServer((req, res) => {
        const url = new URL(req.url || '/', 'http://fixture');
        let relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
        if (relative === 'profile') relative = 'profile.html';
        const file = path.resolve(ROOT, relative);
        if (!file.startsWith(`${ROOT}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            res.writeHead(404);
            res.end();
            return;
        }
        res.writeHead(200, {
            'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
            'cache-control': 'no-store'
        });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
    });
}

function json(route, payload, status = 200) {
    return route.fulfill({ status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(payload) });
}

function makeState() {
    const day = new Date().toISOString().slice(0, 10);
    return {
        done: new Set(),
        completeCalls: [],
        statuses: [],
        cabinetRequests: 0,
        tasks: TASK_IDS.map(id => ({
            id, title: `Fast close task ${id}`, status: 'todo', priority: 'normal', visibility: 'me_only',
            task_mode: 'personal', deadline: `${day}T10:00:00Z`
        }))
    };
}

// The snapshot is taken when the request ARRIVES, the response is delayed: this is what makes a
// late response stale when the user keeps closing tasks.
function cabinetProjection(state) {
    const active = state.tasks.filter(task => !state.done.has(task.id));
    const completed = state.tasks.filter(task => state.done.has(task.id)).map(task => ({
        ...task, status: 'done', completedAt: new Date().toISOString(), completed_at: new Date().toISOString()
    }));
    const page = { total: active.length, returned: active.length, offset: 0, limit: 32, hasMore: false, nextCursor: null };
    return {
        success: true,
        all: active,
        activeMyDay: [],
        today: active,
        overdue: [],
        waiting: [],
        deferred: [],
        private: [],
        completedHistory: completed,
        completedTodayTasks: completed,
        planning: { all: active, today: active, overdue: [], future: [] },
        meta: { buckets: { planning: { today: page, overdue: { ...page, total: 0, returned: 0 }, future: { ...page, total: 0, returned: 0 } } } },
        preferences: {},
        stats: { active: active.length, today: active.length, overdue: 0, completedToday: completed.length }
    };
}

async function installRoutes(context, baseUrl, state) {
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const method = request.method();
        const complete = url.pathname.match(/^\/api\/tasks\/(\d+)\/complete$/);
        if (method === 'POST' && complete) {
            const id = Number(complete[1]);
            state.completeCalls.push(id);
            await new Promise(resolve => setTimeout(resolve, 120));
            if (state.done.has(id)) return json(route, { success: false, error: 'already done' }, 409);
            state.done.add(id);
            return json(route, { success: true, task: { id, status: 'done' } });
        }
        if (method !== 'GET') {
            if (['/api/achievements/check', '/api/quests/check-titles'].includes(url.pathname)) return json(route, { success: true });
            state.statuses.push(`${method} ${url.pathname}`);
            return json(route, { success: true });
        }
        if (url.pathname === '/api/auth/verify') return json(route, { user: USER });
        if (url.pathname === '/api/auth/permissions') return json(route, AUTH_PERMISSIONS);
        if (url.pathname === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (url.pathname === '/api/auth/profile') return json(route, { user: USER, profilePreferences: { cockpitWidgets: [] }, stats: {}, activity: [] });
        if (url.pathname === '/api/business/live-counters') {
            return json(route, { counters: { total: { alerts: { active: 0 }, leads: { hot: 0, new: 0 } }, byBusiness: {} } });
        }
        if (url.pathname === '/api/tasks/my-cabinet') {
            state.cabinetRequests += 1;
            const snapshot = cabinetProjection(state);
            if (state.cabinetRequests > 1) await new Promise(resolve => setTimeout(resolve, CABINET_LATENCY_MS));
            return json(route, snapshot);
        }
        if (url.pathname === '/api/tasks/owners') return json(route, { success: true, users: [] });
        if (url.pathname === '/api/tasks/permissions') return json(route, { success: true, permissions: {} });
        if (url.pathname === '/api/dashboard/alerts') return json(route, { alerts: [] });
        return json(route, { success: true });
    });
}

async function runDevice(chromium, fixture, device) {
    const browser = await chromium.launch({ headless: HEADLESS });
    const state = makeState();
    const pageErrors = [];
    const context = await browser.newContext({
        serviceWorkers: 'block',
        locale: 'en-US',
        viewport: device.viewport,
        deviceScaleFactor: device.deviceScaleFactor,
        isMobile: device.isMobile,
        hasTouch: device.hasTouch
    });
    await context.addInitScript(({ user, permissions }) => {
        localStorage.setItem('pzp_token', 'fast-close-fixture');
        localStorage.setItem('pzp_access_token', 'fast-close-fixture');
        localStorage.setItem('pzp_current_user', JSON.stringify({ ...user, permissions }));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_dark_mode', 'false');
        localStorage.setItem('pzp_sidebar_collapsed', 'true');
    }, { user: USER, permissions: AUTH_PERMISSIONS });
    const conflicts = [];
    context.on('response', response => { if (response.status() === 409) conflicts.push(response.url()); });
    await installRoutes(context, fixture.baseUrl, state);
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    page.on('pageerror', error => pageErrors.push(error.message));
    try {
        await page.goto(`${fixture.baseUrl}/profile?tab=myday`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector(`.park-task-card[data-task-id="${TASK_IDS[0]}"]`);
        if (process.env.FAST_CLOSE_DEBUG) console.log(JSON.stringify(await page.evaluate(() => ({ y: scrollY, h: innerHeight, cards: [...document.querySelectorAll(".park-task-card")].map(c => { const r = c.getBoundingClientRect(); return [c.dataset.taskId, Math.round(r.top), Math.round(r.height)]; }) }))));
        const doneButton = id => page.locator(`.park-task-card[data-task-id="${id}"] [data-cabinet-task-action="done"]`).first();
        await page.evaluate(() => window.scrollTo({ top: 560, behavior: "instant" }));
        await page.waitForTimeout(200);
        for (const id of CLOSE_IDS) {
            const target = doneButton(id);
            const box = await target.boundingBox();
            assert.ok(box && box.width >= 1, `${device.name}: done button of ${id} is on screen`);
            if (process.env.FAST_CLOSE_DEBUG) console.log(id, JSON.stringify(box), await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? e.outerHTML.slice(0, 160) : null; }, [box.x + box.width / 2, box.y + box.height / 2]));
            await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
            await page.waitForTimeout(TAP_GAP_MS);
        }
        // Let every completion, the debounced refresh and its 1500 ms response settle.
        await page.waitForTimeout(900 + CABINET_LATENCY_MS * 2 + 800);
        assert.deepEqual(state.completeCalls, CLOSE_IDS, `${device.name}: each tap hit its intended card, in order`);
        assert.deepEqual(conflicts, [], `${device.name}: no 409 responses`);
        await page.evaluate(() => renderCabinetActiveTab());
        const view = await page.evaluate(ids => {
            const ids2 = value => (Array.isArray(value) ? value : []).map(task => String(task.id));
            const data = myCabinetData || {};
            return {
                activeCards: ids.filter(id => document.querySelector(`.park-task-card[data-task-id="${id}"] [data-cabinet-task-action="done"]`)),
                history: ids2(data.completedHistory),
                activeData: ['all', 'today', 'focus', 'overdue', 'inbox'].flatMap(bucket => ids2(data[bucket]))
            };
        }, TASK_IDS);
        assert.deepEqual(view.activeCards.map(Number), [TASK_IDS[4]], `${device.name}: only the untouched task is still active in the list`);
        for (const id of CLOSE_IDS) {
            assert.ok(view.history.includes(String(id)), `${device.name}: task ${id} is in Done`);
            assert.ok(!view.activeData.includes(String(id)), `${device.name}: task ${id} is not back in Active`);
        }
        assert.deepEqual(pageErrors, [], `${device.name}: no uncaught errors: ${pageErrors.join('; ')}`);
        console.log(`${device.name}: closed ${CLOSE_IDS.length} tasks ${TAP_GAP_MS} ms apart with ${CABINET_LATENCY_MS} ms refresh latency - ok`);
    } catch (error) {
        console.error(`${device.name} diagnostics: complete calls=${state.completeCalls.join(',')} cabinetRequests=${state.cabinetRequests}`);
        throw error;
    } finally {
        await context.close().catch(() => {});
        await browser.close().catch(() => {});
    }
}

async function run() {
    const { chromium } = requirePlaywright();
    const fixture = await createStaticServer();
    try {
        for (const device of DEVICES) await runDevice(chromium, fixture, device);
        console.log('My Day fast-close mobile smoke passed');
    } finally {
        await new Promise(resolve => fixture.server.close(resolve));
    }
}

run().catch(error => {
    console.error(`My Day fast-close mobile smoke failed: ${error.stack || error.message}`);
    process.exitCode = 1;
});
