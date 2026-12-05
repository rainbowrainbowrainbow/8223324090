'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const test = require('node:test');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');
const { assertSafeIsolatedTestUrl, assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { requirePlaywright } = require('../browser/timeline-room-summary-browser-smoke');
const qa = require('../../services/passwordAccountQa');
const { createTrustedQaRun, cleanupTrustedQaRun } = require('../../services/trustedQaRuns');

test('the ordinary Park account form uses one registered and revocable password QA grant', async t => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const dbTarget = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    assert.equal(dbTarget.isLocal, true);
    const { origin } = assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const db = new Pool({ connectionString: dbTarget.url.toString(), ssl: false });
    t.after(() => db.end());

    const operatorName = 'qa-park-password-operator';
    const operatorPassword = randomUUID();
    const id = qa.OPERATOR_ID;
    await db.query("INSERT INTO organizations(id,slug,name) VALUES(1,'qa-park','QA Park') ON CONFLICT(id) DO NOTHING");
    await db.query(
        "INSERT INTO businesses(id,organization_id,context_key,label,short_label,status,access_mode) VALUES(1,1,'event_genix','Park','Park','active','membership') ON CONFLICT(id) DO UPDATE SET status='active',access_mode='membership'");
    await db.query("INSERT INTO users(id,username,name,password_hash,role) VALUES($1,$2,$2,$3,'senior_manager')",
        [id, operatorName, await bcrypt.hash(operatorPassword, 10)]);
    await db.query("INSERT INTO organization_memberships(organization_id,user_id,role) VALUES(1,$1,'member')", [id]);
    await db.query(
        "INSERT INTO business_memberships(business_id,organization_id,user_id,role,page_allowlist,is_default) VALUES(1,1,$1,'senior_manager',ARRAY['/staff'],true)", [id]);

    const runId = 'pwaq-' + randomBytes(12).toString('hex');
    const username = qa.usernameFor(runId);
    const password = randomBytes(1).toString('hex')[0];
    const { run, token } = await createTrustedQaRun(db, {
        runId, source: qa.SOURCE, ttlMinutes: qa.TTL_MINUTES, businessContext: 'event_genix',
        operatorUserId: id, maxEntityCount: 1, testCustomerMarker: username, allowedEndpoints: qa.FORM_ENDPOINTS
    });

    async function cleanup() {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const result = await cleanupTrustedQaRun(client, run.id, { forUpdate: true });
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    let browser;
    let userId;
    let operatorHeaders;
    let fixtureToken;
    const endpoints = new Set(qa.FORM_ENDPOINTS);
    try {
        const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
        browser = await requirePlaywright().chromium.launch({ headless: true, executablePath });

        async function browserContext(width) {
            const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width, height: 850 } });
            await context.route('**/*', async route => {
                const request = route.request();
                const url = new URL(request.url());
                if (url.origin !== origin) return route.abort();
                const endpoint = request.method() + ' ' + url.pathname;
                if (request.method() === 'POST' && !endpoints.has(endpoint)) return route.abort();
                if (endpoints.has(endpoint)) {
                    return route.continue({ headers: { ...request.headers(), [qa.HEADER]: token } });
                }
                if (!['GET', 'HEAD'].includes(request.method())) return route.abort();
                return route.continue();
            });
            await context.routeWebSocket('**/*', route => route.close());
            return context;
        }

        async function login(page, name, value) {
            await page.goto(origin, { waitUntil: 'domcontentloaded' });
            await page.locator('#username').fill(name);
            await page.locator('#password').fill(value);
            const response = page.waitForResponse(r => r.request().method() === 'POST' && r.url() === origin + '/api/auth/login');
            await page.locator('#loginForm button[type="submit"]').click();
            const result = await response;
            assert.equal(result.status(), 200);
            await page.waitForFunction(() => Boolean(localStorage.getItem('pzp_token')));
            return result.json();
        }

        const operatorContext = await browserContext(390);
        const loginPage = await operatorContext.newPage();
        const operator = await login(loginPage, operatorName, operatorPassword);
        assert.equal(operator.user.id, id);
        operatorHeaders = { authorization: 'Bearer ' + operator.token, 'x-business-context': 'event_genix' };
        const accessPath = origin + '/api/users/creation-access';
        assert.equal((await fetch(accessPath, { headers: operatorHeaders })).status, 403);
        const scopedHeaders = { ...operatorHeaders, [qa.HEADER]: token, 'content-type': 'application/json' };
        const create = (path, body, headers = scopedHeaders) => fetch(origin + path, {
            method: 'POST', headers, body: JSON.stringify(body)
        });
        const payload = { name: username, username, role: 'animator', password };
        assert.equal((await create('/api/users', { ...payload, role: 'director' })).status, 409);
        assert.equal((await create('/api/users', { ...payload, staffId: 1 })).status, 409);
        assert.equal((await create('/api/users/qa/password-account', payload)).status, 409);
        assert.equal((await create('/api/users', payload, { ...scopedHeaders, 'x-business-context': 'maysternya_doli' })).status, 403);

        const operatorPage = await operatorContext.newPage();
        await operatorPage.goto(origin + '/staff?qa=password-account', { waitUntil: 'domcontentloaded' });
        const launcher = operatorPage.getByRole('button', { name: 'Створити тестовий акаунт' });
        await launcher.click();
        const dialog = operatorPage.getByRole('dialog', { name: 'Надати CRM-доступ' });
        await dialog.waitFor({ state: 'visible' });
        assert.equal(await dialog.evaluate(element => element.contains(document.activeElement)), true);
        assert.equal(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
        if (process.env.PASSWORD_FORM_QA_SCREENSHOT) await dialog.screenshot({ path: process.env.PASSWORD_FORM_QA_SCREENSHOT });
        const passwordField = dialog.getByLabel('Початковий пароль');
        assert.equal(await passwordField.getAttribute('autocomplete'), 'new-password');
        await dialog.getByRole('button', { name: 'Створити CRM-акаунт' }).click();
        assert.equal(await passwordField.getAttribute('aria-invalid'), 'true');
        await passwordField.fill(password);
        const submitted = operatorPage.waitForResponse(r => r.request().method() === 'POST' && r.url() === origin + '/api/users');
        await dialog.getByRole('button', { name: 'Створити CRM-акаунт' }).click();
        const response = await submitted;
        assert.equal(response.status(), 200);
        const created = await response.json();
        assert.equal(created.success, true);
        assert.equal(created.loginReady, true);
        userId = created.user.id;
        await dialog.getByText('Пароль готовий до входу.').waitFor();
        const inventory = await db.query(
            'SELECT entity_type,entity_id,cleanup_state FROM trusted_qa_run_entities WHERE run_id=$1', [run.id]);
        assert.deepEqual(inventory.rows, [{ entity_type: qa.TYPE, entity_id: String(userId), cleanup_state: 'active' }]);
        assert.equal((await create('/api/users', payload)).status, 409);
        assert.equal((await fetch(accessPath, { headers: scopedHeaders })).status, 403);

        const fixtureContext = await browserContext(1280);
        const fixturePage = await fixtureContext.newPage();
        const fixture = await login(fixturePage, username, password);
        assert.equal(fixture.user.id, userId);
        fixtureToken = fixture.token;
        assert.ok(fixtureToken);
        assert.equal((await fetch(origin + '/api/auth/verify', {
            headers: { authorization: 'Bearer ' + fixtureToken }
        })).status, 200);
    } finally {
        try {
            assert.equal((await cleanup()).state, 'cleaned');
        } finally {
            await browser?.close();
        }
    }

    const result = await db.query(
        "SELECT q.state AS grant_state,e.cleanup_state,u.is_active,u.password_hash='DISABLED_PASSWORD_QA' AS password_retired," +
        " NOT EXISTS (SELECT 1 FROM refresh_tokens WHERE user_id=u.id AND revoked_at IS NULL) AS sessions_revoked," +
        " NOT EXISTS (SELECT 1 FROM chat_channel_members WHERE user_id=u.id) AS no_chats" +
        ' FROM trusted_qa_runs q JOIN trusted_qa_run_entities e ON q.id=e.run_id JOIN users u ON u.id=$2' +
        ' WHERE q.id=$1 AND e.entity_id=u.id::text', [run.id, userId]);
    assert.deepEqual(result.rows, [{
        grant_state: 'cleaned', cleanup_state: 'cleaned', is_active: false,
        password_retired: true, sessions_revoked: true, no_chats: true
    }]);
    assert.equal((await fetch(origin + '/api/auth/verify', {
        headers: { authorization: 'Bearer ' + fixtureToken }
    })).status, 401);
    assert.equal((await fetch(origin + '/api/users/creation-access', {
        headers: { ...operatorHeaders, [qa.HEADER]: token }
    })).status, 403);
    assert.equal((await fetch(origin + '/api/auth/login', {
        method: 'POST', headers: { 'content-type': 'application/json', [qa.HEADER]: token },
        body: JSON.stringify({ username, password })
    })).status, 401);
});
