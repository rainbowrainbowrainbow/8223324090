'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');
const { getToken, request } = require('../helpers');
const { requirePlaywright } = require('./timeline-room-summary-browser-smoke');

async function openDashboard(browser, origin, session) {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 },
        serviceWorkers: 'block', locale: 'uk-UA', timezoneId: 'Europe/Kyiv' });
    await context.route('https://**/*', route => route.abort());
    await context.addInitScript(({ token, user }) => {
        localStorage.setItem('pzp_token', token);
        localStorage.setItem('pzp_access_token', token);
        localStorage.setItem('pzp_current_user', JSON.stringify(user));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_crm_business_context_user', String(user.id));
    }, session);
    const page = await context.newPage();
    const reads = [];
    page.on('request', req => {
        if (new URL(req.url()).pathname === '/api/decisions/pending') reads.push(req.method());
    });
    await page.goto(origin + '/dashboard', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof AppState.authPermissions?.actions?.['decisions.manage'] === 'boolean');
    return { context, page, reads };
}

async function verifyLeadershipDecisions(browser, origin, output, creator, waiter) {
    const title = 'Synthetic leadership decision';
    const pending = await request('POST', '/api/decisions', { title }, waiter.token);
    assert.equal(pending.status, 200, 'a worker can still submit a decision');
    for (const endpoint of ['pending', 'history']) {
        assert.equal((await request('GET', '/api/decisions/' + endpoint, null, waiter.token)).status, 403);
    }
    assert.equal((await request('PUT', `/api/decisions/${pending.data.id}/approve`, {}, waiter.token)).status, 403);
    assert.ok((await request('GET', '/api/decisions/pending', null, creator.token)).data.decisions
        .some(row => row.id === pending.data.id), 'denied mutation leaves the decision pending');

    const staffView = await openDashboard(browser, origin, waiter);
    try {
        assert.equal(await staffView.page.locator('#decisionScreen').isVisible(), false);
        await staffView.page.evaluate(() => DecisionScreen.init());
        assert.deepEqual(staffView.reads, [], 'worker dashboard does not request the queue');
        assert.equal(await staffView.page.getByText(title, { exact: true }).count(), 0);
        await staffView.page.screenshot({ path: path.join(output, 'decision-waiter-390.png') });
    } finally {
        await staffView.context.close();
    }

    const leadership = [{ role: 'creator', session: creator }];
    for (const role of ['director', 'vice_director', 'manager']) {
        const username = 'decision.' + role + '.' + crypto.randomBytes(4).toString('hex');
        const password = crypto.randomBytes(24).toString('base64url');
        const made = await request('POST', '/api/users', {
            username, password, role, name: 'Synthetic decision ' + role,
            businessContexts: ['event_genix'], defaultBusinessContext: 'event_genix', activateMembership: true
        }, creator.token);
        assert.equal(made.status, 200, role);
        const login = await request('POST', '/api/auth/login', { username, password });
        assert.equal(login.status, 200, role);
        leadership.push({ role, session: login.data });
    }

    for (const { role, session } of leadership) {
        const allowed = role !== 'manager';
        for (const endpoint of ['pending', 'history']) {
            assert.equal((await request('GET', '/api/decisions/' + endpoint, null, session.token)).status, allowed ? 200 : 403, role);
        }
        if (!allowed) {
            assert.equal((await request('PUT', `/api/decisions/${pending.data.id}/reject`, {}, session.token)).status, 403);
            continue;
        }
        if (role === 'creator') continue;
        const draft = await request('POST', '/api/decisions', { title: title + ' ' + role }, creator.token);
        assert.equal(draft.status, 200);
        const action = role === 'director' ? 'reject' : 'defer';
        const result = await request('PUT', `/api/decisions/${draft.data.id}/${action}`, {}, session.token);
        assert.equal(result.status, 200, role);
        assert.equal(result.data.status, role === 'director' ? 'rejected' : 'deferred');
    }

    const directorView = await openDashboard(browser, origin, creator);
    try {
        const dialog = directorView.page.locator('#decisionScreen');
        await dialog.waitFor({ state: 'visible' });
        const card = dialog.locator('.ds-card').filter({ has: directorView.page.getByRole('heading', { name: title, exact: true }) });
        await card.waitFor({ state: 'visible' });
        assert.equal(await dialog.evaluate(el => el.contains(document.activeElement)), true);
        await directorView.page.screenshot({ path: path.join(output, 'decision-leadership-390.png') });
        const mutation = directorView.page.waitForResponse(response => response.url().endsWith(`/api/decisions/${pending.data.id}/approve`));
        await card.getByRole('button', { name: /Затвердити/ }).click();
        assert.equal((await mutation).status(), 200);
        await card.waitFor({ state: 'hidden' });
    } finally {
        await directorView.context.close();
    }
    return {
        report: { allowed: ['creator', 'director', 'vice_director'], denied: ['waiter', 'manager'], staffIntake: 200 },
        manager: leadership.find(({ role }) => role === 'manager').session
    };
}

async function verifyScheduleDenials(db, browser, origin, output, businessId, session, manager, date) {
    const reads = [
        ['team', `/api/staff/schedule?from=${date}&to=${date}`],
        ['widget', '/api/dashboard/widgets/my_schedule'],
        ['personal', '/api/dashboard/widgets/my_schedule?view=personal-summary']
    ];
    const results = [];
    for (const [name, pages, actions] of [
        ['default', [], []],
        ['page-deny', ['/staff'], []],
        ['action-deny', [], ['hr.schedule.view']],
        ['both-denied', ['/staff'], ['hr.schedule.view']]
    ]) {
        await db.query(`UPDATE business_memberships SET page_denylist = $1, action_denylist = $2
            WHERE business_id = $3 AND user_id = ANY($4)`, [pages, actions, businessId, [session.user.id, manager.user.id]]);
        const expected = name === 'default' ? 200 : 403;
        const requests = {};
        for (const [key, endpoint] of reads) {
            requests[key] = (await request('GET', endpoint, null, session.token)).status;
            assert.equal(requests[key], expected, key);
        }
        requests.dashboardTeam = (await request('GET', '/api/dashboard/widgets/staff_today', null, manager.token)).status;
        assert.equal(requests.dashboardTeam, expected, 'team widget for a manager who normally has it');
        if (name !== 'default') {
            const view = await openDashboard(browser, origin, session);
            try {
                assert.equal(await view.page.locator('[data-widget="my_schedule"], [data-widget-type="my_schedule"]').count(), 0);
                assert.equal(await view.page.evaluate(() => canAccessPage('/staff')), name === 'action-deny');
                if (pages.length) {
                    await view.page.locator('#sidebarToggle').click();
                    await view.page.locator('#sidebarNav a[href="/tasks"]').filter({ visible: true }).first().waitFor();
                    const scheduleMenu = view.page.locator('#sidebarNav a[href="/staff"]');
                    assert.equal(await scheduleMenu.count(), 0);
                    if (name === 'page-deny') {
                        await view.page.screenshot({ path: path.join(output, 'schedule-page-denied-390.png'), animations: 'disabled' });
                    }
                    await view.page.goto(origin + '/staff', { waitUntil: 'domcontentloaded' }).catch(error => {
                        if (!String(error.message).includes('ERR_ABORTED')) throw error;
                    });
                    await view.page.waitForURL(url => url.pathname !== '/staff');
                }
            } finally {
                await view.context.close();
            }
        }
        results.push({ name, ...requests });
    }
    return results;
}

async function run() {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assert.equal(process.env.REQUIRE_ISOLATED_TEST_TARGET, 'true');
    const origin = assertSafeIsolatedTestUrl(process.env.TEST_URL).origin;
    const db = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    const browser = await requirePlaywright().chromium.launch({ headless: true,
        ...(process.platform === 'win32' ? { channel: 'chrome' } : {}) });
    const output = path.resolve(__dirname, '../../output/baseline-access-actual-browser');
    fs.mkdirSync(output, { recursive: true });
    const results = [];
    const date = '2026-11-18';
    try {
        const creatorToken = await getToken();
        const rootSession = await request('GET', '/api/auth/verify', null, creatorToken);
        const rootId = rootSession.data.user.id;
        const { rows: [organization] } = await db.query(`INSERT INTO organizations (slug, name)
            VALUES ($1, 'Synthetic baseline access QA') RETURNING id`, ['baseline-access-' + crypto.randomUUID()]);
        const modules = ['timeline', 'hr', 'tasks', 'afisha', 'dashboard', 'programs', 'catalogs', 'chat', 'training'];
        const { rows: [business] } = await db.query(`INSERT INTO businesses
            (organization_id, context_key, label, short_label, access_mode, modules)
            VALUES ($1, 'event_genix', 'Synthetic Park QA', 'Park QA', 'membership', $2::jsonb) RETURNING id`,
        [organization.id, JSON.stringify(modules)]);
        await db.query(`INSERT INTO organization_memberships (organization_id, user_id, role)
            VALUES ($1, $2, 'owner')`, [organization.id, rootId]);
        await db.query(`INSERT INTO business_memberships (organization_id, business_id, user_id, role, is_default)
            VALUES ($1, $2, $3, 'creator', true)`, [organization.id, business.id, rootId]);

        let waiter;
        for (const role of ['instructor', 'reception', 'animator', 'hr', 'accountant', 'waiter']) {
            const username = `baseline.${role}.${crypto.randomBytes(4).toString('hex')}`;
            const password = crypto.randomBytes(24).toString('base64url');
            const createdStaff = await request('POST', '/api/staff', {
                name: `Synthetic QA ${role}`, department: 'admin', position: 'Synthetic QA',
                role_type: role === 'instructor' ? 'trampoline_instructor' : role
            }, creatorToken);
            assert.equal(createdStaff.status, 200, `${role}: synthetic staff creation`);
            const created = await request('POST', '/api/users', {
                username, password, name: `Synthetic QA ${role}`, role, staffId: createdStaff.data.data.id,
                businessContexts: ['event_genix'], defaultBusinessContext: 'event_genix', activateMembership: true
            }, creatorToken);
            assert.equal(created.status, 200, `${role}: synthetic account creation`);
            const login = await request('POST', '/api/auth/login', { username, password });
            assert.equal(login.status, 200, `${role}: synthetic login`);
            const session = login.data;
            if (role === 'waiter') waiter = session;
            const reads = [];
            for (const [section, endpoint] of [
                ['tasks', '/api/tasks/my-cabinet?planningView=my-day'],
                ['staff', `/api/staff/schedule?from=${date}&to=${date}`],
                ['chat', '/api/chat/channels'], ['afisha', `/api/afisha/${date}`],
                ['training', '/api/training/courses']
            ]) {
                const response = await request('GET', endpoint, null, session.token);
                reads.push({ section, status: response.status, passed: response.status === 200,
                    code: response.data?.code || null });
            }
            for (const width of [1280, 390]) {
                const context = await browser.newContext({ viewport: { width, height: 900 },
                    serviceWorkers: 'block', locale: 'uk-UA', timezoneId: 'Europe/Kyiv' });
                const page = await context.newPage();
                const pageErrors = [];
                page.on('pageerror', error => pageErrors.push(error.name));
                await context.route('https://**/*', route => route.abort());
                await context.addInitScript(session => {
                    localStorage.setItem('pzp_token', session.token);
                    localStorage.setItem('pzp_access_token', session.token);
                    localStorage.setItem('pzp_current_user', JSON.stringify(session.user));
                    localStorage.setItem('pzp_crm_business_context', 'event_genix');
                    localStorage.setItem('pzp_crm_business_context_user', String(session.user.id));
                    localStorage.setItem('eg_sidebar_extra_menu_items_v3', '[]');
                    localStorage.setItem('eg_sidebar_favorites_productivity_merged_v1', 'true');
                }, { token: session.token, user: session.user });
                let uiPassed = false;
                let phase = 'permissions';
                let uiFailure = null;
                try {
                    await page.goto(origin + '/profile?tab=settings', { waitUntil: 'domcontentloaded' });
                    await page.waitForFunction(() => typeof AppState !== 'undefined' && AppState.authPermissions?.pages?.['/staff'] === true);
                    phase = 'own_access_check';
                    await page.locator('#profileWorkAccess summary').click();
                    await page.locator('#profileWorkAccessCheck').focus();
                    await page.keyboard.press('Enter');
                    await page.waitForFunction(() => document.getElementById('profileWorkAccessStatus')?.textContent.includes('підтверджено на час'));
                    assert.equal(await page.locator('#profileWorkAccessResults li').count(), 10);
                    assert.equal(await page.getByText('Власні зміни', { exact: false }).filter({ visible: true }).count() > 0, true);
                    assert.equal(await page.getByText('Призначені задачі — підтверджено', { exact: true }).count(), 1);
                    assert.equal(await page.locator('#profileWorkAccessCheck').isEnabled(), true);
                    if (role === 'waiter') await page.locator('#profileWorkAccess').screenshot({ path: path.join(output, `readiness-${width}.png`) });
                    phase = 'schedule_navigation';
                    if (width < 768) await page.locator('#sidebarToggle').click();
                    const schedule = page.locator('#sidebarNav a[href="/staff"]').filter({ visible: true }).first();
                    await schedule.click();
                    await page.waitForURL(url => url.pathname === '/staff');
                    phase = 'schedule_loading';
                    await page.locator('#scheduleWrapper').waitFor({ state: 'visible' });
                    if (width >= 768) await page.locator('#staffPersonalSchedule .staff-personal-shift').last().waitFor({ state: 'visible' });
                    else assert.equal(await page.locator('#staffPersonalSchedule').isVisible(), false);
                    if (width < 768) {
                        phase = 'mobile_drawer';
                        const toggle = page.locator('#sidebarToggle');
                        const close = page.getByRole('button', { name: 'Закрити меню', exact: true });
                        await toggle.click();
                        await page.getByRole('dialog', { name: 'Навігація CRM' }).waitFor({ state: 'visible' });
                        assert.equal(await close.evaluate(button => document.activeElement === button), true);
                        await page.keyboard.press('Escape');
                        assert.equal(await toggle.evaluate(button => document.activeElement === button), true);
                        await toggle.click();
                    }
                    await page.waitForFunction(() => document.getElementById('sidebarNav').getBoundingClientRect().x >= -1);
                    await page.locator('#sidebarNav').evaluate(async element => {
                        await Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {})));
                        await document.fonts.ready;
                    });
                    await page.locator('#sidebarNav').screenshot({ path: path.join(output, `${role}-${width}.png`) });
                    uiPassed = true;
                } catch (error) {
                    uiFailure = { phase, error: error.name };
                    if (await page.locator('#sidebarNav').isVisible()) {
                        await page.locator('#sidebarNav').screenshot({ path: path.join(output, `${role}-${width}-blocked.png`) }).catch(() => {});
                    }
                }
                results.push({ role, width, uiPassed, uiFailure, pageErrors, reads });
                fs.writeFileSync(path.join(output, 'progress.json'), JSON.stringify({ isolated: true, results }, null, 2));
                console.log(`${role}-${width}: UI ${uiPassed ? 'passed' : 'blocked at ' + phase}; ${reads.map(read => read.section + ':' + read.status).join(', ')}`);
                await context.close();
            }
        }
        const unmet = results.filter(result => !result.uiPassed || result.reads.some(read => !read.passed));
        assert.equal(unmet.length, 0, `${unmet.length} role/viewport checks have blocked work sections; see sanitized report.`);
        const { report: decisions, manager } = await verifyLeadershipDecisions(
            browser, origin, output, { token: creatorToken, user: rootSession.data.user }, waiter
        );
        const scheduleDenials = await verifyScheduleDenials(db, browser, origin, output, business.id, waiter, manager, date);
        fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify({ isolated: true, results, unmet: unmet.length, decisions, scheduleDenials }, null, 2));
        console.log(`Actual-app baseline access passed: ${results.length} role/viewport checks.`);
    } finally {
        await browser.close();
        await db.end();
    }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
