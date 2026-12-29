'use strict';

// Real app, disposable database, real clicks: choosing photos, the grid, a broken connection, reply, reaction,
// forwarding, the viewer, deleting one photo, «Медіа» and the search filters. All people and pictures are invented.
// Run: npm run test:browser:chat-albums (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const { createEventCardFixture, until } = require('../helpers/chat-event-cards-fixture');
const { declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');

const OUTPUT = process.env.CHAT_ALBUMS_SHOT_DIR || path.resolve(__dirname, '../../output/chat-albums');
const PHONE = { viewport: { width: 390, height: 844 }, mobile: true };
const SMALL = { viewport: { width: 320, height: 640 }, mobile: true };
const DESKTOP = { viewport: { width: 1280, height: 800 }, mobile: false };
const NAMES = { manager: 'Орися Зоряна', waiter: 'Тимко Лісовий', cook: 'Ганна Пічна' };

// A drawn hall with balloons, so that a screenshot shows a picture and not one flat colour.
function picture(n) {
    const [w, h] = n % 3 === 1 ? [900, 1200] : [1200, 900];
    const hue = (n * 37 + 200) % 360;
    const balloons = Array.from({ length: 7 }, (_, i) => {
        const x = w * (0.1 + 0.13 * i), y = h * (0.25 + 0.12 * ((i * (n + 2)) % 4));
        return `<line x1="${x}" y1="${y}" x2="${x + 12}" y2="${h}" stroke="#fff" stroke-width="3" opacity=".6"/>
            <ellipse cx="${x}" cy="${y}" rx="${w * 0.065}" ry="${w * 0.08}" fill="hsl(${(hue + 60 + i * 45) % 360} 75% 60%)"/>`;
    }).join('');
    return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="hsl(${hue} 45% 78%)"/>
        <rect y="${h * 0.78}" width="100%" height="${h * 0.22}" fill="hsl(${hue} 30% 45%)"/>${balloons}</svg>`)).jpeg({ quality: 80 }).toBuffer();
}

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
    const channel = await newChannel('album-', 'Оформлення залів', [people.manager, people.waiter]);
    const target = await newChannel('album-to-', 'Кухня та зал', [people.waiter, people.cook]);
    const files = await Promise.all(Array.from({ length: 12 }, async (_, i) => ({ name: `Зал ${i + 1}.jpg`, mimeType: 'image/jpeg', buffer: await picture(i) })));

    const browser = await requirePlaywright().chromium.launch({ headless: true });
    const errors = [];
    const pages = [];
    const open = async (actor, channelId, size, dark = false) => {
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
        pages.push([actor.role, page]);
        page.setDefaultTimeout(15000);
        page.on('pageerror', error => errors.push(`${actor.role}: ${error.message}`));
        await page.goto(f.origin + '/chat.html?channelId=' + channelId, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatInput:not([disabled])');
        await declineNotifications(page);
        return page;
    };
    const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT, name + '.png') });
    const pass = text => console.log('PASS ' + text);
    const choose = async (page, list) => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#chatFileBtn').click()]);
        await chooser.setFiles(list);
    };
    const albums = page => page.locator('.chat-message.media-album');
    const loaded = (album, count) => until(async () => await album.locator('img').evaluateAll(list => list.filter(img => img.complete && img.naturalWidth).length) === count, count + ' photos on the screen');
    const send = async (page, caption = '') => {
        if (caption) await page.locator('#chatInput').fill(caption);
        await page.locator('#chatSendBtn').click();
    };
    const messages = async (id = channel) => (await db.query('SELECT id, content, metadata FROM chat_messages WHERE channel_id = $1 AND deleted_at IS NULL ORDER BY id', [id])).rows;
    const fits = async (page, name) => {
        const wide = await page.evaluate(() => {
            const width = document.documentElement.clientWidth;
            if (document.documentElement.scrollWidth > width) return ['page'];
            return Array.from(document.querySelectorAll('.media-album, .media-album *, .chat-search-filters *, #infoTab-media *, .chat-input-area *'))
                .filter(el => { const box = el.getBoundingClientRect(); return box.width && el.checkVisibility({ visibilityProperty: true }) && (box.right > width + 1 || box.left < -1) && !el.closest('[data-album-strip], .chat-album-strip'); })
                .map(el => el.className || el.tagName);
        });
        assert.deepEqual(wide, [], name + ': nothing leaves the screen');
    };

    try {
        const phone = await open(people.manager, channel, PHONE);
        const desktop = await open(people.waiter, channel, DESKTOP);

        // ---- Choosing ----
        const clip = phone.locator('#chatFileBtn');
        assert.ok(await clip.isVisible(), 'the paperclip stands in the row, not under «+»');
        const box = await clip.boundingBox();
        assert.ok(box.width >= 40 && box.height >= 40, `the paperclip fits a finger: ${box.width}x${box.height}`);
        await choose(phone, files.slice(0, 3));
        await choose(phone, files.slice(3, 5));
        await phone.locator('#chatInput').fill('Зал готовий, глянь кульки біля сцени');
        await shot(phone, '01-choose-390');
        await fits(phone, 'composer 390');

        // ---- One bubble, one unread, live on another page ----
        await phone.locator('#chatSendBtn').click();
        const received = albums(desktop).last();
        await received.waitFor();
        await loaded(received, 5);
        assert.equal(await albums(desktop).count(), 1);
        await loaded(albums(phone).last(), 5);
        const cells = await received.locator('img').evaluateAll(list => list.map(img => { const b = img.parentElement.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.width), Math.round(b.height)]; }));
        assert.equal(new Set(cells.map(cell => cell[0])).size, 2, 'five photos stand in two rows');
        assert.ok(cells.every(([, w, h]) => Math.abs(w - h) <= 1), 'the cells are square: ' + JSON.stringify(cells));
        assert.equal((await messages()).length, 1);
        await shot(phone, '02-album-5-390');
        await shot(desktop, '03-album-5-1280');
        await fits(phone, 'album 390');
        await fits(desktop, 'album 1280');
        pass('five photos with a caption arrive as one message');

        // ---- The connection breaks on the third photo ----
        let parts = 0;
        const requests = [];
        phone.on('request', request => { if (request.url().includes('/album')) requests.push(new URL(request.url()).pathname.split('/').pop()); });
        await phone.route('**/album-photos', route => { parts += 1; return parts === 3 ? phone.context().setOffline(true).then(() => route.abort('internetdisconnected')) : route.continue(); });
        await choose(phone, files.slice(0, 10));
        await send(phone, 'Усі десять кутів');
        await until(() => parts >= 3, 'the third photo');
        await phone.waitForTimeout(700);
        assert.equal((await messages()).length, 1, 'nobody sees half an album');
        const waiting = albums(phone).last();
        assert.equal(await waiting.locator('img').count(), 10, 'the sender still sees all ten');
        await shot(phone, '04-broken-390');
        await phone.context().setOffline(false);
        await until(async () => (await messages()).length === 2, 'the album after the break', 45000);
        await phone.waitForTimeout(1500);
        assert.equal((await messages()).length, 2, 'the retry made no second message');
        assert.equal((await messages())[1].metadata.album.length, 10);
        assert.equal(await albums(phone).count(), 2);
        assert.ok(requests.filter(name => name === 'album-photos').length <= 12, 'photos that had arrived are not sent again: ' + requests.join());
        await loaded(albums(desktop).last(), 10);
        await loaded(albums(phone).last(), 10);
        await shot(phone, '05-album-10-390');
        await phone.unroute('**/album-photos');
        pass('a break on the third photo loses nothing and doubles nothing');

        // ---- Two photos, no caption, more than ten ----
        await choose(phone, files.slice(4, 6));
        await send(phone);
        await until(async () => (await messages()).length === 3, 'two photos');
        await loaded(albums(phone).last(), 2);
        assert.doesNotMatch(await albums(phone).last().innerText(), /📷/, 'no stand-in text under the photos');
        await choose(phone, files);
        assert.match(await phone.locator('body').innerText(), /10 фото/);
        await shot(phone, '06-more-than-ten-390');
        await phone.reload({ waitUntil: 'domcontentloaded' });
        await phone.waitForSelector('#chatInput:not([disabled])');
        await loaded(albums(phone).last(), 2);
        pass('two photos without a caption, and the eleventh photo is refused aloud');

        // ---- Viewer, reply and reaction ----
        const first = albums(desktop).first();
        await first.scrollIntoViewIfNeeded();
        await first.locator('img').nth(1).click();
        const viewer = desktop.locator('.chat-lightbox-overlay');
        await viewer.getByText('2 з 5').waitFor();
        await desktop.keyboard.press('ArrowRight');
        await viewer.getByText('3 з 5').waitFor();
        await shot(desktop, '07-viewer-1280');
        assert.equal(await viewer.getByRole('button', { name: 'Видалити фото' }).count(), 0, 'a colleague cannot delete');
        await desktop.keyboard.press('Escape');
        await viewer.waitFor({ state: 'detached' });
        const action = async (page, album, name) => {
            await album.locator('.chat-message-meta, .chat-message-content, .chat-message-bubble').last().click({ button: 'right' });
            await page.locator(`#chatContextMenu [data-action="${name}"]`).click();
        };
        await action(desktop, first, 'reply');
        await desktop.locator('#chatInput').fill('Гарно! Додай ще синіх');
        await desktop.locator('#chatSendBtn').click();
        await until(async () => (await messages()).length === 4, 'the reply');
        const ids = await messages();
        assert.equal((await f.api(people.waiter, 'POST', `/api/chat/messages/${ids[0].id}/reactions`, { emoji: '👍' })).status, 200);
        await phone.locator('.chat-reaction, .chat-reaction-chip').first().waitFor();
        await albums(phone).first().scrollIntoViewIfNeeded();
        await loaded(albums(phone).first(), 5);
        await shot(phone, '08-reaction-390');
        pass('the viewer, a reply and a reaction treat the album as one message');

        // ---- Forward ----
        const forwarded = await f.api(people.waiter, 'POST', `/api/chat/messages/${ids[0].id}/forward`, { channelId: target });
        assert.equal(forwarded.status, 201);
        const cook = await open(people.cook, target, SMALL, true);
        await loaded(albums(cook).last(), 5);
        await shot(cook, '09-forwarded-320-dark');
        await fits(cook, 'album 320');
        pass('a forwarded album opens for people of the other chat');

        // ---- One photo goes ----
        await albums(phone).first().locator('img').nth(2).tap();
        const own = phone.locator('.chat-lightbox-overlay');
        await own.getByText('3 з 5').waitFor();
        await shot(phone, '10-viewer-own-390');
        await own.getByRole('button', { name: 'Видалити фото' }).tap();
        const confirm = phone.locator('.chat-popup, .modal, [role="alertdialog"], [role="dialog"]').getByRole('button', { name: /^(Видалити|Так)/ }).last();
        await confirm.waitFor({ timeout: 4000 }).then(() => confirm.tap()).catch(() => {});
        await until(async () => (await messages())[0].metadata.album.length === 4, 'the photo is gone');
        await until(async () => await albums(desktop).first().locator('img').count() === 4, 'the other page follows');
        assert.equal(await albums(cook).last().locator('img').count(), 5, 'the forwarded copy is its own message');
        await loaded(albums(desktop).first(), 4);
        await shot(desktop, '11-one-photo-gone-1280');
        pass('one photo is deleted, the album stays');

        // ---- «Медіа» ----
        await f.api(people.manager, 'POST', `/api/chat/channels/${channel}/messages`, { content: 'Меню тут: https://example.com/menu' });
        const form = new FormData();
        form.append('file', new Blob(['synthetic'], { type: 'text/plain' }), 'Список гостей.txt');
        assert.equal((await fetch(`${f.origin}/api/chat/channels/${channel}/upload`, { method: 'POST', headers: f.headers(people.manager), body: form })).status, 201);
        for (const [page, name] of [[desktop, '1280'], [phone, '390']]) {
            await page.locator('#chatMoreBtn').click();
            await page.getByRole('menuitem', { name: 'Медіа й файли' }).click();
            const panel = page.locator('#infoTab-media');
            await panel.locator('.chat-media-grid').waitFor();
            await loaded(panel, 16);
            await page.waitForTimeout(350);
            await shot(page, '12-media-' + name);
            await fits(page, 'media ' + name);
            await panel.getByRole('button', { name: 'Файли' }).click();
            await panel.getByText('Список гостей.txt').waitFor();
            await shot(page, '13-files-' + name);
            await panel.getByRole('button', { name: 'Посилання' }).click();
            await panel.getByText('example.com/menu').waitFor();
            await panel.getByRole('button', { name: /Показати в чаті/ }).click();
            await page.locator('.chat-message', { hasText: 'Меню тут' }).last().waitFor();
        }
        pass('«Медіа» shows photos, files and links and leads back to the message');

        // ---- Filters ----
        for (const [page, name] of [[phone, '390'], [desktop, '1280']]) {
            if (!await page.locator('#chatSearchBtn').isVisible().catch(() => false)) await page.locator('#chatMoreBtn').click();
            await page.locator('#chatSearchBtn:visible, [data-chat-more-action="search"]:visible').first().click();
            const bar = page.locator('#chatSearchFilters');
            await bar.locator('[data-filter="person"]').selectOption({ label: NAMES.waiter });
            await page.getByText('Гарно! Додай ще синіх').last().waitFor();
            await bar.locator('[data-filter="period"]').selectOption('today');
            await page.waitForTimeout(700);
            await shot(page, '14-filters-' + name);
            await fits(page, 'filters ' + name);
        }
        pass('search by a person and a day works without words');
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
