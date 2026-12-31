'use strict';

// Real app, disposable database, real clicks: the event header and sheet, the change card and «Бачив», «Готово»
// of the kitchen, the switches and «Написати». Every person and event is invented.
// Run: npm run test:browser:chat-cards (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEventCardFixture, until } = require('../helpers/chat-event-cards-fixture');
const { declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.CHAT_CARDS_SHOT_DIR || path.resolve(__dirname, '../../output/chat-event-cards');
const PHONE = { viewport: { width: 390, height: 844 }, mobile: true };
const SMALL = { viewport: { width: 320, height: 640 }, mobile: true };
const TABLET = { viewport: { width: 820, height: 1180 }, mobile: true };
const DESKTOP = { viewport: { width: 1280, height: 800 }, mobile: false };
const TEXTS = { program: 'Піратська вечірка', child: 'Соломія', customer: 'Вигадана Клієнтка', phone: '+380000000777' };
const NAMES = { manager: 'Орися Зоряна', waiter: 'Тимко Лісовий', animator: 'Мирко Веселий', cook: 'Ганна Пічна', cleaning: 'Роман Чистий', security: 'Остап Вартовий', admin: 'Леся Польова' };

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const roles = Object.keys(NAMES);
    const f = await createEventCardFixture(roles, { offDuty: ['manager', 'admin'], texts: TEXTS });
    const { db } = f;
    const people = Object.fromEntries(f.actors.map(actor => [actor.role, actor]));
    for (const actor of f.actors) {
        await db.query('UPDATE users SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.id]);
        await db.query('UPDATE staff SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.staffId]);
        await db.query('UPDATE employee_profiles SET full_name = $1 WHERE user_id = $2', [NAMES[actor.role], actor.id]);
    }
    await db.query("INSERT INTO users (username, name, role, password_hash) VALUES ('openclaw', 'Помічник CRM', 'admin', 'x') ON CONFLICT (username) DO UPDATE SET name = EXCLUDED.name");
    await db.query("UPDATE chat_channels SET name = '#Загальний' WHERE id = $1", [f.general.id]);
    const extra = { bookingPackage: { menuPositions: [
        { id: 'm1', title: 'Піца «Маргарита»', quantity: 3, servingTime: '15:00' }, { id: 'm2', title: 'Лимонад', quantity: 12, servingTime: '15:00' }] } };
    const booking = await f.addBooking({ date: f.today, time: '23:00', room: 'Зал 1', line: String(people.animator.staffId), extra });
    const eventChat = await f.addEventChat(booking, [f.root, people.manager, people.admin]);
    await db.query("UPDATE chat_channels SET name = 'Свято Соломії' WHERE id = $1", [eventChat]);

    const browser = await requirePlaywright().chromium.launch({ headless: true });
    const errors = [];
    const pages = [];
    const open = async (actor, route, size, { dark = false, wait } = {}) => {
        const context = await browser.newContext({ locale: 'uk-UA', timezoneId: 'Europe/Kyiv', viewport: size.viewport, hasTouch: size.mobile, isMobile: size.mobile, serviceWorkers: 'block', deviceScaleFactor: 2 });
        await context.addInitScript(({ token, user, dark: isDark }) => {
            localStorage.setItem('pzp_token', token);
            localStorage.setItem('pzp_access_token', token);
            localStorage.setItem('pzp_current_user', JSON.stringify(user));
            localStorage.setItem('pzp_crm_business_context', 'event_genix');
            localStorage.setItem('pzp_crm_business_context_user', String(user.id));
            localStorage.setItem('pzp_dark_mode', String(isDark));
        }, { token: actor.token, user: actor.user, dark });
        const page = await context.newPage();
        pages.push([actor.role, page]);
        page.setDefaultTimeout(15000);
        page.on('pageerror', error => errors.push(`${actor.role} ${route}: ${error.message}`));
        await page.goto(f.origin + route, { waitUntil: 'domcontentloaded' });
        if (route.startsWith('/chat')) {
            await page.waitForSelector('#chatInput:not([disabled])');
            await declineNotifications(page);
        }
        if (wait) await page.waitForSelector(wait);
        return page;
    };
    const chat = (actor, channelId, size, options) => open(actor, '/chat.html?channelId=' + channelId, size, options);
    const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT, name + '.png') });
    const fits = async (page, name) => {
        const wide = await page.evaluate(() => {
            const width = document.documentElement.clientWidth;
            return Array.from(document.querySelectorAll('.chat-event-strip, .chat-event-card, .chat-event-card *, .chat-event-sheet[open], .chat-event-sheet[open] *'))
                .filter(el => { const box = el.getBoundingClientRect(); return box.width && !el.closest('.chat-event-sr') && (box.right > width + 1 || box.left < -1); }).map(el => el.className || el.tagName);
        });
        assert.deepEqual(wide, [], name + ': nothing leaves the screen');
        const small = await page.locator('.chat-event-strip:visible, .chat-event-btn:visible, .chat-event-close:visible').evaluateAll(list => list
            .filter(el => el.tagName !== 'DIV' && el.getBoundingClientRect().height < 44).map(el => el.textContent));
        assert.deepEqual(small, [], name + ': fingers can hit every button');
    };
    const pass = text => console.log('PASS ' + text);

    try {
        if (process.env.CHAT_CARDS_ONLY !== 'write') {
        // ---- Switches ----
        const settings = await chat(f.root, f.general.id, PHONE);
        const openSettings = async page => {
            if (!await page.locator('#chatInfoBtn').isVisible()) await page.locator('#chatMoreBtn').click();
            await page.locator('#chatInfoBtn').click();
            await page.waitForSelector('#chatInfoPanelBody .chat-info-member');
        };
        await openSettings(settings);
        const toggles = settings.locator('.chat-event-rule');
        await toggles.nth(8).waitFor();
        assert.deepEqual(await toggles.locator('input').evaluateAll(list => list.map(input => input.checked)), [false, false, false, false, false, false, false, false, false], 'everything is off');
        // The quiet change card names the switch that reminds of it, and says when that one is off.
        const quietNote = settings.locator('[data-rule-note]');
        assert.match(await quietNote.innerText(), /^Приходить без звуку\. Вмикайте разом із перемикачем нижче: .*Зараз він вимкнений/);
        await quietNote.scrollIntoViewIfNeeded();
        await shot(settings, '01-switches-off-390');
        for (let i = 0; i < 3; i += 1) {
            await toggles.nth(i).locator('.chat-mute-toggle').click();
            await until(async () => (await f.api(f.root, 'GET', '/api/chat-cards/rules')).data.rules[i].active, 'rule ' + i);
        }
        await until(async () => !/вимкнений/.test(await quietNote.innerText()), 'the note follows the switch');
        assert.match(await quietNote.innerText(), /Вмикайте разом/);
        await shot(settings, '01-switches-390');
        const plain = await chat(people.waiter, f.general.id, PHONE);
        await openSettings(plain);
        assert.equal(await plain.locator('.chat-event-rule').count(), 0, 'a waiter has no switches');
        await plain.context().close();
        await settings.context().close();
        pass('the switches are off, belong to the settings right and turn on');

        // ---- Header and sheet ----
        const manager = await chat(people.manager, eventChat, DESKTOP, { wait: '.chat-event-strip' });
        const strip = manager.locator('.chat-event-strip');
        assert.match(await strip.innerText(), /23:00–01:00 · Зал 1[\s\S]*Піратська вечірка · Мирко Веселий/);
        await strip.click();
        const sheet = manager.locator('.chat-event-sheet[open]');
        await sheet.getByText(TEXTS.phone).waitFor();
        await shot(manager, '02-sheet-desktop');
        await fits(manager, 'sheet desktop');
        assert.match(await sheet.locator('.is-link').getAttribute('href'), new RegExp('booking=' + booking));
        await manager.keyboard.press('Escape');
        await sheet.waitFor({ state: 'detached' });
        assert.equal(await strip.evaluate(el => el === document.activeElement), true, 'focus comes back');
        const phone = await chat(people.admin, eventChat, PHONE, { wait: '.chat-event-strip' });
        await phone.locator('.chat-event-strip').tap();
        await phone.locator('.chat-event-sheet[open]').getByText(TEXTS.phone).waitFor();
        await shot(phone, '03-sheet-390');
        await fits(phone, 'sheet 390');
        await phone.goBack();
        await phone.locator('.chat-event-sheet[open]').waitFor({ state: 'detached' });
        assert.match(phone.url(), /chat/, 'Back closes the sheet, not the chat');
        pass('the header opens the sheet; Escape and Back close only the sheet');

        // ---- A change arrives live ----
        const waiter = await chat(people.waiter, f.general.id, PHONE);
        const cleaning = await chat(people.cleaning, f.general.id, SMALL, { dark: true });
        const guard = await chat(people.security, f.general.id, PHONE);
        assert.equal(await waiter.locator('.chat-event-strip').count(), 0, 'no header outside an event chat');
        await f.change(booking, { time: '23:30', room: 'Велика зала з дуже довгою назвою', price: 13000 });
        const card = waiter.locator('.chat-event-card').last();
        await card.getByRole('button', { name: 'Бачив' }).waitFor({ timeout: 20000 });
        assert.match(await card.innerText(), /Свято змінилось[\s\S]*Велика зала[\s\S]*Зал 1[\s\S]*13 000 ₴[\s\S]*12 500 ₴/);
        const clean = cleaning.locator('.chat-event-card').last();
        await clean.getByRole('button', { name: 'Бачив' }).waitFor();
        assert.doesNotMatch(await clean.innerText(), /₴|Піратська/);
        assert.doesNotMatch(await cleaning.content(), /13 000|Соломія|\+38000/);
        await cleaning.locator('#chatScrollBottom').click({ timeout: 800 }).catch(() => {});
        await shot(cleaning, '04-card-cleaning-320-dark');
        await fits(cleaning, 'card 320');
        assert.equal(await guard.locator('.chat-event-card').count(), 0, 'security gets nothing');
        const own = manager.locator('.chat-event-card').last();
        await own.getByText(/Бачили 0 з 4/).waitFor();
        await manager.waitForFunction(() => document.querySelector('.chat-event-strip').innerText.includes('23:30'));
        await manager.waitForFunction(() => { const feed = document.getElementById('chatMessages'); return feed.scrollHeight - feed.scrollTop - feed.clientHeight < 8; });
        await shot(manager, '05-card-manager-desktop');
        await fits(manager, 'card desktop');
        pass('the change reaches open pages, each with its own fields');

        // ---- «Бачив» on a weak network, twice, and on two pages ----
        await shot(waiter, '06-card-waiter-390');
        await fits(waiter, 'card 390');
        const second = await chat(people.waiter, f.general.id, TABLET, { dark: true, wait: '.chat-event-card [data-event-action="seen"]' });
        await shot(second, '07-card-waiter-820-dark');
        await fits(second, 'card 820');
        await waiter.context().setOffline(true);
        await card.getByRole('button', { name: 'Бачив' }).tap();
        await card.getByRole('alert').waitFor({ timeout: 25000 });
        await shot(waiter, '08-seen-offline-390');
        await waiter.context().setOffline(false);
        let sent = 0;
        await waiter.route('**/api/chat-cards/*/seen', async route => { sent += 1; await new Promise(done => setTimeout(done, 400)); await route.continue(); });
        await card.locator('[data-event-action="seen"]:not([disabled])').evaluate(button => { button.click(); button.click(); button.click(); });
        await card.getByText(/Переглянуто о \d\d:\d\d/).waitFor();
        assert.equal(sent, 1, 'one press is one request');
        await shot(waiter, '09-seen-390');
        await second.locator('.chat-event-card').last().getByText(/Переглянуто/).waitFor();
        await own.getByText(/Бачили 1 з 4/).waitFor();
        assert.match(await own.locator('.chat-event-people').innerText(), /Тимко Лісовий\s*переглянуто о/);
        await second.context().close();
        pass('«Бачив» survives a lost network, a triple press and shows on every page');

        // The first load of a card fails: the message stays readable and the card comes by itself.
        const cook = await chat(people.cook, f.general.id, PHONE);
        let refuse = true;
        await cook.route('**/api/chat-cards?ids=*', route => (refuse ? route.abort() : route.continue()));
        await cook.reload({ waitUntil: 'domcontentloaded' });
        await cook.getByText('Зміна у святі').last().waitFor();
        refuse = false;
        await cook.locator('.chat-event-card [data-event-action="about"]').first().waitFor({ timeout: 20000 });
        pass('a card that did not load appears without a reload');

        // ---- Kitchen ----
        const queue = await open(people.cook, '/kitchen-queue', PHONE, { wait: '.queue-ready button' });
        await shot(queue, '10-kitchen-390');
        await queue.getByRole('button', { name: /^Готово: видача 15:00/ }).tap();
        await queue.getByText(/✓ Готово о/).waitFor();
        await shot(queue, '11-kitchen-ready-390');
        const ready = waiter.locator('.chat-event-card', { hasText: 'Кухня готова' });
        await ready.waitFor({ timeout: 20000 });
        await shot(waiter, '12-kitchen-card-390');
        await fits(waiter, 'kitchen card');
        // The same state in the sheet: the cook takes it back there.
        await cook.locator('.chat-event-card [data-event-action="about"]').last().tap();
        await cook.locator('.chat-event-sheet[open]').getByRole('button', { name: 'Ще не готово' }).tap();
        await cook.locator('.chat-event-sheet[open]').getByRole('button', { name: 'Готово', exact: true }).waitFor();
        await shot(cook, '13-sheet-cook-390');
        assert.doesNotMatch(await cook.locator('.chat-event-sheet').innerText(), /₴|Піратська|\+380/);
        await waiter.getByText('Кухня ще не готова').waitFor();
        pass('«Готово» is one state in the queue, the sheet and the card');
        await cook.locator('.chat-event-sheet[open]').getByRole('button', { name: 'Готово', exact: true }).tap();
        await waiter.getByText('Кухня натиснула «Готово» ще раз. Новіша картка нижче.').waitFor({ timeout: 20000 });
        await ready.waitFor();
        assert.equal(await ready.count(), 1, 'one card says ready, the older one points to it');
        await ready.scrollIntoViewIfNeeded();
        await shot(waiter, '13b-kitchen-again-390');
        await fits(waiter, 'kitchen card again');
        pass('«Готово» pressed again after it was taken back brings a new card');

        // ---- A cancelled event says only that ----
        await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [booking]);
        await manager.reload({ waitUntil: 'domcontentloaded' });
        await manager.locator('.chat-event-strip.is-cancelled').waitFor();
        await manager.locator('.chat-event-card', { hasText: 'Свято скасовано' }).first().waitFor();
        assert.doesNotMatch(await manager.locator('#chatMessages').innerText(), /₴|Піратська|Велика/);
        await shot(manager, '14-cancelled-desktop');
        pass('a cancelled event leaves no data on the screen');

        }
        // ---- «Написати» ----
        await db.query('UPDATE employee_profiles SET is_active = false WHERE user_id = $1', [people.security.id]);
        const { rows: [task] } = await db.query(
            `INSERT INTO tasks (title, status, workflow_state, owner_user_id, assigned_to, visibility, date, business_context, created_by)
             VALUES ('Підготувати зал', 'todo', 'todo', $1, $2, 'team', $3, 'event_genix', 'browser_fixture') RETURNING id`, [people.waiter.id, people.waiter.username, f.today]);
        const schedule = `/staff?scheduleDate=${f.today}&scheduleStaff=${people.waiter.staffId}`;
        const places = [
            ['staff', schedule, DESKTOP], ['staff-phone', schedule, PHONE], ['dashboard', '/dashboard', DESKTOP], ['dashboard-phone', '/dashboard', PHONE],
            ['tasks', '/tasks?view=team', DESKTOP], ['task-phone', '/profile?tab=myday&open=' + task.id, PHONE]
        ];
        for (const [name, route, size] of places) {
            // The dashboard shows five people of a department, so any of them will do there.
            const dashboard = route === '/dashboard';
            const page = await open(dashboard ? people.manager : f.root, route, size);
            if (dashboard) await page.getByText('Центр прийняття рішень').waitFor({ timeout: 6000 }).then(() => page.keyboard.press('Escape')).catch(() => {});
            if (dashboard && size === PHONE) await page.locator('#dashboardRoleTierToggle').click();
            const button = page.locator(dashboard ? '.dw [data-chat-write-to]:visible' : `[data-chat-write-to="${people.waiter.id}"]:visible`).first();
            const label = await button.waitFor().then(() => button.getAttribute('aria-label'));
            await button.scrollIntoViewIfNeeded();
            await shot(page, '15-write-' + name);
            if (name === 'staff') assert.ok(await page.locator('.staff-card-badge[title*="CRM"]:visible').count(), 'no login: the badge explains it');
            await button.click();
            await page.waitForURL(/chat(\.html)?\?.*channelId=\d+/);
            await page.waitForSelector('#chatInput:not([disabled])');
            assert.match(await page.locator('#chatHeaderName').innerText(), new RegExp(label.split(' ').slice(1).join('|')), name);
            await page.context().close();
        }
        pass('«Написати» opens the personal chat from the schedule, a task and the dashboard');
        assert.deepEqual(errors, [], 'no errors on the pages');
    } catch (error) {
        for (const [index, [role, page]] of pages.entries()) if (!page.isClosed()) await shot(page, `FAIL-${index}-${role}`).catch(() => {});
        throw error;
    } finally {
        await browser.close();
        await db.end();
        await require('../../db').pool.end().catch(() => {});
    }
}

if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
