'use strict';

// Real app, disposable database, real clicks: «В бронювання» in the chat, the note in the card of a customer and what a person
// without contacts sees. Every person and record is invented.
// Run: npm run test:browser:booking-chat-notes (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEventCardFixture } = require('../helpers/chat-event-cards-fixture');
const { declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.BOOKING_NOTES_SHOT_DIR || path.resolve(__dirname, '../../output/booking-chat-notes');
const PHONE = { name: '390', viewport: { width: 390, height: 844 }, mobile: true };
const DESKTOP = { name: '1280', viewport: { width: 1280, height: 800 }, mobile: false };
const TEXTS = { program: 'Піратська вечірка', child: 'Соломія', customer: 'Вигадана Клієнтка', phone: '+380000000777' };
const NAMES = { manager: 'Орися Зоряна', animator: 'Тимко Лісовий' };
const BLOCK = '.booking-chat-notes:visible';

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createEventCardFixture(Object.keys(NAMES), { texts: TEXTS });
    const { db, origin, headers } = f;
    const people = Object.fromEntries(f.actors.map(actor => [actor.role, actor]));
    for (const actor of f.actors) {
        await db.query('UPDATE users SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.id]);
        await db.query('UPDATE staff SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.staffId]);
    }
    await db.query("UPDATE businesses SET modules = modules || '[\"customers\"]'::jsonb WHERE context_key = 'event_genix'");
    await db.query("UPDATE chat_channels SET name = '#Загальний' WHERE id = $1", [f.general.id]);
    const customerId = (await db.query('SELECT id FROM customers WHERE name = $1', [TEXTS.customer])).rows[0].id;
    const booking = await f.addBooking({ date: f.today, time: '16:00', room: 'Зал 1', line: String(people.animator.staffId), extra: {} });
    const other = await f.addBooking({ date: f.today, time: '18:00', room: 'Зал 2', program: 'Космічна пригода', extra: {} });
    const eventChat = await f.addEventChat(booking, f.actors);
    await db.query("UPDATE chat_channels SET name = 'Свято Соломії' WHERE id = $1", [eventChat]);

    const browser = await requirePlaywright().chromium.launch({ headless: true });
    const errors = [];
    const pages = [];
    const open = async (actor, route, size, { dark = false, block = '' } = {}) => {
        const context = await browser.newContext({ locale: 'uk-UA', timezoneId: 'Europe/Kyiv', viewport: size.viewport, hasTouch: size.mobile, isMobile: size.mobile, serviceWorkers: 'block', deviceScaleFactor: 2 });
        await context.addInitScript(({ token, user, isDark }) => {
            localStorage.setItem('pzp_token', token);
            localStorage.setItem('pzp_access_token', token);
            localStorage.setItem('pzp_current_user', JSON.stringify(user));
            localStorage.setItem('pzp_crm_business_context', 'event_genix');
            localStorage.setItem('pzp_crm_business_context_user', String(user.id));
            localStorage.setItem('pzp_dark_mode', String(isDark));
        }, { token: actor.token, user: actor.user, isDark: dark });
        const page = await context.newPage();
        if (block) await page.route(block, request => request.abort());
        pages.push([actor.role, page]);
        page.setDefaultTimeout(15000);
        page.on('pageerror', error => errors.push(`${actor.role} ${route}: ${error.message}`));
        await page.goto(origin + route, { waitUntil: 'domcontentloaded' });
        if (route.startsWith('/chat')) {
            await page.waitForSelector('#chatInput:not([disabled])');
            await declineNotifications(page);
        }
        return page;
    };
    const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT, name + '.png') });
    const press = (locator, size) => (size.mobile ? locator.tap() : locator.click());
    const fits = async (page, name) => {
        const bad = await page.evaluate(() => {
            const width = document.documentElement.clientWidth;
            const all = Array.from(document.querySelectorAll('.booking-chat-notes, .booking-chat-notes *, .chat-to-booking[open], .chat-to-booking[open] *'))
                .map(el => [el, el.getBoundingClientRect()]).filter(([, box]) => box.width && box.height);
            return all.filter(([, box]) => box.right > width + 1 || box.left < -1).map(([el]) => 'wide: ' + (el.className || el.tagName))
                .concat(all.filter(([el, box]) => /^(A|BUTTON|INPUT)$/.test(el.tagName) && box.height < 43.5).map(([el, box]) => 'small: ' + el.textContent.trim() + ' ' + box.height));
        });
        assert.deepEqual(bad, [], name);
    };
    const menu = async (page, size, message) => {
        await message.scrollIntoViewIfNeeded();
        if (size.mobile) {
            // A long press, as a finger does it.
            await message.locator('.chat-bubble').dispatchEvent('contextmenu', { clientX: 120, clientY: 300 });
        } else await message.locator('.chat-bubble').click({ button: 'right' });
        await page.locator('#chatContextMenu').waitFor();
    };
    const send = async (page, text) => {
        await page.locator('#chatInput').fill(text);
        await page.keyboard.press('Enter');
        const message = page.locator('.chat-message:not(.pending)', { hasText: text }).last();
        await page.waitForFunction(wanted => Array.from(document.querySelectorAll('.chat-message')).some(el => el.textContent.includes(wanted) && Number(el.dataset.messageId) > 0), text);
        return message;
    };
    const picture = async (red, green, blue) => {
        const page = await browser.newPage({ viewport: { width: 480, height: 480 } });
        await page.setContent(`<body style="margin:0;display:grid;place-items:center;height:100vh;background:rgb(${red},${green},${blue});font:700 64px sans-serif;color:#fff">Торт</body>`);
        const bytes = await page.screenshot();
        await page.close();
        return bytes;
    };
    const upload = async (actor, channelId, caption, bytes) => {
        const form = new FormData();
        form.append('file', new Blob([bytes], { type: 'image/png' }), 'cake.png');
        form.append('caption', caption);
        const response = await fetch(`${origin}/api/chat/channels/${channelId}/upload`, { method: 'POST', headers: headers(actor), body: form });
        assert.ok(response.ok);
        return (await response.json()).id;
    };
    const pass = text => console.log('PASS ' + text);

    try {
        // ---- A text from the chat of the event, on a phone ----
        const phone = await open(people.manager, '/chat.html?channelId=' + eventChat, PHONE);
        await menu(phone, PHONE, await send(phone, 'Свічку «6» привезе бабуся, до 15:30'));
        await shot(phone, '01-menu-390');
        await press(phone.locator('#chatContextMenu').getByRole('button', { name: 'В бронювання' }), PHONE);
        const dialog = phone.locator('.chat-to-booking[open]');
        await dialog.getByText('Свято цього чату').waitFor();
        assert.match(await dialog.locator('.chat-to-booking-target').first().innerText(), /16:00[\s\S]*Піратська вечірка/);
        await shot(phone, '02-choose-390');
        await fits(phone, 'the window on a phone');
        await phone.context().setOffline(true);
        await press(dialog.locator('.chat-to-booking-target').first(), PHONE);
        await dialog.getByText('Не додано').waitFor({ timeout: 30000 });
        await phone.context().setOffline(false);
        await press(dialog.locator('.chat-to-booking-target').first(), PHONE);
        await dialog.getByText('Додано в бронювання').waitFor();
        await shot(phone, '03-added-390');
        await fits(phone, 'the answer on a phone');
        await phone.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        assert.equal(await phone.locator('#chatInput').isVisible(), true, 'the chat stays open under the window');
        pass('a text from the chat of the event, also after a lost connection');

        // ---- A photo from the general chat, on a computer, found by the search ----
        await upload(people.manager, f.general.id, 'Ось такий торт', await picture(190, 60, 120));
        const desk = await open(people.manager, '/chat.html?channelId=' + f.general.id, DESKTOP, { dark: true });
        await menu(desk, DESKTOP, desk.locator('.chat-message.media-image').last());
        await desk.locator('#chatContextMenu').getByRole('button', { name: 'В бронювання' }).click();
        const window = desk.locator('.chat-to-booking[open]');
        await window.locator('.chat-to-booking-target').nth(1).waitFor();
        await window.locator('input').fill('піратська');
        await desk.waitForFunction(() => document.querySelectorAll('.chat-to-booking-target').length === 1);
        await shot(desk, '04-search-1280-dark');
        await fits(desk, 'the window on a computer');
        await window.locator('.chat-to-booking-target').click();
        await window.getByText('Додано в бронювання').waitFor();
        assert.match(await window.locator('a').getAttribute('href'), new RegExp('booking=' + booking));
        await desk.keyboard.press('Escape');
        await menu(desk, DESKTOP, desk.locator('.chat-message.media-image').last());
        await desk.locator('#chatContextMenu').getByRole('button', { name: 'В бронювання' }).click();
        await window.locator('.chat-to-booking-target', { hasText: 'Піратська' }).click();
        await window.getByText('Це вже є в бронюванні').waitFor();
        pass('a photo found by the search is added once');

        // ---- The card of the customer ----
        for (const size of [PHONE, DESKTOP]) {
            const page = await open(people.manager, '/customers?open=' + customerId, size, { dark: size === PHONE });
            const box = page.locator(BLOCK);
            await box.getByText('Свічку «6»').waitFor();
            await box.scrollIntoViewIfNeeded();
            await box.locator('[data-note-photo][data-state="ready"]').waitFor();
            assert.match(await box.innerText(), /16:00 · Піратська вечірка[\s\S]*Орися Зоряна/);
            await shot(page, '05-customer-' + size.name);
            await fits(page, 'customer ' + size.name);
            await press(box.locator('[data-note-photo]'), size);
            await page.locator('.booking-chat-notes-viewer[open] img').waitFor();
            await page.keyboard.press('Escape');
            await page.locator('.booking-chat-notes-viewer[open]').waitFor({ state: 'detached' });
            assert.equal(await page.locator('#customerDetailModal').isVisible(), true, 'Escape closes the photo, not the customer');
        }
        pass('the card of a customer');
        // ---- The card of the booking: under the comment, and nothing for the others ----
        const card = async (actor, id, size, options = {}) => {
            const page = await open(actor, `/?date=${f.today}&open=booking-details&booking=${encodeURIComponent(id)}`, size, options);
            await page.locator('#bookingDetails .booking-detail-row').first().waitFor();
            return page;
        };
        const quiet = page => page.waitForLoadState('networkidle');
        for (const size of [PHONE, DESKTOP]) {
            const page = await card(people.manager, booking, size, { dark: size === DESKTOP });
            const box = page.locator('#bookingDetails ' + BLOCK);
            await box.getByText('Ось такий торт').waitFor();
            await box.scrollIntoViewIfNeeded();
            await box.locator('[data-note-photo][data-state="ready"]').waitFor();
            await shot(page, '06-booking-' + size.name);
            await fits(page, 'booking ' + size.name);
            await press(box.locator('[data-note-photo]'), size);
            await page.locator('.booking-chat-notes-viewer[open] img').waitFor();
            await shot(page, '07-photo-' + size.name);
            await page.keyboard.press('Escape');
            assert.equal(await page.locator('#bookingDetails').isVisible(), true, 'Escape closes the photo, not the booking');
            if (size !== DESKTOP) continue;
            await press(box.locator('[data-note]', { hasText: 'Свічку' }).getByRole('button', { name: 'Прибрати' }), size);
            await page.getByText('Прибрати це з бронювання?').waitFor();
            await shot(page, '08-remove-' + size.name);
            await page.getByRole('button', { name: 'Прибрати', exact: true }).last().click();
            await box.getByText('Свічку').waitFor({ state: 'detached' });
            assert.equal(await box.locator('[data-note]').count(), 1);
        }
        const empty = await card(people.manager, other, PHONE);
        await quiet(empty);
        assert.equal(await empty.locator(BLOCK).count(), 0, 'no notes, no block');
        const animator = await card(people.animator, booking, PHONE);
        await quiet(animator);
        assert.equal(await animator.locator(BLOCK).count(), 0, 'without contacts there are no notes of others');
        assert.doesNotMatch(await animator.locator('#bookingDetails').innerText(), /Ось такий торт/);
        const broken = await card(people.manager, booking, PHONE, { block: '**/js/booking-chat-notes.js*' });
        await quiet(broken);
        assert.equal(await broken.locator('[data-booking-chat-notes]').count(), 0);
        assert.match(await broken.locator('#bookingDetails').innerText(), /Статус:/, 'the card opens as before when the block does not load');
        pass('the card of a booking');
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
