'use strict';

// A manager in the CRM and a guest in a clean browser session, against the real app and a disposable database:
// create a link, join, confirm, talk both ways, revoke. Run: npm run test:browser:chat-guests:isolated

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.CHAT_GUESTS_SHOT_DIR || path.resolve(__dirname, '../../output/chat-guests-browser');
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

function watchErrors(page) {
    page.errors = [];
    page.on('pageerror', error => page.errors.push(error.message));
    page.on('console', message => { if (/Content Security Policy/i.test(message.text())) page.errors.push(message.text()); });
}

async function noOverflow(page, label) {
    const extra = await page.evaluate(() => {
        const dialog = document.querySelector('dialog[open]');
        return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, dialog ? dialog.scrollWidth - dialog.clientWidth : 0);
    });
    assert.ok(extra <= 1, `${label}: ${extra}px of horizontal overflow`);
}

async function smallTargets(page, scope) {
    return page.evaluate(selector => [...document.querySelectorAll(selector + ' button, ' + selector + ' textarea')]
        .filter(node => node.offsetParent && node.getBoundingClientRect().height < 40)
        .map(node => `${node.textContent.trim()} ${Math.round(node.getBoundingClientRect().height)}px`), scope);
}

async function openManager(browser, f, channelId, viewport) {
    const mobile = viewport.width < 600;
    const context = await browser.newContext({ locale: 'uk-UA', viewport, hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block' });
    await context.addInitScript(({ token, user, id }) => {
        localStorage.setItem('pzp_token', token);
        localStorage.setItem('pzp_access_token', token);
        localStorage.setItem('pzp_current_user', JSON.stringify(user));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_crm_business_context_user', String(user.id));
        localStorage.setItem('chatLastActiveChannelId', String(id));
    }, { token: f.root.token, user: f.root.user, id: channelId });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    watchErrors(page);
    await page.goto(`${f.origin}/chat?channel=${channelId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatInput:not([disabled])', { state: 'attached' });
    await declineNotifications(page);
    if (!await page.locator('#chatGuestsHeaderBtn').isVisible()) await page.locator(`.chat-channel-item[data-channel-id="${channelId}"]`).click();
    await page.locator('#chatGuestsHeaderBtn').click();
    await page.waitForSelector('dialog.chat-guests[open]');
    return page;
}

async function openGuest(browser, link, viewport) {
    const mobile = viewport.width < 600;
    const context = await browser.newContext({ locale: 'uk-UA', viewport, hasTouch: mobile, isMobile: mobile });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    watchErrors(page);
    page.requests = [];
    page.on('request', request => page.requests.push(new URL(request.url()).pathname));
    await page.goto(link);
    await page.waitForSelector('#guestJoin:not([hidden])');
    return page;
}

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createParkWorkFixture(['waiter']);
    const id = 'BK-GUEST-UI-' + f.suffix;
    await f.db.query(`INSERT INTO bookings (id, date, time, line_id, status, room, room_resource_id, created_at, updated_at)
        VALUES ($1, '2031-05-10', '12:00', 'guest-line', 'confirmed', 'QA', 'guest-room', now(), now())`, [id]);
    const { rows: [channel] } = await f.db.query(`INSERT INTO chat_channels
        (slug, name, description, is_default, type, linked_booking_id, is_archived)
        VALUES ($1, 'Подія 10.05 · Синтетична', '', false, 'booking', $2, false) RETURNING id`, ['event-ui-' + f.suffix, id]);
    await f.db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [channel.id, f.root.id]);
    await f.db.query(`INSERT INTO chat_messages (channel_id, user_id, seq, content, metadata)
        VALUES ($1, $2, next_chat_seq($1), 'Внутрішнє повідомлення команди', '{}'::jsonb)`, [channel.id, f.root.id]);

    const browser = await requirePlaywright().chromium.launch({
        headless: process.env.CHAT_GUESTS_HEADLESS !== 'false',
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined
    });
    try {
        for (const [size, viewport] of [['desktop', DESKTOP], ['phone', PHONE]]) {
            const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT, `${size}-${name}.png`) });
            const manager = await openManager(browser, f, channel.id, viewport);
            await shot(manager, '1-manager-empty');
            await manager.locator('[data-guests-new] button[type="submit"]').click();
            await manager.waitForSelector('[data-guests-link]:not([hidden])');
            const link = await manager.locator('#chatGuestsLinkInput').inputValue();
            assert.match(link, /\/guest-chat#k=[A-Za-z0-9_-]{43}$/);
            await shot(manager, '2-manager-link');
            await noOverflow(manager, size + ' manager');

            const guest = await openGuest(browser, link, viewport);
            await shot(guest, '3-guest-join');
            const name = size === 'desktop' ? 'Олена Тестова' : 'Ігор Тестовий';
            await guest.locator('#guestName').fill(name);
            await guest.locator('#guestJoin button').click();
            await guest.waitForSelector('#guestWaiting:not([hidden])');
            assert.ok(!guest.url().includes('k='), 'the used secret leaves the address bar');
            await shot(guest, '4-guest-waiting');

            const confirm = manager.locator('[data-guest-action="confirm"]');
            await confirm.waitFor({ timeout: 15000 });
            await shot(manager, '5-manager-pending');
            await confirm.click();
            await guest.waitForSelector('#guestChat:not([hidden])');
            await guest.locator('#guestText').fill('Добрий день! О котрій можна приїхати?');
            await guest.locator('#guestSend button').click();
            await manager.locator('[data-guest-tab="chat"]').click();
            await manager.locator('#chatGuestsChat').getByText('О котрій можна приїхати?').last().waitFor();
            await manager.locator('[data-guests-send] textarea, [data-guests-send] input').first().fill('Чекаємо на вас з 11:30.');
            await manager.locator('[data-guests-send] button').click();
            await guest.locator('#guestMessages').getByText('Чекаємо на вас з 11:30.').last().waitFor();
            await shot(manager, '6-manager-chat');
            await shot(guest, '7-guest-chat');
            await noOverflow(guest, size + ' guest');
            await noOverflow(manager, size + ' manager chat');
            assert.ok(!(await guest.content()).includes('Внутрішнє повідомлення'), 'no internal message on the guest page');
            if (size === 'phone') {
                assert.deepEqual(await smallTargets(guest, '.guest'), []);
                assert.deepEqual(await smallTargets(manager, 'dialog.chat-guests'), []);
            }

            await guest.reload();
            await guest.waitForSelector('#guestChat:not([hidden])');
            await guest.locator('#guestMessages').getByText('Чекаємо на вас з 11:30.').last().waitFor();
            const second = await (await browser.newContext()).newPage();
            await second.goto(link);
            await second.waitForSelector('#guestClosed:not([hidden])');

            await manager.locator('[data-guest-tab="list"]').click();
            await manager.locator('[data-guest-action="ask"]').first().click();
            await shot(manager, '8-manager-revoke');
            await manager.locator('[data-guest-action="revoke"]').first().click();
            await guest.waitForSelector('#guestClosed:not([hidden])', { timeout: 5000 });
            assert.ok(!(await guest.locator('body').innerText()).includes('Чекаємо на вас'), 'messages leave the page with the access');
            await shot(guest, '9-guest-closed');
            await noOverflow(manager, size + ' manager list');

            assert.deepEqual([...manager.errors, ...guest.errors], []);
            const outside = guest.requests.filter(url => url.startsWith('/api/') && !url.startsWith('/api/guest-chat/'));
            assert.deepEqual(outside, [], 'the guest page calls only its own API');
            for (const page of [manager, guest, second]) await page.context().close();
            console.log(`[chat-guests] ${size} passed`);
        }
    } finally {
        await browser.close();
        await f.db.end();
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
