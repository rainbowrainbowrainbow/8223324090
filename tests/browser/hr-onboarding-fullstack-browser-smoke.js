#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const { assertSafeIsolatedTestUrl, assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const ROOT = path.resolve(__dirname, '..', '..');
const TARGET_URL = String(process.env.TEST_URL || '').trim();
const ENABLED = process.env.RUN_HR_ONBOARDING_FULLSTACK_BROWSER === 'true';
const HEADLESS = process.env.HR_ONBOARDING_FULLSTACK_HEADLESS !== 'false';
const TIMEOUT_MS = Number(process.env.HR_ONBOARDING_FULLSTACK_TIMEOUT_MS) || 30_000;
const RUN_ID = `hr-fullstack-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

function requireIsolatedTarget() {
    assert.equal(ENABLED, true, 'set RUN_HR_ONBOARDING_FULLSTACK_BROWSER=true');
    assert.equal(process.env.REQUIRE_ISOLATED_TEST_TARGET, 'true');
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assert.ok(TARGET_URL, 'TEST_URL is required');
    assertSafeIsolatedTestUrl(TARGET_URL);
    assert.ok(process.env.TEST_USER, 'TEST_USER is required');
    assert.ok(process.env.TEST_PASS, 'TEST_PASS is required');
}

function requirePlaywright() {
    try { return require('playwright'); } catch {}
    for (const entry of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
        const normalized = entry.replace(/[\\/]+$/, '');
        if (!/node_modules[\\/]?\.bin$/i.test(normalized)) continue;
        const packageDir = path.join(path.dirname(normalized), 'playwright');
        if (fs.existsSync(packageDir)) return require(packageDir);
    }
    throw new Error('Playwright is unavailable; run through npm run test:browser:hr-onboarding:fullstack:isolated');
}

function parseBody(text) {
    if (!text) return null;
    try { return JSON.parse(text); } catch { return text; }
}

async function api(base, routePath, options = {}) {
    const response = await fetch(new URL(routePath, base), {
        method: options.method || 'GET',
        headers: {
            Accept: 'application/json',
            ...(options.body ? { 'Content-Type': 'application/json' } : {}),
            ...(options.token ? { Authorization: `Bearer ${options.token}` } : {})
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const body = parseBody(await response.text());
    if (!response.ok) {
        const detail = body?.error || body?.message || body?.code || (typeof body === 'string' ? body : '') || `HTTP ${response.status}`;
        throw new Error(`${options.method || 'GET'} ${routePath} returned ${response.status}: ${detail}`);
    }
    return body;
}

async function login(base, username, password) {
    const body = await api(base, '/api/auth/login', {
        method: 'POST',
        body: { username, password }
    });
    const token = body.accessToken || body.token;
    assert.ok(token, '/api/auth/login returns an access token');
    return {
        token,
        refreshToken: body.refreshToken || '',
        refreshExpiresAt: body.refreshExpiresAt || '',
        user: body.user
    };
}

async function createHrSession(base) {
    const parkFixture = await createParkWorkFixture([]);
    try { return await createLinkedHrSession(base, parkFixture); }
    finally { await parkFixture.db.end(); }
}

async function createLinkedHrSession(base, parkFixture) {
    const bootstrap = await login(base, process.env.TEST_USER, process.env.TEST_PASS);
    const structure = await api(base, '/api/hr/company-structure', { token: bootstrap.token });
    const nodeId = `hr-team-${crypto.randomBytes(6).toString('hex')}`;
    await api(base, '/api/hr/company-structure', { method: 'PUT', token: bootstrap.token,
        body: { ...structure.data, baseUpdatedAt: structure.data.updatedAt,
            nodes: [...structure.data.nodes, { id: nodeId, title: 'Synthetic onboarding team', parentId: null }] } });
    const createLinkedAccount = async ({ role, label }) => {
        const staff = await api(base, '/api/staff', {
            method: 'POST',
            token: bootstrap.token,
            body: {
                name: `${label} ${RUN_ID}`,
                department: 'qa',
                position: label,
                role_type: role
            }
        });
        assert.ok(Number(staff?.data?.id) > 0, `${label} staff profile is created`);
        await parkFixture.db.query('UPDATE staff SET company_structure_node_id=$2 WHERE id=$1', [Number(staff.data.id), nodeId]);
        const username = `${role}.e2e.${Date.now()}.${crypto.randomBytes(2).toString('hex')}`.slice(0, 50);
        const password = `Qa-${crypto.randomBytes(18).toString('base64url')}!`;
        const created = await api(base, '/api/users', {
            method: 'POST',
            token: bootstrap.token,
            body: {
                username,
                password,
                name: `${label} ${RUN_ID}`,
                role,
                staffId: Number(staff.data.id), businessContexts: ['event_genix'],
                defaultBusinessContext: 'event_genix', activateMembership: true
            }
        });
        assert.ok(Number(created?.user?.id) > 0, `isolated ${role} user is created`);
        assert.equal(created.businessAccessReady, true, `${role} has active Park membership`);
        return { username, password, userId: Number(created.user.id) };
    };

    const hrAccount = await createLinkedAccount({ role: 'hr', label: 'HR Fullstack' });
    const ownerAccount = await createLinkedAccount({ role: 'manager', label: 'Onboarding Owner' });
    const session = await login(base, hrAccount.username, hrAccount.password);
    assert.equal(session.user?.role, 'hr');
    return { ...session, userId: hrAccount.userId, responsibleUserId: ownerAccount.userId };
}

function matchesApiResponse(response, method, pathname, options = {}) {
    const url = new URL(response.url());
    if (url.pathname !== pathname || response.request().method() !== method) return false;
    if (options.searchParams) {
        for (const [key, value] of Object.entries(options.searchParams)) {
            if (url.searchParams.get(key) !== String(value)) return false;
        }
    }
    return true;
}

async function withRestrictedHrReads(userId, action) {
    assert.equal(assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL).isLocal, true);
    const db = new Client({ connectionString: process.env.TEST_DATABASE_URL });
    let membership;
    try {
        await db.connect();
        const current = await db.query(`SELECT m.business_id,m.action_denylist FROM business_memberships m
            JOIN businesses b ON b.id=m.business_id AND b.organization_id=m.organization_id
            JOIN users u ON u.id=m.user_id WHERE m.user_id=$1 AND u.name=$2 AND m.role='hr'
            AND m.is_active AND b.context_key='event_genix'`, [userId, `HR Fullstack ${RUN_ID}`]);
        assert.equal(current.rowCount, 1, 'restrict only this synthetic HR membership');
        membership = current.rows[0];
        const denied = [...new Set([...(membership.action_denylist || []), 'hr.staff.view', 'hr.schedule.view', 'hr.payroll.view'])];
        await db.query('UPDATE business_memberships SET action_denylist=$3::text[] WHERE user_id=$1 AND business_id=$2',
            [userId, membership.business_id, denied]);
        return await action();
    } finally {
        try {
            if (membership) await db.query('UPDATE business_memberships SET action_denylist=$3::text[] WHERE user_id=$1 AND business_id=$2',
                [userId, membership.business_id, membership.action_denylist]);
        } finally { await db.end(); }
    }
}

async function responseJson(response, label) {
    const text = await response.text();
    const body = parseBody(text);
    assert.equal(response.ok(), true, `${label}: HTTP ${response.status()} ${body?.error || body?.message || text || ''}`);
    return body;
}

async function waitForApi(page, method, pathname, options = {}) {
    return page.waitForResponse(response => matchesApiResponse(response, method, pathname, options), { timeout: TIMEOUT_MS });
}

async function waitForAppShell(page, options = {}) {
    await page.locator('#mainApp:not(.hidden)').waitFor();
    await page.waitForFunction(({ requireCrmApiFetch, requireHrFetch }) => {
        if (document.readyState === 'loading') return false;
        if (requireCrmApiFetch && typeof window.crmApiFetch !== 'function') return false;
        if (requireHrFetch && typeof window.hrFetch !== 'function') return false;
        return true;
    }, {
        requireCrmApiFetch: options.requireCrmApiFetch !== false,
        requireHrFetch: Boolean(options.requireHrFetch)
    });
}

async function reloadVacanciesWithStatus(page, status) {
    const responsePromise = waitForApi(page, 'GET', '/api/hr/vacancies', { searchParams: { status } });
    await page.evaluate(nextStatus => {
        const filter = document.getElementById('vacStatusFilter');
        if (filter) filter.value = nextStatus;
        return window.loadVacancies();
    }, status);
    return responseJson(await responsePromise, `load ${status} vacancies`);
}

async function fillFormModal(page, values) {
    const modal = page.locator('.form-modal-overlay').last();
    await modal.waitFor({ state: 'visible' });
    for (const [key, value] of Object.entries(values)) {
        const field = modal.locator(`#fm_${key}`);
        await field.waitFor({ state: 'attached' });
        const tag = await field.evaluate(element => element.tagName);
        if (tag === 'SELECT') await field.selectOption(String(value));
        else await field.fill(String(value));
    }
    return modal;
}

async function createVacancyThroughUi(page, fixture) {
    await page.locator('#btnAddVacancy').click();
    const modal = await fillFormModal(page, {
        title: fixture.title,
        role_type: fixture.professionKey,
        target_hires: fixture.targetHires,
        schedule: 'Disposable full-stack schedule'
    });
    await modal.locator('.confirm-ok').click();

    const priorityDialog = page.locator('.confirm-overlay:not(.form-modal-overlay)').filter({ hasText: 'Терміново?' }).last();
    await priorityDialog.waitFor({ state: 'visible' });
    const createResponsePromise = waitForApi(page, 'POST', '/api/hr/vacancies');
    await priorityDialog.locator('.confirm-cancel').click();
    const body = await responseJson(await createResponsePromise, `create ${fixture.professionKey} vacancy`);
    assert.equal(body?.vacancy?.title, fixture.title);
    assert.equal(Number(body?.vacancy?.target_hires), fixture.targetHires);
    await page.locator('#vacanciesList .hr-vacancy-card').filter({ hasText: fixture.title }).waitFor();
    return body.vacancy;
}

async function openVacancy(page, vacancy) {
    const card = page.locator('#vacanciesList .hr-vacancy-card').filter({ hasText: vacancy.title });
    const applicationsPromise = waitForApi(page, 'GET', `/api/hr/vacancies/${vacancy.id}/applications`);
    await card.locator('.vac-title').click();
    await responseJson(await applicationsPromise, `open vacancy ${vacancy.id}`);
    await page.locator('#candidatesSection').waitFor({ state: 'visible' });
}

async function createApplicationThroughUi(page, vacancy, fixture) {
    await openVacancy(page, vacancy);
    await page.locator('#btnAddCandidate').click();
    const modal = page.locator('#candidateIntakeModal');
    await modal.waitFor({ state: 'visible' });
    await modal.locator('[name="name"]').fill(fixture.name);
    await modal.locator('[name="phone"]').fill(fixture.phone);
    await modal.locator('[name="experience"]').fill(`Disposable browser E2E ${RUN_ID}`);
    const createResponsePromise = waitForApi(page, 'POST', `/api/hr/vacancies/${vacancy.id}/applications`);
    await modal.locator('button[type="submit"]').click();
    const body = await responseJson(await createResponsePromise, `create application for vacancy ${vacancy.id}`);
    assert.ok(Number(body?.application?.id) > 0, 'application id is returned');
    await page.locator('#candidatesKanban .kanban-card').filter({ hasText: fixture.name }).waitFor();
    return body.application;
}

async function advanceApplicationToOffer(page, application, candidateName, vacancyId) {
    for (let step = 0; step < 3; step++) {
        const card = page.locator('#candidatesKanban .kanban-card').filter({ hasText: candidateName });
        const nextButton = card.getByRole('button').filter({ hasText: '→' }).first();
        await nextButton.waitFor({ state: 'visible' });
        const patchPromise = waitForApi(page, 'PATCH', `/api/hr/applications/${application.id}`);
        const refreshPromise = waitForApi(page, 'GET', `/api/hr/vacancies/${vacancyId}/applications`);
        await nextButton.click();
        await responseJson(await patchPromise, `advance application ${application.id}, step ${step + 1}`);
        await responseJson(await refreshPromise, `refresh application ${application.id}, step ${step + 1}`);
    }
    await page.locator('#candidatesKanban .kanban-card')
        .filter({ hasText: candidateName })
        .getByRole('button', { name: 'Найняти' })
        .waitFor({ state: 'visible' });
}

async function hireThroughApi(base, token, application, options) {
    // Compatibility-mode writes remain real; the browser separately asserts that
    // its Park staff picker is restricted until this account has Park membership.
    const body = {
        hire_mode: options.mode,
        start_profession_onboarding: true,
        responsible_user_id: options.responsibleUserId
    };
    if (options.mode === 'existing_staff') body.existing_staff_id = options.existingStaffId;
    else {
        body.department = 'animators';
        body.salary = 180;
    }
    return api(base, `/api/hr/applications/${application.id}/hire`, { method: 'POST', token, body });
}

async function assertRestrictedHirePicker(page, candidateName) {
    const button = page.locator('#candidatesKanban .kanban-card')
        .filter({ hasText: candidateName }).getByRole('button', { name: 'Найняти' });
    const responsePromise = waitForApi(page, 'GET', '/api/hr/staff');
    await button.click();
    const response = await responsePromise;
    assert.equal(response.status(), 403, 'explicitly denied member cannot read the protected Park HR list');
    await page.waitForFunction(() => !document.querySelector('.kanban-card button[aria-busy="true"]'));
    assert.equal(await page.locator('.form-modal-overlay:visible').count(), 0, 'restricted hire picker does not offer a submit form');
}

function findProcess(processes, staffId, professionKey) {
    return (processes || []).find(process => (
        Number(process.staff_id) === Number(staffId)
        && String(process.profession_key || '') === String(professionKey || '')
    ));
}

async function readDisposableProcesses(staffId) {
    const db = new Client({ connectionString: process.env.TEST_DATABASE_URL });
    try {
        await db.connect();
        const result = await db.query(
            `SELECT id, staff_id, profession_key, responsible_user_id, completed_items, total_items
             FROM onboarding_progress WHERE staff_id = $1 ORDER BY id`,
            [staffId]
        );
        return result.rows;
    } finally {
        await db.end();
    }
}

// The CRM day is the Kyiv day: the past-day lock compares against it, while the CI clock runs in UTC.
function localDate() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date());
}

async function run() {
    requireIsolatedTarget();
    const base = new URL(TARGET_URL).origin;
    const { chromium } = requirePlaywright();
    const hrSession = await createHrSession(base);
    const browser = await chromium.launch({ headless: HEADLESS });
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, serviceWorkers: 'block' });
    await context.addInitScript(session => {
        localStorage.setItem('pzp_token', session.token);
        localStorage.setItem('pzp_access_token', session.token);
        if (session.refreshToken) localStorage.setItem('pzp_refresh_token', session.refreshToken);
        if (session.refreshExpiresAt) localStorage.setItem('pzp_refresh_expires_at', String(session.refreshExpiresAt));
        localStorage.setItem('pzp_current_user', JSON.stringify(session.user));
        localStorage.setItem('pzp_staff_schedule_expanded_groups', JSON.stringify(['animators', 'cafe', 'kitchen']));
    }, hrSession);

    const page = await context.newPage();
    page.setDefaultTimeout(TIMEOUT_MS);
    await page.route('https://www.clarity.ms/**', route => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: ''
    }));
    await page.route('https://fonts.googleapis.com/**', route => route.fulfill({
        status: 200,
        contentType: 'text/css',
        body: ''
    }));
    await page.route('https://fonts.gstatic.com/**', route => route.fulfill({ status: 204, body: '' }));

    const diagnostics = {
        activeStep: 'bootstrap',
        apiTrace: [],
        apiFailures: [],
        requestFailures: [],
        consoleErrors: [],
        pageErrors: [],
        restrictedTrainingStartErrors: 0,
        restrictedOnboardingErrors: 0
    };
    page.on('response', response => {
        const url = new URL(response.url());
        if (url.origin !== base || !url.pathname.startsWith('/api/')) return;
        const item = `${response.request().method()} ${url.pathname}${url.search} ${response.status()}`;
        diagnostics.apiTrace.push(item);
        const expectedAccessBoundary = response.request().method() === 'GET'
            && ['/api/dashboard/widgets/currency', '/api/hr/staff', '/api/hr/onboarding',
                '/api/hr/onboarding/templates', '/api/hr/onboarding/responsible-candidates'].includes(url.pathname)
            && response.status() === 403;
        if (response.status() >= 400 && !expectedAccessBoundary) diagnostics.apiFailures.push(item);
    });
    const isExpectedShellNavigationAbort = (request, url) => {
        if (request.method() !== 'GET') return false;
        const errorText = request.failure()?.errorText || '';
        if (errorText !== 'net::ERR_ABORTED') return false;
        return url.origin === base && [
            '/api/dashboard/alerts',
            '/api/tasks/my-cabinet'
        ].includes(url.pathname);
    };
    page.on('requestfailed', request => {
        const url = new URL(request.url());
        if (isExpectedShellNavigationAbort(request, url)) return;
        if (url.origin === base || url.pathname.startsWith('/api/')) {
            diagnostics.requestFailures.push(`${request.method()} ${url.pathname}: ${request.failure()?.errorText || 'failed'}`);
        }
    });
    page.on('console', message => {
        if (message.type() !== 'error') return;
        const messageText = message.text();
        // The shared shell requests a creator-only currency widget. Its exact 403 is
        // asserted as an expected HR access boundary above; every other 4xx/5xx still fails.
        if (/^Failed to load resource: the server responded with a status of 403 \(Forbidden\)$/.test(messageText)) return;
        if (diagnostics.activeStep === 'Training start picker keeps restricted Park staff read visible'
            && /^Start onboarding error Error: /.test(messageText)) {
            diagnostics.restrictedTrainingStartErrors += 1;
            return;
        }
        if (diagnostics.activeStep.startsWith('Training onboarding reports restricted Park read')
            && /^Onboarding error Error: /.test(messageText)) {
            diagnostics.restrictedOnboardingErrors += 1;
            return;
        }
        diagnostics.consoleErrors.push(messageText);
    });
    page.on('pageerror', error => diagnostics.pageErrors.push(error.message));

    const step = async (label, action) => {
        diagnostics.activeStep = label;
        process.stdout.write(`[hr-fullstack] ${label}\n`);
        return action();
    };

    const animatorVacancyTitle = `Animator ${RUN_ID}`;
    const baristaVacancyTitle = `Barista ${RUN_ID}`;
    const primaryCandidateName = `Primary ${RUN_ID}`;
    const secondaryCandidateName = `Secondary ${RUN_ID}`;
    let staffId = null;

    try {
        await step('open real HR vacancies UI', async () => {
            await page.goto(`${base}/hr.html#vacancies`, { waitUntil: 'domcontentloaded' });
            await waitForAppShell(page, { requireHrFetch: true });
            await page.locator('#btnAddVacancy').waitFor({ state: 'visible' });
        });

        const animatorVacancy = await step('create headcount=2 animator vacancy through UI', () => createVacancyThroughUi(page, {
            title: animatorVacancyTitle,
            professionKey: 'animator',
            targetHires: 2
        }));
        const animatorApplication = await step('create animator application through UI', () => createApplicationThroughUi(page, animatorVacancy, {
            name: primaryCandidateName,
            phone: '+380501230001'
        }));
        await step('move animator application to offer through UI', () => advanceApplicationToOffer(
            page,
            animatorApplication,
            primaryCandidateName,
            animatorVacancy.id
        ));
        await step('hire picker explains restricted Park staff read', () => withRestrictedHrReads(hrSession.userId,
            () => assertRestrictedHirePicker(page, primaryCandidateName)));
        const firstHire = await step('hire new employee and start animator onboarding through real API', () => hireThroughApi(
            base, hrSession.token,
            animatorApplication,
            { mode: 'new_staff', responsibleUserId: hrSession.responsibleUserId }
        ));
        staffId = Number(firstHire.staff_id);
        assert.ok(staffId > 0, 'new hire returns durable staff id');
        assert.equal(firstHire.vacancy_action, 'kept_open_by_headcount');
        assert.equal(firstHire.vacancy_status, 'open');
        assert.equal(Number(firstHire.hired_count), 1);
        assert.equal(Number(firstHire.target_hires), 2);
        await reloadVacanciesWithStatus(page, 'open');
        await page.locator('#vacanciesList .hr-vacancy-card')
            .filter({ hasText: animatorVacancyTitle })
            .getByText('Найнято 1 із 2')
            .waitFor();

        const baristaVacancy = await step('create headcount=1 barista vacancy through UI', () => createVacancyThroughUi(page, {
            title: baristaVacancyTitle,
            professionKey: 'barista',
            targetHires: 1
        }));
        const baristaApplication = await step('create barista application through UI', () => createApplicationThroughUi(page, baristaVacancy, {
            name: secondaryCandidateName,
            phone: '+380501230002'
        }));
        await step('move barista application to offer through UI', () => advanceApplicationToOffer(
            page,
            baristaApplication,
            secondaryCandidateName,
            baristaVacancy.id
        ));
        const secondHire = await step('add barista to existing employee and start profession onboarding through real API', () => hireThroughApi(
            base, hrSession.token,
            baristaApplication,
            { mode: 'existing_staff', existingStaffId: staffId, responsibleUserId: hrSession.responsibleUserId }
        ));
        assert.equal(Number(secondHire.staff_id), staffId);
        assert.equal(secondHire.profession_key, 'barista');
        assert.equal(secondHire.vacancy_action, 'auto_filled_by_headcount');
        assert.equal(secondHire.vacancy_status, 'filled');
        assert.equal(Number(secondHire.hired_count), 1);

        await step('verify keep-open and auto-filled headcount states in HR UI', async () => {
            await reloadVacanciesWithStatus(page, 'all');
            const animatorCard = page.locator('#vacanciesList .hr-vacancy-card').filter({ hasText: animatorVacancyTitle });
            const baristaCard = page.locator('#vacanciesList .hr-vacancy-card').filter({ hasText: baristaVacancyTitle });
            await animatorCard.getByText('Найнято 1 із 2').waitFor();
            await animatorCard.getByText('🟢 Відкрита').waitFor();
            await baristaCard.getByText('Найнято 1 із 1').waitFor();
            await baristaCard.getByText('✅ Заповнена').waitFor();
        });

        const template = await step('create corporate onboarding template through real API', async () => {
            const body = await api(base, '/api/hr/onboarding/templates', {
                method: 'POST',
                token: hrSession.token,
                body: {
                    name: `Corporate ${RUN_ID}`,
                    department: 'qa',
                    items: [{ id: 1, title: 'Corporate rules' }]
                }
            });
            assert.ok(Number(body?.data?.id) > 0, 'corporate template id is returned');
            return body.data;
        });

        await step('Training onboarding reports restricted Park read for denied member', () => withRestrictedHrReads(hrSession.userId, async () => {
            await page.goto(`${base}/training.html`, { waitUntil: 'domcontentloaded' });
            await waitForAppShell(page, { requireCrmApiFetch: false });
            const onboardingResponsePromise = waitForApi(page, 'GET', '/api/hr/onboarding');
            await page.locator('[data-tab="onboarding"]').click();
            assert.equal((await onboardingResponsePromise).status(), 403);
            await page.locator('#trainingOnboardingList .training-onboarding-empty.is-error [data-onboarding-retry]').waitFor();
            assert.equal(await page.locator('.training-onboarding-card').count(), 0);
        }));
        const initialProcesses = await readDisposableProcesses(staffId);
        assert.deepEqual(initialProcesses.map(row => row.profession_key).sort(), ['animator', 'barista'],
            'two profession processes are durably independent despite explicit read restrictions');

        await step('Training start picker keeps restricted Park staff read visible', () => withRestrictedHrReads(hrSession.userId, async () => {
            const responsePromise = waitForApi(page, 'GET', '/api/hr/staff');
            await page.locator('#trainingStartOnboarding').click();
            assert.equal((await responsePromise).status(), 403);
            await page.waitForFunction(() => document.getElementById('trainingStartOnboarding')?.getAttribute('aria-busy') === 'false');
            assert.equal(await page.locator('.form-modal-overlay:visible').count(), 0);
        }));

        await step('Training onboarding reports restricted Park read after corporate start', () => withRestrictedHrReads(hrSession.userId, async () => {
            const body = await api(base, '/api/hr/onboarding/start', {
                method: 'POST', token: hrSession.token,
                body: { staff_id: staffId, template_id: template.id, responsible_user_id: hrSession.responsibleUserId }
            });
            assert.equal(Number(body?.data?.staff_id), staffId);
            assert.equal(body?.data?.profession_key, null);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAppShell(page, { requireCrmApiFetch: false });
            const onboardingResponsePromise = waitForApi(page, 'GET', '/api/hr/onboarding');
            await page.locator('[data-tab="onboarding"]').click();
            assert.equal((await onboardingResponsePromise).status(), 403);
            await page.locator('#trainingOnboardingList .training-onboarding-empty.is-error [data-onboarding-retry]').waitFor();
        }));

        const beforeProcesses = await readDisposableProcesses(staffId);
        const animatorBefore = findProcess(beforeProcesses, staffId, 'animator');
        const baristaBefore = findProcess(beforeProcesses, staffId, 'barista');
        const generalBefore = findProcess(beforeProcesses, staffId, null);
        assert.ok(animatorBefore && baristaBefore && generalBefore, 'general and both profession processes exist');

        await step('complete one barista checklist item through real API', async () => {
            const template = await api(base, '/api/hr/professions/barista/checklist', { token: hrSession.token });
            const item = template.data.items.find(row => row.isActive);
            assert.ok(item, 'barista checklist has a first item');
            await api(base, `/api/hr/staff/${staffId}/profession-checklist`, {
                method: 'PUT', token: hrSession.token,
                body: { profession_key: 'barista', checklist_key: item.itemKey,
                    title: item.title, completed: true }
            });
        });

        await step('verify animator readiness did not change', async () => {
            const afterProcesses = await readDisposableProcesses(staffId);
            const animatorAfter = findProcess(afterProcesses, staffId, 'animator');
            const baristaAfter = findProcess(afterProcesses, staffId, 'barista');
            assert.equal(Number(animatorAfter.completed_items), Number(animatorBefore.completed_items));
            assert.ok(Number(baristaAfter.completed_items) > Number(baristaBefore.completed_items));
            assert.notEqual(Number(animatorAfter.id), Number(baristaAfter.id));
        });

        const shiftDate = localDate();
        await step('persist segmented animator and barista schedule through real API', async () => {
            const body = await api(base, '/api/staff/schedule', {
                method: 'PUT',
                token: hrSession.token,
                body: {
                    staffId,
                    date: shiftDate,
                    status: 'working',
                    primaryProfessionKey: 'animator',
                    segments: [
                        { professionKey: 'animator', shiftStart: '09:00', shiftEnd: '13:00', breakMinutes: 0 },
                        { professionKey: 'barista', shiftStart: '13:00', shiftEnd: '18:00', breakMinutes: 0 }
                    ]
                }
            });
            assert.equal(body?.success, true);
            assert.deepEqual(body.data.segments.map(segment => segment.professionKey), ['animator', 'barista']);
        });

        await step('verify both professions in real Schedule UI and API read-back', async () => {
            const schedule = await api(base, `/api/staff/schedule?from=${shiftDate}&to=${shiftDate}`, { token: hrSession.token });
            const row = (schedule.data || []).find(item => Number(item.staff_id) === staffId);
            assert.ok(row, 'schedule API returns hired employee');
            assert.deepEqual(row.segments.map(segment => segment.professionKey), ['animator', 'barista']);

            const activeStaff = await api(base, '/api/staff?active=true', { token: hrSession.token });
            const hiredEmployee = (activeStaff.data || []).find(item => Number(item.id) === staffId);
            assert.ok(hiredEmployee, 'active staff API returns hired employee for the Schedule UI');
            assert.ok(hiredEmployee.display_group, 'schedule API returns the hired employee’s display group');

            await page.goto(`${base}/staff.html`, { waitUntil: 'domcontentloaded' });
            await waitForAppShell(page, { requireCrmApiFetch: false });
            await page.waitForFunction(() => ['ready', 'empty'].includes(document.getElementById('scheduleDataRegion')?.dataset.scheduleState));
            const departmentToggle = page.locator(`[data-schedule-group-toggle="${hiredEmployee.display_group}"]`);
            await departmentToggle.waitFor({ state: 'visible' });
            if (await departmentToggle.getAttribute('aria-expanded') === 'false') await departmentToggle.click();
            // Г16: a two-profession employee has one row per department, each with only that profession's
            // segments, so the barista segment lives in the café row. Expand every collapsed department.
            for (const toggle of await page.locator('[data-schedule-group-toggle][aria-expanded="false"]').all()) {
                if (await toggle.isVisible()) await toggle.click();
            }
            const rows = page.locator(`[data-schedule-staff-row="${staffId}"]`);
            await rows.first().waitFor({ state: 'visible' });
            await page.waitForFunction(id => document.querySelectorAll(`[data-schedule-staff-row="${id}"]`).length >= 2, staffId);
            const rowTexts = await rows.allTextContents();
            const combined = rowTexts.join(' ');
            assert.match(combined, /Аніматор/);
            assert.match(combined, /Бариста/);
            const dayCells = page.locator(`.sch-cell[data-staff="${staffId}"][data-date="${shiftDate}"]`);
            await dayCells.first().waitFor({ state: 'visible' });
            const cellText = (await dayCells.allTextContents()).join(' ');
            assert.match(cellText, /Аніматор/);
            assert.match(cellText, /Бариста/);
        });

        assert.deepEqual(diagnostics.pageErrors, [], 'no pageerror events');
        assert.deepEqual(diagnostics.consoleErrors, [], 'no browser console errors');
        assert.equal(diagnostics.restrictedTrainingStartErrors, 1, 'Training reports its expected restricted dependency once');
        assert.ok(diagnostics.restrictedOnboardingErrors >= 2,
            'Training reports restricted onboarding on both visits, including any automatic reload');
        assert.deepEqual(diagnostics.apiFailures, [], 'no unexpected API statuses');
        assert.deepEqual(diagnostics.requestFailures, [], 'no failed local/API requests');
        process.stdout.write('HR onboarding full-stack browser smoke passed\n');
    } catch (error) {
        const artifactDir = path.join(ROOT, 'output', 'playwright', 'hr-onboarding-fullstack');
        fs.mkdirSync(artifactDir, { recursive: true });
        const screenshotPath = path.join(artifactDir, 'failure.png');
        await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => {});
        const pageState = await page.evaluate(() => ({
            url: location.href,
            title: document.title,
            bodyText: document.body?.innerText?.slice(0, 4000) || ''
        })).catch(() => ({}));
        const detail = {
            activeStep: diagnostics.activeStep,
            pageState,
            apiTrace: diagnostics.apiTrace.slice(-100),
            apiFailures: diagnostics.apiFailures,
            requestFailures: diagnostics.requestFailures,
            consoleErrors: diagnostics.consoleErrors,
            pageErrors: diagnostics.pageErrors,
            screenshot: screenshotPath
        };
        const diagnosticText = `Full-stack diagnostics: ${JSON.stringify(detail)}`;
        error.message += `\n${diagnosticText}`;
        error.stack = `${error.stack || error.message}\n${diagnosticText}`;
        throw error;
    } finally {
        await page.close().catch(() => {});
        await context.close().catch(() => {});
        await browser.close().catch(() => {});
    }
}

run().catch(error => {
    process.stderr.write(`${error?.stack || error?.message || String(error)}\n`);
    process.exitCode = 1;
});
