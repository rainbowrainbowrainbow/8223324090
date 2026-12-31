'use strict';

// Real app, disposable database, real clicks: «Прохання» with «Беру», two people pressing at once, and forwarding, copying,
// deleting and a task from several messages. All people are invented.
// Run: npm run test:browser:chat-multi-actions (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEventCardFixture, until } = require('../helpers/chat-event-cards-fixture');
const { declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.CHAT_MULTI_SHOT_DIR || path.resolve(__dirname, '../../output/chat-multi-actions');
const PHONE = { viewport: { width: 390, height: 844 }, mobile: true };
const SMALL = { viewport: { width: 320, height: 640 }, mobile: true };
const DESKTOP = { viewport: { width: 1280, height: 800 }, mobile: false };
const NAMES = { manager: 'Орися Зоряна', waiter: 'Тимко Лісовий', cook: 'Ганна Пічна' };

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createEventCardFixture(Object.keys(NAMES));
    const { db } = f;
    const people = Object.fromEntries(f.actors.map(actor => [actor.role, actor]));
    for (const actor of f.actors) await db.query('UPDATE users SET name = $1 WHERE id = $2', [NAMES[actor.role], actor.id]);
    const newChannel = async (slug, name, members) => {
        const { rows: [row] } = await db.query("INSERT INTO chat_channels (slug, name, is_default, type) VALUES ($1, $2, false, 'general') RETURNING id", [slug + f.suffix, name]);
        for (const person of members) await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [row.id, person.id]);
        return row.id;
    };
    const channel = await newChannel('multi-', 'Зал і кухня', f.actors);
    const target = await newChannel('multi-to-', 'Адміністратори', [people.manager, people.waiter]);
    const LINES = [
        ['manager', 'Завтра о 14:00 велике свято, 18 дітей.'], ['waiter', 'Бачу. Столи поставимо зранку.'],
        ['manager', 'Торт привезуть о 13:30, треба місце в холодильнику.'], ['cook', 'Місце буде, звільню нижню полицю https://example.com/plan'],
        ['waiter', 'Кульки замовили?'], ['manager', 'Так, золоті й білі.']
    ];
    for (const [index, [role, text]] of LINES.entries()) {
        await db.query("INSERT INTO chat_messages (channel_id, user_id, seq, content, created_at) VALUES ($1, $2, $3, $4, NOW() - make_interval(mins => $5))",
            [channel, people[role].id, index + 1, text, 60 - index * 7]);
    }

    const browser = await requirePlaywright().chromium.launch({ headless: true });
    const errors = [];
    const pages = [];
    const open = async (actor, channelId, size, dark = false) => {
        const context = await browser.newContext({ locale: 'uk-UA', timezoneId: 'Europe/Kyiv', viewport: size.viewport, hasTouch: size.mobile, isMobile: size.mobile,
            serviceWorkers: 'block', deviceScaleFactor: 2, permissions: ['clipboard-read', 'clipboard-write'] });
        await context.addInitScript(({ token, user, isDark }) => {
            localStorage.setItem('pzp_token', token);
            localStorage.setItem('pzp_access_token', token);
            localStorage.setItem('pzp_current_user', JSON.stringify(user));
            localStorage.setItem('pzp_crm_business_context', 'event_genix');
            localStorage.setItem('pzp_crm_business_context_user', String(user.id));
            localStorage.setItem('pzp_dark_mode', String(isDark));
        }, { token: actor.token, user: actor.user, isDark: dark });
        const page = await context.newPage();
        pages.push([actor.role, page]);
        page.setDefaultTimeout(15000);
        page.on('pageerror', error => errors.push(`${actor.role}: ${error.message}`));
        await page.goto(f.origin + '/chat.html?channelId=' + channelId, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])');
        await page.locator('.chat-message').first().waitFor();
        await declineNotifications(page);
        return page;
    };
    const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT, name + '.png') });
    const pass = text => console.log('PASS ' + text);
    const bubble = (page, text) => page.locator('.chat-message', { hasText: text });
    const messages = async id => (await db.query('SELECT id, content, metadata FROM chat_messages WHERE channel_id = $1 AND deleted_at IS NULL ORDER BY seq', [id])).rows;
    const choose = async (page, text, touch) => {
        const content = bubble(page, text).locator('.chat-bubble-content');
        if (!touch) await content.click({ button: 'right' });
        else {
            // A finger held on the message.
            await content.scrollIntoViewIfNeeded();
            const box = await content.boundingBox();
            const cdp = await page.context().newCDPSession(page);
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 12, y: box.y + 8 }] });
            await page.waitForTimeout(650);
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        }
        await page.locator('#chatContextMenu').waitFor();
        await page.locator('#chatContextMenu [data-action="select"]').click();
        await page.locator('#chatSelectionBar').waitFor();
        // The chat ignores the tap that ends a long press for a moment.
        if (touch) await page.waitForTimeout(400);
    };
    const mark = (page, text) => bubble(page, text).locator('.chat-select-mark');
    const action = (page, name) => page.locator(`#chatSelectionBar [data-selection-action="${name}"]`);
    const count = page => page.locator('[data-selection-count]').textContent();
    const card = (page, text) => bubble(page, text).locator('[data-record-card]');
    const fits = async (page, name) => {
        const wide = await page.evaluate(() => {
            const width = document.documentElement.clientWidth;
            const feed = document.getElementById('chatMessages');
            if (document.documentElement.scrollWidth > width || feed.scrollWidth > feed.clientWidth + 1) return ['page or feed'];
            return Array.from(document.querySelectorAll('.chat-selection-bar, .chat-selection-bar *, .chat-select-dot, #chatRequestOverlay *, .chat-event-card *'))
                .filter(el => { const box = el.getBoundingClientRect(); return box.width && el.checkVisibility({ visibilityProperty: true }) && (box.right > width + 1 || box.left < -1); })
                .map(el => String(el.className.baseVal ?? el.className) || el.tagName);
        });
        assert.deepEqual(wide, [], name + ': nothing leaves the screen');
        const small = await page.evaluate(() => Array.from(document.querySelectorAll('.chat-selection-bar button, .chat-event-card button, #chatRequestOverlay button'))
            .map(el => [el.textContent.trim(), el.getBoundingClientRect()]).filter(([, box]) => box.width && (box.height < 43.5 || box.width < 43.5)).map(([text]) => text));
        assert.deepEqual(small, [], name + ': every button fits a finger');
    };

    try {
        const phone = await open(people.manager, channel, PHONE);
        const desktop = await open(people.waiter, channel, DESKTOP);
        const cook = await open(people.cook, channel, SMALL);

        // ---- «Прохання» ----
        assert.equal(await phone.locator('[data-record-card]').count(), 0, 'ordinary messages have no «Беру»');
        await phone.locator('#chatInput').fill('чернетка');
        await phone.locator('#chatPlusBtn').click();
        await phone.waitForTimeout(250);
        await shot(phone, '01-plus-390');
        await phone.locator('#chatRequestBtn').click();
        const form = phone.locator('#chatRequestOverlay');
        await form.locator('[type="submit"]').click();
        assert.match(await form.locator('[data-request-error]').textContent(), /Напишіть/);
        await form.locator('textarea').fill('Принесіть, будь ласка, ще 6 стільців у велику залу');
        await shot(phone, '02-request-form-390');
        await fits(phone, 'request form 390');
        let requests = 0;
        await phone.route('**/messages', route => {
            if (route.request().method() !== 'POST') return route.continue();
            requests += 1;
            // The first answer is lost on the way back.
            return requests === 1 ? route.fetch().then(() => route.abort('connectionreset')) : route.continue();
        });
        await form.locator('[type="submit"]').click();
        await until(async () => /Не надіслалось/.test(await form.locator('[data-request-error]').textContent()), 'the lost answer is said');
        assert.equal(await form.locator('textarea').inputValue(), 'Принесіть, будь ласка, ще 6 стільців у велику залу');
        await form.locator('[type="submit"]').dblclick();
        await form.waitFor({ state: 'hidden' });
        await phone.unroute('**/messages');
        const text = 'ще 6 стільців';
        assert.equal((await messages(channel)).filter(row => row.content.includes(text)).length, 1, 'two presses and a lost answer make one request');
        assert.equal(await phone.locator('#chatInput').inputValue(), 'чернетка', 'the draft is untouched');
        await phone.locator('#chatInput').fill('');
        for (const page of [phone, desktop, cook]) await card(page, text).getByRole('button', { name: 'Беру' }).waitFor();
        await bubble(cook, text).scrollIntoViewIfNeeded();
        await shot(phone, '03-request-free-390');
        await shot(desktop, '04-request-free-1280');
        await shot(cook, '05-request-free-320');
        await fits(cook, 'request 320');
        pass('a request is sent once and everybody sees «Беру»');

        // ---- Two people at once ----
        await Promise.all([desktop, cook].map(page => card(page, text).getByRole('button', { name: 'Беру' }).click()));
        await until(async () => (await Promise.all([desktop, cook].map(page => card(page, text).textContent()))).filter(value => value.includes('Це на вас')).length === 1, 'one of two has it');
        const [winner, loser] = (await card(desktop, text).textContent()).includes('Це на вас') ? [desktop, cook] : [cook, desktop];
        await until(async () => /Виконує: /.test(await card(loser, text).textContent()), 'the other sees who');
        await until(async () => /Виконує: /.test(await card(phone, text).textContent()), 'the author sees it live');
        assert.equal((await db.query("SELECT 1 FROM tasks WHERE source_type = 'chat_message'")).rowCount, 1);
        await shot(phone, '06-request-taken-author-390');
        await shot(winner, '07-request-taken-owner');
        await shot(loser, '08-request-taken-other');
        assert.equal(await card(loser, text).getByRole('button').count(), 0, 'nothing to press for the others');

        // ---- Back and again, then «Готово» ----
        await card(winner, text).getByRole('button', { name: 'Не зможу' }).click();
        await card(loser, text).getByRole('button', { name: 'Беру' }).click();
        await card(loser, text).getByRole('button', { name: 'Готово' }).click();
        await until(async () => /Зроблено/.test(await card(phone, text).textContent()), 'done for the author');
        await until(async () => /Зроблено/.test(await card(winner, text).textContent()), 'done for the others');
        await shot(phone, '09-request-done-390');
        pass('one of two takes it, gives it back, another finishes it');

        // ---- Several messages on a phone ----
        await choose(phone, 'Торт привезуть', true);
        assert.equal(await count(phone), 'Вибрано: 1');
        assert.equal(await phone.locator('.chat-input-area').isVisible(), false);
        await mark(phone, 'Бачу. Столи').click();
        // A tap on a link chooses the message and opens nothing.
        await bubble(phone, 'звільню нижню полицю').locator('.chat-select-mark').click({ position: { x: 90, y: 30 } });
        assert.equal(phone.context().pages().length, 1);
        assert.equal(await count(phone), 'Вибрано: 3');
        await shot(phone, '10-select-390');
        await fits(phone, 'selection 390');
        // A new message does not disturb the choice and can be chosen too.
        await desktop.locator('#chatInput').fill('Ще питання: о котрій приїде аніматор?');
        await desktop.locator('#chatSendBtn').click();
        await mark(phone, 'приїде аніматор').waitFor();
        assert.equal(await count(phone), 'Вибрано: 3');

        // ---- Forward ----
        await action(phone, 'forward').click();
        await phone.locator('.chat-forward-item', { hasText: 'Адміністратори' }).click();
        await shot(phone, '11-forward-many-390');
        let forwards = 0;
        await phone.route('**/messages/forward', route => { forwards += 1; return forwards === 1 ? route.fetch().then(() => route.abort('connectionreset')) : route.continue(); });
        await phone.locator('#chatForwardSend').click();
        await until(async () => forwards === 1 && await phone.locator('#chatForwardSend').isEnabled(), 'the lost answer');
        await phone.locator('#chatForwardSend').click();
        await phone.locator('#chatForwardOverlay').waitFor({ state: 'hidden' });
        await phone.locator('#chatSelectionBar').waitFor({ state: 'hidden' });
        const copies = await messages(target);
        assert.deepEqual(copies.map(row => row.content), [LINES[1][1], LINES[2][1], LINES[3][1]], 'the order of the chat, one copy each');
        assert.ok(copies.every(row => row.metadata.forwarded));
        assert.ok(await phone.locator('.chat-input-area').isVisible());
        pass('three messages go to another chat once, also after a lost answer');

        // ---- Closing: the cross, Back and Escape ----
        await choose(phone, 'Торт привезуть', true);
        await phone.goBack();
        await phone.locator('#chatSelectionBar').waitFor({ state: 'hidden' });
        assert.match(phone.url(), /chat/, 'Back closes the choice and keeps the chat');
        assert.equal(await phone.locator('.chat-select-mark').count(), 0);

        // ---- Copy on a computer ----
        await choose(desktop, 'Кульки замовили', false);
        await mark(desktop, 'золоті й білі').focus();
        await desktop.keyboard.press('Space');
        assert.equal(await mark(desktop, 'золоті й білі').getAttribute('aria-checked'), 'true');
        await shot(desktop, '12-select-1280');
        await fits(desktop, 'selection 1280');
        await action(desktop, 'copy').click();
        const copied = await desktop.evaluate(() => navigator.clipboard.readText());
        assert.match(copied, /^Тимко Лісовий, .*\d\d:\d\d:\nКульки замовили\?\n\nОрися Зоряна, .*\d\d:\d\d:\nТак, золоті й білі\.$/);
        await choose(desktop, 'Кульки замовили', false);
        await desktop.keyboard.press('Escape');
        await desktop.locator('#chatSelectionBar').waitFor({ state: 'hidden' });
        pass('copying names who said what; Back and Escape close the choice');

        // ---- One task from several messages ----
        await choose(phone, 'Завтра о 14:00', true);
        await mark(phone, 'Торт привезуть').click();
        await mark(phone, text).click();
        await action(phone, 'task').click();
        // The form is on another page: a question asked while the pages change is lost, so first wait for the new one.
        await phone.waitForURL(url => url.pathname === '/profile');
        await phone.waitForFunction(() => Array.from(document.querySelectorAll('textarea')).some(field => field.value.includes('Торт привезуть') && field.value.includes('Завтра о 14:00')));
        assert.equal(await phone.evaluate(() => Array.from(document.querySelectorAll('textarea')).some(field => field.value.includes('стільців'))), false, 'a request has its own task');
        await phone.waitForTimeout(400);
        await shot(phone, '13-task-from-many-390');
        pass('several messages open one task form');

        // ---- Deleting: own go, other people's stay ----
        await choose(desktop, 'приїде аніматор', false);
        await mark(desktop, 'Кульки замовили').click();
        await mark(desktop, 'золоті й білі').click();
        await action(desktop, 'delete').click();
        const dialog = desktop.locator('.confirm-overlay');
        await until(async () => /Видалити 2 з 3\? Чужі повідомлення залишаться\./.test(await dialog.textContent()), 'the question tells what stays');
        await desktop.waitForTimeout(300);
        await shot(desktop, '14-delete-1280');
        await dialog.getByRole('button', { name: 'Видалити' }).click();
        await desktop.locator('#chatSelectionBar').waitFor({ state: 'hidden' });
        const left = (await messages(channel)).map(row => row.content);
        assert.ok(!left.some(value => /Кульки замовили|приїде аніматор/.test(value)) && left.includes('Так, золоті й білі.'));
        await choose(desktop, 'золоті й білі', false);
        assert.ok(await action(desktop, 'delete').isDisabled(), 'nothing of one\'s own is chosen');
        await desktop.locator('[data-selection-close]').click();
        pass('only own messages are deleted, and the question says so');

        // ---- The narrowest phone and the dark theme ----
        await choose(cook, 'звільню нижню полицю', true);
        await mark(cook, 'Торт привезуть').click();
        await shot(cook, '15-select-320');
        await fits(cook, 'selection 320');
        const dark = await open(people.manager, channel, PHONE, true);
        await dark.locator('#chatPlusBtn').click();
        await dark.locator('#chatRequestBtn').click();
        await dark.locator('#chatRequestOverlay textarea').fill('Протріть, будь ласка, столи біля сцени');
        await shot(dark, '16-request-form-dark-390');
        await dark.locator('#chatRequestOverlay [type="submit"]').click();
        await card(dark, 'столи біля сцени').getByRole('button', { name: 'Беру' }).waitFor();
        await choose(dark, 'Торт привезуть', true);
        await shot(dark, '17-select-dark-390');
        pass('320 px and the dark theme');

        assert.deepEqual(errors, [], 'no errors on the pages');
    } catch (error) {
        for (const [role, page] of pages) await page.screenshot({ path: path.join(OUTPUT, 'failed-' + role + '.png') }).catch(() => {});
        throw error;
    } finally {
        await browser.close();
        await db.end();
    }
}

run().then(() => process.exit(0), error => { console.error('FAIL', error); process.exit(1); });
