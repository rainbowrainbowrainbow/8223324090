#!/usr/bin/env node
'use strict';

// Schedule group chosen in the profession card, then shown on /staff. Local synthetic requests only: no accounts, no database.
// npm exec --offline --package=playwright -c "node tests/browser/profession-schedule-group-browser-smoke.js"
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');
const groups = require('../../services/staffDisplayGroups');
const { install, requirePlaywright } = require('./hr-checklists-async-browser-smoke');
const { BUSINESS_PROFILE, USER, createStaticServer, openContext } = require('./chat-app-install-browser-smoke');
const output = path.resolve(__dirname, '../../output/playwright/profession-schedule-group');
const shot = (page, name) => page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });

async function card(browser, { dark, width, height, park }) {
    const page = await browser.newPage({ viewport: { width, height } });
    const name = `card-${park ? 'park' : 'full'}-${width}-${dark ? 'dark' : 'light'}`;
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await install(page, dark);
    await page.evaluate(({ options, park }) => {
        canManage = true;
        salaryAccessContext = () => 'park';
        qa.saved = null;
        qa.sent = [];
        const original = hrFetch;
        hrFetch = async (request, config = {}) => {
            const method = config.method || 'GET';
            const row = () => ({ ...qa.professions[0], department: 'cafe', is_active: true, scheduleGroup: qa.saved,
                automaticSchedulePlacement: { groupLabel: 'Кафе', subgroupLabel: 'Кухня' } });
            if (method !== 'GET') {
                qa.sent.push({ request, method, body: config.body });
                if (qa.fail) { qa.fail = false; return { success: false, error: 'QA: посада вже недоступна.' }; }
                qa.saved = config.body.scheduleGroup;
                return { success: true, data: park ? { id: 9901, scheduleGroup: qa.saved } : row() };
            }
            if (request.startsWith('/professions/workspace/')) return { success: true, data: { profession: row(), people: [],
                checklistTemplate: qa.template('qa_a'), checklistProgress: {}, scheduleGroupOptions: options,
                ...(park ? { parkDepartmentEditable: true, access: { partial: true, readOnly: true } } : {}) } };
            if (request.startsWith('/professions') && !request.includes('checklist')) return { success: true, data: [row(), qa.professions[1]], scheduleGroupOptions: options };
            return original(request, config);
        };
        return openProfessionWorkspace({ key: 'qa_a', initialTab: 'about', historyMode: 'none' });
    }, { options: groups.listProfessionScheduleGroupOptions(), park });
    const field = page.locator('#professionWorkspaceScheduleGroupField');
    const select = page.getByLabel('Група в графіку');
    const button = page.locator('#professionWorkspaceSaveScheduleGroup');
    await field.scrollIntoViewIfNeeded();
    assert.equal(await select.locator('option:checked').innerText(), 'Автоматично (Кафе → Кухня)');
    assert.equal(await select.isEnabled(), true);
    assert.equal(await button.isVisible(), park);
    await select.selectOption('animators');
    await shot(page, name);
    if (park) {
        await page.evaluate(() => { qa.fail = true; });
        await button.click();
        await page.getByText('QA: посада вже недоступна.').waitFor();
        assert.equal(await select.inputValue(), 'animators', 'a refused save keeps the choice on screen');
        await button.click();
        await page.getByText('Групу в графіку збережено.', { exact: true }).waitFor();
        await select.selectOption('');
        await button.click();
        await page.waitForFunction(() => qa.sent.length === 3);
        assert.deepEqual(await page.evaluate(() => qa.sent.map(({ request, method, body }) => [request, method, body])), [
            ['/professions/9901/schedule-group', 'PATCH', { scheduleGroup: 'animators' }],
            ['/professions/9901/schedule-group', 'PATCH', { scheduleGroup: 'animators' }],
            ['/professions/9901/schedule-group', 'PATCH', { scheduleGroup: null }]
        ]);
    } else {
        await page.evaluate(() => saveProfessionWorkspace());
        const [sent] = await page.evaluate(() => qa.sent);
        assert.deepEqual([sent.method, sent.body.scheduleGroup], ['PUT', 'animators']);
        assert.equal(await select.inputValue(), 'animators');
    }
    const fits = await field.evaluate(node => [...node.querySelectorAll('select, small, button:not([hidden])')].every(item => {
        const box = item.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && item.scrollWidth <= item.clientWidth + 1;
    }));
    assert.ok(fits, `${name}: the field fits the screen`);
    assert.deepEqual(errors, []);
    await page.close();
}

// The server code builds the schedule answer from the saved professions; only the database rows are made up.
async function schedule(browser, { width, height }) {
    const today = '2027-01-01';
    const phone = width < 1000;
    const { server, baseUrl } = await createStaticServer();
    const user = { ...USER, name: 'QA', role: 'creator', pageAllowlist: [] };
    const { pages, actions, decisions, catalog } = buildCapabilitySnapshot(user);
    const { page, context } = await openContext(browser, baseUrl, {
        user, timezoneId: 'Europe/Kyiv', viewport: { width, height }, hasTouch: phone, isMobile: phone,
        permissions: { role: user.role, roles: [user.role], pageAllowlist: [], actionAllowlist: [], actionDenylist: [],
            pages, actions, capabilities: decisions, capabilityCatalog: catalog },
        businessProfile: { ...BUSINESS_PROFILE, businesses: [{ ...BUSINESS_PROFILE.businesses[0],
            modules: { enabled: { chat: true, staff: true, hr: true } } }] }
    });
    try {
        await page.clock.setFixedTime(new Date(today + 'T10:00:00Z'));
        await context.routeWebSocket('**/*', ws => ws.close());
        page.setDefaultTimeout(10000);
        const displayGroupContext = await groups.loadStaffDisplayGroupContext({ query: async sql => ({
            rows: /FROM settings/.test(sql) ? [] : [{ key: 'security', schedule_group: 'cleaning', is_active: true }]
        }) });
        const people = [['QA Охорона', 'security', []], ['QA Дві професії', 'barista', ['security']], ['QA Бариста', 'barista', []]]
            .map(([name, role_type, secondary_professions], index) => ({ id: 101 + index, name, role_type, secondary_professions,
                department: 'cafe', is_active: true, hr_pool_status: 'core' }));
        const common = { success: true, scheduleAccess: { scope: 'team', editableStaffIds: [] },
            displayGroups: groups.listStaffDisplayGroups(), scheduleCategoryContract: groups.listStaffScheduleCategoryContract(displayGroupContext) };
        await context.route(url => url.origin === baseUrl && /^\/api\/(staff|hr)\b/.test(url.pathname), route => {
            const url = new URL(route.request().url());
            assert.equal(route.request().method(), 'GET');
            if (url.pathname === '/api/staff') return route.fulfill({ json: { ...common,
                data: people.map(person => groups.decorateStaffWithDisplayGroup(person, { displayGroupContext })) } });
            return route.fulfill({ json: { ...common, data: [], summary: {} } });
        });
        await page.goto(baseUrl + '/staff', { waitUntil: 'domcontentloaded' });
        await page.locator('[data-schedule-group-toggle="cleaning"]').waitFor();
        for (const group of ['cafe', 'cleaning']) {
            const toggle = page.locator(`[data-schedule-group-toggle="${group}"]`);
            if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
            await page.locator(`[data-schedule-staff-row][data-schedule-department="${group}"]`).first().waitFor();
        }
        const rows = id => page.locator(`#scheduleBody [data-schedule-staff-row="${id}"]`)
            .evaluateAll(nodes => [...new Set(nodes.map(node => node.dataset.scheduleDepartment))].sort());
        assert.deepEqual(await rows(101), ['cleaning'], 'the chosen group replaces the built-in one');
        assert.deepEqual(await rows(102), ['cafe', 'cleaning'], 'two professions put a person in both groups');
        assert.deepEqual(await rows(103), ['cafe']);
        await page.locator('[data-schedule-staff-row="101"]').first().scrollIntoViewIfNeeded();
        await shot(page, `schedule-${width}`);
    } finally {
        await context.close();
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    }
}

(async () => {
    fs.mkdirSync(output, { recursive: true });
    const browser = await requirePlaywright().chromium.launch({ headless: true });
    try {
        for (const park of [true, false]) for (const [width, height] of [[1440, 960], [390, 844]]) {
            for (const dark of [false, true]) await card(browser, { dark, width, height, park });
        }
        for (const [width, height] of [[1440, 960], [390, 844]]) await schedule(browser, { width, height });
        console.log('PASS profession schedule group: card (Park and full, 2 widths, 2 themes) and schedule placement');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
