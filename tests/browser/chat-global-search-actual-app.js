'use strict';

// Real app, disposable database, real clicks: the search of the CRM shows messages in the last block and opens the chat at
// the very message, also an old one and a reply in a thread. All people are invented. Run: npm run test:browser:chat-global-search

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEventCardFixture } = require('../helpers/chat-event-cards-fixture');
const { declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.CHAT_FIND_SHOT_DIR || path.resolve(__dirname, '../../output/chat-global-search');

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createEventCardFixture(['manager', 'waiter']);
    const { db } = f;
    const [manager, waiter] = f.actors;
    await db.query("UPDATE users SET name = 'Орися Зоряна' WHERE id = $1", [manager.id]);
    await db.query("UPDATE users SET name = 'Тимко Лісовий' WHERE id = $1", [waiter.id]);
    const { rows: [hall] } = await db.query("INSERT INTO chat_channels (slug, name, is_default, type) VALUES ($1, 'Зал і кухня', false, 'general') RETURNING id", ['find-' + f.suffix]);
    for (const person of f.actors) await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [hall.id, person.id]);
    let seq = 0;
    const write = async (person, content, root = null) => {
        seq += 1;
        return (await db.query(
            `INSERT INTO chat_messages (channel_id, user_id, seq, content, thread_root_id, created_at)
             VALUES ($1, $2, $3, $4, $5, NOW() - make_interval(mins => 300 - $3)) RETURNING id`, [hall.id, person.id, seq, content, root])).rows[0].id;
    };
    const old = await write(manager, 'Торт «Полуниця» привезуть о 13:30, треба місце в холодильнику.');
    for (let i = 1; i <= 120; i += 1) await write(i % 2 ? waiter : manager, `Звичайна розмова ${i}`);
    const root = await write(manager, 'Що з десертом?');
    await write(waiter, 'Полуниця є, вершки теж.', root);
    await db.query('UPDATE chat_messages SET thread_reply_count = 1 WHERE id = $1', [root]);
    await db.query('UPDATE chat_channel_members SET last_read_seq = $2 WHERE channel_id = $1', [hall.id, seq]);
    await db.query("INSERT INTO customers (business_context, name, phone) VALUES ('event_genix', 'Полуниця Вигадана', '+380000000778')");

    const browser = await requirePlaywright().chromium.launch({ headless: true });
    const errors = [];
    const open = async (viewport, mobile, dark) => {
        const context = await browser.newContext({ locale: 'uk-UA', timezoneId: 'Europe/Kyiv', viewport, hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block', deviceScaleFactor: 2 });
        await context.addInitScript(({ token, user, isDark }) => {
            localStorage.setItem('pzp_token', token);
            localStorage.setItem('pzp_access_token', token);
            localStorage.setItem('pzp_current_user', JSON.stringify(user));
            localStorage.setItem('pzp_crm_business_context', 'event_genix');
            localStorage.setItem('pzp_crm_business_context_user', String(user.id));
            localStorage.setItem('pzp_dark_mode', String(isDark));
        }, { token: manager.token, user: manager.user, isDark: dark });
        const page = await context.newPage();
        page.setDefaultTimeout(20000);
        page.on('pageerror', error => errors.push(error.message));
        return page;
    };
    const openWindow = async page => {
        await page.goto(f.origin + '/tasks', { waitUntil: 'domcontentloaded' });
        await declineNotifications(page);
        await page.waitForFunction(() => typeof window.openGlobalHeaderSearch === 'function' || document.querySelector('#globalHeaderSearchBtn, .btn-search'));
        const button = page.locator('#globalHeaderSearchBtn:visible, .btn-search:visible, [data-sidebar-search]:visible').first();
        if (await button.count()) await button.click();
        else await page.evaluate(() => window.openGlobalHeaderSearch());
    };
    const search = async (page, name) => {
        await openWindow(page);
        await page.fill('#searchInput', 'полуниця');
        await page.locator('.search-result--message').nth(1).waitFor();
        const groups = await page.locator('#searchResults .search-group-label').allTextContents();
        assert.equal(groups.at(-1), 'Повідомлення в чатах');
        assert.ok(groups.indexOf('Клієнти') >= 0 && groups.indexOf('Клієнти') < groups.length - 1, groups.join(', '));
        const wide = await page.evaluate(() => {
            const box = document.getElementById('searchResults');
            return document.documentElement.scrollWidth > document.documentElement.clientWidth || box.scrollWidth > box.clientWidth + 1;
        });
        assert.equal(wide, false, name + ': nothing leaves the window');
        await page.locator('.search-result--message').first().scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
        await page.screenshot({ path: path.join(OUTPUT, `01-search-${name}.png`) });
    };
    try {
        for (const [name, viewport, mobile, dark] of [['390', { width: 390, height: 844 }, true, false], ['1280-dark', { width: 1280, height: 800 }, false, true]]) {
            const page = await open(viewport, mobile, dark);
            await search(page, name);
            await page.locator('.search-result--message', { hasText: 'Торт' }).click();
            await page.locator(`.chat-message[data-message-id="${old}"].search-highlight`).waitFor();
            const place = () => page.locator(`.chat-message[data-message-id="${old}"]`).evaluate(el => {
                const box = el.getBoundingClientRect();
                const feed = document.getElementById('chatMessages').getBoundingClientRect();
                return { seen: box.top >= feed.top - 1 && box.bottom <= feed.bottom + 1, top: Math.round(box.top) };
            });
            // The feed scrolls smoothly: look once it has stopped.
            let last = await place();
            for (let same = 0, turn = 0; same < 4 && turn < 60; turn += 1) {
                await page.waitForTimeout(150);
                const now = await place();
                same = now.top === last.top ? same + 1 : 0;
                last = now;
            }
            if (!last.seen) await page.screenshot({ path: path.join(OUTPUT, `failed-${name}.png`) });
            assert.equal(last.seen, true, 'the old message is on the screen, top ' + last.top);
            assert.deepEqual([...new URL(page.url()).searchParams.keys()], ['channelId'], 'a reload opens just the chat');
            await page.screenshot({ path: path.join(OUTPUT, `02-opened-${name}.png`) });
            console.log(`PASS ${name}: the last block, and the old message is found in its chat`);

            await search(page, name);
            await page.locator('.search-result--message', { hasText: 'вершки' }).click();
            await page.locator('#chatThreadPanel, .chat-thread-panel').first().getByText('Полуниця є, вершки теж.').waitFor();
            await page.screenshot({ path: path.join(OUTPUT, `03-thread-${name}.png`) });
            console.log(`PASS ${name}: a reply opens its thread`);

            // ---- Slow, silent and late chats ----
            const note = page.locator('.search-chats-note');
            const hits = page.locator('.search-result--message');
            const customer = page.locator('.search-result--customer', { hasText: 'Полуниця Вигадана' });
            let answer = route => route.continue();
            await page.route('**/api/search/messages?*', route => answer(route).catch(() => {}));
            await openWindow(page);
            let release;
            answer = async route => { await new Promise(resolve => { release = resolve; }); await route.continue(); };
            await page.fill('#searchInput', 'полуниця');
            await customer.waitFor();
            assert.match(await note.textContent(), /Шукаю в чатах/);
            assert.equal(await hits.count(), 0);
            await page.screenshot({ path: path.join(OUTPUT, `04-chats-wait-${name}.png`) });
            const chosen = () => page.locator('.search-result--active .search-result-title').textContent();
            await page.locator('#searchInput').press('ArrowDown');
            const before = await chosen();
            release();
            await hits.nth(1).waitFor();
            assert.equal(await note.count(), 0);
            assert.equal(await chosen(), before, 'the chosen line stays chosen');
            await customer.waitFor();

            // The chats fail: the rest stays, and one press asks them again.
            answer = route => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' });
            await page.fill('#searchInput', 'полуниц');
            await page.getByText('Чати зараз не відповіли. Решта результатів на місці.').waitFor();
            await customer.waitFor();
            const wide = await page.locator('#searchResults').evaluate(box => box.scrollWidth > box.clientWidth + 1);
            assert.equal(wide, false);
            await page.locator('.search-chats-retry').scrollIntoViewIfNeeded();
            await page.screenshot({ path: path.join(OUTPUT, `05-chats-failed-${name}.png`) });
            answer = route => route.continue();
            await page.locator('.search-chats-retry').focus();
            await page.keyboard.press('Enter');
            await hits.nth(1).waitFor();
            assert.match(page.url(), /\/tasks/, 'Enter on the button does not open the first result');

            // No answer at all: the page stops waiting by itself.
            answer = () => new Promise(() => {});
            await page.fill('#searchInput', 'полуни');
            await page.getByText('Чати зараз не відповіли.').waitFor({ timeout: 9000 });
            await customer.waitFor();

            // The answer to an old question comes last and changes nothing.
            const waiting = [];
            answer = async route => {
                if (!decodeURIComponent(route.request().url()).includes('q=Торт')) return route.continue();
                await new Promise(resolve => waiting.push(resolve));
                return route.fulfill({ json: { messages: [{ type: 'message', id: 1, title: 'Стара відповідь', subtitle: '', href: '/chat' }] } });
            };
            await page.fill('#searchInput', 'Торт');
            await page.waitForFunction(() => document.querySelector('.search-chats-note'));
            for (let turn = 0; turn < 50 && !waiting.length; turn += 1) await page.waitForTimeout(50);
            assert.equal(waiting.length, 1);
            await page.fill('#searchInput', 'вершки');
            await hits.first().waitFor();
            waiting[0]();
            await page.waitForTimeout(400);
            assert.deepEqual(await hits.locator('.search-result-title').allTextContents(), ['Полуниця є, вершки теж.']);
            console.log(`PASS ${name}: slow, failed, silent and late chats leave the rest in place`);
            await page.context().close();
        }
        assert.deepEqual(errors, [], 'no errors on the pages');
    } finally {
        await browser.close();
        await db.end();
    }
}

run().then(() => process.exit(0), error => { console.error('FAIL', error); process.exit(1); });
