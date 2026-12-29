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
    // ---- Photos that get their height only after the jump ----
    const { rows: [album] } = await db.query("INSERT INTO chat_channels (slug, name, is_default, type) VALUES ($1, 'Фото зі свят', false, 'general') RETURNING id", ['photos-' + f.suffix]);
    for (const person of f.actors) await db.query('INSERT INTO chat_channel_members (channel_id, user_id, last_read_seq) VALUES ($1, $2, 121)', [album.id, person.id]);
    const { rows: photos } = await db.query(
        `INSERT INTO chat_messages (channel_id, user_id, seq, content, metadata, created_at)
         SELECT $1, CASE WHEN n % 2 = 0 THEN $2::int ELSE $3::int END, n, 'Рядок ' || n,
                CASE WHEN n BETWEEN 50 AND 59 OR n BETWEEN 62 AND 70 OR n BETWEEN 90 AND 120
                     THEN jsonb_build_object('file', jsonb_build_object('type', 'image', 'name', 'z', 'url', '/images/slow-' || n || '.png')) END,
                NOW() - make_interval(mins => 300 - n)
           FROM generate_series(1, 121) n RETURNING id, seq`, [album.id, manager.id, waiter.id]);
    const target = photos.find(row => Number(row.seq) === 60).id;
    await db.query('UPDATE chat_messages SET reply_to = $2 WHERE channel_id = $1 AND seq = 121', [album.id, target]);
    await db.query('INSERT INTO chat_pinned (channel_id, message_id, pinned_by) VALUES ($1, $2, $3)', [album.id, target, manager.id]);

    const photosStillLoading = async (name, page) => {
        // Every photo waits until the test lets it go; then they come one after another.
        let held = [];
        let free = false;
        await page.route('**/images/slow-*', async route => {
            if (!free) await new Promise(resolve => held.push(resolve));
            await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#8ab"/></svg>' }).catch(() => {});
        });
        const letGo = async () => {
            for (let quiet = 0; quiet < 6;) {
                const next = held.shift();
                if (next) { next(); quiet = 0; } else quiet += 1;
                await page.waitForTimeout(next ? 60 : 100);
            }
            free = true;
            await page.waitForTimeout(400);
        };
        const feed = page.locator('#chatMessages');
        const message = page.locator(`#chatMessages .chat-message[data-message-id="${target}"]`);
        // How far the message is from the middle of the feed.
        const off = () => message.evaluate(el => {
            const box = el.getBoundingClientRect();
            const list = document.getElementById('chatMessages').getBoundingClientRect();
            return Math.round(Math.abs(box.top + box.height / 2 - list.top - list.height / 2));
        });
        const atEnd = () => feed.evaluate(list => list.scrollHeight - list.scrollTop - list.clientHeight);
        const start = async link => {
            free = false;
            held = [];
            await page.goto(`${f.origin}/chat?channelId=${album.id}${link ? `&messageId=${target}&seq=60` : ''}`, { waitUntil: 'domcontentloaded' });
            if (!link) { await feed.getByText('Рядок 121').waitFor(); await declineNotifications(page); }
        };
        const stays = async what => {
            await page.locator(`#chatMessages .chat-message[data-message-id="${target}"].search-highlight`).waitFor();
            await letGo();
            assert.ok(await feed.evaluate(list => [...list.querySelectorAll('img[src*="slow-"]')].filter(img => img.naturalHeight).length) > 5, 'photos did load');
            const far = await off();
            if (far > 3) await page.screenshot({ path: path.join(OUTPUT, `failed-photos-${name}.png`) });
            assert.ok(far <= 3, `${name}, ${what}: the message is ${far} px from the middle`);
        };
        for (let turn = 0; turn < 3; turn += 1) { await start(true); await stays('a link'); }
        await page.screenshot({ path: path.join(OUTPUT, `07-photos-${name}.png`) });
        await start(false);
        await feed.locator(`[data-reply-to="${target}"]`).first().click();
        await stays('a quote');
        await start(false);
        await page.locator('#chatPinnedText').click();
        await page.locator(`.chat-pinned-item[data-message-id="${target}"] [data-pinned-jump]`).click();
        await stays('a pinned message');
        console.log(`PASS ${name}: a jump holds its message while photos load`);

        // Whoever scrolls is not brought back.
        await start(true);
        await message.waitFor();
        await page.waitForTimeout(900);
        assert.ok(await off() <= 3, 'reached before any photo');
        const box = await feed.boundingBox();
        const middle = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
        if (name === '390') {
            const session = await page.context().newCDPSession(page);
            const finger = (type, y) => session.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: middle.x, y }] });
            const from = Math.round(box.y + 60);
            await finger('touchStart', from);
            for (let moved = 20; moved <= 420; moved += 20) { await finger('touchMove', from + moved); await page.waitForTimeout(16); }
            await finger('touchEnd');
        } else {
            await page.mouse.move(middle.x, middle.y);
            await page.mouse.wheel(0, -500);
        }
        await page.waitForTimeout(300);
        assert.ok(await off() > 300, 'the person went up, ' + await off());
        await letGo();
        assert.ok(await off() > 300, 'and stays where they went');

        // A list moved with no wheel and no touch at all, as a screen reader does it.
        await start(true);
        await message.waitFor();
        await page.waitForTimeout(900);
        await feed.evaluate(list => list.scrollBy({ top: -500, behavior: 'instant' }));
        await page.waitForTimeout(200);
        await letGo();
        assert.ok(await off() > 300, 'the same with no wheel and no touch');

        // Going to the end lets the message go, and the end holds as before.
        await start(true);
        await message.waitFor();
        await page.waitForTimeout(900);
        await page.locator('#chatScrollBottom').click();
        await letGo();
        assert.ok(await atEnd() < 8, 'the end stays the end, off by ' + await atEnd());
        console.log(`PASS ${name}: a person who scrolls or goes to the end is left there`);
        await page.context().close();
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
        for (const [name, viewport, mobile] of [['390', { width: 390, height: 844 }, true], ['1280', { width: 1280, height: 800 }, false]]) {
            await photosStillLoading(name, await open(viewport, mobile, false));
        }
        assert.deepEqual(errors, [], 'no errors on the pages');
    } finally {
        await browser.close();
        await db.end();
    }
}

run().then(() => process.exit(0), error => { console.error('FAIL', error); process.exit(1); });
