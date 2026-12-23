#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { waitForStableLayout } = require('../helpers/browser-smoke-sync');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');
const { buildTaskTeamControlProjection } = require('../../services/taskTeamControlProjection');

const ROOT = path.resolve(__dirname, '..', '..');
const HEADLESS = process.env.TASK_CENTER_BROWSER_SMOKE_HEADLESS !== 'false';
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

const USER = {
    id: 901,
    username: 'task.center.qa',
    name: 'Task Center QA',
    role: 'creator',
    businessContexts: ['event_genix'],
    business_contexts: ['event_genix'],
    defaultBusinessContext: 'event_genix',
    default_business_context: 'event_genix',
    pageAllowlist: ['/tasks'],
    page_allowlist: ['/tasks'],
    actionAllowlist: [],
    action_allowlist: []
};

const AUTH_PERMISSIONS = (() => {
    const snapshot = buildCapabilitySnapshot(USER);
    return {
        role: USER.role,
        roles: [USER.role],
        pageAllowlist: ['/tasks'],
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
    businesses: [{
        key: 'event_genix',
        id: 'event_genix',
        businessContext: 'event_genix',
        modules: { enabled: { tasks: true } }
    }]
};

const TASK_PERMISSIONS = {
    success: true,
    role: 'creator',
    permissions: {
        canCreateTasks: false,
        canDeleteTasks: false,
        canAssignAnyone: false,
        canEditOwnTasks: true,
        canEditAllTasks: false,
        taskVisibility: 'own'
    },
    capabilities: {
        create: { allowed: false, reasonCode: 'TASK_CREATE_FORBIDDEN' },
        delete: { allowed: false, reasonCode: 'TASK_DELETE_FORBIDDEN' },
        review: { allowed: false, reasonCode: 'TASK_REVIEW_FORBIDDEN' }
    }
};

const DRAWER_ACTIONS = {
    view: true,
    edit: false,
    save: false,
    complete: false,
    reassign: false,
    reschedule: false,
    manageObservers: false,
    manageSubtasks: false,
    review: false,
    delete: false,
    readHistory: true,
    openSource: true
};

const DRAWER_REASONS = {
    edit: 'TASK_MUTATION_FORBIDDEN',
    save: 'TASK_MUTATION_FORBIDDEN',
    complete: 'TASK_MUTATION_FORBIDDEN',
    reassign: 'TASK_REASSIGN_FORBIDDEN',
    reschedule: 'TASK_RESCHEDULE_FORBIDDEN',
    manageObservers: 'TASK_OBSERVERS_FORBIDDEN',
    manageSubtasks: 'TASK_MUTATION_FORBIDDEN',
    review: 'TASK_REVIEW_FORBIDDEN',
    delete: 'TASK_DELETE_FORBIDDEN'
};

const TASK = {
    id: 42,
    version: 3,
    title: 'QA permission boundary task',
    description: 'Read-only local fixture task',
    expectedResult: 'Parity is verified without mutations',
    status: 'todo',
    workflowState: 'blocked',
    priority: 'urgent',
    taskMode: 'work',
    taskKind: 'action',
    visibility: 'team',
    category: 'admin',
    date: '2026-07-30',
    deadline: '2026-07-30T10:00:00.000Z',
    ownerUserId: USER.id,
    ownerLabel: USER.name,
    owner_name: USER.name,
    assigned_to: USER.name,
    creatorUserId: 902,
    creatorName: 'Fixture Manager',
    businessContext: 'event_genix',
    effortMinutes: 60,
    subtasks: [],
    observers: [],
    dependencies: [],
    sourceType: 'lead',
    sourceId: '42',
    drawer: {
        contract: 'task_drawer_v1',
        actions: DRAWER_ACTIONS,
        actionReasons: DRAWER_REASONS,
        source: {
            type: 'lead',
            label: 'Lead',
            id: '42',
            module: 'sales',
            surface: 'task_center_smoke',
            href: '/sales-funnel?lead=42&businessContext=event_genix'
        },
        completion: { reportRequired: true, reportId: null }
    }
};

const ARCHIVED_TASK = {
    ...TASK,
    id: 77,
    status: 'archived',
    workflowState: 'archived',
    title: 'QA archived fixture task',
    archive_reason: 'auto_expired',
    archived_at: '2026-08-10T10:00:00.000Z',
    sourceType: 'booking',
    sourceId: 'BOOKING-QA-77'
};

function dateRange() {
    const from = new Date();
    const key = date => date.toISOString().slice(0, 10);
    const first = key(from);
    from.setUTCDate(from.getUTCDate() + 1);
    return [first, key(from)];
}

function overviewPayload({ empty = false, partial = false } = {}) {
    const queue = empty ? [] : [{
        task: TASK,
        reasons: [
            { code: 'overdue', label: 'Overdue', riskDays: 1 },
            { code: 'blocked', label: 'Blocked', riskDays: 1 }
        ],
        recommendedAction: 'Open details and resolve the blocker'
    }];
    return {
        success: true,
        counts: {
            overdue: empty ? 0 : 1,
            urgent: empty ? 0 : 1,
            blocked: empty ? 0 : 1,
            unassigned: 0,
            stale: 0,
            due_today: 0
        },
        queue,
        meta: {
            activeTotal: empty ? 0 : 1,
            exceptionTotal: partial ? 3 : queue.length,
            returned: queue.length,
            hasMore: partial,
            partial,
            paginationIndependent: true
        }
    };
}

function teamPayload() {
    const dates = dateRange();
    const day = (date, scheduledTasks = []) => ({
        date,
        capacity: { status: 'unavailable', minutes: null },
        scheduledEffortMinutes: scheduledTasks.length ? 60 : 0,
        overloadMinutes: scheduledTasks.length ? 30 : 0,
        scheduledTasks
    });
    const metrics = {
        active: 1,
        overdue: 1,
        urgent: 1,
        blocked: 1,
        dueSoon: 1,
        noDate: 0,
        knownEffortMinutes: 60,
        unknownEffortTasks: 0,
        scheduledEffortMinutes: 60,
        unscheduledTasks: 1
    };
    return {
        success: true,
        dates,
        owners: [{
            ownerUserId: USER.id,
            ownerLabel: USER.name,
            department: null,
            metrics,
            overloadDays: 0,
            tasks: [{ task: TASK, facts: { effortMinutes: 60 }, exceptions: ['overdue', 'blocked'] }],
            days: [day(dates[0], [{ task: TASK, facts: { effortMinutes: 60 } }]), day(dates[1])]
        }],
        unscheduled: [{ task: TASK, ownerLabel: USER.name, facts: { effortMinutes: 60 } }],
        meta: {
            from: dates[0],
            to: dates[1],
            capacityAvailable: false,
            paginationIndependent: true
        }
    };
}

function classifiedTeamPayload(taskClass) {
    const [from, to] = dateRange();
    const work = { ...TASK, scheduledStartAt: from + 'T09:00:00Z' };
    const personal = { ...work, id: 43, title: 'QA personal task', taskMode: 'personal', effortMinutes: 25 };
    const tasks = [work, personal].filter(task => !taskClass || task.taskMode === taskClass);
    const projection = buildTaskTeamControlProjection(tasks, { from, to, today: from });
    return { success: true, ...projection, meta: { ...projection.meta, paginationIndependent: true } };
}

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

function staticFilePath(requestUrl) {
    const url = new URL(requestUrl, 'http://fixture');
    let relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    if (relative === 'tasks') relative = 'tasks.html';
    const file = path.resolve(ROOT, relative);
    return file.startsWith(`${ROOT}${path.sep}`) ? file : null;
}

function createStaticServer() {
    const server = http.createServer((req, res) => {
        const file = staticFilePath(req.url || '/');
        if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            res.writeHead(file ? 404 : 403);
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
        server.listen(0, '127.0.0.1', () => resolve({
            server,
            baseUrl: `http://127.0.0.1:${server.address().port}`
        }));
    });
}

function json(route, payload, status = 200) {
    return route.fulfill({
        status,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(payload)
    });
}

async function installFixtureRoutes(context, baseUrl, state) {
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== baseUrl) return route.abort('blockedbyclient');
        if (url.pathname === '/' && request.isNavigationRequest()) {
            state.rootNavigations.push(request.url());
            return route.abort('blockedbyclient');
        }
        const method = request.method();
        if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
            state.mutations.push(`${method} ${url.pathname}${url.search}`);
            return route.abort('blockedbyclient');
        }
        if (!url.pathname.startsWith('/api/')) return route.continue();
        state.requests.push(`${method} ${url.pathname}${url.search}`);
        if (url.pathname === '/api/auth/verify') return json(route, { user: USER });
        if (url.pathname === '/api/auth/permissions') return json(route, AUTH_PERMISSIONS);
        if (url.pathname === '/api/business/profile') return json(route, { businessProfile: BUSINESS_PROFILE });
        if (url.pathname === '/api/tasks/owners') return json(route, { success: true, users: [{ id: USER.id, name: USER.name, label: USER.name, role: USER.role }] });
        if (url.pathname === '/api/tasks/permissions') {
            const canCreateTasks = state.canCreateTasks === true;
            return json(route, {
                ...TASK_PERMISSIONS,
                permissions: {
                    ...TASK_PERMISSIONS.permissions,
                    canCreateTasks
                },
                capabilities: {
                    ...TASK_PERMISSIONS.capabilities,
                    create: canCreateTasks
                        ? { allowed: true, reasonCode: null }
                        : TASK_PERMISSIONS.capabilities.create
                }
            });
        }
        if (url.pathname === '/api/tasks/preferences') return json(route, {
            success: true,
            preferences: {
                savedTaskViewsRevision: 4,
                savedTaskViews: state.classifiedTeam ? [{
                    id: 'qa-personal-plan',
                    name: 'QA personal plan',
                    state: { mode: 'planning', queue: 'next', scope: 'personal' }
                }] : [{
                    id: 'qa-overview',
                    name: 'QA Overview',
                    state: { mode: 'overview', queue: 'inbox', ownerUserId: '', dateFrom: '', dateTo: '', status: [], priority: ['urgent'], category: '', source: '', search: '' }
                }]
            }
        });
        if (url.pathname === '/api/tasks/decomposition-saved-templates') return json(route, { success: true, templates: [] });
        if (url.pathname === '/api/tasks/overview') {
            if (state.overview === 'loading') await new Promise(resolve => setTimeout(resolve, 500));
            if (state.overview === 'error') return json(route, { success: false, error: 'fixture error' }, 500);
            if (state.overview === 'empty') return json(route, overviewPayload({ empty: true }));
            return json(route, overviewPayload({ partial: state.overview === 'partial' }));
        }
        if (url.pathname === '/api/tasks/team-control') {
            return json(route, state.classifiedTeam ? classifiedTeamPayload(url.searchParams.get('task_class')) : teamPayload());
        }
        if (url.pathname === '/api/tasks/42/history') return json(route, { success: true, history: [] });
        if (url.pathname === '/api/tasks/42/observers') return json(route, { success: true, observers: [] });
        if (url.pathname === '/api/tasks/42/subtasks') return json(route, { success: true, subtasks: [] });
        if (url.pathname === '/api/tasks/42') return json(route, { success: true, task: { ...TASK, substitution: state.substitution } });
        if (url.pathname === '/api/task-templates') return json(route, []);
        if (url.pathname === '/api/dashboard/alerts') return json(route, { alerts: [] });
        if (url.pathname === '/api/tasks') {
            if (url.searchParams.get('view') === 'archive') {
                const archiveMode = url.searchParams.get('archive_system') || 'hide';
                const totals = { hide: 27, only: 1530, include: 1557 };
                return json(route, {
                    success: true,
                    tasks: [ARCHIVED_TASK],
                    pagination: { page: 1, limit: 100, total: totals[archiveMode] || totals.hide, hasMore: false, nextPage: null },
                    meta: { archiveSystemMode: archiveMode, systemArchiveModes: ['hide', 'include', 'only'] }
                });
            }
            return json(route, {
                success: true,
                tasks: [{ ...TASK, substitution: state.substitution }],
                pagination: { page: 1, limit: 100, total: 1, hasMore: false, nextPage: null }
            });
        }
        return json(route, { success: true });
    });
}

async function waitForMode(page, mode) {
    await page.waitForFunction(expected => {
        const shell = document.getElementById('taskCenterShell');
        return shell?.dataset.taskMode === expected;
    }, mode);
}

async function openPage(page, baseUrl, query = '') {
    // The controls can render while the initial task request is still pending.
    // Each independent view check starts after that view has finished booting.
    await Promise.all([
        page.waitForEvent('console', message => message.text() === '[tasks:boot] render:done'),
        page.goto(`${baseUrl}/tasks${query}`, { waitUntil: 'domcontentloaded', timeout: 30000 })
    ]);
    assert.equal(await page.locator('#taskCenterQueryControls').count(), 1);
    assert.equal(await page.locator('.page-fatal-error').count(), 0);
}

async function assertNoHorizontalOverflow(page, label) {
    await waitForStableLayout(page);
    const result = await page.evaluate(() => ({
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        viewport: window.innerWidth,
        protruding: [...document.body.querySelectorAll('*')].map(el => {
            const rect = el.getBoundingClientRect();
            const parent = el.parentElement ? getComputedStyle(el.parentElement) : null;
            return {
                tag: el.tagName.toLowerCase(),
                id: el.id || '',
                classes: String(el.className || '').slice(0, 120),
                left: Math.round(rect.left),
                right: Math.round(rect.right),
                width: Math.round(rect.width),
                parentOverflowX: parent?.overflowX || '',
                insideSidebar: Boolean(el.closest('#sidebarNav'))
            };
        }).filter(item => (
            item.width > window.innerWidth
            || item.right > window.innerWidth + 1
            || item.left < -1
        ) && !['auto', 'scroll'].includes(item.parentOverflowX)
            && !(item.insideSidebar && item.left < -1 && item.right <= window.innerWidth + 1))
            .sort((a, b) => (b.right - window.innerWidth) - (a.right - window.innerWidth))
            .slice(0, 8)
    }));
    assert.ok(result.scrollWidth <= result.clientWidth + 1, `${label}: document has no horizontal overflow (${JSON.stringify(result)})`);
    assert.ok(result.bodyWidth <= result.viewport + 1, `${label}: body has no horizontal overflow (${JSON.stringify(result)})`);
    assert.deepEqual(result.protruding, [], `${label}: no non-scroll-container element protrudes outside viewport`);
}

async function assertCreateLinkFitsViewport(page, label) {
    const link = page.locator('#taskCenterCreateLink');
    await link.waitFor();
    const box = await link.boundingBox();
    const width = await page.evaluate(() => innerWidth);
    assert.ok(box.x >= 0 && box.x + box.width <= width + 1 && box.height >= 44, `${label}: create link fits the viewport`);
}

function parseCssRgb(value) {
    const match = String(value || '').match(/rgba?\(([^)]+)\)/i);
    if (!match) return null;
    const [r, g, b] = match[1].split(',').slice(0, 3).map(item => Number.parseFloat(item.trim()));
    return [r, g, b].every(Number.isFinite) ? { r, g, b } : null;
}

function srgbChannel(value) {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(color) {
    return (0.2126 * srgbChannel(color.r)) + (0.7152 * srgbChannel(color.g)) + (0.0722 * srgbChannel(color.b));
}

function contrastRatio(foreground, background) {
    const light = Math.max(relativeLuminance(foreground), relativeLuminance(background));
    const dark = Math.min(relativeLuminance(foreground), relativeLuminance(background));
    return (light + 0.05) / (dark + 0.05);
}

async function collectTaskCenterQueryControlStyles(page) {
    return page.evaluate(() => {
        const controlSelector = '.task-center-query-row input, .task-center-query-row select, .task-center-saved-views-row select, .task-center-quick-filters select';
        return [...document.querySelectorAll(controlSelector)].map((el, index) => {
            const style = getComputedStyle(el);
            const placeholder = el.matches('input')
                ? getComputedStyle(el, '::placeholder')
                : null;
            return {
                index,
                tag: el.tagName.toLowerCase(),
                type: el.getAttribute('type') || '',
                queryKey: el.getAttribute('data-task-center-query') || '',
                savedView: el.hasAttribute('data-task-saved-view'),
                backgroundColor: style.backgroundColor,
                color: style.color,
                borderColor: style.borderColor,
                placeholderColor: placeholder?.color || null,
                colorScheme: style.colorScheme
            };
        });
    });
}

function assertTaskCenterFields(styles, label) {
    const queryFields = styles.filter(item => item.type !== 'date').map(item => item.savedView ? 'savedView' : item.queryKey);
    assert.deepEqual(queryFields.sort(), ['category', 'ownerUserId', 'priority', 'savedView', 'scope', 'search', 'source', 'status'], label);
    assert.deepEqual(styles.filter(item => item.type === 'date').map(item => item.queryKey).sort(), ['dateFrom', 'dateTo'], label);
}

function assertDarkTaskCenterControls(styles, label) {
    assertTaskCenterFields(styles, label);

    for (const item of styles) {
        const background = parseCssRgb(item.backgroundColor);
        const foreground = parseCssRgb(item.color);
        assert.ok(background, `${label}: ${item.queryKey || item.type || 'saved-view'} background is parseable (${item.backgroundColor})`);
        assert.ok(foreground, `${label}: ${item.queryKey || item.type || 'saved-view'} text color is parseable (${item.color})`);
        assert.ok(Math.max(background.r, background.g, background.b) < 80, `${label}: ${item.queryKey || item.type || 'saved-view'} is dark, not white (${item.backgroundColor})`);
        assert.ok(contrastRatio(foreground, background) >= 4.5, `${label}: ${item.queryKey || item.type || 'saved-view'} text contrast is readable`);
        assert.match(item.colorScheme, /dark/, `${label}: ${item.queryKey || item.type || 'saved-view'} advertises dark color-scheme`);
        if (item.placeholderColor) {
            const placeholder = parseCssRgb(item.placeholderColor);
            assert.ok(placeholder, `${label}: placeholder color is parseable (${item.placeholderColor})`);
            assert.ok(contrastRatio(placeholder, background) >= 4.5, `${label}: search placeholder contrast is readable`);
        }
    }
}

async function assertTaskCenterQueryThemeContract(page, label) {
    await page.locator('#taskCenterQueryControls details').evaluate(element => { element.open = true; });
    const styles = await collectTaskCenterQueryControlStyles(page);
    assertDarkTaskCenterControls(styles, label);

    const focusStyle = await page.locator('[data-task-center-query="search"]').evaluate(el => {
        el.focus();
        const style = getComputedStyle(el);
        return {
            outlineStyle: style.outlineStyle,
            outlineWidth: style.outlineWidth,
            borderColor: style.borderColor,
            boxShadow: style.boxShadow
        };
    });
    assert.notEqual(focusStyle.outlineStyle, 'none', `${label}: search focus outline is visible`);
    assert.notEqual(focusStyle.outlineWidth, '0px', `${label}: search focus outline has width`);
    assert.notEqual(focusStyle.boxShadow, 'none', `${label}: search focus ring uses box-shadow`);

    const disabledStyle = await page.locator('[data-task-saved-view]').evaluate(async el => {
        el.disabled = true;
        await new Promise(resolve => requestAnimationFrame(resolve));
        const style = getComputedStyle(el);
        const result = {
            backgroundColor: style.backgroundColor,
            color: style.color,
            borderColor: style.borderColor,
            cursor: style.cursor,
            matchesDisabled: el.matches(':disabled')
        };
        el.disabled = false;
        return result;
    });
    const disabledBackground = parseCssRgb(disabledStyle.backgroundColor);
    const disabledText = parseCssRgb(disabledStyle.color);
    const disabledBorder = parseCssRgb(disabledStyle.borderColor);
    assert.equal(disabledStyle.matchesDisabled, true, `${label}: saved view test control enters disabled state`);
    assert.ok(disabledBackground && Math.max(disabledBackground.r, disabledBackground.g, disabledBackground.b) < 90, `${label}: disabled saved view remains dark`);
    assert.ok(disabledText && contrastRatio(disabledText, disabledBackground) >= 3, `${label}: disabled saved view remains legible`);
    assert.ok(disabledBorder && Math.max(disabledBorder.r, disabledBorder.g, disabledBorder.b) < 245, `${label}: disabled saved view border is not a white fallback`);
    assert.equal(disabledStyle.cursor, 'not-allowed', `${label}: disabled saved view communicates non-interactive state`);
}

async function collectDarkTaskCenterSurfaceStyles(page, specs) {
    return page.evaluate(input => {
        function visible(el) {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
        }
        return input.flatMap(spec => {
            const nodes = [...document.querySelectorAll(spec.selector)].filter(visible);
            return nodes.map((el, index) => {
                const style = getComputedStyle(el);
                const bgEl = spec.background === 'parent'
                    ? el.parentElement
                    : (spec.background ? el.closest(spec.background) : el);
                const bgStyle = getComputedStyle(bgEl || el);
                return {
                    label: spec.label,
                    index,
                    text: (el.innerText || el.textContent || '').trim().slice(0, 80),
                    backgroundColor: bgStyle.backgroundColor,
                    color: style.color,
                    borderColor: style.borderColor,
                    outlineStyle: style.outlineStyle,
                    outlineWidth: style.outlineWidth,
                    boxShadow: style.boxShadow
                };
            });
        });
    }, specs);
}

function assertDarkTaskCenterSurfaceStyles(styles, label) {
    assert.ok(styles.length > 0, `${label}: collected dark operational surfaces`);
    for (const item of styles) {
        const background = parseCssRgb(item.backgroundColor);
        const foreground = parseCssRgb(item.color);
        assert.ok(background, `${label}: ${item.label} background is parseable (${item.backgroundColor})`);
        assert.ok(foreground, `${label}: ${item.label} text color is parseable (${item.color})`);
        assert.ok(Math.min(background.r, background.g, background.b) < 235, `${label}: ${item.label} is not a white surface (${item.backgroundColor})`);
        assert.ok(contrastRatio(foreground, background) >= 4.5, `${label}: ${item.label} text contrast is readable (${item.backgroundColor} / ${item.color})`);
    }
}

async function assertTaskCenterOperationalDarkSurfaces(page, baseUrl) {
    await openPage(page, baseUrl, '?mode=overview');
    await waitForMode(page, 'overview');
    await page.waitForSelector('.task-overview-queue');
    assertDarkTaskCenterSurfaceStyles(await collectDarkTaskCenterSurfaceStyles(page, [
        { label: 'overview count chip', selector: '.task-overview-count' },
        { label: 'overview reason chip', selector: '.task-overview-reason' },
        { label: 'overview action pill', selector: '.task-overview-action' }
    ]), 'overview');

    await openPage(page, baseUrl, '?view=capacity');
    await waitForMode(page, 'team');
    await page.waitForSelector('.task-team-owner-card');
    assertDarkTaskCenterSurfaceStyles(await collectDarkTaskCenterSurfaceStyles(page, [
        { label: 'team owner secondary text', selector: '.task-team-owner-card p', background: '.task-team-owner-card' },
        { label: 'team capacity text', selector: '.task-team-capacity', background: '.task-team-owner-card' },
        { label: 'team metric pill', selector: '.task-team-metric' },
        { label: 'team metric value', selector: '.task-team-metric strong', background: '.task-team-metric' }
    ]), 'team');

    await openPage(page, baseUrl, '?mode=planning');
    await waitForMode(page, 'planning');
    await page.waitForSelector('.task-planning-table');
    assertDarkTaskCenterSurfaceStyles(await collectDarkTaskCenterSurfaceStyles(page, [
        { label: 'planning table cell', selector: '.task-planning-table td' },
        { label: 'planning table small text', selector: '.task-planning-table td > small', background: 'td' },
        { label: 'planning table effort text', selector: '.task-planning-table td > strong', background: 'td' },
        { label: 'planning overload cell', selector: '.task-planning-table td.is-overload' },
        { label: 'planning overload text', selector: '.task-planning-table td.is-overload b', background: 'td.is-overload' },
        { label: 'planning task button', selector: '.task-planning-day-tasks button' },
        { label: 'planning unscheduled secondary text', selector: '.task-planning-unscheduled small', background: '.task-planning-unscheduled' }
    ]), 'planning');

    const planningButtonFocus = await page.locator('.task-planning-day-tasks button').first().evaluate(el => {
        el.focus();
        const style = getComputedStyle(el);
        return {
            outlineStyle: style.outlineStyle,
            outlineWidth: style.outlineWidth,
            boxShadow: style.boxShadow
        };
    });
    assert.notEqual(planningButtonFocus.outlineStyle, 'none', `planning: task button focus outline is visible (${JSON.stringify(planningButtonFocus)})`);
    assert.notEqual(planningButtonFocus.outlineWidth, '0px', `planning: task button focus outline has width (${JSON.stringify(planningButtonFocus)})`);

    await openPage(page, baseUrl, '?mode=overview');
    await waitForMode(page, 'overview');
}

async function assertTaskCenterLightThemeUnchanged(page) {
    const styles = await collectTaskCenterQueryControlStyles(page);
    assertTaskCenterFields(styles, 'light theme query and saved-view fields');
    for (const item of styles.filter(entry => entry.type !== 'date')) {
        const background = parseCssRgb(item.backgroundColor);
        assert.ok(background, `light theme ${item.queryKey || 'saved-view'} background is parseable (${item.backgroundColor})`);
        const foreground = parseCssRgb(item.color);
        assert.ok(relativeLuminance(background) >= 0.8, `light theme ${item.queryKey || 'saved-view'} uses a light surface`);
        assert.ok(foreground && contrastRatio(foreground, background) >= 4.5, 'light theme control contrast is readable');
    }
}

async function verifyModesAndUrl(page, baseUrl) {
    await openPage(page, baseUrl);
    await waitForMode(page, 'team');
    await page.waitForSelector('.task-team-row');
    assert.equal(await page.locator('#taskCenterCreateLink').isHidden(), true);
    assert.equal(await page.locator('#taskCenterCreateSchedule').isHidden(), true);
    assert.equal(await page.locator('#quickAdd').count(), 0);
    const navigation = page.getByRole('navigation', { name: 'Перегляди Центру задач' });
    const views = navigation.locator('details');
    await views.locator('summary').focus();
    await page.keyboard.press('Enter');
    assert.equal(await views.evaluate(element => element.open), true);
    for (const [view, element] of [['board', '.kanban'], ['capacity', '.task-team-owner-card'], ['inbox', '.task-overview']]) {
        const button = navigation.locator(`[data-view="${view}"]`);
        if (await button.isHidden()) await views.locator('summary').click();
        await button.click();
        await page.waitForSelector(element);
        assert.equal(await button.getAttribute('aria-pressed'), 'true');
        assert.equal(new URL(page.url()).searchParams.get('queue'), view);
    }
    if (!(await views.evaluate(element => element.open))) await views.locator('summary').click();
    const board = navigation.locator('[data-view="board"]');
    await board.focus();
    await page.keyboard.press('Enter');
    assert.equal(await board.getAttribute('aria-pressed'), 'true');
    assert.equal(new URL(page.url()).searchParams.get('queue'), 'board');
    await navigation.getByRole('button', { name: 'Планування', exact: true }).click();
    await waitForMode(page, 'planning');
    assert.equal(new URL(page.url()).searchParams.get('queue'), 'next');

    await openPage(page, baseUrl, '?view=team&owner=901&from=2026-07-01&to=2026-07-31&status=todo&priority=urgent&category=admin&source=lead&search=fixture');
    const canonical = new URL(page.url());
    assert.equal(canonical.searchParams.get('owner'), '901');
    assert.equal(canonical.searchParams.get('priority'), 'urgent');
    assert.equal(canonical.searchParams.get('source'), 'lead');
    assert.equal(canonical.searchParams.get('search'), 'fixture');
    await page.waitForFunction(() => document.querySelectorAll('[data-task-saved-view] option').length === 2);
}

async function verifyLegacyLinks(page, baseUrl) {
    const mappings = [
        ['?view=today&priority=high', 'team', { queue: 'team', priority: ['high'] }],
        ['?view=my', 'team', { queue: 'team' }],
        ['?view=done_today', 'team', { queue: 'team', status: ['done'] }],
        ['?view=waiting', 'team', { queue: 'team', status: ['waiting'] }],
        ['?view=week', 'planning', { queue: 'next' }],
        ['?view=team', 'team'],
        ['?view=board', 'planning'],
        ['?view=templates', 'library'],
        ['?view=archive', 'library']
    ];
    for (const [query, mode, filters = {}] of mappings) {
        await openPage(page, baseUrl, query);
        await waitForMode(page, mode);
        const state = await page.evaluate(() => JSON.parse(JSON.stringify(taskCenterQueryState)));
        for (const [key, value] of Object.entries(filters)) {
            assert.deepEqual(state[key], value, `${query}: ${key}`);
        }
    }
}

async function verifyTeamControlTaskClass(page, baseUrl, state, engine) {
    state.classifiedTeam = true;
    const originalViewport = page.viewportSize();
    const extras = page.locator('#taskCenterQueryControls details');
    const scope = page.getByLabel('Режим задачі');
    async function selectClass(value) {
        await scope.focus();
        await Promise.all([
            page.waitForResponse(response => {
                const url = new URL(response.url());
                return url.pathname === '/api/tasks/team-control'
                    && url.searchParams.get('task_class') === (value === 'all' ? null : value);
            }),
            scope.selectOption(value)
        ]);
        assert.equal(new URL(page.url()).searchParams.get('scope'), value === 'all' ? null : value);
        assert.equal(await scope.evaluate(element => document.activeElement === element), true);
    }

    try {
        await page.evaluate(() => localStorage.setItem('pzp_dark_mode', 'true'));
        await page.setViewportSize({ width: 360, height: 800 });
        await openPage(page, baseUrl, '?view=capacity');
        const activeMetric = page.locator('.task-team-metric').filter({ hasText: 'активні' });
        const effortMetric = page.locator('.task-team-metric').filter({ hasText: 'оцінений час, хв' });
        await activeMetric.getByText('2', { exact: true }).waitFor();
        // On a phone every extra filter waits behind one button next to the search field.
        const phoneFilters = page.locator('[data-task-phone-filters]');
        assert.equal(await extras.isVisible(), false);
        await phoneFilters.click();
        assert.equal(await phoneFilters.getAttribute('aria-expanded'), 'true');
        await extras.locator('summary').click();
        await selectClass('personal');
        assert.equal(await phoneFilters.textContent(), 'Фільтри · 1');
        await effortMetric.getByText('25', { exact: true }).waitFor();
        assert.equal(await activeMetric.locator('strong').textContent(), '1');
        await assertNoHorizontalOverflow(page, '360px classified team capacity');
        await screenshot('capacity-dark-360');
        await selectClass('work');
        await effortMetric.getByText('60', { exact: true }).waitFor();
        await selectClass('all');
        await effortMetric.getByText('85', { exact: true }).waitFor();

        await page.evaluate(() => localStorage.setItem('pzp_dark_mode', 'false'));
        await page.setViewportSize({ width: 1440, height: 900 });
        await openPage(page, baseUrl, '?view=next');
        const work = page.getByRole('button', { name: TASK.title, exact: true });
        const personal = page.getByRole('button', { name: 'QA personal task', exact: true });
        const effort = page.locator('.task-planning-table th[scope="row"] small');
        await work.waitFor();
        await personal.waitFor();
        await extras.locator('summary').press('Enter');
        await selectClass('work');
        await personal.waitFor({ state: 'detached' });
        await work.waitFor();
        await page.reload();
        await work.waitFor();
        assert.equal(await scope.inputValue(), 'work');
        assert.equal(await personal.count(), 0);
        await extras.locator('summary').click();
        const savedView = page.locator('[data-task-saved-view]');
        await savedView.locator('option[value="qa-personal-plan"]').waitFor({ state: 'attached' });
        await savedView.selectOption('qa-personal-plan');
        await personal.waitFor();
        assert.equal(await work.count(), 0);
        assert.match(await effort.textContent(), /^25 /);
        assert.equal(await scope.inputValue(), 'personal');
        assert.equal(new URL(page.url()).searchParams.get('scope'), 'personal');
        await screenshot('planning-light-1440');
    } finally {
        state.classifiedTeam = false;
        await page.setViewportSize(originalViewport);
    }

    async function screenshot(name) {
        const directory = process.env.TASK_CENTER_BROWSER_EVIDENCE;
        if (!directory) return;
        fs.mkdirSync(directory, { recursive: true });
        await page.screenshot({ path: path.join(directory, engine + '-' + name + '.png'), animations: 'disabled' });
    }
}

async function verifyArchiveExplanation(page, baseUrl) {
    await openPage(page, baseUrl, '?view=archive');
    await waitForMode(page, 'library');
    await page.waitForSelector('.task-archive-controls');
    assert.equal(await page.locator('.task-archive-summary strong').textContent(), 'Робочий архів: 27');
    assert.match(await page.locator('.task-archive-mode-help').textContent(), /Робочий архів[\s\S]*Системний архів[\s\S]*Увесь архів/);
    assert.match(await page.locator('.task-archive-summary').textContent(), /система прибрала автоматично, тут приховано/);
    assert.equal(await page.locator('[data-task-archive-system-mode="hide"]').getAttribute('aria-pressed'), 'true');

    await page.locator('[data-task-archive-system-mode="only"]').click();
    await page.waitForFunction(() => document.querySelector('.task-archive-summary strong')?.textContent?.includes('1530'));
    assert.equal(await page.locator('.task-archive-summary strong').textContent(), 'Системний архів: 1530');
    assert.match(await page.locator('.task-archive-summary').textContent(), /система створила або прибрала в архів автоматично/);
    assert.match(await page.locator('[data-task-archive-system-mode="only"]').textContent(), /1530 · поточний системний архів/);
    assert.equal(await page.locator('[data-task-archive-system-mode="only"]').getAttribute('aria-pressed'), 'true');

    await page.locator('[data-task-archive-system-mode="include"]').click();
    await page.waitForFunction(() => document.querySelector('.task-archive-summary strong')?.textContent?.includes('1557'));
    assert.equal(await page.locator('.task-archive-summary strong').textContent(), 'Увесь архів: 1557');

    await page.locator('[data-task-archive-system-mode="hide"]').focus();
    const focusStyle = await page.locator('[data-task-archive-system-mode="hide"]').evaluate(el => {
        const style = getComputedStyle(el);
        return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth };
    });
    assert.notEqual(focusStyle.outlineStyle, 'none', `archive mode button focus outline is visible (${JSON.stringify(focusStyle)})`);
    assert.notEqual(focusStyle.outlineWidth, '0px', `archive mode button focus outline has width (${JSON.stringify(focusStyle)})`);
}

async function verifyStates(page, baseUrl, state) {
    state.overview = 'loading';
    const navigation = page.goto(`${baseUrl}/tasks?mode=overview`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('.loading-spinner');
    await navigation;
    await page.waitForSelector('.task-overview');

    state.overview = 'empty';
    await openPage(page, baseUrl, '?mode=overview');
    await page.waitForSelector('.task-overview');
    assert.equal(await page.locator('.task-overview-queue').count(), 0, 'empty overview has no exception queue');

    state.overview = 'partial';
    await openPage(page, baseUrl, '?mode=overview');
    await page.waitForSelector('.task-overview-more');

    state.overview = 'error';
    await openPage(page, baseUrl, '?mode=overview');
    const retry = page.locator('#boardContent [data-task-retry], #boardContent [data-task-overview-retry]').first();
    await retry.waitFor();
    state.overview = 'normal';
    await retry.click();
    await page.waitForSelector('.task-overview-queue');
    state.overview = 'normal';
}

async function verifyResponsiveThemesAndMotion(page, baseUrl, state) {
    state.canCreateTasks = true;
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
    await page.evaluate(() => localStorage.setItem('pzp_dark_mode', 'true'));
    await page.setViewportSize({ width: 320, height: 700 });
    await openPage(page, baseUrl, '?mode=overview');
    await page.evaluate(() => {
        document.body.classList.add('shell-ready');
        document.body.setAttribute('data-page-group', 'crm');
        document.getElementById('sidebarNav')?.classList.add('collapsed');
    });
    assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true, 'reduced motion preference reaches page');
    assert.equal(await page.locator('body').evaluate(body => body.classList.contains('dark-mode')), true, 'dark mode is applied');
    await assertCreateLinkFitsViewport(page, '320x700 dark reduced-motion fresh load');
    await assertNoHorizontalOverflow(page, '320x700 dark reduced-motion fresh load');
    await assertTaskCenterQueryThemeContract(page, 'body.dark-mode');
    await assertTaskCenterOperationalDarkSurfaces(page, baseUrl);
    await page.evaluate(() => {
        document.body.classList.remove('dark-mode');
        document.documentElement.setAttribute('data-theme', 'dark');
    });
    await assertTaskCenterQueryThemeContract(page, 'html[data-theme="dark"]');
    await page.evaluate(() => {
        document.documentElement.removeAttribute('data-theme');
        document.body.classList.add('dark-mode');
    });

    await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'dark' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, baseUrl, '?mode=overview');
    await assertCreateLinkFitsViewport(page, '1440x900 dark normal-motion resize start');
    await page.setViewportSize({ width: 320, height: 700 });
    await waitForStableLayout(page);
    await assertCreateLinkFitsViewport(page, '320x700 dark normal-motion resized');
    await assertNoHorizontalOverflow(page, '320x700 dark normal-motion resized');
    await page.setViewportSize({ width: 1440, height: 900 });
    await waitForStableLayout(page);
    await assertCreateLinkFitsViewport(page, '1440x900 dark normal-motion resize end');
    const viewports = [
        { width: 320, height: 700 },
        { width: 360, height: 760 },
        { width: 390, height: 844 },
        { width: 768, height: 900 },
        { width: 1440, height: 900 }
    ];
    for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        await page.waitForTimeout(350);
        await assertCreateLinkFitsViewport(page, `${viewport.width}x${viewport.height} dark`);
        await assertNoHorizontalOverflow(page, `${viewport.width}x${viewport.height}`);
    }

    await page.evaluate(() => localStorage.setItem('pzp_dark_mode', 'false'));
    await page.setViewportSize({ width: 320, height: 700 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.task-overview');
    assert.equal(await page.locator('body').evaluate(body => body.classList.contains('dark-mode')), false, 'light mode is applied');
    await assertTaskCenterLightThemeUnchanged(page);
    for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        await page.waitForTimeout(350);
        await assertCreateLinkFitsViewport(page, `${viewport.width}x${viewport.height} light`);
        await assertNoHorizontalOverflow(page, `${viewport.width}x${viewport.height} light`);
    }
    await page.locator('.task-center-navigation .board-tab').first().focus();
    const focusStyle = await page.locator('.task-center-navigation .board-tab').first().evaluate(el => {
        const style = getComputedStyle(el);
        return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth };
    });
    assert.notEqual(focusStyle.outlineStyle, 'none', `keyboard focus is visible (${JSON.stringify(focusStyle)})`);
}

async function run() {
    const engine = process.env.TASK_CENTER_BROWSER || 'chromium';
    assert.ok(['chromium', 'webkit'].includes(engine), 'supported Task Center browser engine');
    const browserType = requirePlaywright()[engine];
    const browser = await browserType.launch({ headless: HEADLESS, ...(process.env.TASK_CENTER_BROWSER_EXECUTABLE ? { executablePath: process.env.TASK_CENTER_BROWSER_EXECUTABLE } : {}) });
    const fixture = await createStaticServer();
    const substitutionOnly = process.argv.includes('--substitution-only');
    const viewport = substitutionOnly ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    const context = await browser.newContext({ serviceWorkers: 'block', viewport });
    const state = { overview: 'normal', canCreateTasks: false, requests: [], mutations: [], rootNavigations: [] };
    const pageErrors = [];
    await context.addInitScript(user => {
        localStorage.setItem('pzp_token', 'task-center-read-only-fixture');
        localStorage.setItem('pzp_current_user', JSON.stringify(user));
        if (localStorage.getItem('pzp_dark_mode') === null) localStorage.setItem('pzp_dark_mode', 'false');
        localStorage.setItem('pzp_sidebar_collapsed', 'true');
    }, { ...USER, permissions: AUTH_PERMISSIONS });
    await installFixtureRoutes(context, fixture.baseUrl, state);
    const page = await context.newPage();
    page.setDefaultTimeout(25000);
    page.on('pageerror', error => pageErrors.push(error.message));
    try {
        if (substitutionOnly) {
            state.substitution = { id: '901', state: 'active' };
            const overdueList = '?mode=overview&dashboardFilter=my-overdue';
            await openPage(page, fixture.baseUrl, overdueList);
            const taskCard = page.locator('#boardContent .task-card[data-task-id="42"]');
            const cardLabel = taskCard.locator('[data-task-substitution]');
            assert.equal(await cardLabel.innerText(), 'Підміна №901 · погоджено');
            await cardLabel.scrollIntoViewIfNeeded();
            assert.ok(await cardLabel.evaluate(node => {
                const range = document.createRange();
                range.selectNodeContents(node);
                const bounds = range.getBoundingClientRect();
                return bounds.left >= 0 && bounds.right <= innerWidth;
            }), 'card agreement text fits the phone viewport');
            const evidence = path.join(ROOT, 'output/playwright');
            fs.mkdirSync(evidence, { recursive: true });
            await taskCard.screenshot({
                path: path.join(evidence, 'task-list-substitution-mobile.png'), animations: 'disabled'
            });
            state.substitution = { id: '901', state: 'cancelled' };
            await openPage(page, fixture.baseUrl, overdueList);
            await taskCard.waitFor();
            assert.equal(await cardLabel.count(), 0);
            console.log('Task list substitution mobile smoke passed.');
            return;
        }
        await verifyModesAndUrl(page, fixture.baseUrl);
        await verifyLegacyLinks(page, fixture.baseUrl);
        await verifyTeamControlTaskClass(page, fixture.baseUrl, state, engine);
        await verifyArchiveExplanation(page, fixture.baseUrl);
        await verifyStates(page, fixture.baseUrl, state);
        await verifyResponsiveThemesAndMotion(page, fixture.baseUrl, state);
        await page.route('**/profile?*', route => route.fulfill({ contentType: 'text/html', body: '<main>My Day destination fixture</main>' }));
        await openPage(page, fixture.baseUrl, '?mode=overview&dashboardFilter=my-overdue');
        await page.locator('#boardContent .task-card[data-task-id="42"] .task-card-title').click();
        await page.waitForURL(url => url.pathname === '/profile' && url.searchParams.get('tab') === 'myday' && url.searchParams.get('open') === '42');
        await openPage(page, fixture.baseUrl, '?mode=overview');
        await Promise.all([
            page.waitForURL(url => url.pathname === '/profile' && url.searchParams.get('tab') === 'myday'
                && url.searchParams.get('open') === '42'
                && url.searchParams.get('businessContext') === 'event_genix', { waitUntil: 'commit' }),
            page.evaluate(() => {
                const url = new URL(location.href);
                url.searchParams.set('highlight', '42');
                url.searchParams.set('businessContext', 'event_genix');
                history.replaceState({}, '', url);
                dispatchEvent(new PopStateEvent('popstate'));
            })
        ]);
        await page.getByText('My Day destination fixture').waitFor({ state: 'visible' });
        assert.equal(await page.locator('#taskDetailOverlay').count(), 0);

        assert.ok(state.requests.some(item => item.includes('/api/tasks/overview')), 'overview uses mocked API');
        assert.ok(state.requests.some(item => item.includes('/api/tasks/team-control')), 'team/planning use mocked API');
        assert.deepEqual(state.mutations, [], 'browser issued no task or preference mutations');
        assert.deepEqual(state.rootNavigations, [], 'authenticated Task Center never redirects to the root page');
        assert.deepEqual(pageErrors, [], `browser runtime has no uncaught errors: ${pageErrors.join('; ')}`);
        console.log('Task Center parity browser smoke passed');
    } catch (error) {
        const boardHtml = await page.locator('#boardContent').innerHTML().catch(() => 'board unavailable');
        const accessState = await page.evaluate(() => ({
            path: location.pathname,
            canAccessTasks: typeof canAccessPage === 'function' ? canAccessPage('/tasks') : null,
            currentUserRole: window.AppState?.currentUser?.role || null,
            taskPageDecision: window.AppState?.authPermissions?.capabilities?.['page:/tasks'] || null
        })).catch(() => null);
        console.error('Task Center parity diagnostics: url=' + page.url() + ' overview=' + state.overview);
        console.error('Task Center parity API requests: ' + state.requests.slice(-80).join(' | '));
        console.error('Task Center parity access: ' + JSON.stringify(accessState));
        console.error('Task Center parity board: ' + boardHtml.slice(0, 2000));
        throw error;
    } finally {
        await page.close().catch(() => {});
        await context.close().catch(() => {});
        await browser.close().catch(() => {});
        await new Promise(resolve => fixture.server.close(resolve));
    }
}

run().catch(error => {
    console.error(`Task Center parity browser smoke failed: ${error.stack || error.message}`);
    process.exitCode = 1;
});
