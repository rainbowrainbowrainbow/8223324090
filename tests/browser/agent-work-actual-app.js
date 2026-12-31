'use strict';

// Real app, disposable database, real clicks: AI agents from the first opening to «Прийняти».
// The section is on in the park from the start: the director adds the ready team with one press and copies the prompt of an agent.
// «Капці»: a chat message, two questions, another agent, 300 - 100 - 40 = 160, a lost network, a return and «Прийняти».
// «Розетка»: danger goes to the technician at once, without advice how to repair. Besides: what the others in the chat see,
// a private chat, a task card, a signal of danger and the review for the director, a schedule that begins by itself, small and
// turned phones, and nothing left of it all when the switch is off. With the section of suppliers the agent also prepares the draft and
// sends it for approval: the director approves, a person marks the order.
// AGENT_WORK_ENGINE=webkit runs the same in the engine of iPhones (an emulation, not a physical phone).
// Spec: docs/specs/agent-work.md. All people and numbers are invented.
// Run: npm run test:browser:agent-work (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { purchasesOpen, seedPurchases } = require('../helpers/agent-purchases');
const { until } = require('../helpers/chat-event-cards-fixture');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { dismissPushBanner } = require('../helpers/push-banner');
const requirePlaywright = require('../helpers/playwright');
const { placeActors } = require('../helpers/two-companies');
const { startDue } = require('../../services/agentWork/schedules');
const { addDays, todayKyivDate } = require('../../services/taskScheduling');
const { trackPageErrors } = require('./page-error-tracker');

const ENGINE = process.env.AGENT_WORK_ENGINE === 'webkit' ? 'webkit' : 'chromium';
const OUTPUT = process.env.AGENT_WORK_SHOT_DIR || path.resolve(__dirname, '../../output/agent-work', ENGINE);
const BASE = '/api/agent-work/v1';
const PHONE = { width: 390, height: 844, mobile: true };
const SMALL = { width: 320, height: 640, mobile: true };
const TURNED = { width: 844, height: 390, mobile: true };
const DESKTOP = { width: 1280, height: 800, mobile: false };
const NAMES = { director: 'Соломія Ярова', accountant: 'Гордій Пастух', waiter: 'Тимко Лісовий', animator: 'Злата Вітер', maintenance: 'Остап Майстренко', manager: 'Орися Зоряна' };
// Words that would tell a person to repair electricity on their own.
const REPAIR_ADVICE = /вимкніть|викрут|зніміть|замініть|відкрутіть|розберіть|самостійно відремонт/i;

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createParkWorkFixture(Object.keys(NAMES));
    const { db, api } = f;
    await placeActors(f, {});
    const people = Object.fromEntries(f.actors.map(actor => [actor.role, actor]));
    for (const actor of f.actors) {
        await db.query('UPDATE users SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.id]);
        await db.query('UPDATE staff SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.staffId]);
        await db.query('UPDATE employee_profiles SET full_name = $1 WHERE user_id = $2', [NAMES[actor.role], actor.id]);
        actor.user = { ...actor.user, name: NAMES[actor.role] };
    }
    const { director, accountant, waiter, animator, maintenance: technician, manager } = people;
    // Only a chat of the whole team is open; any other one is read by its members and nobody else.
    const newChat = async (slug, name, open, members) => {
        const { rows: [channel] } = await db.query("INSERT INTO chat_channels (slug, name, is_default, type) VALUES ($1, $2, $3, 'general') RETURNING id", [slug + f.suffix, name, open]);
        for (const person of members) await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [channel.id, person.id]);
        return Number(channel.id);
    };
    const team = await newChat('team-', '#Команда дня', true, f.actors);
    const few = await newChat('few-', 'Керівники зміни', false, [director, manager]);
    const { rows: [slippers] } = await db.query("INSERT INTO warehouse_stock (name, quantity, unit, business_context) VALUES ('Капці одноразові', 100, 'пар', 'event_genix') RETURNING *");
    await seedPurchases(f, slippers);
    const one = async (sql, values) => (await db.query(sql, values)).rows[0];
    const call = async (person, method, address, body) => {
        const answer = await api(person, method, BASE + address, body);
        assert.ok(answer.status < 300, `${method} ${address}: ${answer.status} ${JSON.stringify(answer.data)}`);
        return answer.data;
    };

    const browser = await requirePlaywright()[ENGINE].launch({ headless: true });
    const errors = [];  // [who and how wide, what the page has reported]
    const pages = [];
    const open = async (actor, address, size, { dark = false, calm = false } = {}) => {
        const context = await browser.newContext({ locale: 'uk-UA', timezoneId: 'Europe/Kyiv', viewport: { width: size.width, height: size.height }, hasTouch: size.mobile, isMobile: size.mobile,
            serviceWorkers: 'block', deviceScaleFactor: 2, reducedMotion: calm ? 'reduce' : 'no-preference' });
        await dismissPushBanner(context);
        await context.addInitScript(({ token, user, isDark }) => {
            localStorage.setItem('pzp_token', token);
            localStorage.setItem('pzp_access_token', token);
            localStorage.setItem('pzp_current_user', JSON.stringify(user));
            localStorage.setItem('pzp_crm_business_context', 'event_genix');
            localStorage.setItem('pzp_crm_business_context_user', String(user.id));
            localStorage.setItem('pzp_dark_mode', String(isDark));
        }, { token: actor.token, user: actor.user, isDark: dark });
        const page = await context.newPage();
        pages.push([`${actor.role}-${size.width}`, page]);
        page.setDefaultTimeout(15000);
        errors.push([`${actor.role}-${size.width}`, trackPageErrors(page, { origin: f.origin })]);
        await page.goto(f.origin + address, { waitUntil: 'domcontentloaded' });
        return page;
    };
    const openChat = async (actor, channelId, size, options) => {
        const page = await open(actor, '/chat?channelId=' + channelId, size, options);
        await page.locator('#chatInput:not([disabled])').waitFor();
        return page;
    };
    const openAgents = async (actor, size, options, address = '/agents') => {
        const page = await open(actor, address, size, options);
        await page.locator('#agentsContent[aria-busy="false"]').waitFor();
        return page;
    };
    const shot = async (page, name) => { await page.waitForTimeout(250); await page.screenshot({ path: path.join(OUTPUT, name + '.png') }); };
    const pass = text => console.log('PASS ' + text);
    const message = (page, text) => page.locator('#chatMessages .chat-message', { hasText: text }).last();
    const card = (page, text) => message(page, text).locator('[data-record-card]');
    const dialog = page => page.locator('dialog.ag-dialog');
    const write = async (page, text) => {
        await page.locator('#chatInput').fill(text);
        const stored = page.waitForResponse(answer => answer.request().method() === 'POST' && /\/messages$/.test(new URL(answer.url()).pathname));
        await page.locator('#chatSendBtn').click();
        const { id } = await (await stored).json();
        // Until the server answers, the page shows a copy that is replaced.
        await page.locator(`#chatMessages .chat-message[data-message-id="${id}"]`).waitFor();
    };
    /** The menu of a message: a finger held on it, or the right button of a mouse. */
    const menuOf = async (page, text, size) => {
        const bubble = message(page, text).locator('.chat-bubble-content');
        await bubble.scrollIntoViewIfNeeded();
        if (!size.mobile) await bubble.click({ button: 'right' });
        else if (ENGINE === 'chromium') {
            const box = await bubble.boundingBox();
            const cdp = await page.context().newCDPSession(page);
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 12, y: box.y + 8 }] });
            await page.waitForTimeout(650);
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
            // Playwright cannot hold a finger in WebKit, so the page gets the same events by hand.
            const fire = type => bubble.evaluate((target, name) => {
                const box = target.getBoundingClientRect();
                const event = new Event(name, { bubbles: true, cancelable: true });
                const touch = { identifier: 1, target, clientX: box.x + 12, clientY: box.y + 8 };
                Object.defineProperty(event, 'touches', { value: name === 'touchend' ? [] : [touch] });
                Object.defineProperty(event, 'changedTouches', { value: [touch] });
                target.dispatchEvent(event);
            }, type);
            await fire('touchstart');
            await page.waitForTimeout(650);
            await fire('touchend');
        }
        await page.locator('#chatContextMenu').waitFor();
        // The chat ignores the tap that ends a long press for a moment.
        if (size.mobile) await page.waitForTimeout(400);
        return page.locator('#chatContextMenu [data-action="delegate-agent"]');
    };
    /** Nothing leaves the screen, and on a phone every button fits a finger. */
    const fits = async (page, name) => {
        const found = await page.evaluate(() => {
            // The scroll bar of the site takes 6 px in WebKit of Linux, so a page without anything too wide still moves by these 6 px there.
            window.scrollTo(0, window.scrollY);
            const width = document.documentElement.clientWidth;
            const seen = element => { const box = element.getBoundingClientRect(); return box.width && box.height && element.checkVisibility({ visibilityProperty: true }) ? box : null; };
            const title = element => `${element.tagName.toLowerCase()}.${element.className.baseVal ?? element.className} «${element.textContent.trim().slice(0, 30)}»`;
            const parts = [...document.querySelectorAll('.ag-scope, .ag-scope *, .chat-event-card *, #chatContextMenu *')];
            const wide = parts.filter(element => { const box = seen(element); return box && (box.right > width + 1 || box.left < -1); });
            const buttons = parts.filter(element => element.matches('button, a.ag-btn, a.chat-event-btn, summary') && seen(element));
            const small = matchMedia('(pointer: coarse)').matches ? buttons.filter(element => { const box = seen(element); return box.height < 43.5 || box.width < 43.5; }) : [];
            return { page: document.documentElement.scrollWidth > width + 1, wide: wide.slice(0, 5).map(title), small: small.slice(0, 5).map(title) };
        });
        assert.deepEqual(found, { page: false, wide: [], small: [] }, name);
    };
    const facts = page => dialog(page).locator('.ag-report').first().locator('.ag-facts > div').evaluateAll(rows => Object.fromEntries(rows.map(row => [row.querySelector('dt').textContent, {
        value: row.querySelector('dd').firstChild.textContent, source: row.querySelector('dd small')?.textContent || null }])));
    const reply = async (page, text) => {
        await dialog(page).locator('[data-ag-form="answer"] textarea').fill(text);
        await dialog(page).getByRole('button', { name: 'Відповісти' }).click();
    };
    /** The answer of the server is lost on the way back, and the person presses the same button again. */
    const loseAnswer = async (page, path, button) => {
        let sent = 0;
        await page.route('**' + BASE + path, route => {
            if (route.request().method() !== 'POST') return route.continue();
            sent += 1;
            return sent === 1 ? route.fetch().then(() => route.abort('connectionreset')) : route.continue();
        });
        await dialog(page).getByRole('button', { name: button }).click();
        await dialog(page).getByText('Немає зв’язку. Перевірте інтернет і спробуйте ще раз.').waitFor();
        const answered = page.waitForResponse(answer => answer.request().method() === 'POST' && new URL(answer.url()).pathname === BASE + path);
        await dialog(page).getByRole('button', { name: button }).click();
        assert.ok((await answered).ok(), path);
        await page.unroute('**' + BASE + path);
    };
    const menuLink = page => page.locator('#sidebarLinks a[href="/agents"]');
    const TEAM = ['Закупівлі', 'Склад', 'Експлуатація', 'Помічник'];
    const agentOf = (page, name) => page.locator('.ag-team .ag-agent', { has: page.getByRole('heading', { name, exact: true }) });

    try {
        // ---- On from the start, and nobody works yet: the chat offers nothing that cannot be done ----
        const hall = await openChat(waiter, team, DESKTOP);
        await write(hall, 'Закінчуються капці, лишилося 60');
        const offered = await menuOf(hall, 'лишилося 60', DESKTOP);
        assert.equal(await offered.isVisible(), false, 'no «Доручити агенту» while there is no agent');
        await hall.keyboard.press('Escape');
        assert.equal(await card(hall, 'лишилося 60').count(), 0);
        const stranger = await openAgents(waiter, PHONE);
        await menuLink(stranger).waitFor({ state: 'attached' });
        await stranger.getByText('ШІ ще не під’єднано.').waitFor();
        await stranger.getByText('Ще немає жодного агента.').waitFor();
        assert.equal(await stranger.locator('#agentsGive:visible, #agentsSettings:visible, [data-ag-action="ready"]').count(), 0, 'a waiter adds no team');
        await fits(stranger, 'no agents 390');
        await stranger.context().close();
        pass('on from the start: the page says that no AI is connected, and without agents the chat offers nothing');

        // ---- The director adds the ready team with one press ----
        const desk = await openAgents(director, DESKTOP);
        const pocket = await openAgents(director, PHONE);
        for (const [page, size] of [[desk, '1280'], [pocket, '390']]) {
            await page.getByText('Команда готова, лишилося додати').waitFor();
            assert.deepEqual(await page.locator('.ag-agent.is-ready h3').allTextContents(), TEAM);
            await page.screenshot({ path: path.join(OUTPUT, `01-ready-${size}.png`), fullPage: true });
            await fits(page, `ready ${size}`);
        }
        await desk.route('**' + BASE + '/agents/ready', route => route.fetch().then(() => route.abort('connectionreset')), { times: 1 });
        await desk.getByRole('button', { name: 'Додати всіх (4)' }).click();
        await agentOf(desk, 'Закупівлі').getByText('Готовий', { exact: true }).waitFor();
        await desk.locator('#agentsContent .ag-error').waitFor({ state: 'detached' });
        assert.deepEqual([(await one('SELECT COUNT(*)::int AS n FROM ai_agents')).n, await desk.locator('.is-ready, [data-ag-action="ready"]').count()], [4, 0], 'the answer was lost, the team is here, and once');
        assert.equal((await one('SELECT COUNT(*)::int AS n FROM users WHERE name = ANY($1)', [TEAM])).n, 0, 'an agent is not an account');
        pass('the ready team: one press adds four agents, also when the answer of the server is lost');

        // ---- The card of an agent and its prompt ----
        await agentOf(desk, 'Закупівлі').getByRole('button', { name: 'Картка й промпт' }).click();
        const prompt = await dialog(desk).locator('.ag-prompt').textContent();
        for (const words of [/^Ти AI-агент «Закупівлі»/, /Погоджує власник або директор, замовляє й оплачує людина/, /ТОБІ НІКОЛИ НЕ МОЖНА[\s\S]*Замовляти, оплачувати/]) assert.match(prompt, words);
        assert.doesNotMatch(prompt, new RegExp(Object.values(NAMES).join('|')), 'no names of people');
        await shot(desk, '02-card-1280');
        await fits(desk, 'card 1280');
        const copy = page => dialog(page).getByRole('button', { name: 'Скопіювати промпт' }).click();
        if (ENGINE === 'chromium') {
            await desk.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: f.origin });
            await copy(desk);
            await desk.getByText('Промпт скопійовано').waitFor();
            assert.equal(await desk.evaluate(() => navigator.clipboard.readText()), prompt, 'the whole prompt is in the clipboard');
        }
        await pocket.reload({ waitUntil: 'domcontentloaded' });
        await agentOf(pocket, 'Закупівлі').getByRole('button', { name: 'Картка й промпт' }).click();
        await dialog(pocket).locator('.ag-prompt').waitFor();
        await shot(pocket, '02-card-390');
        await fits(pocket, 'card 390');
        await pocket.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('not allowed')); });
        await copy(pocket);
        await pocket.getByText('Не вдалося скопіювати. Текст виділено, скопіюйте його самі.').waitFor();
        assert.equal((await pocket.evaluate(() => window.getSelection().toString())).trim(), prompt, 'a browser that forbids it: the text is chosen');
        await dialog(pocket).getByRole('button', { name: 'Скопіювати промпт' }).scrollIntoViewIfNeeded();
        await shot(pocket, '02-prompt-390');
        await pocket.context().close();
        await dialog(desk).getByRole('button', { name: 'Пауза' }).click();
        await dialog(desk).getByRole('button', { name: 'Продовжити' }).click();
        await dialog(desk).getByRole('button', { name: 'Пауза' }).waitFor();
        for (const name of ['Закупівлі', 'Експлуатація']) {
            if (name !== 'Закупівлі') await agentOf(desk, name).getByRole('button', { name: 'Картка й промпт' }).click();
            await dialog(desk).getByRole('button', { name: 'Налаштувати' }).click();
            await dialog(desk).getByLabel('Строки задач').selectOption('auto');
            await dialog(desk).getByRole('button', { name: 'Зберегти' }).click();
            await dialog(desk).waitFor({ state: 'detached' });
        }
        assert.equal((await one("SELECT COUNT(*)::int AS n FROM ai_agents WHERE deadline_mode = 'auto' AND status = 'active'")).n, 2);
        pass('the card: the prompt is copied whole and names nobody, a pause and the settings are here too');

        // ---- An agent of one's own, and what the others see ----
        await desk.locator('#agentsContent').getByRole('button', { name: 'Додати' }).click();
        await dialog(desk).getByRole('button', { name: 'Додати агента' }).click();
        await dialog(desk).getByText('Дайте агентові ім’я.').waitFor();
        await dialog(desk).getByLabel('Ім’я').fill('Дрібниці');
        await shot(desk, '03-new-agent-1280');
        await fits(desk, 'new agent 1280');
        await loseAnswer(desk, '/agents', 'Додати агента');
        await agentOf(desk, 'Дрібниці').getByText('Готовий', { exact: true }).waitFor();
        assert.equal((await one('SELECT COUNT(*)::int AS n FROM ai_agents')).n, 5, 'one agent after a lost answer');
        await agentOf(desk, 'Дрібниці').getByRole('button', { name: 'Картка й промпт' }).click();
        await dialog(desk).getByRole('button', { name: 'Налаштувати' }).click();
        await dialog(desk).getByRole('button', { name: 'Від’єднати' }).click();
        await dialog(desk).locator('[data-ag-revoke="yes"]').click();
        await dialog(desk).waitFor({ state: 'detached' });
        const seen = await openAgents(waiter, PHONE);
        assert.deepEqual((await seen.locator('.ag-agent h3').allTextContents()).sort(), [...TEAM].sort(), 'the shared team, and not the agent of one person');
        assert.equal(await seen.locator('[data-ag-action="give"]').count(), 1, 'work may be given only where the person has the section');
        assert.equal(await seen.locator('#agentsSettings:visible, [data-ag-action="ready"]').count(), 0);
        await agentOf(seen, 'Закупівлі').getByRole('button', { name: 'Картка' }).click();
        await dialog(seen).getByText('Чого він не робить ніколи').waitFor();
        assert.equal(await dialog(seen).locator('.ag-prompt, [data-ag-copy], [data-ag-card]').count(), 0, 'no prompt, no change, no work to give');
        await shot(seen, '03-card-waiter-390');
        await fits(seen, 'card for a waiter 390');
        await seen.keyboard.press('Escape');
        await dialog(seen).waitFor({ state: 'detached' });
        await fits(seen, 'agents for a waiter 390');
        await seen.screenshot({ path: path.join(OUTPUT, '03-agents-waiter-390.png'), fullPage: true });
        await seen.context().close();
        pass('an own agent: a lost answer does not add it twice; a waiter sees the team, gives work only where they may and changes nothing');

        // ---- «Капці»: from the message to the question ----
        await hall.reload({ waitUntil: 'domcontentloaded' });
        await message(hall, 'лишилося 60').waitFor();
        const countStarts = page => page.evaluate(() => {
            window.startsSeen = 0;
            document.addEventListener('animationstart', event => { if (event.animationName === 'agent-started') window.startsSeen += 1; });
        });
        await countStarts(hall);
        const calm = await openChat(animator, team, PHONE, { calm: true, dark: true });
        await message(calm, 'лишилося 60').waitFor();
        await countStarts(calm);
        const phone = await openChat(director, team, PHONE);
        const give = await menuOf(phone, 'лишилося 60', PHONE);
        await give.waitFor();
        await shot(phone, '04-message-menu-390');
        await give.click();
        await dialog(phone).locator('form').waitFor();
        assert.match(await dialog(phone).locator('.ag-quote').textContent(), /Закінчуються капці, лишилося 60[\s\S]*Тимко Лісовий/);
        assert.equal(await dialog(phone).locator('.ag-choice', { has: phone.locator(':checked') }).locator('strong').textContent(), 'Закупівлі', 'the agent that fits the words comes first');
        assert.equal(await dialog(phone).getByText('Цей чат бачать не всі').count(), 0);
        await shot(phone, '05-give-390');
        await fits(phone, 'give 390');
        // The same press again must not make a second task.
        await loseAnswer(phone, '/delegations', 'Доручити');
        await dialog(phone).getByRole('heading', { name: /Роботу прийнято|вже доручено/ }).waitFor();
        await shot(phone, '06-taken-390');
        await dialog(phone).getByRole('button', { name: 'Готово' }).click();
        await card(phone, 'лишилося 60').getByText('Чекає вашої відповіді').waitFor();
        assert.equal((await one("SELECT COUNT(*)::int AS n FROM ai_agent_delegations WHERE source_kind = 'chat_message'")).n, 1, 'one press, one piece of work');
        assert.equal((await one("SELECT COUNT(*)::int AS n FROM tasks WHERE source_module = 'agent_work'")).n, 1, 'and one task');
        await shot(phone, '07-card-director-390');
        await fits(phone, 'chat card 390');

        // The others see who works and nothing else, in the page they had open.
        for (const [page, name] of [[hall, '08-card-others-1280'], [calm, '09-card-others-dark-390']]) {
            await card(page, 'лишилося 60').getByText(/Чекає/).waitFor();
            const words = await card(page, 'лишилося 60').textContent();
            assert.match(words, /Агент «Закупівлі»/);
            assert.ok(!/№|\d{2}\.\d{2}|До якого дня/.test(words) && await card(page, 'лишилося 60').locator('a, button').count() === 0, 'no number, no question, no link: ' + words);
            await shot(page, name);
            await fits(page, name);
        }
        assert.equal(await hall.locator('#chatMessages .chat-message').count(), 1, 'the agent writes no messages into the chat');
        assert.deepEqual([await hall.evaluate(() => window.startsSeen), await calm.evaluate(() => window.startsSeen)], [1, 0], 'the start moves once, and not at all for those who asked for calm');
        pass('«капці»: given from a chat message, a lost answer does not give it twice, the others see only the state');

        // ---- «Капці»: two questions and the result ----
        await card(phone, 'лишилося 60').getByRole('link', { name: 'Відкрити роботу' }).click();
        await dialog(phone).getByText(/До якого дня і скільки/).waitFor();
        await shot(phone, '10-question-390');
        await fits(phone, 'question 390');
        await phone.reload({ waitUntil: 'domcontentloaded' });
        await dialog(phone).getByText(/До якого дня і скільки/).waitFor();
        await reply(phone, 'До п’ятниці мати 300');
        if (!purchasesOpen) {
            await dialog(phone).getByText(/Скільки вже замовлено/).waitFor();
            await reply(phone, 'точно їде 40');
        }
        await dialog(phone).getByRole('button', { name: 'Прийняти' }).waitFor();
        const first = await facts(phone);
        assert.deepEqual([first['Залишок'].value, first[purchasesOpen ? 'Підтверджено в дорозі' : 'В дорозі'].value, first['Бракує']], ['100 пар', '40 пар', { value: '160 пар', source: '300 − 100 − 40 = 160' }]);
        for (const words of ['Нічого не замовляв і не оплачував.', 'У повідомленні написано 60, а на складі 100']) assert.ok((await dialog(phone).textContent()).includes(words), words);
        await shot(phone, '11-result-390');
        await fits(phone, 'result 390');
        const drafts = async () => (await db.query("SELECT list.id, list.status, SUM(item.quantity)::int AS quantity FROM procurement_lists list JOIN procurement_items item ON item.list_id = list.id WHERE list.title <> 'Замовлені капці' GROUP BY list.id")).rows;
        const [draft] = await drafts();
        if (purchasesOpen) {
            const [resultPage, link] = [phone.url(), dialog(phone).locator('.ag-made a')];
            assert.deepEqual([await link.count(), await link.getAttribute('href')], [1, `/warehouse#procurement/${draft.id}`]);
            await link.scrollIntoViewIfNeeded();
            await shot(phone, '30-draft-link-390');
            await link.click();
            await phone.locator('#procDetailModal').getByText('Капці одноразові').first().waitFor();
            await shot(phone, '31-draft-390');
            await phone.goto(resultPage, { waitUntil: 'domcontentloaded' });
            await dialog(phone).getByRole('button', { name: 'Прийняти' }).waitFor();
        }

        // No network: the press is refused under the button, nothing is lost and nothing is decided.
        await phone.context().setOffline(true);
        await dialog(phone).getByRole('button', { name: 'Прийняти' }).click();
        await dialog(phone).getByText('Немає зв’язку. Перевірте інтернет і спробуйте ще раз.').waitFor();
        await dialog(phone).getByRole('button', { name: 'Прийняти' }).scrollIntoViewIfNeeded();
        await shot(phone, '12-offline-390');
        assert.equal((await one("SELECT state FROM ai_agent_delegations WHERE source_kind = 'chat_message'")).state, 'ready_for_review');
        await phone.context().setOffline(false);
        await dialog(phone).getByRole('button', { name: 'Повернути' }).click();
        await dialog(phone).getByText('Напишіть, що виправити.').waitFor();
        await dialog(phone).locator('[name="comment"]').fill('Треба мати 250');
        await dialog(phone).getByRole('button', { name: 'Повернути' }).click();
        await dialog(phone).getByText('110 пар').first().waitFor();
        assert.equal((await facts(phone))['Бракує'].source, '250 − 100 − 40 = 110', 'the same task, the new wish');
        assert.equal((await one('SELECT task.status FROM ai_agent_delegations work JOIN tasks task ON task.id = work.task_id WHERE work.parent_id IS NULL')).status, 'todo', 'an agent does not close a task');
        await dialog(phone).getByRole('button', { name: 'Прийняти' }).click();
        await dialog(phone).locator('.ag-work-top').getByText('Прийнято').waitFor();
        await card(hall, 'лишилося 60').getByText('Прийнято').waitFor();
        const { rows: closed } = await db.query("SELECT status, COUNT(*)::int AS n FROM tasks WHERE source_module = 'agent_work' GROUP BY 1");
        assert.deepEqual(closed, [{ status: 'done', n: 2 }], 'the task and the part of «Склад»');
        assert.equal((await one('SELECT quantity FROM warehouse_stock WHERE id = $1', [slippers.id])).quantity, 100, 'the balance is the same');
        assert.deepEqual((await drafts()).map(list => [list.status, list.quantity]), purchasesOpen ? [['draft', 160]] : [], 'nothing is ordered, and the return has made no second draft');
        assert.equal((await one("SELECT actor_user_id FROM task_action_history WHERE action_type = 'task_completed' ORDER BY id LIMIT 1")).actor_user_id, director.id, 'a person has closed it');
        pass('«капці»: 300 - 100 - 40 = 160, a reload, no network, a return and «Прийняти»');

        // ---- The purchase of the agent: the director approves it, a person orders ----
        if (purchasesOpen) {
            const stateOf = async () => (await require('../../services/suppliers/orders').readOrder(db, draft.id)).state;
            assert.equal(await stateOf(), 'waiting', 'the agent has sent it, nobody has decided yet');
            await phone.goto(f.origin + '/agents', { waitUntil: 'domcontentloaded' });
            const asked = phone.locator('.ag-attention.is-approval');
            await asked.getByText(`Просить агент «Закупівлі» · від імені: ${NAMES.director}`).waitFor();
            await shot(phone, '40-approval-390');
            await fits(phone, 'approval 390');
            await asked.locator('a.ag-btn').click();
            await phone.locator('#procDetailModal').getByRole('button', { name: /^Погодити/ }).click();
            await phone.locator('#procDetailModal').getByText('Замовте самі, а потім позначте це тут.').waitFor();
            await shot(phone, '41-approved-390');
            assert.equal(await stateOf(), 'approved');
            const buyer = await open(accountant, '/warehouse#procurement/' + draft.id, DESKTOP);
            await buyer.locator('#procDetailModal').getByRole('button', { name: 'Позначити як замовлене' }).click();
            await buyer.locator('#procDetailModal').getByRole('button', { name: 'Прийняти на склад' }).first().waitFor();
            await shot(buyer, '42-ordered-1280');
            assert.equal(await stateOf(), 'ordered');
            await buyer.context().close();
            await phone.goto(f.origin + '/agents', { waitUntil: 'domcontentloaded' });
            await phone.getByText('Нічого не чекає на вас.').waitFor();
            pass('the draft of the agent: the director approves it on a phone, and only a person marks it as ordered');
        }

        // ---- A need on the page of purchases gives the work with its own numbers ----
        if (purchasesOpen) {
            const { rows: [towels] } = await db.query("INSERT INTO warehouse_stock (name, quantity, unit, business_context) VALUES ('Рушники паперові', 5, 'пач', 'event_genix') RETURNING id");
            const written = await api(director, 'POST', '/api/procurement/needs', { stockItemId: towels.id, quantity: 20, neededOn: todayKyivDate() });
            assert.ok(written.status < 300, JSON.stringify(written.data));
            const buyer = await open(director, '/warehouse#needs/' + written.data.need.id, PHONE);
            await buyer.locator('#needDialog').getByRole('button', { name: 'Доручити агенту' }).click();
            await dialog(buyer).locator('form').waitFor();
            assert.equal(await dialog(buyer).locator('.ag-choice', { has: buyer.locator(':checked') }).locator('strong').textContent(), 'Закупівлі');
            assert.equal(await dialog(buyer).locator('[name="title"]').inputValue(), 'Підібрати постачальника: Рушники паперові');
            await shot(buyer, '32-need-give-390');
            await fits(buyer, 'need give 390');
            await dialog(buyer).getByRole('button', { name: 'Доручити' }).click();
            await dialog(buyer).getByRole('link', { name: 'Відкрити роботу' }).click();
            await dialog(buyer).getByRole('button', { name: 'Прийняти' }).waitFor();
            const counted = await facts(buyer);
            assert.match(counted['Треба докупити'].value, /^20 пач до /, 'twenty to buy, and not twenty on the shelf');
            assert.equal(counted['Бракує'], undefined);
            assert.match(await dialog(buyer).textContent(), /Потребу записано, постачальника виберіть самі[\s\S]*Чернетки ще немає/);
            assert.equal(await dialog(buyer).locator('.ag-made a').getAttribute('href'), '/warehouse#needs/' + written.data.need.id);
            await shot(buyer, '33-need-result-390');
            await buyer.context().close();
            pass('a need on the page of purchases: the agent takes its numbers, and without a verified supplier a person chooses');
        }

        // ---- «Розетка» ----
        await write(calm, 'У великому залі іскрить розетка!');
        await desk.goto(f.origin + '/chat?channelId=' + team, { waitUntil: 'domcontentloaded' });
        await message(desk, 'іскрить розетка').waitFor();
        await (await menuOf(desk, 'іскрить розетка', DESKTOP)).click();
        await dialog(desk).locator('form').waitFor();
        assert.equal(await dialog(desk).locator('.ag-choice', { has: desk.locator(':checked') }).locator('strong').textContent(), 'Експлуатація');
        await dialog(desk).getByRole('radio', { name: 'Сьогодні' }).check();
        await shot(desk, '13-give-1280');
        await dialog(desk).getByRole('button', { name: 'Доручити' }).click();
        await dialog(desk).getByRole('link', { name: 'Відкрити роботу' }).click();
        await dialog(desk).getByRole('button', { name: 'Прийняти' }).waitFor();
        const danger = await facts(desk);
        assert.deepEqual([danger['Де'].value, danger['Виконавець'].value], ['Великий зал', NAMES.maintenance]);
        await dialog(desk).locator('.ag-work-top').getByText('Ризик').waitFor();
        assert.doesNotMatch(await dialog(desk).textContent(), REPAIR_ADVICE);
        await shot(desk, '14-danger-result-1280');
        const [madeLink, workPage] = [dialog(desk).locator('.ag-made a'), desk.url()];
        assert.match(await madeLink.textContent(), /^Оформив ремонт №\d+$/);
        await madeLink.click();
        await desk.locator('dialog[open], [role="dialog"]').filter({ hasText: 'Поломка · ' }).first().waitFor();
        await desk.goto(workPage, { waitUntil: 'domcontentloaded' });
        await dialog(desk).getByRole('button', { name: 'Прийняти' }).waitFor();
        await desk.keyboard.press('Escape');
        await dialog(desk).waitFor({ state: 'detached' });
        assert.match(await desk.locator('.ag-attention').first().textContent(), /Ризик · перевірте результат/, 'danger is the first thing to see');
        await shot(desk, '15-attention-1280');
        const { rows: repairs } = await db.query("SELECT id, title, priority, owner_user_id, description FROM tasks WHERE source_type = 'checklist_repair'");
        assert.equal(repairs.length, 1);
        assert.deepEqual([repairs[0].priority, repairs[0].owner_user_id], ['urgent', technician.id]);
        const worker = await open(technician, `/profile?tab=myday&open=${repairs[0].id}`, PHONE);
        const repairCard = worker.locator('dialog[open], [role="dialog"]').filter({ hasText: 'Великий зал' }).first();
        await repairCard.waitFor();
        await repairCard.getByText(/Не підпускайте нікого/).first().waitFor();
        assert.doesNotMatch(await repairCard.textContent(), REPAIR_ADVICE);
        await shot(worker, '16-technician-390');
        const others = await card(calm, 'іскрить розетка').textContent();
        assert.ok(/Агент «Експлуатація»/.test(others) && !/№|Великий зал|Остап/.test(others), 'the chat does not learn the task: ' + others);
        await shot(calm, '17-danger-others-dark-390');
        pass('«розетка»: the technician has an urgent task with the place, nobody is told to repair it');

        // ---- A chat that not everybody reads ----
        const boss = await openChat(manager, few, DESKTOP);
        await write(boss, 'Треба тихо замінити замок у кабінеті, старий ключ загубили');
        await phone.goto(f.origin + '/chat?channelId=' + few, { waitUntil: 'domcontentloaded' });
        await message(phone, 'старий ключ загубили').waitFor();
        await (await menuOf(phone, 'старий ключ загубили', PHONE)).click();
        await dialog(phone).getByText('Цей чат бачать не всі').waitFor();
        await dialog(phone).locator('.ag-choice', { hasText: 'Помічник' }).click();
        await dialog(phone).locator('[name="title"]').fill('Замінити замок');
        await dialog(phone).getByRole('button', { name: 'Доручити' }).click();
        await dialog(phone).getByText('Виберіть, до якого дня це потрібно.').waitFor();
        await dialog(phone).getByRole('radio', { name: 'Завтра' }).check();
        assert.equal(await dialog(phone).locator('[data-ag-error]').textContent(), '', 'the refusal goes away with the correction');
        await shot(phone, '18-private-chat-390');
        await dialog(phone).getByRole('button', { name: 'Доручити' }).click();
        await dialog(phone).getByRole('heading', { name: 'Роботу прийнято' }).waitFor();
        await dialog(phone).getByRole('button', { name: 'Готово' }).click();
        await until(async () => (await one("SELECT 1 AS ok FROM ai_agent_delegations WHERE state = 'ready_for_review' AND goal LIKE '%замок%'")), 'the extract of the helper');
        assert.equal((await one("SELECT COUNT(*)::int AS n FROM tasks WHERE title || COALESCE(description, '') ~* 'тихо|ключ'")).n, 0, 'no task keeps the words of the private chat');
        pass('a private chat: only the line of the person goes into the task');

        // A talked-over agent is shown in agent-work-gateway.integration.test.js; here the CRM has just refused it twice.
        for (const code of ['foreign_record', 'foreign_record']) {
            await db.query("INSERT INTO ai_agent_audit (business_context, kind, decision, code, agent_id, action_key) SELECT 'event_genix', 'action', 'deny', $1, id, 'stock.snapshot' FROM ai_agents WHERE name = 'Помічник'", [code]);
        }

        // ---- A task card ----
        const { rows: [own] } = await db.query(`INSERT INTO tasks (title, status, business_context, owner_user_id, created_by, created_by_user_id, visibility, date, priority, category, task_mode)
            VALUES ('Звірити залишок серветок на складі', 'todo', 'event_genix', $1, $2, $1, 'team', (NOW() AT TIME ZONE 'Europe/Kyiv')::date, 'normal', 'operational', 'work') RETURNING id`, [director.id, director.username]);
        await phone.goto(f.origin + `/profile?tab=myday&open=${own.id}`, { waitUntil: 'domcontentloaded' });
        await phone.locator('[data-agent-task] [data-ag-give]').click();
        await dialog(phone).getByText(`Задача №${own.id}`).waitFor();
        assert.equal(await dialog(phone).locator('[name="title"]').count(), 0, 'the task has its name and its day already');
        await dialog(phone).getByRole('button', { name: 'Доручити' }).click();
        await dialog(phone).getByRole('button', { name: 'Готово' }).click();
        await phone.locator('[data-agent-task] .ag-task-line').waitFor();
        await shot(phone, '19-task-card-390');
        assert.equal((await one('SELECT COUNT(*)::int AS n FROM ai_agent_delegations WHERE task_id = $1', [own.id])).n, 1);
        pass('a task card gives its own task to an agent, without a copy');

        // ---- Something dangerous: the director reads it in their own «CRM» conversation and opens the review ----
        const told = await until(() => one(`SELECT message.channel_id, message.content FROM chat_personal_cards card JOIN chat_messages message ON message.id = card.message_id
             WHERE card.kind = 'agent_safety' AND card.user_id = $1`, [director.id]), 'the personal message about the danger');
        assert.equal(told.content, 'Безпека AI-агентів');
        await phone.goto(f.origin + '/chat?channelId=' + told.channel_id, { waitUntil: 'domcontentloaded' });
        const alarm = phone.locator('[data-personal-card]', { hasText: 'Безпека агентів' }).last();
        await alarm.waitFor();
        assert.match(await alarm.textContent(), /Помічник[\s\S]*Агент звернувся до даних іншої компанії\. CRM їх не дала\.[\s\S]*Разів за день: 2/);
        await shot(phone, '25-safety-card-390');
        await fits(phone, 'safety card 390');
        await alarm.getByRole('link', { name: 'Відкрити огляд' }).click();
        await dialog(phone).getByText('Сигнали', { exact: true }).waitFor();
        assert.equal(new URL(phone.url()).search, '', 'a reload does not open the window again');
        const reviewed = await dialog(phone).locator('[data-ag-safety]').textContent();
        assert.match(reviewed, /Небезпека[\s\S]*Агент звернувся до даних іншої компанії[\s\S]*Помічник · сьогодні · разів: 2/);
        assert.match(reviewed, new RegExp(`Доручено робіт${purchasesOpen ? 5 : 4}Прийнято1Спинено0Виконано дій\\d+Відмов CRM\\d+Збоїв агентів0`));
        assert.doesNotMatch(reviewed, /капці|розетка|замок|серветок/i, 'numbers and names of agents only');
        await phone.waitForTimeout(300);
        await shot(phone, '26-safety-review-390');
        await fits(phone, 'safety review 390');
        await phone.keyboard.press('Escape');
        await phone.getByText('Небезпечні спроби агентів сьогодні: 2.').waitFor();
        await phone.evaluate(() => window.scrollTo(0, 0));
        await shot(phone, '27-safety-line-390');
        const wide = await openAgents(director, DESKTOP, {}, '/agents?safety=1');
        await dialog(wide).getByText('Сигнали', { exact: true }).waitFor();
        await wide.waitForTimeout(300);
        await shot(wide, '28-safety-review-1280');
        await fits(wide, 'safety review 1280');
        await dialog(wide).getByText('Для вибраних людей').click();
        await dialog(wide).locator('[data-ag-pilot]').getByText(NAMES.waiter).waitFor();
        for (const box of await dialog(wide).locator('[name="pilot"]:checked').all()) await box.uncheck();
        await dialog(wide).locator('[data-ag-pilot] label', { hasText: NAMES.waiter }).click();
        await dialog(wide).getByRole('button', { name: 'Зберегти' }).click();
        await wide.getByText('Агенти працюють для вибраних людей').waitFor({ state: 'attached' });
        await wide.keyboard.press('Escape');
        await dialog(wide).waitFor({ state: 'detached' });
        await wide.getByRole('heading', { name: 'Агенти працюють для вибраних людей' }).waitFor();
        await wide.getByText('Небезпечні спроби агентів сьогодні: 2.').waitFor();
        await shot(wide, '29-outside-the-list-1280');
        await wide.locator('#agentsContent').getByRole('button', { name: 'Відкрити налаштування' }).click();
        await dialog(wide).getByText('Для всіх').click();
        await dialog(wide).getByRole('button', { name: 'Зберегти' }).click();
        await wide.locator('.ag-agent').first().waitFor({ state: 'attached' });
        await wide.context().close();
        // A manager gives work to agents too, but this is not theirs to know.
        const other = await openAgents(manager, PHONE, {}, '/agents?safety=1');
        await other.getByRole('heading', { name: 'Команда агентів' }).waitFor();
        await other.waitForTimeout(500);
        assert.deepEqual([await dialog(other).count(), await other.getByText('Небезпечні спроби').count()], [0, 0]);
        await other.context().close();
        pass('something dangerous: a personal message, the review of a week and a line on the page, for the director only');

        // ---- «За розкладом»: the agent begins by itself, for the person who has made the schedule ----
        const rulesOf = page => page.getByRole('region', { name: 'За розкладом' });
        await phone.goto(f.origin + '/agents', { waitUntil: 'domcontentloaded' });
        await rulesOf(phone).getByText('Агент може сам починати ту саму роботу у вибрані дні.').waitFor();
        await rulesOf(phone).getByRole('button', { name: 'Новий розклад' }).click();
        await dialog(phone).getByRole('button', { name: 'Створити розклад' }).click();
        await dialog(phone).getByText('Напишіть, що треба зробити.').waitFor();
        await dialog(phone).getByLabel('Кому доручати').selectOption({ label: 'Помічник' });
        await dialog(phone).getByLabel('Що треба зробити').fill('Зібрати підсумок дня для ранкової зміни');
        const days = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'нд'];
        for (const day of days.slice(0, 5)) await dialog(phone).getByLabel(day, { exact: true }).uncheck();
        await dialog(phone).getByRole('button', { name: 'Створити розклад' }).click();
        await dialog(phone).getByText('Виберіть хоча б один день тижня.').waitFor();
        assert.equal(await dialog(phone).getByLabel('Що треба зробити').inputValue(), 'Зібрати підсумок дня для ранкової зміни', 'a refusal keeps what is written');
        for (const day of days) await dialog(phone).getByLabel(day, { exact: true }).check();
        assert.equal(await dialog(phone).getByText('Виберіть хоча б один день тижня.').count(), 0, 'the refusal goes away with the correction');
        await dialog(phone).getByLabel('О котрій').fill('08:30');
        await shot(phone, '34-new-schedule-390');
        await fits(phone, 'new schedule 390');
        await loseAnswer(phone, '/schedules', 'Створити розклад');
        const daily = rulesOf(phone).locator('[data-rule]', { hasText: 'Зібрати підсумок дня' });
        await daily.getByText('Помічник · щодня о 08:30').waitFor();
        assert.equal((await one('SELECT COUNT(*)::int AS n FROM ai_agent_schedules')).n, 1, 'one schedule after a lost answer');
        await daily.getByText(/Наступного разу: (сьогодні|завтра) о 08:30\./).waitFor();
        await daily.scrollIntoViewIfNeeded();
        await shot(phone, '35-schedule-390');
        const { rows: [rule] } = await db.query('SELECT id, agent_id, owner_user_id FROM ai_agent_schedules');
        assert.equal(rule.owner_user_id, director.id);
        // The hour has come. The job of the app begins the work within a minute, nobody presses anything.
        await db.query("UPDATE ai_agent_schedules SET minute_of_day = 0, next_run_at = date_trunc('milliseconds', NOW()) WHERE id = $1", [rule.id]);
        await daily.getByText(/Останній раз: сьогодні, агент почав роботу\./).waitFor({ timeout: 80_000 });
        const { rows: began } = await db.query("SELECT work.id, task.owner_user_id FROM ai_agent_delegations work JOIN tasks task ON task.id = work.task_id WHERE work.source_kind = 'schedule'");
        assert.deepEqual(began.map(work => work.owner_user_id), [director.id], 'one work, and the person answers for it');
        await daily.getByRole('link', { name: 'Остання робота' }).click();
        await dialog(phone).getByText('Почалося за розкладом.').waitFor();
        await dialog(phone).getByRole('button', { name: 'Прийняти' }).click();
        await dialog(phone).locator('.ag-work-top').getByText('Прийнято').waitFor();
        await phone.keyboard.press('Escape');
        await dialog(phone).waitFor({ state: 'detached' });

        // The agent has lost a right: the next day begins nothing, and the person is asked to look.
        await db.query('UPDATE ai_agent_schedules SET minute_of_day = 510 WHERE id = $1', [rule.id]);
        const { grants } = (await call(director, 'GET', '/agents')).agents.find(agent => agent.id === rule.agent_id);
        await call(director, 'PATCH', `/agents/${rule.agent_id}`, { grants: grants.slice(1) });
        assert.deepEqual(await startDue(db, { now: new Date(`${addDays(todayKyivDate(), 1)}T12:00:00Z`) }), [[rule.id, 'grant_changed']]);
        const stopped = phone.locator('.ag-attention', { hasText: 'Розклад спинився' });
        await stopped.getByText('Права агента змінилися. Перегляньте їх і продовжте розклад.').waitFor();
        await stopped.scrollIntoViewIfNeeded();
        await shot(phone, '36-schedule-stopped-390');
        await fits(phone, 'schedule stopped 390');
        await stopped.getByRole('button', { name: 'Переглянути розклад' }).click();
        await dialog(phone).getByRole('button', { name: 'Зберегти й продовжити' }).click();
        await stopped.waitFor({ state: 'detached' });
        await daily.getByText('Працює').waitFor();
        assert.equal((await one('SELECT status FROM ai_agent_schedules WHERE id = $1', [rule.id])).status, 'active');

        // Somebody else's: a manager of agents may stop it or take it away, and cannot give orders in the name of that person.
        const { id: shared } = (await call(director, 'GET', '/agents')).agents.find(agent => agent.name === 'Закупівлі');
        // By role a manager buys nothing; the owner has let this one in: docs/access-decisions/ACCESS-2026-12-31-procurement-roles.md
        await db.query("UPDATE business_memberships SET action_allowlist = ARRAY['warehouse.procurement.manage', 'warehouse.procurement.prices'] WHERE user_id = $1 AND business_id = $2", [manager.id, f.park.id]);
        await call(manager, 'POST', '/schedules', { agentId: shared, title: 'Звірити рукавички щопонеділка', weekdays: [1], time: '10:00' });
        const wideRules = await openAgents(director, DESKTOP);
        const foreign = rulesOf(wideRules).locator('[data-rule]', { hasText: 'Звірити рукавички' });
        await foreign.getByText(`Закупівлі · пн о 10:00 · від імені: ${NAMES.manager}`).waitFor();
        await foreign.scrollIntoViewIfNeeded();
        await shot(wideRules, '37-schedules-1280');
        await foreign.getByRole('button', { name: 'Подивитися' }).click();
        await dialog(wideRules).getByText('Змінити або продовжити розклад може лише людина, від імені якої він працює.').waitFor();
        assert.equal(await dialog(wideRules).locator('form, input, select, textarea').count(), 0);
        await dialog(wideRules).getByRole('button', { name: 'Прибрати' }).click();
        await shot(wideRules, '38-schedule-of-another-1280');
        await fits(wideRules, 'schedule of another 1280');
        await dialog(wideRules).getByRole('button', { name: 'Так, прибрати' }).click();
        await foreign.waitFor({ state: 'detached' });
        // The journal says all of it in words, not in codes.
        for (const [page, size] of [[wideRules, '1280'], [phone, '390']]) {
            await page.goto(f.origin + '/agents?safety=1', { waitUntil: 'domcontentloaded' });
            await dialog(page).getByText('Журнал дій агентів').click();
            const lines = dialog(page).locator('[data-ag-journal] li');
            await lines.filter({ hasText: 'Розклад прибрано' }).first().waitFor();
            const texts = await lines.allTextContents();
            for (const words of [/Зміна[\s\S]*Розклад створено/, new RegExp(`Розклад прибраноЗакупівлі · ${NAMES.director} · від імені: ${NAMES.manager} · `), new RegExp(`Роботу почато за розкладомПомічник · від імені: ${NAMES.director} · задача №\\d+`), /Розклад спинився[\s\S]*Права агента змінилися/, /Дозволено[\s\S]*Роботу доручено[\s\S]*задача №\d+/, /Відмовлено[\s\S]*Це дані іншої компанії\./, /Результат прийнято/]) assert.ok(texts.some(text => words.test(text)), String(words));
            assert.deepEqual(texts.filter(text => /[a-z]{3,}/.test(text)), [], 'no line has a code');
            await dialog(page).locator('[data-ag-journal]').evaluate(node => node.scrollIntoView({ block: 'start' }));
            await page.waitForTimeout(300);
            await shot(page, `39-journal-${size}`);
            await fits(page, `journal ${size}`);
        }
        await phone.keyboard.press('Escape');
        await wideRules.context().close();
        const noTasks = await openAgents(waiter, PHONE);
        await noTasks.getByRole('heading', { name: 'Команда агентів' }).waitFor();
        assert.equal(await rulesOf(noTasks).count(), 0, 'who may not create tasks has no schedules');
        await noTasks.context().close();
        pass('a schedule: made by clicks, once also after a lost answer, begun by the CRM itself, stopped after a change of rights, and a manager can only take it away');

        // ---- Every size and both themes ----
        for (const [size, dark, name] of [[SMALL, false, '20-page-320'], [PHONE, true, '21-page-dark-390'], [TURNED, false, '22-page-turned-844'], [DESKTOP, true, '23-page-dark-1280']]) {
            const page = await openAgents(director, size, { dark });
            await page.locator('.ag-attention').first().waitFor();
            await fits(page, name);
            await page.waitForTimeout(250);
            await page.screenshot({ path: path.join(OUTPUT, name + '.png'), fullPage: true });
            await page.getByRole('button', { name: 'Переглянути результат' }).first().click();
            await dialog(page).locator('.ag-report').first().waitFor();
            await fits(page, name + ' work');
            await shot(page, name + '-work');
            await page.context().close();
        }
        pass('320, 390, a turned phone and a computer, light and dark');

        // ---- «Спинити» and the switch ----
        const last = await openAgents(director, PHONE);
        await last.locator('.ag-works .ag-open', { hasText: 'Замінити замок' }).click();
        await dialog(last).getByRole('button', { name: 'Спинити' }).click();
        await dialog(last).getByRole('button', { name: 'Так, спинити' }).click();
        await dialog(last).locator('.ag-work-top').getByText('Спинено').waitFor();
        await last.keyboard.press('Escape');
        await last.locator('#agentsSettings').click();
        await dialog(last).getByText('Вимкнено', { exact: true }).click();
        await dialog(last).getByRole('button', { name: 'Зберегти' }).click();
        await dialog(last).getByText('Спинити всіх агентів').waitFor({ state: 'detached' });
        await dialog(last).getByRole('button', { name: 'Закрити', exact: true }).last().click();
        await last.getByRole('heading', { name: 'Агентів ще не ввімкнено' }).waitFor();
        const after = await openChat(waiter, team, DESKTOP);
        await message(after, 'іскрить розетка').waitFor();
        assert.equal(await after.locator('#chatMessages .chat-message').count(), 2);
        await after.waitForTimeout(600);
        assert.equal((await after.locator('#chatMessages [data-record-card]').allTextContents()).join('').trim(), '', 'no card of an agent is left in the chat');
        assert.equal(await (await menuOf(after, 'іскрить розетка', DESKTOP)).isVisible(), false);
        await shot(after, '24-off-again-1280');
        pass('«Спинити», and off again: the chat is as it was');

        // WebKit also reports requests that this test has cancelled by leaving a page; they are named and not counted.
        const cancelled = errors.flatMap(([, tracker]) => tracker.tolerated());
        if (cancelled.length) console.log(`Cancelled by leaving the page: ${cancelled.map(url => new URL(url).pathname).join(', ')}`);
        assert.deepEqual(errors.flatMap(([name, tracker]) => tracker.unexpected().map(text => `${name}: ${text}`)), [], 'no errors on the pages');
    } catch (error) {
        for (const [name, page] of pages) if (!page.isClosed()) await page.screenshot({ path: path.join(OUTPUT, 'failed-' + name + '.png') }).catch(() => {});
        throw error;
    } finally {
        await browser.close();
        await db.end();
    }
}

run().then(() => process.exit(0), error => { console.error('FAIL', error); process.exit(1); });
