'use strict';

// «Пазл» on the real app with a disposable database: a number on a piece is the number of the list it opens, the set
// follows the person to another device, and a person without the right gets no sum in any answer. Every person is invented.
// Run: npm run test:browser:dashboard-puzzle:isolated (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const requirePlaywright = require('../helpers/playwright');
const { cancelledFetchUrl } = require('./page-error-tracker');
const { kyivClock } = require('../../services/dashboardPeople');

const PRICE = 73519; // found in an answer it can only be the price of the invented celebration
const SUM = /73[\s\u00a0.,]?519/;
const PHONE = { viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESKTOP = { viewport: { width: 1440, height: 900 } };
const card = type => `.pz-piece[data-card="${type}"]`;
const OUTPUT = path.resolve(__dirname, '../../output/dashboard-puzzle');

async function seed({ db, api, actors: [director, , animator, late] }) {
    const { today } = kyivClock();
    const add = (table, row) => db.query(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((_, place) => `$${place + 1}`).join(', ')})`, Object.values(row));
    const ago = hours => new Date(Date.now() - hours * 3600000);
    const park = { business_context: 'event_genix' };
    await db.query(`UPDATE businesses SET modules = modules || '["leads"]' WHERE context_key = 'event_genix'`);

    for (let number = 1; number <= 12; number += 1) await add('tasks', { title: `Задача ${number}`, date: number <= 2 ? '2026-01-05' : '2036-01-05', status: 'todo', owner_user_id: director.id, created_by: 'synthetic', ...park });
    await add('tasks', { title: 'Чужа задача', date: '2036-01-05', status: 'todo', owner_user_id: animator.id, created_by: 'synthetic', ...park });
    await add('tasks', { title: 'Готова задача', date: '2026-01-05', status: 'done', owner_user_id: director.id, created_by: 'synthetic', ...park });

    const lead = (name, hours, extra = {}) => add('leads', { client_name: name, pipeline_stage: 'new', lead_type: 'quality', created_at: ago(hours), updated_at: ago(hours), ...park, ...extra });
    await lead('Мовчить три дні', 72);
    await lead('Мовчить чотири дні', 96);
    await lead('Свіжа заявка', 2);
    await lead('Ще одна свіжа', 1);
    await lead('Уже говорили', 96, { pipeline_stage: 'contacted' });
    await lead('Чужий бізнес', 96, { business_context: 'dar' });

    await add('timeline_resources', { resource_id: 'puzzle_room', type: 'cabinet', name: 'Космос', ...park });
    const booking = (id, status, price) => add('bookings', { id, date: today, time: '12:00', duration: 60, line_id: 'puzzle-line', status, price, created_by: 'synthetic', program_name: 'Космічна пригода', room: 'Космос', room_resource_id: 'puzzle_room', ...park });
    await booking('PZ-1', 'confirmed', PRICE);
    await booking('PZ-2', 'cancelled', PRICE);

    // The plan and the mark of arrival are made the way a person makes them: they fill several tables at once.
    const done = async (path, method, body) => {
        const answer = await api(director, method, path, body);
        assert.equal(answer.status, 200, `${path}: ${JSON.stringify(answer.data)}`);
    };
    const hour = (shifted, minutes) => `${String(Math.min(23, Math.max(0, Math.floor(kyivClock().nowMinutes / 60) + shifted))).padStart(2, '0')}:${minutes}`;
    const shift = { professionKey: 'animator', shiftStart: hour(-2, '00'), shiftEnd: hour(3, '59') }; // whatever the hour, they work now
    await db.query('DELETE FROM staff_schedule'); // the CRM fills an empty database with an invented week: from 08:00 it would add people to the shift
    for (const { staffId } of [animator, late]) await done('/api/staff/schedule', 'PUT', { staffId, date: today, status: 'working', primaryProfessionKey: 'animator', ...shift, segments: [{ ...shift, breakMinutes: 0 }] });
    await done('/api/hr/clock-in', 'POST', { staff_id: animator.staffId });
}

async function run() {
    const f = await createParkWorkFixture(['director', 'manager', 'animator', 'animator']);
    const [director, manager, animator] = f.actors;
    await seed(f);
    const browser = await requirePlaywright()[process.env.MY_DAY_BROWSER || 'chromium'].launch();
    const errors = [];

    /** Signs a person in on a gadget and opens «Пазл»; `answers` are the bodies of everything the server has said. */
    async function open(actor, gadget, { choose = false } = {}) {
        const context = await browser.newContext({ ...gadget, locale: 'uk-UA', timezoneId: 'Europe/Kyiv', serviceWorkers: 'block' });
        context.setDefaultTimeout(8000);
        await context.route(url => url.origin !== f.origin && url.protocol.startsWith('http'), route => route.abort());
        await context.addInitScript(({ token, user }) => {
            for (const [key, value] of Object.entries({ pzp_token: token, pzp_access_token: token, pzp_current_user: JSON.stringify(user), pzp_crm_business_context: 'event_genix', pzp_crm_business_context_user: String(user.id) })) {
                if (!localStorage.getItem(key)) localStorage.setItem(key, value);
            }
        }, { token: actor.token, user: actor.user });
        const page = await context.newPage();
        const answers = [];
        // A request that a reload or the way back has cancelled is an error of the page in Safari.
        page.on('pageerror', error => { if (!cancelledFetchUrl(error)?.startsWith(`${f.origin}/api/`)) errors.push(`${actor.role}: ${error.message}`); });
        page.on('response', response => {
            if (new URL(response.url()).pathname.startsWith('/api/')) response.text().then(body => answers.push([new URL(response.url()).pathname, body]), () => {});
        });
        // The decision centre opens over either dashboard when something waits for the leadership.
        await page.addLocatorHandler(page.locator('#decisionScreen'), overlay => overlay.locator('[data-decision-screen-dismiss]').first().click());
        await page.goto(`${f.origin}/dashboard`, { waitUntil: 'domcontentloaded' });
        if (choose) await page.locator('#dashboardPuzzleButton').click();
        await page.locator('.pz-piece[data-state="ready"]').first().waitFor();
        const number = async type => {
            await page.waitForSelector(`${card(type)}[data-state="ready"]`, { state: 'attached' });
            return page.$eval(`${card(type)} .pz-number b, ${card(type)} .pz-title b`, node => node.textContent.trim());
        };
        return { context, page, answers, number };
    }

    /** Every page of the set, so that each of its cards has asked for its numbers. */
    async function walk(page) {
        for (const tab of await page.locator('.pz-tabs button').all()) {
            await tab.click();
            await page.waitForFunction(() => !document.querySelector('.pz-screen:not([inert]) .pz-piece[data-state="loading"]'));
        }
        await page.locator('.pz-tabs button').first().click();
    }

    try {
        const boss = await open(director, DESKTOP, { choose: true });
        assert.equal(await boss.number('tasks'), '12');
        assert.equal(await boss.number('leads_new'), '4');
        await boss.number('finance_today');
        assert.match(await boss.page.locator(card('finance_today')).first().innerText(), SUM, 'the director sees the value of the day');

        // Plan, arrival and presence in the CRM are three different numbers.
        const journal = (await f.api(director, 'GET', '/api/hr/today')).data.data.filter(person => person.shift);
        const arrived = journal.filter(person => person.record?.clock_in).length;
        assert.equal(arrived, 1);
        assert.equal(await boss.number('attendance_today'), '1 із 2');
        assert.equal(await boss.number('staff_today'), '2');
        const online = (await f.api(director, 'GET', '/api/dashboard/widgets/team_online')).data.data;
        assert.equal(await boss.number('team_online'), String(online.meta?.onlineCount ?? online.users.filter(user => user.isOnline).length));

        // The number and the list behind it.
        const list = async (type, strip) => {
            const { page } = boss;
            await page.locator(`.pz-screen:not([inert]) ${card(type)} .pz-head a`).click();
            await page.getByText('Фільтр із дашборду').first().waitFor();
            await page.waitForFunction(words => document.body.innerText.replace(/\s+/g, ' ').includes(words), strip);
            await page.goBack();
            await page.waitForSelector(`${card(type)}[data-state="ready"]`, { state: 'attached' });
        };
        await list('tasks', '2 із 12');
        await list('leads_new', '2 із 5'); // of all the active ones: that many stay after «Показати всі»

        // Arranged on a phone, the same on the computer.
        const phone = await open(director, PHONE);
        await phone.page.locator('[data-key="edit"]').click();
        await phone.page.waitForFunction(() => document.querySelector('.is-editing') && ![...document.querySelectorAll('.pz-piece')].some(piece => piece.getAnimations().length));
        await phone.page.locator('[data-key="pick:overview:tasks"]').click();
        await phone.page.locator('[data-key="earlier"]').click();
        await phone.page.locator('[data-key="remove"]').click();
        const saved = phone.page.waitForResponse(answer => answer.request().method() === 'PUT' && new URL(answer.url()).pathname === '/api/dashboard/pages');
        await phone.page.locator('[data-key="finish"]').click();
        assert.equal((await saved).status(), 200);
        await phone.page.locator('[data-key="edit"]').waitFor();
        await phone.page.waitForFunction(() => !document.querySelector('.pz-notice:not([hidden])'));
        const [kept] = (await f.db.query('SELECT revision, device FROM dashboard_page_versions WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [director.id])).rows;
        assert.deepEqual([Number(kept.revision), kept.device], [1, 'phone']);
        await boss.page.reload();
        await boss.page.locator('.pz-piece[data-state="ready"]').first().waitFor();
        await boss.page.waitForFunction(selector => !document.querySelector(selector), `.pz-piece[data-page="overview"]${'[data-card="tasks"]'}`);

        // Without the right there is no sum: not on the page and not in a single answer of the server.
        // (A manager works with bookings and knows their prices: the day itself comes from the bookings, not from the dashboard.)
        for (const [actor, gadget, asked] of [[manager, DESKTOP, /\/api\/(dashboard|hr|center|finance)\b/], [animator, PHONE, /./]]) {
            const { page, answers } = await open(actor, gadget, { choose: true });
            await walk(page);
            assert.equal(await page.locator(`${card('finance_today')}, ${card('director_pnl')}`).count(), 0, actor.role);
            assert.doesNotMatch(await page.innerText('#dashboardPuzzle'), SUM, actor.role);
            const told = answers.filter(([address, body]) => asked.test(address) && SUM.test(body)).map(([address]) => address);
            assert.ok(answers.filter(([address]) => address.startsWith('/api/dashboard/widgets')).length > 3, actor.role);
            assert.deepEqual(told, [], `${actor.role} was told the price`);
            for (const type of ['finance_today', 'director_pnl']) assert.equal((await f.api(actor, 'GET', `/api/dashboard/widgets/${type}`)).status, 403, `${actor.role} ${type}`);
        }
        assert.equal((await f.api(animator, 'GET', '/api/hr/today')).status, 403, 'the journal of arrivals has its own right');

        // The way back.
        await boss.page.locator('[data-key="classic"]').click();
        await boss.page.locator('#dashboardPuzzleButton').waitFor();
        assert.equal(await boss.page.locator('#dashboardPuzzle').isVisible(), false);
        assert.deepEqual(errors, []);
        console.log('«Пазл» on the real app: numbers, lists, two devices, rights and the way back are right.');
    } catch (error) {
        fs.mkdirSync(OUTPUT, { recursive: true });
        for (const [index, page] of browser.contexts().flatMap(context => context.pages()).entries()) await page.screenshot({ path: path.join(OUTPUT, `FAIL-${index}.png`) }).catch(() => {});
        throw error;
    } finally {
        await browser.close();
        await f.db.end();
        await require('../../db').pool.end().catch(() => {});
    }
}

if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
