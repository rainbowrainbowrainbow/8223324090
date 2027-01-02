'use strict';

// Real app, disposable database, real clicks: «У чат» on a customer, a product and a booking, the live cards for
// different people, a booking number in a text, and «Прибрано». Every person and record is invented.
// Run: npm run test:browser:chat-cards (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEventCardFixture, until } = require('../helpers/chat-event-cards-fixture');
const { declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.CHAT_CARDS_SHOT_DIR || path.resolve(__dirname, '../../output/chat-record-cards');
const PHONE = { viewport: { width: 390, height: 844 }, mobile: true };
const DESKTOP = { viewport: { width: 1280, height: 800 }, mobile: false };
const TEXTS = { program: 'Піратська вечірка', child: 'Соломія', customer: 'Вигадана Клієнтка', phone: '+380000000777' };
const NAMES = { manager: 'Орися Зоряна', waiter: 'Тимко Лісовий', cleaning: 'Роман Чистий', security: 'Остап Вартовий' };

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createEventCardFixture(Object.keys(NAMES), { offDuty: ['manager'], texts: TEXTS });
    const { db } = f;
    const { checkCleaningCards } = require('../../services/chatCards/cleaning');
    const { ensureBookingCleaningTask } = require('../../services/bookingCleaningTask');
    const { createTask } = require('../../services/taskEngine');
    const people = Object.fromEntries(f.actors.map(actor => [actor.role, actor]));
    for (const actor of f.actors) {
        await db.query('UPDATE users SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.id]);
        await db.query('UPDATE staff SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.staffId]);
        await db.query('UPDATE employee_profiles SET full_name = $1 WHERE user_id = $2', [NAMES[actor.role], actor.id]);
    }
    await db.query("UPDATE businesses SET modules = modules || '[\"customers\", \"programs\"]'::jsonb WHERE context_key = 'event_genix'");
    await db.query("UPDATE chat_channels SET name = '#Загальний' WHERE id = $1", [f.general.id]);
    const customerId = (await db.query('SELECT id FROM customers WHERE name = $1', [TEXTS.customer])).rows[0].id;
    const productId = 'synthetic-' + f.suffix;
    await db.query(`INSERT INTO products (id, business_context, code, timeline_code, label, name, category, duration, price, is_active)
        VALUES ($1, 'event_genix', 'SYN', 'SYN', 'SYN', 'Квест «Острів вигадок»', 'quest', 60, 3450, true)`, [productId]);
    const booking = await f.addBooking({ date: f.today, time: '21:30', room: 'Зал 1' });

    const browser = await requirePlaywright().chromium.launch({ headless: true });
    const errors = [];
    const pages = [];
    const open = async (actor, route, size, { dark = false } = {}) => {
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
        if (process.env.CHAT_CARDS_DEBUG) { page.on('console', m => m.type() === 'error' && console.log('CONSOLE ' + route + ' ' + m.text().slice(0, 200))); page.on('response', r => r.status() >= 400 && console.log('HTTP ' + r.status() + ' ' + r.url())); }
        page.on('pageerror', error => errors.push(`${actor.role} ${route}: ${error.message}`));
        await page.goto(f.origin + route, { waitUntil: 'domcontentloaded' });
        if (route.startsWith('/chat')) {
            await page.waitForSelector('#chatInput:not([disabled])');
            await declineNotifications(page);
        }
        return page;
    };
    const chat = (actor, size, options) => open(actor, '/chat.html?channelId=' + f.general.id, size, options);
    const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT, name + '.png') });
    const fits = async (page, name) => {
        // The menu «Ще» of the booking keeps the height of its own rows.
        const bad = await page.evaluate(() => {
            const width = document.documentElement.clientWidth;
            const shown = el => { const box = el.getBoundingClientRect(); return box.width && box.height ? box : null; };
            const all = Array.from(document.querySelectorAll('[data-record-card], [data-record-card] *, .chat-share-dialog[open], .chat-share-dialog[open] *, [data-chat-share]'));
            return all.filter(el => { const box = shown(el); return box && (box.right > width + 1 || box.left < -1); }).map(el => 'wide: ' + (el.className || el.tagName))
                .concat(all.filter(el => /^(A|BUTTON)$/.test(el.tagName) && el.matches('.chat-event-btn, .chat-share-target, .chat-share-close, .chat-share-link, [data-chat-share]:not(.booking-detail-secondary-action)') && shown(el) && shown(el).height < (width < 700 ? 43.5 : 32)).map(el => 'small: ' + el.textContent.trim() + ' ' + shown(el).height));
        });
        assert.deepEqual(bad, [], name);
    };
    const press = (locator, size) => (size.mobile ? locator.tap() : locator.click());
    /** From the button on a page to the sent card. */
    const share = async (page, size, name) => {
        const button = page.locator('[data-chat-share]:visible').first();
        await button.waitFor();
        await button.scrollIntoViewIfNeeded();
        await shot(page, name + '-button');
        await fits(page, name + ' button');
        await press(button, size);
        const dialog = page.locator('.chat-share-dialog[open]');
        await dialog.locator('.chat-share-target').first().waitFor();
        await dialog.locator('input').fill('загал');
        assert.equal(await dialog.locator('.chat-share-target').count(), 1, 'the search narrows the list');
        await shot(page, name + '-dialog');
        await fits(page, name + ' dialog');
        await press(dialog.locator('.chat-share-target'), size);
        await dialog.getByText('Картку надіслано: #Загальний').waitFor();
        await shot(page, name + '-sent');
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' }).catch(() => dialog.waitFor({ state: 'hidden' }));
        assert.equal(await button.evaluate(el => el === document.activeElement), true, 'focus comes back to the button');
        if (name.includes('details')) assert.equal(await page.locator('#bookingDetails').isVisible(), true, 'the booking stays open under the window');
        if (name.includes('customer')) assert.equal(await page.locator('#customerDetailModal').isVisible(), true, 'the customer stays open under the window');
    };
    const pass = text => console.log('PASS ' + text);

    try {
        const manager = await chat(people.manager, DESKTOP);
        const waiter = await chat(people.waiter, PHONE);
        const guard = await chat(people.security, PHONE, { dark: true });
        const last = page => page.locator('[data-record-card]').last();

        // ---- «У чат» on three pages, on a phone and on a computer ----
        const summary = `/booking-summary.html?id=${booking}&businessContext=event_genix`;
        const places = [
            ['customer', '/customers?open=' + customerId, /Вигадана Клієнтка/, 'Картка клієнта'],
            ['product', '/programs?open=' + productId, /Острів вигадок[\s\S]*3\s?450/, 'Картка товару'],
            ['booking', summary, /21:30–23:30[\s\S]*Зал 1/, 'Картка бронювання'],
            ['booking-details', `/?date=${f.today}&open=booking-details&booking=${booking}`, /21:30–23:30[\s\S]*Зал 1/, 'Картка бронювання']
        ];
        for (const [name, route, expected] of places) {
            for (const [label, size] of [['390', PHONE], ['1280', DESKTOP]]) {
                const page = await open(people.manager, route, size, { dark: label === '1280' && name === 'product' });
                if (name === 'booking-details') await press(page.locator('.booking-detail-more-actions > summary'), size);
                const before = await manager.locator('[data-record-card]').count();
                await share(page, size, `20-${name}-${label}`);
                await manager.waitForFunction(count => document.querySelectorAll('[data-record-card]').length > count, before);
                await last(manager).getByText(name.startsWith('booking') ? 'Зал 1' : name === 'customer' ? TEXTS.customer : /Острів/).first().waitFor();
                assert.match(await last(manager).innerText(), expected);
                await page.context().close();
            }
            await shot(manager, `21-card-${name}-manager-1280`);
            await fits(manager, name + ' card');
            await last(waiter).locator('.chat-event-head').waitFor();
            await shot(waiter, `22-card-${name}-waiter-390`);
            await fits(waiter, name + ' card on a phone');
            await last(guard).locator('.chat-event-head').waitFor();
            await shot(guard, `23-card-${name}-security-390-dark`);
            pass('«У чат» on ' + name + ' at 390 and 1280');
        }
        assert.match(await last(manager).innerText(), /Вигадана Клієнтка/, 'the manager sees the contacts');
        assert.match(await last(waiter).innerText(), /Піратська вечірка/);
        assert.doesNotMatch(await waiter.content(), /Вигадана Клієнтка|\+?380000000777/, 'a waiter has no contacts anywhere on the page');
        assert.match(await last(guard).innerText(), /Цей запис вам недоступний/);
        assert.doesNotMatch(await guard.content(), /Соломія|Піратська|Вигадана Клієнтка|\+?380000000777/, 'security has no data anywhere on the page');
        pass('each person has only their own fields on the page');

        // ---- A tap opens the record ----
        await press(last(waiter).getByRole('button', { name: 'Про свято' }), PHONE);
        await waiter.locator('.chat-event-sheet[open]').getByText('Піратська вечірка').first().waitFor();
        await shot(waiter, '24-sheet-waiter-390');
        await waiter.goBack();
        await waiter.locator('.chat-event-sheet[open]').waitFor({ state: 'detached' });
        const product = manager.locator('[data-record-card]', { hasText: 'Острів' }).last();
        assert.equal(await product.locator('a').getAttribute('href'), '/programs?open=' + productId);
        const customer = manager.locator('[data-record-card]', { hasText: 'Клієнт' }).first();
        assert.equal(await customer.locator('a.chat-event-btn').getAttribute('href'), '/customers?open=' + customerId);

        // ---- The record changes: the same card, no new message ----
        const count = await manager.locator('.chat-message').count();
        await db.query("UPDATE timeline_resources SET name = 'Велика зала з дуже довгою назвою' WHERE business_context = 'event_genix' AND resource_id = 'room-marvel'");
        const detail = (await f.api(people.manager, 'GET', '/api/bookings/detail/' + booking)).data;
        const saved = await f.api(people.manager, 'PUT', '/api/bookings/' + booking, { ...(detail.booking || detail), roomResourceId: 'room-marvel', room_resource_id: 'room-marvel', room: 'Велика зала з дуже довгою назвою', kidsCount: 17 });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        await last(manager).getByText('Велика зала з дуже довгою назвою').waitFor({ timeout: 20000 });
        await last(waiter).getByText('Велика зала з дуже довгою назвою').waitFor({ timeout: 20000 });
        assert.equal(await manager.locator('.chat-message').count(), count, 'no new message');
        await shot(waiter, '25-card-changed-waiter-390');
        await fits(waiter, 'a long room');
        pass('a change repaints the card on open pages');

        // ---- A number in a text ----
        const number = 'BK-2031-0777';
        await db.query("UPDATE bookings SET id = $1 WHERE id = $2", [number, await f.addBooking({ date: f.today, time: '19:00', room: 'Зал 3' })]);
        await manager.locator('#chatInput').fill('Гляньте ' + number);
        await manager.keyboard.press('Enter');
        const typed = waiter.locator('.chat-message', { hasText: 'Гляньте ' + number }).last();
        await typed.locator('[data-record-card] .chat-event-head').waitFor();
        assert.match(await typed.innerText(), /Гляньте[\s\S]*Зал 3/);
        await shot(waiter, '26-number-in-text-390');
        pass('a number in a text gets the shared card and keeps the text');

        // ---- A deleted message takes its card away from every open page ----
        const removed = await manager.locator('.chat-message:has([data-record-card])').nth(4).getAttribute('data-message-id');
        assert.equal((await f.api(people.manager, 'DELETE', '/api/chat/messages/' + removed)).status, 200);
        await waiter.locator(`.chat-message.is-deleted[data-message-id="${removed}"]`).waitFor();
        assert.equal(await waiter.locator(`[data-record-card="${removed}"]`).count(), 0, 'the card is gone');
        assert.match(await waiter.locator(`.chat-message[data-message-id="${removed}"] .chat-bubble-content`).innerText(), /видалено/i);
        pass('a deleted message leaves no card');

        // ---- «Прибрано» ----
        await db.query("UPDATE staff_schedule SET shift_start = '00:00', shift_end = '23:59', profession_key = 'cleaner' WHERE date = $1 AND staff_id = $2", [f.today, people.cleaning.staffId]);
        await f.rule('chat_card_cleaning', true);
        const ended = await f.addBooking({ date: f.today, time: '00:00', room: 'Зал 2' });
        const outcome = await ensureBookingCleaningTask(require('../../db').pool, { bookingId: ended, businessContext: 'event_genix', now: Date.now() + 26 * 3_600_000,
            fields: { title: 'Прибирання: Зал 2', category: 'maintenance', created_by: 'rule_engine' } }, createTask);
        assert.equal(outcome.disposition, 'created');
        await checkCleaningCards(require('../../db').pool);
        const cleaner = await chat(people.cleaning, PHONE);
        const desk = await chat(people.cleaning, DESKTOP, { dark: true });
        await last(cleaner).getByRole('button', { name: 'Прибрано' }).waitFor();
        assert.match(await last(cleaner).innerText(), /Прибрати: Зал 2/);
        await shot(cleaner, '27-cleaning-390');
        await fits(cleaner, 'cleaning');
        await shot(desk, '28-cleaning-1280-dark');
        assert.equal(await waiter.getByText('Прибрати: Зал 2').count(), 0, 'others get nothing');
        await cleaner.context().setOffline(true);
        await press(last(cleaner).getByRole('button', { name: 'Прибрано' }), PHONE);
        await last(cleaner).getByRole('alert').waitFor({ timeout: 25000 });
        await shot(cleaner, '29-cleaning-offline-390');
        await cleaner.context().setOffline(false);
        await last(cleaner).locator('button:not([disabled])').evaluate(button => { button.click(); button.click(); });
        await last(cleaner).getByText(/Зал 2 · .*Роман Чистий/).waitFor();
        await last(desk).getByText(/Зал 2 · .*Роман Чистий/).waitFor();
        await shot(cleaner, '30-cleaned-390');
        await until(async () => {
            const { rows } = await db.query('SELECT status FROM tasks WHERE source_id = $1', [ended]);
            return rows.length === 1 && rows[0].status === 'done';
        }, 'the one task is closed');
        pass('«Прибрано» survives a lost network, closes the one task and shows on every page');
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
