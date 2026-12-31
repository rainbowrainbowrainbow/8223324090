'use strict';

// Real app, disposable database, real clicks: the chat beside a working page (docs/specs/chat-side.md). The text of an open
// booking and an unsent message, one sound and one unread per message in two tabs, tablet, phone, links. All names are invented.
// Run: npm run test:browser:chat-side (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEventCardFixture, until } = require('../helpers/chat-event-cards-fixture');
const { requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.CHAT_SIDE_SHOT_DIR || path.resolve(__dirname, '../../output/chat-side');
const NAMES = { manager: 'Леся Польова', animator: 'Мирко Веселий', waiter: 'Тимко Лісовий' };
const NOTE = 'Торт виносимо о 15:20';
const DRAFT = 'Кульки вже надули?';

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createEventCardFixture(Object.keys(NAMES), { texts: { program: 'Піратська вечірка', child: 'Соломія', customer: 'Вигадана Клієнтка', phone: '+380000000777' } });
    const people = Object.fromEntries(f.actors.map(actor => [actor.role, actor]));
    for (const actor of f.actors) {
        await f.db.query('UPDATE users SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.id]);
        await f.db.query('UPDATE staff SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.staffId]);
        await f.db.query('UPDATE employee_profiles SET full_name = $1 WHERE user_id = $2', [NAMES[actor.role], actor.id]);
    }
    await f.db.query("UPDATE chat_channels SET name = '#Загальний' WHERE id = $1", [f.general.id]);
    await f.addBooking({ date: f.today, time: '14:00', extra: {} });
    const lastSaid = {};
    const say = async (role, channelId, content) => {
        // The server asks one person for a pause between messages.
        await new Promise(resolve => setTimeout(resolve, Math.max(0, (lastSaid[role] || 0) + 700 - Date.now())));
        lastSaid[role] = Date.now();
        const { status } = await f.api(people[role], 'POST', `/api/chat/channels/${channelId}/messages`, { content });
        assert.equal(status, 201);
    };
    await say('animator', f.general.id, 'Кульки в «Джунглях» готові.');
    await say('waiter', f.general.id, 'Беру ключі від ігрової. Буду за 5 хвилин.');

    const browser = await requirePlaywright().chromium.launch({ headless: true });
    const errors = [];
    const context = async (width, height, { dark = false, mobile = false } = {}) => {
        const made = await browser.newContext({ locale: 'uk-UA', timezoneId: 'Europe/Kyiv', viewport: { width, height }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block', deviceScaleFactor: 2 });
        made.setDefaultTimeout(15000);
        made.sounds = [];
        await made.exposeBinding('__sound', (source, kind) => made.sounds.push(kind));
        await made.addInitScript(({ token, user, isDark }) => {
            if (window.top === window) {
                localStorage.setItem('pzp_token', token);
                localStorage.setItem('pzp_access_token', token);
                localStorage.setItem('pzp_current_user', JSON.stringify(user));
                localStorage.setItem('pzp_crm_business_context', 'event_genix');
                localStorage.setItem('pzp_crm_business_context_user', String(user.id));
                if (localStorage.getItem('pzp_dark_mode') === null) localStorage.setItem('pzp_dark_mode', String(isDark));
            }
            const timer = setInterval(() => {
                if (!window.SoundEngine) return;
                clearInterval(timer);
                window.SoundEngine._output = kind => window.__sound(kind);
            }, 20);
        }, { token: people.manager.token, user: people.manager.user, isDark: dark });
        return made;
    };
    const open = async (made, route) => {
        const page = await made.newPage();
        page.on('pageerror', error => errors.push(`${route}: ${error.message}`));
        await page.goto(f.origin + route, { waitUntil: 'domcontentloaded' });
        return page;
    };
    const chat = page => page.frameLocator('.crm-side-chat__frame');
    const ready = async page => {
        await chat(page).locator('#chatInput:not([disabled])').waitFor();
        await chat(page).getByText('Беру ключі від ігрової').first().waitFor();
    };
    const openChat = async page => { await page.locator('.crm-side-tab').click(); await ready(page); };
    const closeColumn = page => page.locator('.crm-side-switch [data-crm-day-panel-close]').click();
    const newBooking = async page => {
        // The narrow timeline has no «Нова бронь» button: a free cell starts a booking there.
        const button = page.getByRole('button', { name: /Нова бронь/ }).first();
        if (page.viewportSize().width > 1024) await button.click();
        else { await page.locator('.grid-cell').first().waitFor(); await page.evaluate(() => document.querySelector('.grid-cell').click()); }
        await page.locator('#bookingPanel:not(.hidden)').waitFor();
    };
    const boxes = page => page.evaluate(() => ['#sidebarNav', '#bookingPanel', '#crmDayPanelDrawer'].map(selector => {
        const box = document.querySelector(selector).getBoundingClientRect();
        return [Math.round(box.left), Math.round(box.right)];
    }));
    const still = page => page.waitForTimeout(600); // the panels slide in
    const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT, name + '.png') });
    const pass = text => console.log('PASS ' + text);

    const besideBooking = async (width, height) => {
        const made = await context(width, height);
        const page = await open(made, '/');
        await newBooking(page);
        await page.locator('#bookingNotes').click();
        await page.keyboard.type(NOTE);
        await openChat(page);
        await page.keyboard.type(DRAFT);
        assert.equal(await chat(page).locator('#chatInput').inputValue(), DRAFT, 'the opened chat takes the keyboard');
        await still(page);
        const [menu, booking, column] = await boxes(page);
        assert.ok(menu[1] <= booking[0] && booking[1] <= column[0] && column[1] <= width, `${width}: nothing overlaps ${JSON.stringify([menu, booking, column])}`);
        await shot(page, `${width}-booking-and-chat`);
        await closeColumn(page);
        assert.equal(await page.locator('#bookingNotes').inputValue(), NOTE);
        await page.locator('.crm-side-tab').click();
        assert.equal(await chat(page).locator('#chatInput').inputValue(), DRAFT);
        assert.equal(await page.locator('#bookingNotes').inputValue(), NOTE);
        await made.close();
        pass(`${width}: the booking text and the draft survive opening and closing the chat`);
    };

    const tablet = async () => {
        const made = await context(1024, 768);
        const page = await open(made, '/');
        await openChat(page);
        await chat(page).locator('#chatInput').fill(DRAFT);
        await still(page);
        await shot(page, '1024-timeline-and-chat');
        await newBooking(page);
        assert.equal(await page.locator('.crm-side-chat__frame').isVisible(), false, 'the booking has the place');
        await page.locator('#bookingPanel').getByRole('button', { name: /Закрити/ }).first().click();
        await page.locator('.crm-side-chat__frame').waitFor();
        assert.equal(await chat(page).locator('#chatInput').inputValue(), DRAFT);
        await made.close();
        pass('1024: the chat steps aside for the booking and comes back with the draft');
    };

    const sections = async () => {
        const made = await context(1280, 800);
        const page = await open(made, '/');
        await openChat(page);
        await still(page);
        await shot(page, '1280-timeline-and-chat');
        await page.locator('[data-crm-side-tab="widgets"]').click();
        await page.locator('.crm-side-chat__frame').waitFor({ state: 'hidden' });
        await still(page);
        await shot(page, '1280-widgets-tab');
        await page.locator('[data-crm-side-tab="chat"]').click();
        for (const route of ['/staff', '/tasks', '/customers']) {
            await page.goto(f.origin + route, { waitUntil: 'domcontentloaded' });
            await ready(page);
            assert.notEqual(await page.evaluate(() => document.activeElement.className), 'crm-side-chat__frame', route + ': the keyboard stays with the page');
        }
        // A link in a message to another section opens beside the chat.
        await chat(page).locator('body').evaluate(body => {
            const link = Object.assign(document.createElement('a'), { href: '/staff', id: 'testLink', textContent: 'Графік' });
            link.style.cssText = 'position:fixed;top:200px;left:40px;z-index:9999';
            body.append(link);
        });
        await chat(page).locator('#testLink').click();
        await page.waitForURL('**/staff');
        await ready(page);
        await page.locator('[data-crm-side-expand]').click();
        await page.waitForURL(`**/chat?channelId=${f.general.id}`);
        await page.locator('#chatInput:not([disabled])').waitFor();
        assert.equal(await page.locator('.crm-side-tab, .crm-side-chat').count(), 0, 'no second chat on the chat page');
        await made.close();
        pass('another section keeps the conversation, a link opens beside it, the whole screen has no second chat');
    };

    const numbers = async () => {
        const made = await context(1440, 900);
        const pages = [await open(made, '/'), await open(made, '/staff')];
        for (const page of pages) {
            await openChat(page);
            await page.locator('#sidebarNav button').first().focus();
        }
        // «Чат» in two tabs hears every message twice: the browser lets one of them ring.
        const count = page => page.evaluate(() => window.ChatState?.loadState === 'ready' ? window.ChatState.totalUnread : null);
        for (const page of pages) await until(async () => (await count(page)) === 0, 'read when opened');
        for (const expected of [1, 2, 3, 4]) {
            made.sounds.length = 0;
            await say('waiter', f.general.id, `Ще одне повідомлення ${expected}`);
            for (const page of pages) await until(async () => (await count(page)) === expected, `${expected} unread`);
            await pages[0].waitForTimeout(1500); // a second sound would come later than the first
            assert.deepEqual(made.sounds, ['message-group'], 'one sound for both tabs');
            if (expected === 3) await closeColumn(pages[1]); // the last message: the chat is closed in one tab
        }
        assert.equal(await pages[1].locator('.crm-side-tab .crm-side-badge').textContent(), '4');
        await chat(pages[0]).locator('#chatInput').click();
        await until(async () => (await count(pages[0])) === 0, 'read by a click in the chat');
        await made.close();
        pass('one message is one sound and one unread, also with two tabs');
    };

    // Messages that come while the chat is out of sight: closed, behind the widgets, or giving way to a booking.
    const outOfSight = async () => {
        const booking = async page => { await newBooking(page); await page.locator('.crm-side-chat__frame').waitFor({ state: 'hidden' }); };
        const ways = [
            ['closed', 1280, closeColumn, page => page.locator('.crm-side-tab').click()],
            ['widgets', 1280, page => page.locator('[data-crm-side-tab="widgets"]').click(), page => page.locator('[data-crm-side-tab="chat"]').click()],
            ['booking', 1024, booking, page => page.locator('#bookingPanel').getByRole('button', { name: /Закрити/ }).first().click()]
        ];
        const lines = Array.from({ length: 24 }, (_, index) => `${index + 1}. Справа зі списку`).join('\n');
        for (const title of ['Список на ранок', 'Список на вечір']) await say('animator', f.general.id, `${title}\n${lines}`);
        for (const [name, width, hide, back] of ways) {
            const made = await context(width, 768);
            const page = await open(made, '/');
            await page.locator('.crm-side-tab').click();
            const list = chat(page).locator('#chatMessages');
            await chat(page).locator('#chatInput:not([disabled])').waitFor();
            await chat(page).getByText('Список на вечір').first().waitFor();
            const below = () => list.evaluate(el => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
            const count = () => page.evaluate(() => window.ChatState?.loadState === 'ready' ? window.ChatState.totalUnread : null);
            await chat(page).locator('#chatInput').click();
            const wheel = async distance => { await list.hover(); await page.mouse.wheel(0, distance); await still(page); };
            await wheel(9000); // it opens at the first unread message
            await until(async () => (await count()) === 0 && (await below()) < 2, name + ': everything is read');
            const pill = chat(page).locator('.chat-new-messages-pill');

            for (const [part, amount] of [['short', 1], ['several', 4]]) {
                await hide(page);
                for (let index = 1; index <= amount; index += 1) await say('waiter', f.general.id, `${name} ${part} ${index}`);
                await until(async () => (await count()) === amount, `${name} ${part}: not read while out of sight`);
                await back(page);
                await page.locator('.crm-side-chat__frame').waitFor();
                await until(async () => (await below()) < 2, `${name} ${part}: the newest message is in sight`);
                assert.equal(await pill.isVisible(), false);
                if (part === 'several') await shot(page, `out-of-sight-${name}`);
                await chat(page).locator('#chatInput').click();
                await until(async () => (await count()) === 0, `${name} ${part}: read in the chat`);
            }

            await wheel(-500);
            const place = await list.evaluate(el => el.scrollTop);
            await hide(page);
            for (const index of [1, 2]) await say('waiter', f.general.id, `${name} above ${index}`);
            await until(async () => (await count()) === 2, name + ' above: not read');
            await back(page);
            await pill.waitFor();
            assert.match(await pill.textContent(), /Нові \(2\)/);
            assert.ok(Math.abs(await list.evaluate(el => el.scrollTop) - place) < 2, name + ': the place of the reader is kept');
            await pill.click();
            await until(async () => (await count()) === 0, name + ' above: read at the end');
            await made.close();
            pass(`${name}: messages that came out of sight are seen on return`);
        }
    };

    const dark = async () => {
        const made = await context(1280, 800, { dark: true });
        const page = await open(made, '/tasks');
        await openChat(page);
        await still(page);
        await shot(page, '1280-dark');
        await page.getByText('Світла', { exact: true }).first().click();
        await until(() => chat(page).locator('body').evaluate(body => !body.classList.contains('dark-mode')), 'the chat follows the theme');
        await made.close();
        pass('the chat follows the theme of the page');
    };

    const phone = async () => {
        const made = await context(390, 844, { mobile: true });
        const page = await open(made, '/');
        await page.locator('.crm-day-panel').waitFor({ state: 'attached' });
        await page.waitForTimeout(1500);
        assert.equal(await page.locator('script[src*="crm-side-chat"], .crm-side-tab, .crm-side-switch').count(), 0);
        await shot(page, '390-phone');
        await made.close();
        pass('390: nothing is added on a phone');
    };

    try {
        // The unread numbers belong to one person: the parts that read messages go first.
        await Promise.all([besideBooking(1280, 800), besideBooking(1440, 900), besideBooking(1920, 1080), tablet()]);
        await Promise.all([sections(), dark(), phone()]);
        await numbers();
        await outOfSight();
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
        await f.close?.();
    }
}

run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
