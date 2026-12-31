'use strict';

// Real app, disposable database: automatic messages of a shared chat do not raise any number, and opening the chat leads to
// what a person wrote, far above them. All people are invented. Run: npm run test:browser:chat-quiet-automatic

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEventCardFixture, until } = require('../helpers/chat-event-cards-fixture');
const { declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.CHAT_QUIET_SHOT_DIR || path.resolve(__dirname, '../../output/chat-quiet-automatic');

async function run() {
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createEventCardFixture(['manager', 'waiter']);
    const { db } = f;
    const people = Object.fromEntries(f.actors.map(actor => [actor.role, actor]));
    await db.query("UPDATE users SET name = 'Орися Зоряна' WHERE id = $1", [people.manager.id]);
    const newChannel = async name => {
        const { rows: [row] } = await db.query("INSERT INTO chat_channels (slug, name, is_default, type) VALUES ($1, $2, false, 'general') RETURNING id", [`quiet-${name.length}-${f.suffix}`, name]);
        for (const person of f.actors) await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [row.id, person.id]);
        return Number(row.id);
    };
    const chat = require('../../services/chatService');
    // The app runs in its own process, so the live event is handed to the page here, with the message as the server maps it.
    const automatic = async (page, channelId, text) => page.evaluate(payload => window.dispatchEvent(new CustomEvent('ws:chat', { detail: { eventType: 'chat:message', payload } })),
        { channelId, message: JSON.parse(JSON.stringify(await chat.sendBotMessage(channelId, text))) });
    const human = (channelId, text) => chat.sendMessage(channelId, people.manager.id, { content: text });
    const open = await newChannel('Зал');
    const busy = await newChannel('Бронювання парку');
    await human(open, 'Доброго ранку!');
    await human(busy, 'Хто сьогодні закриває зал?');
    for (let i = 1; i <= 70; i += 1) await chat.sendBotMessage(busy, `Нове бронювання № ${i}`);
    await db.query('UPDATE chat_channel_members SET last_read_seq = 1 WHERE channel_id = $1', [open]);

    const browser = await requirePlaywright().chromium.launch({ headless: true });
    const errors = [];
    try {
        for (const [name, viewport, mobile] of [['390', { width: 390, height: 844 }, true], ['1280', { width: 1280, height: 800 }, false]]) {
            await db.query('UPDATE chat_channel_members SET last_read_seq = 0 WHERE channel_id = $1', [busy]);
            const context = await browser.newContext({ locale: 'uk-UA', timezoneId: 'Europe/Kyiv', viewport, hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block', deviceScaleFactor: 2 });
            await context.addInitScript(({ token, user }) => {
                localStorage.setItem('pzp_token', token);
                localStorage.setItem('pzp_access_token', token);
                localStorage.setItem('pzp_current_user', JSON.stringify(user));
                localStorage.setItem('pzp_crm_business_context', 'event_genix');
                localStorage.setItem('pzp_crm_business_context_user', String(user.id));
                localStorage.setItem('pzp_dark_mode', 'false');
            }, { token: people.waiter.token, user: people.waiter.user });
            const page = await context.newPage();
            page.setDefaultTimeout(15000);
            page.on('pageerror', error => errors.push(error.message));
            await page.goto(`${f.origin}/chat.html?channelId=${open}`, { waitUntil: 'domcontentloaded' });
            await page.waitForSelector('#chatInput:not([disabled])');
            await declineNotifications(page);
            const row = page.locator(`.chat-channel-item[data-channel-id="${busy}"]`);
            const number = async () => row.evaluate(el => el.querySelector('.chat-channel-badge')?.textContent || '');
            await until(async () => await number() === '1', 'one person wrote');
            await automatic(page, busy, `Оплату отримано ${name}`);
            await until(async () => (await row.textContent()).includes(`Оплату отримано ${name}`), 'the preview follows');
            assert.equal(await number(), '1', 'the automatic message is not counted');
            assert.equal(await page.locator('.toast', { hasText: 'Бронювання парку' }).count(), 0, 'no banner');
            if (mobile) await page.click('#chatToggleSidebar');
            await page.waitForTimeout(400);
            await page.screenshot({ path: path.join(OUTPUT, `01-list-${name}.png`) });

            await row.evaluate(el => el.click());
            const divider = page.locator('.chat-unread-divider');
            await divider.waitFor();
            await page.waitForTimeout(500);
            assert.match(await divider.evaluate(el => el.nextElementSibling.textContent), /Хто сьогодні закриває зал/);
            assert.equal(await page.locator('.chat-message', { hasText: 'Хто сьогодні закриває зал' }).evaluate(el => {
                const box = el.getBoundingClientRect();
                const feed = document.getElementById('chatMessages').getBoundingClientRect();
                return box.top >= feed.top - 1 && box.bottom <= feed.bottom + 1;
            }), true, 'the words of the person are on the screen');
            await page.screenshot({ path: path.join(OUTPUT, `02-opened-${name}.png`) });
            console.log(`PASS ${name}: the list, the preview and the first unread message`);
            await context.close();
        }
        assert.deepEqual(errors, [], 'no errors on the pages');
    } finally {
        await browser.close();
        await db.end();
        await require('../../db').pool.end();
    }
}

if (require.main === module) {
    run().then(() => process.exit(0)).catch(error => { console.error('FAIL', error); process.exit(1); });
}
